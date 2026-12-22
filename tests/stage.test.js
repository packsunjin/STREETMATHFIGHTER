// 진행 화면(show.html + js/stage.js)을 실제 브라우저로 돌려 본다.
//
// 문제 목록은 브라우저 안에서 가로채서 정해진 문제만 준다. DB에 다른 테스트가 남긴
// 문제가 섞여 있어도 결과가 흔들리지 않게 하려는 것이다. 사진은 리포에 있는 묶음 사진을 쓴다.
// 크로미움이 없는 환경에서는 통째로 건너뛴다(CI에서는 설치한다).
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

const PROBLEMS = [
  // 상: 주관식, 분수 정답
  { id: 9001, title: '극한', difficulty: '상', unit: '미적분', imageUrl: '/problem-set/05.jpg', questionType: 'subjective', answer: '3/4', description: '출제자: 한성률' },
  { id: 9002, title: '집합', difficulty: '상', unit: '공통수학2', imageUrl: '/problem-set/04.jpg', questionType: 'subjective', answer: '38', description: null },
  // 중: 객관식
  { id: 9101, title: '정육면체', difficulty: '중', unit: '기하', imageUrl: '/problem-set/11.jpg', questionType: 'objective', answer: '3', description: '출제자: 김태완' },
  // 하: 가로로 긴 사진
  { id: 9201, title: '등차수열', difficulty: '하', unit: '대수(수열)', imageUrl: '/problem-set/20.jpg', questionType: 'subjective', answer: '462', description: '출제자: 김지영' },
];

let server;
let baseUrl;
let browser;

before(async () => {
  if (!chromium) return;
  try {
    // 설치된 playwright와 브라우저 버전이 다르면 CHROMIUM_PATH로 실행 파일을 직접 지정한다
    browser = await chromium.launch(
      process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}
    );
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
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  await db.pool.end();
});

/** 진행 화면을 연다. 시계는 가짜라서 runFor로 원하는 만큼 흘려보낸다. */
async function openStage(t, { width = 1920, height = 1080, problems = PROBLEMS, next = null } = {}) {
  if (!browser) {
    t.skip('크로미움이 없어 브라우저 테스트를 건너뜀');
    return null;
  }
  const page = await browser.newPage({ viewport: { width, height } });
  // 합성 포인터 이벤트는 실제 포인터가 아니라서 setPointerCapture가 예외를 던진다
  await page.addInitScript(() => {
    Element.prototype.setPointerCapture = () => {};
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  // 서버처럼: 끝낸 문제는 목록과 예약에서 빠진다. 예약은 테스트 중에 바꿀 수 있다(ctl.next).
  const finished = [];
  const ctl = { next };
  await page.route('**/api/show/problems/*/finish', (route) => {
    finished.push(Number(route.request().url().match(/problems\/(\d+)\/finish/)[1]));
    route.fulfill({ contentType: 'application/json', body: '{"ok":true}' });
  });
  await page.route('**/api/show/problems', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        problems: problems.filter((p) => !finished.includes(p.id)),
        next: ctl.next && !finished.includes(ctl.next.id) ? ctl.next : null,
        totals: ['상', '중', '하'].map((d) => {
          const rows = problems.filter((p) => p.difficulty === d);
          return { difficulty: d, total: rows.length, consumed: rows.filter((p) => finished.includes(p.id)).length };
        }),
        noAnswer: [],
      }),
    })
  );
  await page.clock.install();
  await page.goto(baseUrl + 'show.html');
  await page.clock.runFor(500);
  const ui = {
    page,
    errors,
    finished,
    ctl,
    active: () => page.evaluate(() => [...document.querySelectorAll('.screen.active')].map((e) => e.id).join()),
    text: (sel) => page.textContent(sel),
    key: async (k, ms = 200) => {
      await page.keyboard.press(k);
      await page.clock.runFor(ms);
    },
    /** 그 화면이 뜰 때까지 기다린다. 문제 목록 받기는 진짜 시간에, 화면 연출은 가짜 시계에 걸려 있어 둘 다 흘린다. */
    waitScreen: async (name) => {
      for (let i = 0; i < 100; i += 1) {
        if ((await ui.active()) === name) return;
        await page.clock.runFor(100);
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.fail(`${name} 화면이 뜨지 않음(지금: ${await ui.active()})`);
    },
    /** 난이도를 고른다. 고르는 순간 목록을 다시 받으므로(진짜 시간) 확인 화면이 뜰 때까지 기다린다 */
    pickLevel: async (levelKey) => {
      await ui.key(levelKey);
      // 과목이 둘 이상이면 과목 화면이 뜬다. 따로 정하지 않으면 '아무거나'(차례대로)
      for (let i = 0; i < 100; i += 1) {
        const now = await ui.active();
        if (now === 'confirm') return;
        if (now === 'subject') {
          await page.click('#subjects .subject-btn:last-child');
          await page.clock.runFor(100);
          return ui.waitScreen('confirm');
        }
        await page.clock.runFor(100);
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.fail(`난이도를 골랐는데 확인 화면이 안 뜸(지금: ${await ui.active()})`);
    },
    /** 대기 화면에서 난이도를 골라 풀이 화면까지 간다 */
    startLevel: async (levelKey) => {
      await ui.key('Enter', 100);
      await ui.waitScreen('difficulty');
      await ui.pickLevel(levelKey);
      await ui.key('Enter', 3200); // 카운트다운
      await ui.waitScreen('solve');
    },
    inked: () =>
      page.evaluate(() => {
        const c = document.getElementById('canvas');
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i]) n += 1;
        return n;
      }),
    pointer: (type, pointerType, pointerId, x, y) =>
      page.evaluate(
        ([type, pointerType, pointerId, x, y]) => {
          const c = document.getElementById('canvas');
          const r = c.getBoundingClientRect();
          c.dispatchEvent(
            new PointerEvent(type, { bubbles: true, pointerId, pointerType, clientX: r.left + x, clientY: r.top + y, isPrimary: true, pressure: 0.5 })
          );
        },
        [type, pointerType, pointerId, x, y]
      ),
    /** 펜으로 (x,y)에서 오른쪽 아래로 한 획 */
    penStroke: async (x, y, pointerId = 7) => {
      await ui.pointer('pointerdown', 'pen', pointerId, x, y);
      for (let i = 1; i <= 8; i += 1) await ui.pointer('pointermove', 'pen', pointerId, x + i * 20, y + i * 6);
      await ui.pointer('pointerup', 'pen', pointerId, x + 160, y + 48);
    },
    answer: async (value) => {
      await ui.key('a', 100);
      for (const ch of value) await page.keyboard.press(ch);
      await ui.key('Enter', 1500); // 채점 막대
    },
  };
  return ui;
}

