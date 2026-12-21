const { Pool } = require('pg');

if (!process.env.DATABASE_URL) {
  throw new Error(
    'DATABASE_URL 환경변수가 설정되지 않았습니다. .env에 무료 Postgres(Neon 등) 연결 문자열을 넣어주세요.'
  );
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes('localhost')
    ? false
    : { rejectUnauthorized: false },
});

// pg Pool은 대기 중인(idle) 커넥션에서 발생하는 에러를 'error' 이벤트로 내보내는데,
// 리스너가 없으면 Node가 처리되지 않은 예외로 보고 프로세스 전체가 죽어버림
// (일시적인 DB 커넥션 끊김 한 번으로 서버 전체가 다운되는 것을 방지).
pool.on('error', (err) => {
  console.error('예상치 못한 DB 커넥션 풀 에러:', err);
});

const DIFFICULTIES = ['상', '중', '하'];
const QUESTION_TYPES = ['objective', 'subjective'];
const OBJECTIVE_CHOICES = ['1', '2', '3', '4', '5'];

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS problems (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    difficulty TEXT NOT NULL CHECK (difficulty IN ('상', '중', '하')),
    image_path TEXT NOT NULL,
    image_public_id TEXT NOT NULL,
    description TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  ALTER TABLE problems
    ADD COLUMN IF NOT EXISTS question_type TEXT NOT NULL DEFAULT 'subjective';

  ALTER TABLE problems
    DROP CONSTRAINT IF EXISTS problems_question_type_check;

  ALTER TABLE problems
    ADD CONSTRAINT problems_question_type_check CHECK (question_type IN ('objective', 'subjective'));

  ALTER TABLE problems
    ADD COLUMN IF NOT EXISTS answer TEXT;

  ALTER TABLE problems
    ADD COLUMN IF NOT EXISTS unit TEXT;

  -- 이번 행사에 낼지. 끄면 진행 화면에 안 뜬다(지우지 않고 잠깐 빼 두는 용도).
  ALTER TABLE problems
    ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT true;

  -- 문제를 내는 순서(문제 묶음의 번호). 진행 화면은 난이도마다 이 순서대로 낸다.
  ALTER TABLE problems
    ADD COLUMN IF NOT EXISTS seq INTEGER;

  -- 이 문제를 따로 맡아 둔 동아리원 이름. 있으면 무작위로 안 나오고, 관리 화면에서
  -- '다음 문제로 등록'했을 때만 나온다.
  ALTER TABLE problems
    ADD COLUMN IF NOT EXISTS member TEXT;

  -- 이미 낸(소진된) 문제. 문제는 돌지 않고 소진된다. 관리 화면에서 되살릴 수 있다.
  ALTER TABLE problems
    ADD COLUMN IF NOT EXISTS consumed_at TIMESTAMPTZ;

  -- 사전 등록(공용 태블릿). 등록한 순서대로 도전자를 부른다.
  -- status: waiting(대기) → current(지금 도전 중) → done(끝남) / skipped(불렀는데 없어서 넘김)
  CREATE TABLE IF NOT EXISTS registrations (
    id SERIAL PRIMARY KEY,
    student_no TEXT NOT NULL,
    name TEXT NOT NULL,
    subject TEXT,
    difficulty TEXT NOT NULL CHECK (difficulty IN ('상', '중', '하')),
    status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'current', 'done', 'skipped')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  -- 과목·난이도는 이제 등록할 때 받지 않는다(진행 화면에서 고른다). 예전 줄 때문에 칸은 남겨 둔다.
  ALTER TABLE registrations ALTER COLUMN difficulty DROP NOT NULL;
  -- 번호표 번호. 앞사람이 끝나도 바뀌지 않는다. 번호 없이 등록된 예전 줄에는 등록 순서대로 붙인다.
  ALTER TABLE registrations ADD COLUMN IF NOT EXISTS ticket INTEGER;
  UPDATE registrations r SET ticket = n.ticket
    FROM (SELECT id, (SELECT COALESCE(MAX(ticket), 0) FROM registrations)
                     + ROW_NUMBER() OVER (ORDER BY created_at, id) AS ticket
            FROM registrations WHERE ticket IS NULL) n
   WHERE r.id = n.id;
  CREATE INDEX IF NOT EXISTS idx_registrations_status ON registrations (status, created_at);

  CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_problems_difficulty ON problems (difficulty);
  CREATE INDEX IF NOT EXISTS idx_problems_unit ON problems (unit);
  CREATE INDEX IF NOT EXISTS idx_problems_difficulty_unit ON problems (difficulty, unit);

`;

// 스키마 생성(DDL)은 한 번에 한 프로세스만 하도록 자문 잠금으로 감싼다.
// 인스턴스가 둘 이상 동시에 뜨면(배포 중 롤링 재시작, 테스트 병렬 실행 등)
// CREATE/ALTER가 서로 물려 한쪽이 실패하는데, 그 프로세스는 컬럼이 없는 상태로
// 요청을 받게 된다. 잠금 번호는 이 프로젝트 전용의 임의 상수.
const SCHEMA_LOCK_ID = 771102;

const ready = (async () => {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [SCHEMA_LOCK_ID]);
    await client.query(SCHEMA_SQL);
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [SCHEMA_LOCK_ID]).catch(() => {});
    client.release();
  }
})();

async function listProblems({ difficulty, unit, activeOnly } = {}) {
  await ready;
  const conditions = [];
  const values = [];
  if (activeOnly) conditions.push('active');
  if (difficulty) {
    values.push(difficulty);
    conditions.push(`difficulty = $${values.length}`);
  }
  if (unit) {
    values.push(unit);
    conditions.push(`unit = $${values.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const { rows } = await pool.query(
    `SELECT * FROM problems ${where} ORDER BY created_at DESC`,
    values
  );
  return rows;
}

async function listUnits({ difficulty } = {}) {
  await ready;
  if (difficulty) {
    const { rows } = await pool.query(
      `SELECT DISTINCT unit FROM problems WHERE difficulty = $1 AND unit IS NOT NULL AND unit <> '' ORDER BY unit`,
      [difficulty]
    );
    return rows.map((r) => r.unit);
  }
  const { rows } = await pool.query(
    `SELECT DISTINCT unit FROM problems WHERE unit IS NOT NULL AND unit <> '' ORDER BY unit`
  );
  return rows.map((r) => r.unit);
}

async function getProblem(id) {
  await ready;
  const { rows } = await pool.query('SELECT * FROM problems WHERE id = $1', [id]);
  return rows[0] || null;
}

async function createProblem({
  title,
  difficulty,
  image_path,
  image_public_id,
  description,
  question_type,
  answer,
  unit,
}) {
  await ready;
  const { rows } = await pool.query(
    `INSERT INTO problems (title, difficulty, image_path, image_public_id, description, question_type, answer, unit)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [
      title,
      difficulty,
      image_path,
      image_public_id,
      description || null,
      question_type || 'subjective',
      answer || null,
      unit || null,
    ]
  );
  return rows[0];
}

async function updateProblem(
  id,
  { title, difficulty, image_path, image_public_id, description, question_type, answer, unit }
) {
  await ready;
  const existing = await getProblem(id);
  if (!existing) return null;

  const { rows } = await pool.query(
    `UPDATE problems SET
       title = $1,
       difficulty = $2,
       image_path = $3,
       image_public_id = $4,
       description = $5,
       question_type = $6,
       answer = $7,
       unit = $8,
       updated_at = now()
     WHERE id = $9
     RETURNING *`,
    [
      title ?? existing.title,
      difficulty ?? existing.difficulty,
      image_path ?? existing.image_path,
      image_public_id ?? existing.image_public_id,
      description !== undefined ? description : existing.description,
      question_type ?? existing.question_type,
      answer !== undefined ? answer : existing.answer,
      unit !== undefined ? unit : existing.unit,
      id,
    ]
  );
  return rows[0];
}

async function setProblemActive(id, active) {
  await ready;
  const { rows } = await pool.query(
    'UPDATE problems SET active = $1, updated_at = now() WHERE id = $2 RETURNING *',
    [Boolean(active), id]
  );
  return rows[0] || null;
}

// 문제를 내는 차례: 번호(seq) 순, 번호가 없는 문제(관리 화면에서 올린 것)는 뒤에 등록 순
const ORDER_SQL = 'COALESCE(seq, 1000000 + id), id';

/** 진행 순서대로 전부(소진·예약 포함). 관리 화면과 진행 화면이 같이 쓴다. */
async function listProblemsInOrder() {
  await ready;
  const { rows } = await pool.query(`SELECT * FROM problems ORDER BY ${ORDER_SQL}`);
  return rows;
}

async function setProblemConsumed(id, consumed) {
  await ready;
  const { rows } = await pool.query(
    `UPDATE problems SET consumed_at = CASE WHEN $1 THEN COALESCE(consumed_at, now()) ELSE NULL END
     WHERE id = $2 RETURNING *`,
    [Boolean(consumed), id]
  );
  return rows[0] || null;
}

/**
 * 그 난이도의 시작 지점을 정한다. 그 문제보다 앞 차례는 전부 소진, 그 문제부터 뒤는 전부
 * 아직 안 낸 것으로 돌린다. 동아리원에게 맡겨 둔 문제는 순서와 상관없으니 건드리지 않는다.
 */
async function setStartPoint(id) {
  await ready;
  const target = await getProblem(id);
  if (!target || target.member) return null;
  await pool.query(
    `WITH ordered AS (
       SELECT id, ROW_NUMBER() OVER (ORDER BY ${ORDER_SQL}) AS rn
         FROM problems WHERE difficulty = $1 AND member IS NULL
     ), pivot AS (SELECT rn FROM ordered WHERE id = $2)
     UPDATE problems p
        SET consumed_at = CASE WHEN o.rn < (SELECT rn FROM pivot) THEN COALESCE(p.consumed_at, now()) ELSE NULL END
       FROM ordered o
      WHERE p.id = o.id`,
    [target.difficulty, id]
  );
  return getProblem(id);
}

async function getMeta(key) {
  await ready;
  const { rows } = await pool.query('SELECT value FROM app_meta WHERE key = $1', [key]);
  return rows[0] ? rows[0].value : null;
}

async function setMeta(key, value) {
  await ready;
  if (value === null || value === undefined) {
    await pool.query('DELETE FROM app_meta WHERE key = $1', [key]);
    return;
  }
  await pool.query(
    `INSERT INTO app_meta (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [key, String(value)]
  );
}

async function deleteProblem(id) {
  await ready;
  const { rows } = await pool.query('DELETE FROM problems WHERE id = $1 RETURNING *', [id]);
  return rows[0] || null;
}

module.exports = {
  pool,
  ready,
  DIFFICULTIES,
  QUESTION_TYPES,
  OBJECTIVE_CHOICES,
  listProblems,
  listUnits,
  getProblem,
  createProblem,
  updateProblem,
  setProblemActive,
  deleteProblem,
  listProblemsInOrder,
  setProblemConsumed,
  setStartPoint,
  getMeta,
  setMeta,
};
