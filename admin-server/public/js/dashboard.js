/* 진행 관리 화면.
   문제 등록은 이 화면에서 하지 않는다(문제 묶음은 shared/problem-set.js에서 관리).
   여기서는 행사 진행만 다룬다:
     - 이름별 칸: 동아리원에게 맡겨 둔 문제. 누르면 '다음 문제'로 예약된다.
     - 다음 문제: 진행 화면이 다음 판에 난이도 고르기 없이 먼저 낸다.
     - 난이도별 차례: 이미 낸 문제(소진)도 보이고, 시작 지점을 마음대로 정한다.
   GET api/board · POST api/board/next · POST api/board/start · POST api/board/consumed */

const $ = (id) => document.getElementById(id);
const toast = $('toast');
let board = null;
let selectedId = null; // 이름 칸에서 고른 문제

let toastTimer;
function showToast(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2200);
}

// 로그인이 풀리면 API가 401을 준다. 로그인 화면으로 한 번만 보내고(두 화면이 서로
// 떠넘기며 무한히 오가지 않게), 그래도 401이면 그 자리에서 이유를 말한다.
const BOUNCE_KEY = 'smf-login-bounce';
function bounceFlag(value) {
  try {
    if (value === null) return sessionStorage.removeItem(BOUNCE_KEY);
    if (value === undefined) return sessionStorage.getItem(BOUNCE_KEY);
    sessionStorage.setItem(BOUNCE_KEY, value);
  } catch (err) {
    return null;
  }
}
function goLoginIfExpired(res) {
  if (res.status !== 401) return false;
  if (bounceFlag()) {
    showToast('로그인이 풀렸습니다. 다시 로그인해주세요.');
    return true;
  }
  bounceFlag('1');
  window.location.href = 'index.html';
  return true;
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'include',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (goLoginIfExpired(res)) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    showToast(data.error || '처리하지 못했습니다.');
    return null;
  }
  return data;
}

const CHOICE_MARKS = { 1: '①', 2: '②', 3: '③', 4: '④', 5: '⑤' };
const answerLabel = (p) =>
  p.questionType === 'objective' ? CHOICE_MARKS[p.answer] || p.answer : p.answer || '없음';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function thumb(p) {
  const img = el('img', 'thumb');
  img.alt = '';
  img.src = p.imageUrl;
  return img;
}

function previewLink(p) {
  const a = el('a', 'btn btn-sm', '미리보기');
  a.href = `show.html?preview=${p.id}`;
  a.target = '_blank';
  a.rel = 'noopener';
  a.title = '진행 화면에서 어떻게 보이는지(기록은 안 남음)';
  return a;
}

async function queueNext(p) {
  const data = await api('api/board/next', { id: p.id });
  if (!data) return;
  showToast(`다음 판에 "${p.title}"이(가) 나갑니다.`);
  selectedId = null;
  load();
}

/* ---- 다음 문제 ---- */
function renderNext() {
  const body = $('nextBody');
  body.innerHTML = '';
  const p = board.next;
  $('nextBar').classList.toggle('on', Boolean(p));
  $('nextCancel').hidden = !p;
  if (!p) {
    body.textContent = '예약 없음 — 다음 판은 난이도별 차례대로 나갑니다.';
    return;
  }
  body.appendChild(thumb(p));
  const meta = el('div', 'next-meta');
  meta.appendChild(el('strong', '', p.title));
  meta.appendChild(
    el('span', 'muted', `${p.member ? p.member + ' · ' : ''}난이도 ${p.difficulty} · 정답 ${answerLabel(p)}`)
  );
  body.appendChild(meta);
}