test('사진은 처음부터 판의 가로 60% · 세로 65% 안에 들어온다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await ui.startLevel('1'); // 하: 가로로 긴 사진
  assert.equal(await ui.active(), 'solve');
  const box = await ui.page.evaluate(() => {
    const [w, h] = document.getElementById('questionImg').style.backgroundSize.split(' ').map(parseFloat);
    const b = document.getElementById('boardWrap');
    return { w, h, bw: b.clientWidth, bh: b.clientHeight };
  });
  assert.ok(box.w <= box.bw * 0.6 + 1, `사진 너비 ${box.w}가 판의 60%(${box.bw * 0.6})를 넘음`);
  assert.ok(box.h <= box.bh * 0.65 + 1, `사진 높이 ${box.h}가 판의 65%를 넘음`);
  assert.deepEqual(ui.errors, []);
});

test('주관식 답 칸은 숫자를 넣고 지워도 높이가 그대로다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await ui.startLevel('1');
  await ui.key('a', 100);
  const h0 = await ui.page.$eval('#answerDisplay', (e) => e.getBoundingClientRect().height);
  await ui.key('4', 50);
  const h1 = await ui.page.$eval('#answerDisplay', (e) => e.getBoundingClientRect().height);
  await ui.key('Backspace', 50);
  const h2 = await ui.page.$eval('#answerDisplay', (e) => e.getBoundingClientRect().height);
  assert.equal(h1, h0);
  assert.equal(h2, h0);
});

test('같은 수면 정답이다(3/4 = 0.75). 빈 답은 받지 않는다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  // 상에서 극한 문제가 나올 때까지(상에는 두 문제)
  for (let i = 0; i < 10; i += 1) {
    await ui.startLevel('3');
    if ((await ui.text('#unitName')) === '미적분') break;
    await ui.key('Escape'); // 풀이 중 Esc는 아무것도 안 한다 → 새로 연다
    await ui.page.reload();
    await ui.page.clock.runFor(500);
  }
  assert.equal(await ui.text('#unitName'), '미적분');
  await ui.key('a', 100);
  await ui.key('Enter', 300);
  assert.equal(await ui.active(), 'solve', '빈 답으로 제출되면 안 됨');
  for (const ch of '0.75') await ui.page.keyboard.press(ch);
  await ui.key('Enter', 1500);
  assert.equal(await ui.text('#verdict'), '정답');
  assert.equal(await ui.text('#resultCorrect'), '3/4');
});

