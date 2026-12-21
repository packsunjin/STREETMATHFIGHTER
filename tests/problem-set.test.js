// 행사용 문제 묶음이 DB에 제대로 들어가는지.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const request = require('supertest');

process.env.ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'testpass123';
process.env.CLOUDINARY_URL = process.env.CLOUDINARY_URL || 'cloudinary://key:secret@test-cloud';

const db = require('../shared/db');
const { PROBLEM_SET, MEMBERS, syncProblemSet } = require('../shared/problem-set');
const adminApp = require('../admin-server/server');

after(async () => {
  await db.pool.query('UPDATE problems SET consumed_at = NULL');
  await db.pool.end();
});

test('묶음의 사진이 전부 있고, 객관식 정답은 1~5, 주관식은 숫자판으로 칠 수 있다', () => {
  for (const p of PROBLEM_SET) {
    assert.ok(
      fs.existsSync(path.join(__dirname, '..', 'admin-server', 'public', 'problem-set', p.file)),
      `${p.file} 사진이 없음`
    );
    assert.ok(db.DIFFICULTIES.includes(p.difficulty));
    assert.ok(p.answer, `${p.file} 정답이 비어 있음`);
    if (p.type === 'objective') assert.ok(db.OBJECTIVE_CHOICES.includes(p.answer), p.file);
    else assert.match(p.answer, /^-?(\d*\.?\d+(\/-?\d*\.?\d+)?π?|π)$/, p.file);
    if (p.member) assert.ok(MEMBERS.includes(p.member), `${p.file}의 ${p.member}는 명단에 없음`);
  }
  assert.equal(new Set(PROBLEM_SET.map((p) => p.file)).size, PROBLEM_SET.length, '사진 파일이 겹침');
});

test('목록에 맞춰 넣고 고치고 빼되, 이미 낸 표시와 따로 올린 문제는 그대로 둔다', async () => {
  await syncProblemSet({ force: true });
  const first = PROBLEM_SET[0];
  const firstRow = (await db.listProblemsInOrder()).find((p) => p.image_public_id === `local:problem-set/${first.file}`);
  assert.ok(firstRow, '묶음 문제가 들어가 있어야 함');
  assert.equal(firstRow.seq, 1);

  // 이미 낸 표시는 다시 맞춰도 남는다
  await db.setProblemConsumed(firstRow.id, true);
  // 목록에 없는 묶음 문제는 빠지고, Cloudinary로 따로 올린 문제는 남는다
  const stray = await db.createProblem({
    title: '[test-set] 목록에 없는 묶음 문제',
    difficulty: '중',
    image_path: '/problem-set/zz.jpg',
    image_public_id: 'local:problem-set/zz.jpg',
    question_type: 'subjective',
    answer: '1',
  });
  const uploaded = await db.createProblem({
    title: '[test-set] 따로 올린 문제',
    difficulty: '중',
    image_path: 'https://example.com/fake.png',
    image_public_id: 'fake-set',
    question_type: 'subjective',
    answer: '1',
  });

  const res = await syncProblemSet({ force: true });
  assert.equal(res.applied, true);
  assert.equal(res.removed, 1);
  assert.equal(await db.getProblem(stray.id), null);
  assert.ok(await db.getProblem(uploaded.id));
  assert.ok((await db.getProblem(firstRow.id)).consumed_at, '이미 낸 표시가 지워지면 안 됨');
  assert.equal((await db.getProblem(firstRow.id)).id, firstRow.id, '번호(id)가 바뀌면 안 됨');

  // 같은 내용이면 다시 맞추지 않는다
  assert.equal((await syncProblemSet()).applied, false);

  await db.deleteProblem(uploaded.id);
  await db.setProblemConsumed(firstRow.id, false);
});

test('진행 화면이 묶음 문제와 사진을 받는다', async () => {
  const res = await request(adminApp).get('/api/show/problems');
  assert.equal(res.status, 200);
  const mine = res.body.problems.filter((p) => p.imageUrl.startsWith('/problem-set/'));
  assert.equal(mine.length, PROBLEM_SET.filter((p) => !p.member).length);

  const photo = await request(adminApp).get(mine[0].imageUrl);
  assert.equal(photo.status, 200);
  assert.match(photo.headers['content-type'], /image\/jpeg/);
});
