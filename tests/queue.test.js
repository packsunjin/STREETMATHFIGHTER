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
  assert.doesNotMatch(page.text, /난이도|과목/, '학번·이름만 받는다');
});

test('학번·이름만으로 번호표를 받고, 같은 학번은 받은 번호를 다시 본다', async () => {
  assert.equal((await register({ studentNo: '12', name: '가' })).status, 400);
  assert.equal((await register({ studentNo: '10315', name: '' })).status, 400);

  const a = await register({ studentNo: '10315', name: '홍길동' });
  assert.equal(a.status, 201);
  assert.equal(a.body.position, 1);
  assert.equal(a.body.ticket, 1);
  const b = await register({ studentNo: '20101', name: '김철수' });
  assert.equal(b.body.position, 2);
  assert.equal(b.body.ticket, 2);

  const dup = await register({ studentNo: '10315', name: '홍길동' });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.position, 1);
  assert.equal(dup.body.ticket, 1);

  // 앞사람이 끝나도 번호는 그대로, 순서만 당겨진다
  await agent.post(`/api/queue/${a.body.id}`).send({ action: 'done' });
  const again = await register({ studentNo: '20101', name: '김철수' });
  assert.equal(again.body.ticket, 2);
  assert.equal(again.body.position, 1);

  // 여러 태블릿에서 동시에 눌러도 번호가 겹치지 않는다
  const many = await Promise.all([1, 2, 3, 4, 5].map((n) => register({ studentNo: `2020${n}`, name: '동시' })));
  assert.deepEqual(many.map((r) => r.body.ticket).sort((x, y) => x - y), [3, 4, 5, 6, 7]);
});

test('관리 화면: 순서를 건너뛰어 부르기, 넘기기, 다시 줄 세우기, 지우기, 접수 닫기', async () => {
  assert.equal((await request(app).get('/api/queue')).status, 401);
  await db.pool.query('DELETE FROM registrations');
  const a = (await register({ studentNo: '30101', name: '이영희' })).body.id;
  const b = (await register({ studentNo: '30102', name: '박민수' })).body.id;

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
  const closed = await register({ studentNo: '30103', name: '최지우' });
  assert.equal(closed.status, 403);
  assert.equal((await request(app).get('/api/register/info')).body.open, false);
  await agent.post('/api/queue/open').send({ open: true });
});
