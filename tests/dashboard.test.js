// 진행 관리 화면(dashboard.html)을 실제 브라우저로 돌려 본다. 크로미움이 없으면 건너뛴다.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

process.env.ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'testpass123';
process.env.CLOUDINARY_URL = process.env.CLOUDINARY_URL || 'cloudinary://key:secret@test-cloud';

const db = require('../shared/db');
const adminApp = require('../admin-server/server');

let chromium;
try {
  ({ chromium } = require('playwright'));
} catch (err) {
  chromium = null;
}

let server;
let baseUrl;
let browser;
const createdIds = [];

before(async () => {
  if (!chromium) return;
  try {
    browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  } catch (err) {
    browser = null;
    return;
  }
  await new Promise((resolve) => {
    server = adminApp.listen(0, resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/`;
});

after(async () => {
  for (const id of createdIds) await db.deleteProblem(id).catch(() => {});
  await db.setMeta('next_problem_id', null);
  await db.pool.query('UPDATE problems SET consumed_at = NULL');
  await db.pool.query('DELETE FROM registrations');
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  await db.pool.end();
});

async function login(t) {
  if (!browser) {
    t.skip('크로미움이 없어 브라우저 테스트를 건너뜀');
    return null;
  }
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(baseUrl + 'index.html');
  await page.fill('#username', process.env.ADMIN_USERNAME);
  await page.fill('#password', process.env.ADMIN_PASSWORD);
  await page.click('button[type=submit]');
  await page.waitForURL(/dashboard\.html/);
  await page.waitForSelector('.member-box');
  return { page, errors };
}

async function makeProblem(title, extra = {}) {
  const p = await db.createProblem({
    title: `[test-dash] ${title}`,
    difficulty: extra.difficulty || '하',
    image_path: '/problem-set/20.jpg',
    image_public_id: `fake-dash-${title}`,
    question_type: 'subjective',
    answer: '462',
  });
  await db.pool.query('UPDATE problems SET member = $1, seq = $2 WHERE id = $3', [extra.member || null, extra.seq || null, p.id]);
  createdIds.push(p.id);
  return p;
}

test('등록 폼은 없고, 역할분담표의 동아리원 14명 이름 칸이 뜬다', async (t) => {
  const ui = await login(t);
  if (!ui) return;
  assert.equal(await ui.page.$('#problemForm'), null, '문제 등록 폼이 남아 있으면 안 됨');
  const names = await ui.page.$$eval('.member-name', (els) => els.map((e) => e.textContent));
  for (const name of ['정지혜', '오현준', '이유수', '손일준', '서태흠', '김도훈', '김태완', '진승민', '박성민', '김예찬', '이유준', '구현지', '김지영', '김다연']) assert.ok(names.includes(name), name);
  assert.deepEqual(ui.errors, []);
});

test('이름 칸의 문제를 눌러 다음 문제로 등록하면 진행 화면에 예약되고, 취소할 수 있다', async (t) => {
  const p = await makeProblem('다연 문제', { member: '김다연', difficulty: '상' });
  const ui = await login(t);
  if (!ui) return;
  const box = ui.page.locator('.member-box', { hasText: '김다연' });
  await box.locator('.member-item', { hasText: '[test-dash] 다연 문제' }).click();
  await box.locator('.btn-go').click();
  await ui.page.waitForSelector('#nextBar.on');
  assert.match(await ui.page.textContent('#nextBody'), /다연 문제/);
  assert.equal(Number(await db.getMeta('next_problem_id')), p.id);

  await ui.page.click('#nextCancel');
  await ui.page.waitForSelector('#nextBar:not(.on)');
  assert.equal(await db.getMeta('next_problem_id'), null);
});

test('난이도별 차례에서 이미 낸 문제가 보이고, 여기서부터로 시작 지점을 정한다', async (t) => {
  const a = await makeProblem('차례A', { difficulty: '중', seq: 951 });
  const b = await makeProblem('차례B', { difficulty: '중', seq: 952 });
  await db.setProblemConsumed(a.id, true);
  await db.setProblemConsumed(b.id, true);
  const ui = await login(t);
  if (!ui) return;
  const rowB = ui.page.locator('.level-row', { hasText: '[test-dash] 차례B' });
  assert.match(await rowB.getAttribute('class'), /consumed/);
  await rowB.locator('button', { hasText: '여기서부터' }).click();
  await ui.page.waitForFunction(() => {
    const row = [...document.querySelectorAll('.level-row')].find((r) => r.textContent.includes('[test-dash] 차례B'));
    return row && !row.classList.contains('consumed');
  });
  assert.ok((await db.getProblem(a.id)).consumed_at, 'B 앞 차례(A)는 소진');
  assert.equal((await db.getProblem(b.id)).consumed_at, null, 'B부터는 다시 냄');

  // 한 문제만 되살리기
  const rowA = ui.page.locator('.level-row', { hasText: '[test-dash] 차례A' });
  await rowA.locator('button', { hasText: '되살리기' }).click();
  await ui.page.waitForFunction(() => {
    const row = [...document.querySelectorAll('.level-row')].find((r) => r.textContent.includes('[test-dash] 차례A'));
    return row && !row.classList.contains('consumed');
  });
  assert.equal((await db.getProblem(a.id)).consumed_at, null);
});

test('미리보기는 그 문제를 바로 풀이 화면에 띄운다', async (t) => {
  const p = await makeProblem('미리보기', { member: '구현지' });
  const ui = await login(t);
  if (!ui) return;
  await ui.page.goto(baseUrl + `show.html?preview=${p.id}`);
  await ui.page.waitForFunction(() => document.getElementById('solve').classList.contains('active'));
  assert.equal(await ui.page.textContent('#screenLabel'), '미리보기');
  await ui.page.keyboard.press('a');
  for (const ch of '462') await ui.page.keyboard.press(ch);
  await ui.page.keyboard.press('Enter');
  await ui.page.waitForFunction(() => document.getElementById('result').classList.contains('active'));
  assert.equal(await ui.page.textContent('#verdict'), '정답');
  assert.equal((await db.getProblem(p.id)).consumed_at, null, '미리보기는 소진시키면 안 됨');
});

test('사전 등록 명단: 태블릿 등록이 순서대로 뜨고, 완료·없음으로 정리한다', async (t) => {
  await db.pool.query('DELETE FROM registrations');
  const queue = require('../shared/queue');
  const a = await queue.addRegistration({ studentNo: '10315', name: '홍길동' });
  const b = await queue.addRegistration({ studentNo: '20101', name: '김철수' });
  const ui = await login(t);
  if (!ui) return;
  await ui.page.waitForSelector('#queueList .queue-row .who');
  const rows = await ui.page.$$eval('#queueList .queue-row .who', (els) => els.map((e) => e.textContent));
  assert.deepEqual(rows, ['10315 홍길동', '20101 김철수']);
  assert.deepEqual(await ui.page.$$eval('#queueList .queue-row .order', (els) => els.map((e) => e.textContent)), ['1번', '2번']);
  assert.equal(await ui.page.$('#queueModeBtn'), null, '예약제 스위치는 없어야 함(확인용)');
  await ui.page.locator('#queueList .queue-row', { hasText: '홍길동' }).locator('button', { hasText: '완료' }).click();
  await ui.page.waitForFunction(() => !document.getElementById('queueList').textContent.includes('홍길동'));
  assert.equal((await queue.getRegistration(a.id)).status, 'done');
  await ui.page.locator('#queueList .queue-row', { hasText: '김철수' }).locator('button', { hasText: '없음' }).click();
  await ui.page.waitForFunction(() => !document.getElementById('queueList').textContent.includes('김철수'));
  assert.equal((await queue.getRegistration(b.id)).status, 'skipped');
  assert.deepEqual(ui.errors, []);
});