/* ---- 이름별 칸 ---- */
function renderMembers() {
  const grid = $('memberGrid');
  grid.innerHTML = '';
  board.members.forEach((m) => {
    const box = el('div', 'member-box');
    const head = el('div', 'member-head');
    head.appendChild(el('strong', 'member-name', m.name));
    head.appendChild(el('span', 'muted', `${m.problems.length}문제`));
    box.appendChild(head);
    if (!m.problems.length) {
      // 열네 칸이 다 같은 긴 안내를 달면 화면을 다 먹는다. 짧게.
      box.appendChild(el('p', 'member-empty muted', '비어 있음'));
    }
    m.problems.forEach((p) => {
      const queued = board.next && board.next.id === p.id;
      const item = el('div', 'member-item' + (selectedId === p.id ? ' selected' : '') + (queued ? ' queued' : ''));
      item.tabIndex = 0;
      item.appendChild(thumb(p));
      const meta = el('div', 'item-meta');
      meta.appendChild(el('span', 'item-title', p.title));
      meta.appendChild(el('span', 'muted', `${p.difficulty} · 정답 ${answerLabel(p)}${queued ? ' · 다음 문제' : ''}`));
      item.appendChild(meta);
      const pickItem = () => {
        selectedId = selectedId === p.id ? null : p.id;
        renderMembers();
      };
      item.addEventListener('click', (e) => {
        if (!e.target.closest('.btn')) pickItem();
      });
      item.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          pickItem();
        }
      });
      if (selectedId === p.id) {
        const actions = el('div', 'item-actions');
        const go = el('button', 'btn btn-sm btn-go', queued ? '이미 다음 문제' : '다음 문제로 등록');
        go.disabled = queued;
        go.addEventListener('click', () => queueNext(p));
        actions.appendChild(go);
        actions.appendChild(previewLink(p));
        item.appendChild(actions);
      }
      box.appendChild(item);
    });
    grid.appendChild(box);
  });
}

/* ---- 난이도별 차례 ---- */
function renderLevels() {
  const grid = $('levelGrid');
  grid.innerHTML = '';
  // 진행 화면 난이도 화면과 같은 순서(하 → 중 → 상)
  ['하', '중', '상'].forEach((d) => {
    const level = board.levels.find((l) => l.difficulty === d) || { problems: [] };
    const problems = level.problems.filter((p) => p.active);
    const left = problems.filter((p) => !p.consumed);
    const col = el('div', 'level-col');
    const head = el('div', 'level-head');
    head.appendChild(el('strong', 'level-name', `난이도 ${d}`));
    head.appendChild(el('span', left.length ? '' : 'accent', left.length ? `${left.length} 남음 / ${problems.length}` : '다 냈음'));
    col.appendChild(head);
    const nextUp = left[0];
    problems.forEach((p) => {
      const row = el('div', 'level-row' + (p.consumed ? ' consumed' : '') + (nextUp && nextUp.id === p.id ? ' up' : ''));
      row.appendChild(thumb(p));
      const meta = el('div', 'item-meta');
      meta.appendChild(el('span', 'item-title', p.title));
      const state = p.consumed ? '소진' : nextUp && nextUp.id === p.id ? '다음 차례' : '남음';
      meta.appendChild(el('span', 'muted', `${state} · 정답 ${answerLabel(p)}`));
      row.appendChild(meta);
      const actions = el('div', 'item-actions');
      const start = el('button', 'btn btn-sm', '여기서부터');
      start.title = '이 문제부터 다시 시작(앞 차례는 소진, 여기부터는 다시 냄)';
      start.addEventListener('click', async () => {
        if (await api('api/board/start', { id: p.id })) {
          showToast(`난이도 ${d}는 "${p.title}"부터 나갑니다.`);
          load();
        }
      });
      const toggle = el('button', 'btn btn-sm', p.consumed ? '되살리기' : '소진');
      toggle.addEventListener('click', async () => {
        if (await api('api/board/consumed', { id: p.id, consumed: !p.consumed })) load();
      });
      actions.appendChild(start);
      actions.appendChild(toggle);
      actions.appendChild(previewLink(p));
      row.appendChild(actions);
      col.appendChild(row);
    });
    if (!problems.length) col.appendChild(el('p', 'member-empty muted', '문제 없음'));
    grid.appendChild(col);
  });
}

/* ---- 도전자 대기열 ---- */
let queueData = null;
const levelText = (e) => `${e.subject || '아무 과목'} · ${e.difficulty}`;
const timeText = (iso) => new Date(iso).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });

async function queueAct(id, action) {
  if (await api(`api/queue/${id}`, { action })) loadQueue();
}

function queueButton(label, onClick, extra = '') {
  const b = el('button', 'btn btn-sm ' + extra, label);
  b.addEventListener('click', onClick);
  return b;
}

