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

test('진행 화면 문제 목록에는 등록 명단이 실리지 않는다(확인용)', async () => {
  const body = (await request(app).get('/api/show/problems')).body;
  assert.equal('challenger' in body, false);
  assert.equal('upNext' in body, false);
  assert.equal((await request(app).post('/api/show/challenger/advance').send({})).status, 404);
});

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

test('관리 화면: 순서를 건너뛰어 부르기, 넘기기, 다시 줄 세우기, 지우기, 접수 닫기', async () => {
  assert.equal((await request(app).get('/api/queue')).status, 401);
  await db.pool.query('DELETE FROM registrations');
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