test('펜으로 쓰는 중에 손바닥이 닿아도 획이 남고 사진이 확대되지 않는다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await ui.startLevel('1');
  await ui.pointer('pointerdown', 'pen', 7, 900, 300);
  for (let i = 1; i <= 10; i += 1) {
    await ui.pointer('pointermove', 'pen', 7, 900 + i * 20, 300 + i * 5);
    if (i === 4) await ui.pointer('pointerdown', 'touch', 9, 1000, 500);
  }
  await ui.pointer('pointermove', 'touch', 9, 1100, 600);
  await ui.pointer('pointerup', 'touch', 9, 1100, 600);
  await ui.pointer('pointerup', 'pen', 7, 1100, 350);
  assert.ok((await ui.inked()) > 0, '획이 지워짐');
  assert.equal(await ui.text('#zoomLabel'), '100%');
});

test('Ctrl+C는 칠판을 지우지 않는다. 전체 지우기는 되돌릴 수 있다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await ui.startLevel('1');
  await ui.penStroke(900, 300);
  const ink = await ui.inked();
  assert.ok(ink > 0);
  await ui.key('Control+c', 50);
  assert.equal(await ui.inked(), ink);
  await ui.key('c', 50);
  assert.equal(await ui.inked(), 0);
  await ui.key('u', 50);
  assert.equal(await ui.inked(), ink);
});

test('Esc는 한 칸만 뒤로 간다. 풀이 중에는 답 패널만 닫는다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await ui.key('Enter', 100);
  await ui.waitScreen('difficulty');
  await ui.pickLevel('2');
  await ui.key('Escape');
  assert.equal(await ui.active(), 'difficulty');
  await ui.pickLevel('2');
  await ui.key('Enter', 3200);
  await ui.waitScreen('solve');
  await ui.key('a', 100);
  await ui.key('Escape');
  assert.equal(await ui.active(), 'solve');
  assert.equal(await ui.page.$eval('#answerPanel', (e) => e.style.display), 'none');
});

test('맞힌 문제는 결과 화면에서 어떻게 나가도 다시 나오지 않는다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  const answers = Object.fromEntries(PROBLEMS.filter((p) => p.difficulty === '상').map((p) => [p.unit, p.answer]));
  const seen = [];
  for (let round = 0; round < 2; round += 1) {
    await ui.startLevel('3');
    const unit = await ui.text('#unitName');
    seen.push(unit);
    await ui.answer(answers[unit]);
    assert.equal(await ui.text('#verdict'), '정답');
    await ui.key('Escape'); // 결과 화면에서 Esc로 나간다
  }
  assert.notEqual(seen[0], seen[1], `같은 문제가 두 번 나옴: ${seen}`);
});

test('틀리면 정답을 가리고, 다음 판에는 과목을 다시 고르고 다른 문제가 나온다', async (t) => {
  const p = (id, unit, answer) => ({ id, title: String(id), difficulty: '하', unit, imageUrl: '/problem-set/20.jpg', questionType: 'subjective', answer, description: null });
  const ui = await openStage(t, { problems: [p(1, '대수(수열)', '462'), p(2, '기하', '7'), p(3, '대수(함수)', '5')] });
  if (!ui) return;
  const unit = () => ui.text('#unitName');
  await ui.startLevel('1');
  assert.equal(await unit(), '대수(수열)');
  await ui.penStroke(900, 300);
  await ui.answer('1');
  assert.equal(await ui.text('#verdict'), '오답');
  assert.equal(await ui.text('#resultCorrect'), '—');
  assert.equal(await ui.page.isVisible('#nextBtn'), false, "틀리면 '처음으로'만");
  assert.match(await ui.text('#idleBtn'), /처음으로/);
  await ui.key('Enter', 100); // 처음으로
  await ui.waitScreen('idle');

  // 과목 화면이 다시 뜨고, 같은 과목(대수)을 골라도 다른 문제가 나온다
  await ui.key('Enter', 100);
  await ui.waitScreen('difficulty');
  await ui.key('1', 100);
  await ui.waitScreen('subject');
  await ui.page.click('#subjects [data-subject="대수"]');
  await ui.key('Enter', 3200);
  await ui.waitScreen('solve');
  assert.equal(await unit(), '대수(함수)');
  assert.equal(await ui.inked(), 0);
  await ui.answer('1'); // 또 틀림
  await ui.key('Enter', 100);
  await ui.waitScreen('idle');
  await ui.startLevel('1');
  assert.equal(await unit(), '기하');
  await ui.answer('7');
  assert.deepEqual(ui.finished, [2], '틀린 문제는 소진되지 않는다');
  await ui.key('Escape');
  await ui.startLevel('1');
  assert.equal(await unit(), '대수(수열)', '한 바퀴 돌면 먼저 띄운 것부터 다시');
});