function renderQueue() {
  const q = queueData;
  $('queueOpenBtn').textContent = q.open ? '등록 마감하기' : '등록 다시 받기';
  // 예약제: 켜져 있으면 진행 화면은 등록한 사람만 부른다(대기열이 비면 시작하지 않음)
  $('queueModeBtn').textContent = q.reservationOnly ? '예약제 켜짐 · 끄기' : '예약제 꺼짐 · 켜기';
  $('queueModeBtn').classList.toggle('btn-toggle', true);
  $('queueModeBtn').classList.toggle('on', Boolean(q.reservationOnly));
  $('queueSummary').textContent = `${q.open ? '등록 받는 중' : '등록 마감'} · 대기 ${q.waiting.length}명`;

  const cur = $('queueCurrent');
  cur.innerHTML = '';
  cur.classList.toggle('on', Boolean(q.current));
  if (q.current) {
    cur.appendChild(el('span', 'eyebrow', '지금 도전자'));
    cur.appendChild(el('span', 'who', `${q.current.studentNo} ${q.current.name}`));
    cur.appendChild(el('span', 'meta', levelText(q.current)));
    cur.appendChild(queueButton('끝남', () => queueAct(q.current.id, 'done')));
    cur.appendChild(queueButton('없음 · 넘기기', () => queueAct(q.current.id, 'skip')));
  } else {
    cur.appendChild(
      el('span', 'muted', q.waiting.length ? '진행 화면에서 시작을 누르면 맨 앞 사람이 도전자가 됩니다.' : '기다리는 사람이 없습니다.')
    );
  }

  const list = $('queueList');
  list.innerHTML = '';
  q.waiting.forEach((e, i) => {
    const row = el('li', 'queue-row');
    row.appendChild(el('span', 'order', `${i + 1}`));
    row.appendChild(el('span', 'who', `${e.studentNo} ${e.name}`));
    row.appendChild(el('span', 'meta muted', `${levelText(e)} · ${timeText(e.createdAt)} 등록`));
    row.appendChild(queueButton('지금 부르기', () => queueAct(e.id, 'call')));
    row.appendChild(queueButton('넘기기', () => queueAct(e.id, 'skip')));
    row.appendChild(
      queueButton('지우기', () => confirm(`${e.name} 등록을 지울까요?`) && queueAct(e.id, 'remove'), 'btn-danger')
    );
    list.appendChild(row);
  });

  const fin = $('queueFinished');
  fin.innerHTML = '';
  $('queueFinishedSummary').textContent = `끝난 사람 ${q.finished.length}명`;
  q.finished.forEach((e) => {
    const row = el('li', 'queue-row finished');
    row.appendChild(el('span', 'order', e.status === 'skipped' ? '없음' : '끝'));
    row.appendChild(el('span', 'who', `${e.studentNo} ${e.name}`));
    row.appendChild(el('span', 'meta muted', levelText(e)));
    row.appendChild(queueButton('다시 줄 세우기', () => queueAct(e.id, 'requeue')));
    fin.appendChild(row);
  });
}

async function loadQueue() {
  const data = await api('api/queue');
  if (!data) return;
  queueData = data;
  renderQueue();
}

$('queueModeBtn').addEventListener('click', async () => {
  const turnOn = !queueData.reservationOnly;
  if (!turnOn && !confirm('예약제를 끄면 진행자가 난이도를 골라 등록 안 한 사람도 내보낼 수 있습니다. 끌까요?')) return;
  if (await api('api/queue/mode', { reservationOnly: turnOn })) loadQueue();
});

$('queueOpenBtn').addEventListener('click', async () => {
  if (await api('api/queue/open', { open: !queueData.open })) loadQueue();
});

async function load() {
  loadQueue();
  const data = await api('api/board');
  if (!data) return;
  bounceFlag(null); // 제대로 받아왔으면 다음 만료 때 다시 한 번 보낼 수 있게 푼다
  board = data;
  renderNext();
  renderMembers();
  renderLevels();
}

$('nextCancel').addEventListener('click', async () => {
  if (await api('api/board/next', { id: null })) {
    showToast('다음 문제 예약을 취소했습니다.');
    load();
  }
});
$('refreshBtn').addEventListener('click', () => load());
$('logoutBtn').addEventListener('click', async () => {
  await fetch('api/logout', { method: 'POST', credentials: 'include' });
  window.location.href = 'index.html';
});

// 진행 화면이 문제를 끝내면 소진 표시가 바뀐다. 진행 중에 이 화면을 옆에 띄워 두면
// 저절로 따라오게 주기적으로 다시 받는다(화면이 보일 때만).
setInterval(() => {
  if (document.visibilityState === 'visible') load();
}, 15000);
// 대기열은 태블릿에서 계속 들어오니 더 자주(5초)
setInterval(() => {
  if (document.visibilityState === 'visible') loadQueue();
}, 5000);

(async function boot() {
  try {
    const res = await fetch('api/me', { credentials: 'include' });
    const me = await res.json();
    if (!me.authenticated) {
      window.location.href = 'index.html';
      return;
    }
    $('whoami').textContent = `${me.username}님`;
    load();
  } catch (err) {
    showToast('서버에 연결할 수 없습니다. 잠시 후 다시 시도해주세요.');
  }
})();
