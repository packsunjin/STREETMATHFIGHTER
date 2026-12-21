// 사전 등록(공용 태블릿)과 도전자 대기열.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

process.env.ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'testpass123';
process.env.CLOUDINARY_URL = process.env.CLOUDINARY_URL || 'cloudinary://key:secret@test-cloud';

const db = require('../shared/db');
const app = require('../admin-server/server');

let agent;

before(async () => {
  await db.pool.query('DELETE FROM registrations');
  await db.setMeta('register_open', null);
  agent = request.agent(app);
  await agent
    .post('/api/login')
    .send({ username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD });
});

after(async () => {
  await db.pool.query('DELETE FROM registrations');
  await db.setMeta('register_open', null);
  await db.pool.end();
});

const register = (body) => request(app).post('/api/register').send(body);
const show = async () => (await request(app).get('/api/show/problems')).body;

test('등록 화면 주소와 안내 정보는 로그인 없이 열린다', async () => {
  const page = await request(app).get('/register');
  assert.equal(page.status, 200);
  assert.match(page.text, /사전 등록/);
  const info = await request(app).get('/api/register/info');
  assert.equal(info.status, 200);
  assert.equal(info.body.open, true);
  assert.ok(Array.isArray(info.body.subjects));
});

test('학번·이름·난이도를 검사하고, 같은 학번은 두 번 줄 서지 않는다', async () => {
  assert.equal((await register({ studentNo: '12', name: '가', difficulty: '하' })).status, 400);
  assert.equal((await register({ studentNo: '10315', name: '', difficulty: '하' })).status, 400);
  assert.equal((await register({ studentNo: '10315', name: '홍길동', difficulty: '최상' })).status, 400);
  assert.equal((await register({ studentNo: '10315', name: '홍길동', difficulty: '하', subject: '없는과목' })).status, 400);

  const a = await register({ studentNo: '10315', name: '홍길동', difficulty: '하' });
  assert.equal(a.status, 201);
  assert.equal(a.body.position, 1);
  const b = await register({ studentNo: '20101', name: '김철수', difficulty: '상' });
  assert.equal(b.body.position, 2);

  const dup = await register({ studentNo: '10315', name: '홍길동', difficulty: '중' });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.position, 1);
});

test('진행 화면: 도전자를 부르고, 끝나면 다음 사람으로. 같은 알림이 두 번 와도 한 명만 넘어간다', async () => {
  let body = await show();
  assert.equal(body.challenger, null);
  assert.equal(body.upNext.name, '홍길동');

  let res = await request(app).post('/api/show/challenger/advance').send({});
  assert.equal(res.body.challenger.name, '홍길동');
  assert.equal(res.body.challenger.difficulty, '하');
  assert.equal(res.body.upNext.name, '김철수');
  const first = res.body.challenger.id;

  res = await request(app).post('/api/show/challenger/advance').send({ finishedId: first });
  assert.equal(res.body.challenger.name, '김철수');
  // 같은 알림이 또 와도 김철수를 건너뛰면 안 된다
  res = await request(app).post('/api/show/challenger/advance').send({ finishedId: first });
  assert.equal(res.body.challenger.name, '김철수');

  // 불렀는데 없으면 skipped
  res = await request(app).post('/api/show/challenger/advance').send({ finishedId: res.body.challenger.id, as: 'skipped' });
  assert.equal(res.body.challenger, null);
  const q = (await agent.get('/api/queue')).body;
  assert.deepEqual(q.finished.map((e) => [e.name, e.status]), [['김철수', 'skipped'], ['홍길동', 'done']]);
});

test('관리 화면: 순서를 건너뛰어 부르기, 넘기기, 다시 줄 세우기, 지우기, 접수 닫기', async () => {
  assert.equal((await request(app).get('/api/queue')).status, 401);
  const a = (await register({ studentNo: '30101', name: '이영희', difficulty: '중' })).body.id;
  const b = (await register({ studentNo: '30102', name: '박민수', difficulty: '상' })).body.id;

  await agent.post(`/api/queue/${b}`).send({ action: 'call' });
  let q = (await agent.get('/api/queue')).body;
  assert.equal(q.current.name, '박민수');
  assert.deepEqual(q.waiting.map((e) => e.name), ['이영희']);

  // 다른 사람을 부르면 있던 도전자는 대기열로 돌아간다(등록 순서 자리로)
  await agent.post(`/api/queue/${a}`).send({ action: 'call' });
  q = (await agent.get('/api/queue')).body;
  assert.equal(q.current.name, '이영희');
  assert.deepEqual(q.waiting.map((e) => e.name), ['박민수']);

  // 지금 도전자를 넘기면 다음 사람이 도전자
  await agent.post(`/api/queue/${a}`).send({ action: 'skip' });
  q = (await agent.get('/api/queue')).body;
  assert.equal(q.current.name, '박민수');

  await agent.post(`/api/queue/${a}`).send({ action: 'requeue' });
  q = (await agent.get('/api/queue')).body;
  assert.deepEqual(q.waiting.map((e) => e.name), ['이영희']);

  await agent.post(`/api/queue/${b}`).send({ action: 'remove' });
  q = (await agent.get('/api/queue')).body;
  assert.equal(q.current.name, '이영희', '지운 도전자 다음 사람이 도전자');
  assert.equal((await agent.post(`/api/queue/${b}`).send({ action: 'call' })).status, 404);
  assert.equal((await agent.post(`/api/queue/${a}`).send({ action: '???' })).status, 400);

  await agent.post('/api/queue/open').send({ open: false });
  const closed = await register({ studentNo: '30103', name: '최지우', difficulty: '하' });
  assert.equal(closed.status, 403);
  assert.equal((await request(app).get('/api/register/info')).body.open, false);
  await agent.post('/api/queue/open').send({ open: true });
});

test('예약제는 기본으로 켜져 있고, 관리 화면에서 끄고 켤 수 있다', async () => {
  await db.setMeta('reservation_only', null);
  assert.equal((await request(app).get('/api/show/problems')).body.reservationOnly, true);
  assert.equal((await request(app).post('/api/queue/mode').send({ reservationOnly: false })).status, 401);
  assert.equal((await agent.post('/api/queue/mode').send({ reservationOnly: 'no' })).status, 400);
  await agent.post('/api/queue/mode').send({ reservationOnly: false });
  assert.equal((await request(app).get('/api/show/problems')).body.reservationOnly, false);
  assert.equal((await agent.get('/api/queue')).body.reservationOnly, false);
  await agent.post('/api/queue/mode').send({ reservationOnly: true });
  assert.equal((await request(app).get('/api/show/problems')).body.reservationOnly, true);
  await db.setMeta('reservation_only', null);
});