test('시간이 다 되면 정답을 가리고 소진하지 않는다. 하나뿐이면 그 문제가 다시 나온다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await ui.startLevel('1');
  await ui.page.clock.runFor(92_000);
  assert.equal(await ui.active(), 'result');
  assert.equal(await ui.text('#verdict'), '시간 종료');
  assert.equal(await ui.text('#resultCorrect'), '—', '시간 종료에 정답을 까면 다음 사람이 베낀다');
  assert.equal(await ui.text('#resultCredit'), '');
  assert.equal(await ui.page.isVisible('#nextBtn'), false);
  assert.deepEqual(ui.finished, [], '시간 종료는 소진이 아니다');
  await ui.key('Enter', 100); // 처음으로
  await ui.waitScreen('idle');
  await ui.key('Enter', 100);
  await ui.waitScreen('difficulty');
  await ui.pickLevel('1');
  await ui.key('Enter', 3200);
  await ui.waitScreen('solve');
  assert.equal(await ui.text('#unitName'), '대수(수열)');
});

test('펜 색을 바꿔 쓸 수 있다(키 2 = 빨강). 쓰는 동안 그린 것과 다시 그린 것이 같다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await ui.startLevel('1');
  await ui.key('2', 50);
  await ui.penStroke(700, 600);
  const redPixels = () =>
    ui.page.evaluate(() => {
      const c = document.getElementById('canvas');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200 && d[i] > 200 && d[i + 1] < 90) n += 1;
      return n;
    });
  const live = await redPixels();
  assert.ok(live > 50, '빨간 획이 없음');
  // 전체 다시 그리기(되돌리기 후 다시)를 해도 거의 같은 모양이어야 한다
  await ui.key('u', 50);
  assert.equal(await ui.inked(), 0);
  await ui.key('r', 50);
  const redrawn = await redPixels();
  assert.ok(Math.abs(redrawn - live) / live < 0.25, `쓰는 중 ${live}px, 다시 그림 ${redrawn}px`);
  assert.deepEqual(ui.errors, []);
});

test('정답 공개는 두 번 눌러야 되고, 공개할 때 출제자도 같이 보인다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await ui.startLevel('1');
  await ui.page.click('#revealBtn');
  await ui.page.clock.runFor(2500); // 2초가 지나면 다시 처음 상태
  await ui.page.click('#revealBtn');
  await ui.page.clock.runFor(200);
  assert.equal(await ui.active(), 'solve', '한 번 눌러서는 공개되면 안 됨');
  await ui.page.click('#revealBtn');
  await ui.page.clock.runFor(1500);
  assert.equal(await ui.text('#verdict'), '정답 공개');
  assert.equal(await ui.text('#resultCorrect'), '462');
  assert.equal(await ui.text('#resultCredit'), '출제자: 김지영');
});

test('마지막 10초에만 화면 가장자리 빨간 테가 켜지고, 틀렸을 때는 출제자를 가린다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await ui.startLevel('1');
  const ring = () => ui.page.$eval('#urgentRing', (e) => e.classList.contains('on'));
  assert.equal(await ring(), false);
  await ui.page.clock.runFor(81_000); // 1:30 중 9초 남음
  assert.equal(await ring(), true);
  await ui.answer('1');
  assert.equal(await ring(), false);
  assert.equal(await ui.text('#verdict'), '오답');
  assert.equal(await ui.text('#resultCredit'), '');
});

