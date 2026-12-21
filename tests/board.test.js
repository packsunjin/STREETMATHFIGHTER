// 문제를 돌리지 않고 소진하는 진행, 동아리원 칸, 다음 문제 예약, 시작 지점.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

process.env.ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'testpass123';
process.env.CLOUDINARY_URL = process.env.CLOUDINARY_URL || 'cloudinary://key:secret@test-cloud';

const db = require('../shared/db');
const app = require('../admin-server/server');

const created = [];
let agent;

// 테스트 전용 난이도 차례를 만들기 위해, 기존 문제는 잠깐 꺼 둔다(끝나면 되돌린다)
let switchedOff = [];
let consumedBefore = [];

async function make(title, { difficulty = '하', seq = null, member = null, answer = '7' } = {}) {
  const p = await db.createProblem({
    title: `[test-board] ${title}`,
    difficulty,
    image_path: '/problem-set/20.jpg',
    image_public_id: `fake-board-${title}`,
    question_type: 'subjective',
    answer,
  });
  await db.pool.query('UPDATE problems SET seq = $1, member = $2 WHERE id = $3', [seq, member, p.id]);
  created.push(p.id);
  return p;
}

before(async () => {
  consumedBefore = (await db.pool.query('SELECT id FROM problems WHERE consumed_at IS NOT NULL')).rows.map((r) => r.id);
  const { rows } = await db.pool.query('UPDATE problems SET active = false WHERE active RETURNING id');
  switchedOff = rows.map((r) => r.id);
  agent = request.agent(app);
  await agent
    .post('/api/login')
    .send({ username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD });
});

after(async () => {
  for (const id of created) await db.deleteProblem(id).catch(() => {});
  await db.pool.query('UPDATE problems SET active = true WHERE id = ANY($1)', [switchedOff]);
  // 시작 지점 테스트가 같은 난이도의 다른 문제까지 소진시켰으니 원래대로
  await db.pool.query('UPDATE problems SET consumed_at = NULL WHERE NOT (id = ANY($1))', [consumedBefore]);
  await db.setMeta('next_problem_id', null);
  await db.pool.end();
});

const showPool = async () => (await request(app).get('/api/show/problems')).body;

test('진행 화면은 번호 순서대로 받고, 끝낸 문제는 다시 안 나온다(돌지 않고 소진)', async () => {
  const b = await make('둘째', { seq: 902 });
  const a = await make('첫째', { seq: 901 });
  let body = await showPool();
  assert.deepEqual(body.problems.map((p) => p.id), [a.id, b.id]);

  const fin = await request(app).post(`/api/show/problems/${a.id}/finish`);
  assert.equal(fin.status, 200);
  body = await showPool();
  assert.deepEqual(body.problems.map((p) => p.id), [b.id]);
  const low = body.totals.find((t) => t.difficulty === '하');
  assert.deepEqual([low.total, low.consumed], [2, 1]);

  await request(app).post(`/api/show/problems/${b.id}/finish`);
  body = await showPool();
  assert.deepEqual(body.problems, [], '다 내면 비어야 함(처음부터 다시 돌지 않음)');
  assert.equal((await request(app).post('/api/show/problems/999999/finish')).status, 404);
});

test('관리 화면 API는 로그인이 필요하다', async () => {
  assert.equal((await request(app).get('/api/board')).status, 401);
  assert.equal((await request(app).post('/api/board/next').send({ id: null })).status, 401);
  assert.equal((await request(app).post('/api/board/start').send({ id: 1 })).status, 401);
  assert.equal((await request(app).post('/api/board/consumed').send({ id: 1, consumed: true })).status, 401);
});

test('시작 지점: 그 문제 앞은 소진, 그 문제부터 뒤는 다시 낸다', async () => {
  const p1 = await make('시작1', { difficulty: '중', seq: 911 });
  const p2 = await make('시작2', { difficulty: '중', seq: 912 });
  const p3 = await make('시작3', { difficulty: '중', seq: 913 });
  await db.setProblemConsumed(p2.id, true);
  await db.setProblemConsumed(p3.id, true);

  const res = await agent.post('/api/board/start').send({ id: p2.id });
  assert.equal(res.status, 200);
  const board = (await agent.get('/api/board')).body;
  const mid = board.levels.find((l) => l.difficulty === '중').problems.filter((p) => created.includes(p.id));
  assert.deepEqual(mid.map((p) => [p.id, p.consumed]), [[p1.id, true], [p2.id, false], [p3.id, false]]);

  // 한 문제만 되살리기/소진
  await agent.post('/api/board/consumed').send({ id: p1.id, consumed: false });
  assert.equal((await db.getProblem(p1.id)).consumed_at, null);
  assert.equal((await agent.post('/api/board/consumed').send({ id: p1.id, consumed: 'yes' })).status, 400);
});

test('동아리원 칸의 문제는 무작위로 안 나오고, 다음 문제로 등록하면 먼저 나오고, 끝내면 칸에서 빠진다', async () => {
  const mine = await make('다연 문제', { difficulty: '상', member: '김다연', answer: '12' });
  let body = await showPool();
  assert.ok(!body.problems.some((p) => p.id === mine.id), '맡겨 둔 문제가 무작위 차례에 섞이면 안 됨');

  let board = (await agent.get('/api/board')).body;
  const box = board.members.find((m) => m.name === '김다연');
  assert.ok(box.problems.some((p) => p.id === mine.id));
  assert.equal(board.members.length >= 14, true);

  const queued = await agent.post('/api/board/next').send({ id: mine.id });
  assert.equal(queued.status, 200);
  body = await showPool();
  assert.equal(body.next.id, mine.id);
  assert.equal(body.next.answer, '12');

  await request(app).post(`/api/show/problems/${mine.id}/finish`);
  body = await showPool();
  assert.equal(body.next, null, '끝낸 문제는 예약에서 풀려야 함');
  board = (await agent.get('/api/board')).body;
  assert.ok(!board.members.find((m) => m.name === '김다연').problems.some((p) => p.id === mine.id));

  // 이미 낸 문제는 예약할 수 없다. 예약 취소는 된다.
  assert.equal((await agent.post('/api/board/next').send({ id: mine.id })).status, 400);
  assert.equal((await agent.post('/api/board/next').send({ id: null })).status, 200);
  assert.equal((await agent.post('/api/board/next').send({ id: 999999 })).status, 404);
  // 맡겨 둔 문제는 시작 지점이 될 수 없다
  assert.equal((await agent.post('/api/board/start').send({ id: mine.id })).status, 400);
});
