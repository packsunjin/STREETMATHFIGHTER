// 사전 등록 대기열. 공용 태블릿에서 학번·이름을 넣으면 번호표를 받고 waiting으로 쌓이고,
// 등록한 순서대로 한 명씩 current(지금 도전자)가 된다. 도전이 끝나면 done,
// 불렀는데 없으면 skipped. 지금 도전자는 언제나 많아야 한 명이다.

const { pool, ready } = require('./db');

const ACTIVE = ['waiting', 'current'];

function toEntry(r) {
  if (!r) return null;
  return {
    id: r.id,
    studentNo: r.student_no,
    name: r.name,
    ticket: r.ticket,
    status: r.status,
    createdAt: r.created_at,
  };
}

/** 번호표를 뽑는다. 번호는 1번부터 이어지고, 명단을 모두 지우면 다시 1번부터. */
async function addRegistration({ studentNo, name }) {
  return withQueueLock(async (client) => {
    // 두 태블릿에서 동시에 눌러도 같은 번호가 나오지 않게 잠근 채로 번호와 시각을 정한다
    const { rows } = await client.query(
      `INSERT INTO registrations (student_no, name, ticket, created_at)
       VALUES ($1, $2, (SELECT COALESCE(MAX(ticket), 0) + 1 FROM registrations), clock_timestamp()) RETURNING *`,
      [studentNo, name]
    );
    return toEntry(rows[0]);
  });
}

/** 같은 학번이 아직 대기 중이거나 도전 중이면 그 줄 */
async function findActiveByStudentNo(studentNo) {
  await ready;
  const { rows } = await pool.query(
    'SELECT * FROM registrations WHERE student_no = $1 AND status = ANY($2) ORDER BY id LIMIT 1',
    [studentNo, ACTIVE]
  );
  return toEntry(rows[0]);
}

/** 대기 순서(1부터). 지금 도전자는 0. 대기열에 없으면 null */
async function positionOf(id) {
  await ready;
  const { rows } = await pool.query(
    `SELECT status,
            (SELECT COUNT(*) FROM registrations w
              WHERE w.status = 'waiting' AND (w.created_at, w.id) < (r.created_at, r.id))::int AS ahead
       FROM registrations r WHERE r.id = $1`,
    [id]
  );
  if (!rows[0]) return null;
  if (rows[0].status === 'current') return 0;
  if (rows[0].status !== 'waiting') return null;
  return rows[0].ahead + 1;
}

async function getCurrent() {
  await ready;
  const { rows } = await pool.query("SELECT * FROM registrations WHERE status = 'current' ORDER BY updated_at LIMIT 1");
  return toEntry(rows[0]);
}

async function listWaiting() {
  await ready;
  const { rows } = await pool.query("SELECT * FROM registrations WHERE status = 'waiting' ORDER BY created_at, id");
  return rows.map(toEntry);
}

async function listFinished(limit = 40) {
  await ready;
  const { rows } = await pool.query(
    "SELECT * FROM registrations WHERE status IN ('done', 'skipped') ORDER BY updated_at DESC LIMIT $1",
    [limit]
  );
  return rows.map(toEntry);
}

async function getRegistration(id) {
  await ready;
  const { rows } = await pool.query('SELECT * FROM registrations WHERE id = $1', [id]);
  return toEntry(rows[0]);
}

async function setStatus(client, id, status) {
  await client.query('UPDATE registrations SET status = $1, updated_at = now() WHERE id = $2', [status, id]);
}

// 대기열을 바꾸는 일은 한 번에 하나씩(진행 화면과 관리 화면이 동시에 눌러도 도전자가 둘이 되지 않게)
const QUEUE_LOCK_ID = 771104;
async function withQueueLock(fn) {
  await ready;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [QUEUE_LOCK_ID]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function promoteFirstWaiting(client) {
  const { rows } = await client.query(
    "SELECT id FROM registrations WHERE status = 'waiting' ORDER BY created_at, id LIMIT 1"
  );
  if (rows[0]) await setStatus(client, rows[0].id, 'current');
}

/**
 * 지금 도전자의 차례를 끝내고(done 또는 skipped) 다음 대기자를 부른다.
 * finishedId가 지금 도전자가 아니면(이미 넘어갔으면) 아무것도 끝내지 않는다 — 같은 알림이
 * 두 번 와도 한 사람을 건너뛰지 않게. finishedId 없이 부르면 도전자가 없을 때만 다음 사람을 부른다.
 */
async function advance({ finishedId = null, as = 'done' } = {}) {
  await withQueueLock(async (client) => {
    const { rows } = await client.query("SELECT id FROM registrations WHERE status = 'current'");
    const current = rows[0] ? rows[0].id : null;
    if (finishedId != null) {
      if (current !== finishedId) return;
      await setStatus(client, current, as === 'skipped' ? 'skipped' : 'done');
      await promoteFirstWaiting(client);
    } else if (!current) {
      await promoteFirstWaiting(client);
    }
  });
  return getCurrent();
}

/**
 * 관리 화면에서 한 사람을 다룬다.
 *  call: 지금 도전자로(순서를 건너뛰어 부르기). 있던 도전자는 대기열 맨 앞으로 돌아간다.
 *  skip / done: 그 사람 차례를 끝낸다. 지금 도전자였으면 다음 사람을 부른다.
 *  requeue: 끝난 사람을 다시 대기열에(등록 시각 그대로라 원래 자리로).
 *  remove: 지운다.
 */
async function act(id, action) {
  return withQueueLock(async (client) => {
    const { rows } = await client.query('SELECT * FROM registrations WHERE id = $1', [id]);
    const entry = rows[0];
    if (!entry) return null;
    if (action === 'call') {
      await client.query(
        "UPDATE registrations SET status = 'waiting', updated_at = now() WHERE status = 'current' AND id <> $1",
        [id]
      );
      await setStatus(client, id, 'current');
    } else if (action === 'skip' || action === 'done') {
      await setStatus(client, id, action === 'skip' ? 'skipped' : 'done');
      if (entry.status === 'current') await promoteFirstWaiting(client);
    } else if (action === 'requeue') {
      await setStatus(client, id, 'waiting');
    } else if (action === 'remove') {
      await client.query('DELETE FROM registrations WHERE id = $1', [id]);
      if (entry.status === 'current') await promoteFirstWaiting(client);
    }
    return true;
  });
}

module.exports = {
  addRegistration,
  findActiveByStudentNo,
  positionOf,
  getCurrent,
  listWaiting,
  listFinished,
  getRegistration,
  advance,
  act,
};