test('문제는 돌지 않는다: 차례대로 내고, 다 내면 그 난이도는 끝이라고 알려준다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  const dialogs = [];
  ui.page.on('dialog', (d) => {
    dialogs.push(d.message());
    d.dismiss();
  });
  // 하에는 한 문제. 맞히면 서버에 끝냈다고 알린다.
  await ui.startLevel('1');
  await ui.answer('462');
  assert.equal(await ui.text('#verdict'), '정답');
  assert.deepEqual(ui.finished, [9201]);
  assert.equal(await ui.page.isVisible('#nextBtn'), true);
  await ui.key('Enter', 100); // 다음 문제
  await ui.waitScreen('difficulty');
  await ui.key('1');
  for (let i = 0; i < 100 && !dialogs.length; i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.equal(await ui.active(), 'difficulty', '다 낸 난이도는 다시 돌면 안 됨');
  assert.match(dialogs.join(), /다 냈습니다/);
  assert.match(await ui.text('#keyHelp'), /하 \(1\) · 다 냈음/);
});

test('상은 번호 순서대로 나온다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await ui.startLevel('3');
  assert.equal(await ui.text('#unitName'), '미적분'); // 9001이 먼저
});

test('관리 화면에서 예약한 문제는 난이도 고르기 없이 바로 나오고, 틀리면 다시 등록할 때까지 건너뛴다', async (t) => {
  const reserved = { id: 9301, title: '맡긴 문제', difficulty: '상', unit: '공통수학2', imageUrl: '/problem-set/04.jpg', questionType: 'subjective', answer: '38', description: null };
  const ui = await openStage(t, { next: reserved });
  if (!ui) return;
  await ui.key('Enter', 100);
  await ui.waitScreen('confirm');
  assert.equal(await ui.text('#levelName'), '난이도 상');
  await ui.key('Enter', 3200);
  await ui.waitScreen('solve');
  assert.equal(await ui.text('#unitName'), '공통수학2');
  await ui.answer('1'); // 오답: 끝내지 않는다
  assert.equal(await ui.text('#verdict'), '오답');
  assert.deepEqual(ui.finished, []);
  await ui.key('Enter', 100); // 처음으로
  await ui.waitScreen('idle');
  await ui.key('Enter', 100);
  await ui.waitScreen('difficulty'); // 등록이 남아 있어도 틀린 문제를 강제로 또 내지 않는다
  await ui.key('Escape');
  ui.ctl.next = null; // 등록을 풀었다가
  await ui.key('Enter', 100);
  await ui.waitScreen('difficulty');
  await ui.key('Escape');
  ui.ctl.next = reserved; // 다시 등록하면 다시 나온다
  await ui.key('Enter', 100);
  await ui.waitScreen('confirm');
  await ui.key('Enter', 3200);
  await ui.waitScreen('solve');
  await ui.answer('38');
  assert.equal(await ui.text('#verdict'), '정답');
  assert.deepEqual(ui.finished, [9301]);
  // 다음 판은 예약이 풀려 난이도 화면부터
  await ui.key('Enter', 100);
  await ui.waitScreen('difficulty');
});

test('관리 화면에서 되살린 문제는 진행 화면을 새로고침하지 않아도 다시 나온다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await ui.startLevel('1');
  await ui.answer('462');
  assert.deepEqual(ui.finished, [9201]);
  ui.finished.splice(0); // 관리 화면에서 '되살리기'
  assert.equal(await ui.page.isVisible('#nextBtn'), true);
  await ui.key('Enter', 100); // 다음 문제
  await ui.waitScreen('difficulty');
  await ui.pickLevel('1'); // 되살린 문제가 이 탭에서도 다시 나와야 함(안 나오면 확인 화면이 안 뜬다)
});

test('틀리면 소진되지 않는다(서버에 끝냈다고 알리지 않는다)', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await ui.startLevel('1');
  await ui.answer('1');
  assert.equal(await ui.text('#verdict'), '오답');
  await ui.key('Escape'); // 결과 화면에서 나가도
  assert.deepEqual(ui.finished, []);
});

test('난이도 화면에 머무는 동안 예약한 문제도 그 판에 바로 나간다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await ui.key('Enter', 100);
  await ui.waitScreen('difficulty'); // 예약 없이 난이도 화면까지 왔다
  ui.ctl.next = { id: 9302, title: '늦게 맡긴 문제', difficulty: '상', unit: '공통수학2', imageUrl: '/problem-set/04.jpg', questionType: 'subjective', answer: '38', description: null };
  await ui.pickLevel('1'); // 하를 골라도
  assert.equal(await ui.text('#levelName'), '난이도 상', '예약된 문제가 나가야 함');
  assert.match(await ui.text('#confirmStats'), /공통수학2/);
});

test('대기 화면의 시작 버튼은 화면 가로 한가운데에 있다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  const { btn, area } = await ui.page.evaluate(() => {
    const b = document.getElementById('startBtn').getBoundingClientRect();
    const a = document.getElementById('idle').getBoundingClientRect();
    return { btn: b.left + b.width / 2, area: a.left + a.width / 2 };
  });
  assert.ok(Math.abs(btn - area) < 2, `시작 버튼 가운데 ${btn}, 화면 가운데 ${area}`);
});

test('위쪽 띠에 정답 개수 칸이 없다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  assert.equal(await ui.page.$('#scoreLabel'), null);
  await ui.startLevel('1');
  await ui.answer('462');
  assert.equal(await ui.page.$('#scoreLabel'), null);
  assert.deepEqual(ui.errors, []);
});

test('π가 들어간 답은 숫자판 π 키(키보드 p)로 친다', async (t) => {
  const problems = [
    { id: 9401, title: '원의 넓이', difficulty: '하', unit: '도형', imageUrl: '/problem-set/a11.jpg', questionType: 'subjective', answer: '25π', description: null },
  ];
  const ui = await openStage(t, { problems });
  if (!ui) return;
  await ui.startLevel('1');
  await ui.key('a', 100);
  assert.ok(await ui.page.$('#keypad button:text-is("π")'), '숫자판에 π 키');
  await ui.page.keyboard.press('2');
  await ui.page.keyboard.press('5');
  await ui.page.keyboard.press('p');
  assert.equal(await ui.text('#answerDisplay'), '25π');
  await ui.key('Enter', 1500);
  assert.equal(await ui.text('#verdict'), '정답');
});

test('난이도를 고르면 그 난이도의 과목을 고른다(고른 과목 문제가 나간다)', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await ui.key('Enter', 100);
  await ui.waitScreen('difficulty');
  await ui.key('3');
  await ui.waitScreen('subject');
  const names = await ui.page.$$eval('#subjects .subject-btn', (els) => els.map((e) => e.dataset.subject));
  assert.deepEqual(names, ['미적분', '공통수학2', '']);
  await ui.key('2'); // 공통수학2 (번호 순서로는 미적분이 먼저지만)
  await ui.waitScreen('confirm');
  assert.match(await ui.text('#confirmStats'), /공통수학2/);
  await ui.key('Escape');
  assert.equal(await ui.active(), 'difficulty');
});

test('과목이 하나뿐인 난이도는 과목 화면 없이 바로 간다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await ui.key('Enter', 100);
  await ui.waitScreen('difficulty');
  await ui.key('2'); // 중은 기하 하나
  await ui.waitScreen('confirm');
});

/** 2인 대결로 시작해 하 문제(정답 462) 풀이 화면까지 */
async function startDuel(ui) {
  await ui.key('d', 100);
  await ui.waitScreen('difficulty');
  await ui.pickLevel('1');
  await ui.key('Enter', 3200);
  await ui.waitScreen('solve');
}
async function duelAnswer(ui, sideKey, value) {
  await ui.key(sideKey, 100); // q = 왼쪽, a = 오른쪽
  for (const ch of value) await ui.page.keyboard.press(ch);
  await ui.key('Enter', 300);
}

test('2인 대결: 문제가 양쪽에 하나씩, 쪽마다 도구 줄이 있고 먼저 맞힌 쪽이 이긴다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await startDuel(ui);
  assert.equal(await ui.text('#modeBadge'), '2인 대결');
  assert.equal(await ui.page.isVisible('#duelBarL'), true);
  assert.equal(await ui.page.isVisible('#duelBarR'), true);
  assert.equal(await ui.page.isVisible('#openAnswer'), false, '혼자용 답 버튼은 숨김');
  assert.equal(await ui.page.isVisible('#duelDivider'), true);
  const bg = await ui.page.$eval('#questionImg', (e) => e.style.backgroundImage);
  assert.equal((bg.match(/url\(/g) || []).length, 2, '문제 사진이 양쪽에 하나씩');
  await ui.key('q', 100);
  assert.equal(await ui.page.isVisible('#duelPanelL'), true);
  assert.match(await ui.text('#duelPanelL .dp-mode'), /^왼쪽/);
  for (const ch of '462') await ui.page.keyboard.press(ch);
  assert.equal(await ui.text('#duelPanelL .dp-display'), '462');
  await ui.key('Enter', 1500);
  assert.equal(await ui.text('#verdict'), '왼쪽 승리');
  assert.match(await ui.text('#prizeNote'), /왼쪽 난이도별 상품 · 오른쪽 참가상/);
  assert.match(await ui.text('#resultTyped'), /왼쪽 462/);
  assert.deepEqual(ui.finished, [9201], '맞혔으니 소진');
});

test('2인 대결: 두 답 패널을 동시에 열고 따로 입력한다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await startDuel(ui);
  await ui.page.click('#duelBarL [data-act=done]');
  await ui.page.click('#duelBarR [data-act=done]');
  assert.equal(await ui.page.isVisible('#duelPanelL'), true);
  assert.equal(await ui.page.isVisible('#duelPanelR'), true, '왼쪽이 열려 있어도 오른쪽 패널이 열린다');
  const press = async (side, k) => {
    const btns = await ui.page.$$(`#duelPanel${side} .dp-keys button`);
    for (const b of btns) if ((await b.textContent()) === k) return b.dispatchEvent('pointerdown');
  };
  await press('L', '1');
  await press('R', '4');
  await press('L', '2');
  await press('R', '6');
  assert.equal(await ui.text('#duelPanelL .dp-display'), '12');
  assert.equal(await ui.text('#duelPanelR .dp-display'), '46');
  await ui.page.click('#duelPanelL .dp-submit');
  await ui.page.clock.runFor(300);
  assert.equal(await ui.active(), 'solve');
  assert.equal(await ui.page.isVisible('#duelPanelL'), false, '틀린 쪽 패널은 닫힘');
  assert.equal(await ui.page.isVisible('#duelBarL'), false, '틀린 쪽 도구 줄도 숨김');
  assert.equal(await ui.text('#duelPanelR .dp-display'), '46', '오른쪽 입력은 그대로');
  await press('R', '2');
  await ui.page.click('#duelPanelR .dp-submit');
  await ui.page.clock.runFor(1500);
  assert.equal(await ui.text('#verdict'), '오른쪽 승리');
});

test('2인 대결: 양쪽이 동시에 펜으로 쓰고, 지우개·되돌리기는 자기 쪽만 건드린다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await startDuel(ui);
  const box = await ui.page.$eval('#canvas', (c) => {
    const r = c.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
  const ev = (type, id, x, y) =>
    ui.page.$eval(
      '#canvas',
      (c, a) =>
        c.dispatchEvent(
          new PointerEvent(a.type, { pointerId: a.id, pointerType: 'pen', clientX: a.x, clientY: a.y, bubbles: true, pressure: 0.5, isPrimary: a.id === 11 })
        ),
      { type, id, x, y }
    );
  const lx = box.x + box.w * 0.25,
    rx = box.x + box.w * 0.75,
    y = box.y + box.h * 0.7;
  // 두 펜이 겹쳐서 동시에 쓴다
  await ev('pointerdown', 11, lx, y);
  await ev('pointerdown', 12, rx, y);
  for (let i = 1; i <= 5; i++) {
    await ev('pointermove', 11, lx + i * 10, y + i * 4);
    await ev('pointermove', 12, rx + i * 10, y + i * 4);
  }
  await ev('pointerup', 11, lx + 50, y + 20);
  await ev('pointerup', 12, rx + 50, y + 20);
  const inkAt = (x) =>
    ui.page.$eval(
      '#canvas',
      (c, a) => {
        const r = c.getBoundingClientRect();
        const k = c.width / r.width;
        const d = c.getContext('2d').getImageData(Math.round((a.x - r.left) * k) - 30 * k, Math.round((a.y - r.top) * k) - 10 * k, 90 * k, 40 * k).data;
        let n = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
        return n;
      },
      { x, y }
    );
  assert.ok((await inkAt(lx)) > 0, '왼쪽에 써짐');
  assert.ok((await inkAt(rx)) > 0, '오른쪽에 써짐');
  // 오른쪽 사람이 지우개를 들면 오른쪽 선만 지워진다. 왼쪽은 여전히 펜.
  await ui.page.click('#duelBarR [data-act=eraser]');
  await ev('pointerdown', 13, rx + 20, y + 8);
  await ev('pointermove', 13, rx + 30, y + 12);
  await ev('pointerup', 13, rx + 30, y + 12);
  assert.equal(await inkAt(rx), 0, '오른쪽 선 지워짐');
  assert.ok((await inkAt(lx)) > 0, '왼쪽 선은 그대로');
  // 왼쪽 되돌리기는 왼쪽 것만, 오른쪽 되돌리기는 지운 걸 살린다
  await ui.page.click('#duelBarL [data-act=undo]');
  assert.equal(await inkAt(lx), 0, '왼쪽 선 되돌려짐');
  await ui.page.click('#duelBarR [data-act=undo]');
  assert.ok((await inkAt(rx)) > 0, '오른쪽 지우기 되돌려짐');
});

test('2인 대결: 한 사람이 손을 대고 쓰는 중에도 상대 버튼·답 입력이 먹는다(실제 멀티터치)', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await startDuel(ui);
  const cdp = await ui.page.context().newCDPSession(ui.page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const touch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  let x = 300;
  const left = () => ({ x, y: 700, id: 1 }); // 끝까지 떼지 않는 왼쪽 손
  await touch('touchStart', [left()]);
  const tap = async (sel) => {
    const b = await ui.page.locator(sel).boundingBox();
    const other = { x: b.x + b.width / 2, y: b.y + b.height / 2, id: 2 };
    await touch('touchStart', [left(), other]);
    x += 5;
    await touch('touchMove', [left(), other]);
    await touch('touchEnd', [other]);
  };
  const eraserBg = () => ui.page.$eval('#duelBarR [data-act=eraser]', (e) => e.style.background);
  const before = await eraserBg();
  await tap('#duelBarR [data-act=eraser]');
  assert.notEqual(await eraserBg(), before, '지우개로 바뀜');
  await tap('#duelBarR [data-act=done]');
  assert.equal(await ui.page.isVisible('#duelPanelR'), true, '답 패널이 열림');
  for (const n of [5, 7, 10]) await tap(`#duelPanelR .dp-keys button:nth-child(${n})`); // 4, 6, 2
  assert.equal(await ui.text('#duelPanelR .dp-display'), '462');
  await tap('#duelPanelR .dp-submit');
  await ui.page.clock.runFor(1500);
  assert.equal(await ui.text('#verdict'), '오른쪽 승리');
  await touch('touchEnd', []);
});

test('2인 대결: 먼저 냈는데 틀리면 그 사람은 탈락하고, 상대는 계속 풀어서 이길 수 있다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await startDuel(ui);
  await duelAnswer(ui, 'q', '1');
  assert.equal(await ui.active(), 'solve', '한 명만 틀렸으면 판은 계속');
  assert.match(await ui.text('#duelBanner'), /왼쪽 오답 — 탈락/);
  assert.equal(await ui.page.isVisible('#duelBarL'), false, '탈락한 쪽 도구 줄은 숨김');
  await duelAnswer(ui, 'a', '462');
  await ui.page.clock.runFor(1500);
  assert.equal(await ui.text('#verdict'), '오른쪽 승리');
  assert.match(await ui.text('#resultTyped'), /왼쪽 1 · 오른쪽 462/);
});

test('2인 대결: 둘 다 틀리면 두 사람 모두 참가상, 정답은 가리고 소진하지 않는다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await startDuel(ui);
  await duelAnswer(ui, 'a', '1');
  await duelAnswer(ui, 'q', '2');
  await ui.page.clock.runFor(1500);
  assert.equal(await ui.text('#verdict'), '둘 다 오답');
  assert.match(await ui.text('#prizeNote'), /두 사람 모두 참가상/);
  assert.equal(await ui.text('#resultCorrect'), '—');
  assert.deepEqual(ui.finished, []);
  assert.equal(await ui.page.isVisible('#nextBtn'), false);
});

test('2인 대결: 시간이 다 되면 두 사람 모두 참가상. 혼자 도전으로 돌아가면 대결 표시가 사라진다', async (t) => {
  const ui = await openStage(t);
  if (!ui) return;
  await startDuel(ui);
  await ui.page.clock.runFor(92_000);
  assert.equal(await ui.text('#verdict'), '시간 종료');
  assert.match(await ui.text('#prizeNote'), /두 사람 모두 참가상/);
  await ui.key('Escape'); // 대기 화면
  await ui.startLevel('1'); // 혼자 도전(Enter)
  assert.equal(await ui.text('#modeBadge'), '');
  assert.equal(await ui.page.isVisible('#duelBarL'), false);
  assert.equal(await ui.page.isVisible('#duelDivider'), false);
  assert.match(await ui.text('#openAnswer'), /답 입력하기/);
});
