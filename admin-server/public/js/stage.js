/* 강당 진행 화면(show.html)의 동작 전부. 화면·필기·채점·소리가 여기 있다. */
(() => {
  const $ = (id) => document.getElementById(id);
  // 두 손가락은 문제 사진 확대에만 쓴다(캔버스가 처리). 브라우저가 페이지를 통째로
  // 확대해 버리면 제목과 '답 입력하기' 버튼이 화면 밖으로 밀려 손을 못 댄다.
  document.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length > 1) e.preventDefault();
    },
    { passive: false },
  );
  ['gesturestart', 'gesturechange', 'gestureend'].forEach((ev) =>
    document.addEventListener(ev, (e) => e.preventDefault()),
  );
  const LEVELS = [
    { key: '1', id: 'easy', name: '하', time: 90, notes: ['기본 계산 중심', '여유 있는 풀이 시간'] },
    { key: '2', id: 'mid', name: '중', time: 180, notes: ['응용 한 단계 포함', '표준 시험 속도'] },
    { key: '3', id: 'hard', name: '상', time: 300, notes: ['다단계 추론 문항', '실전 최고 난도'] },
  ];
  const LABELS = {
    idle: '대기',
    difficulty: '난이도 선택',
    subject: '과목 선택',
    confirm: '제한시간 확인',
    countdown: '카운트다운',
    solve: '문제 풀이',
    grading: '채점',
    result: '결과',
  };
  const screens = ['idle', 'difficulty', 'subject', 'confirm', 'countdown', 'solve', 'grading', 'result'];
  const state = {
    problems: [],
    level: 'mid',
    index: 0,
    question: null,
    used: new Set(),
    answer: '',
    picked: null,
    remain: 0,
    elapsed: 0,
    grade: 0,
    photoSize: null,
    panX: 0,
    panY: 0,
    tool: 'pen',
    shown: new Set(), // 한 번 띄운 문제(띄운 순서대로). 새로고침하면 잊는다
    nextTried: null, // 틀린 '다음 문제로 등록' 문제의 번호
    timedOut: false,
    score: 0,
    muted: false,
    pen: true,
    width: 5,
    color: '#201e1d',
    zoom: 100,
    strokes: [],
    acts: [],
    redo: [],
    timer: null,
    cd: null,
  };
  // 관리 화면에서 넣은 글자(단원 등)를 HTML로 끼울 때는 꼭 거친다
  const esc = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const norm = (d) =>
    ({ 하: 'easy', 중: 'mid', 상: 'hard', easy: 'easy', mid: 'mid', hard: 'hard' })[
      String(d || '').toLowerCase()
    ] || d;
  function show(s) {
    screens.forEach((x) => $(x).classList.toggle('active', x === s));
    $('screenLabel').textContent = LABELS[s];
    if (s === 'solve')
      requestAnimationFrame(() => {
        initCanvas();
        rememberBoard();
      });
  }
  // ---- 소리 (시안 그대로)
  function beep(freq, dur, type) {
    if (state.muted) return;
    try {
      const A = window.AudioContext || window.webkitAudioContext;
      const a = state.ac || (state.ac = new A());
      if (a.state === 'suspended') a.resume();
      const o = a.createOscillator(),
        g = a.createGain();
      o.type = type || 'square';
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.06, a.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + dur);
      o.connect(g);
      g.connect(a.destination);
      o.start();
      o.stop(a.currentTime + dur);
    } catch (e) {}
  }
  // 음 여러 개를 차례로(ms 간격). 정답 팡파레·오답 부저에 쓴다.
  function melody(notes, step, type) {
    notes.forEach((f, i) => setTimeout(() => beep(f, i === notes.length - 1 ? 0.35 : 0.12, type), i * step));
  }
  // 서버가 주는 문제 한 줄을 화면이 쓰는 모양으로
  function toQuestion(p) {
    const type = p.questionType === 'objective' ? 'choice' : 'short';
    const ans = String(p.answer);
    const ai = Number(ans);
    return {
      id: p.id,
      image: p.imageUrl,
      type,
      answer: ans,
      choices: type === 'choice' ? ['1', '2', '3', '4', '5'] : [],
      correctIndex: Number.isInteger(ai) && ai >= 1 && ai <= 5 ? ai - 1 : 0,
      difficulty: norm(p.difficulty),
      unit: p.unit || '',
      title: p.title || '',
      description: p.description || '',
    };
  }
  async function loadProblems() {
    try {
      const r = await fetch('api/show/problems', { credentials: 'include' });
      if (!r.ok) throw new Error(r.status);
      const d = await r.json();
      const rows = Array.isArray(d.problems) ? d.problems : [];
      state.noAnswer = (Array.isArray(d.noAnswer) ? d.noAnswer : []).map((p) => ({
        id: p.id,
        difficulty: norm(p.difficulty),
        title: p.title || '',
      }));
      state.problems = rows
        .filter((p) => p && p.imageUrl && p.answer !== null && p.answer !== undefined)
        .map(toQuestion);
      // 관리 화면에서 '다음 문제로 등록'한 문제. 난이도와 상관없이 다음 판에 먼저 낸다.
      state.next = d.next && d.next.imageUrl && d.next.answer ? toQuestion(d.next) : null;
      // 등록이 풀리거나 바뀌었으면 잊는다(다시 등록하면 다시 나가게)
      if (!state.next || state.next.id !== state.nextTried) state.nextTried = null;
      state.totals = Object.fromEntries(
        (Array.isArray(d.totals) ? d.totals : []).map((t) => [norm(t.difficulty), t]),
      );
      state.loadError = null;
      preloadPhotos();
    } catch (e) {
      console.warn('실시간 문제 연동 실패', e);
      // 행사 중에 와이파이가 한 번 끊긴 채로 '시작'을 누르면 받아 둔 문제까지 날아가
      // 진행이 멈췄다. 이미 받은 게 있으면 그걸로 계속 간다.
      if (!state.problems.length) {
        state.noAnswer = [];
        state.loadError = String((e && e.message) || e);
      }
    }
    renderStatus();
  }
  // 문제 사진을 전부 미리 받아 둔다(묶음 사진 21장이 1MB 남짓). 그러면 문제를 띄울 때
  // 기다릴 일이 없고, 행사 중에 와이파이가 끊겨도 받아 둔 사진은 그대로 뜬다.
  const preloaded = new Map();
  function preloadPhotos() {
    state.problems.concat(state.next ? [state.next] : []).forEach((p) => {
      if (preloaded.has(p.image)) return;
      const img = new Image();
      img.decoding = 'async';
      img.src = p.image;
      preloaded.set(p.image, img);
    });
  }
  // 전자칠판 PC가 점심시간 중간에 화면 보호기로 꺼지지 않게 한다(지원하는 브라우저에서만).
  let wakeLock = null;
  async function keepAwake() {
    try {
      if (!wakeLock && navigator.wakeLock && document.visibilityState === 'visible') {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => (wakeLock = null));
      }
    } catch (e) {
      wakeLock = null;
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.wantAwake) keepAwake();
  });
  // 아직 안 낸 문제(서버가 차례대로 준다). 방금 끝낸 문제는 서버에 알리기 전이라도 뺀다.
  // 한 번 띄운 문제는 맨 뒤로 미룬다(먼저 띄운 것부터 다시). 틀린 뒤 같은 문제가 계속 나오지 않게.
  function pool(level) {
    const left = state.problems.filter((p) => p.difficulty === level && !state.used.has(p.id));
    const order = [...state.shown];
    return left
      .filter((p) => !state.shown.has(p.id))
      .concat(left.filter((p) => state.shown.has(p.id)).sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)));
  }
  // 관리 화면에서 등록한 '다음 문제'. 이미 틀렸으면 다시 등록할 때까지 건너뛴다.
  const reserved = () =>
    state.next && !state.used.has(state.next.id) && state.next.id !== state.nextTried ? state.next : null;
  // 문제는 돌지 않는다. 차례대로 내고, 다 내면 그 난이도는 끝이다.
  // 다시 내려면 관리 화면에서 시작 지점을 정한다.
  function pick(level) {
    return pool(level)[0] || null;
  }
  // 한 문제를 끝냈다(맞힘·시간 종료·정답 공개). 서버에 알려 소진시킨다. 알림이 닿기 전에
  // 다음 판이 시작돼도 같은 문제가 또 나오지 않게, 서버가 받을 때까지만 화면이 따로 기억한다(used).
  // 서버가 받은 뒤에는 잊는다. 계속 들고 있으면 관리 화면에서 '되살리기'한 문제가 이 탭에서는
  // 새로고침할 때까지 안 나왔다.
  function finishProblem(q) {
    state.used.add(q.id);
    if (state.next && state.next.id === q.id) state.next = null;
    if (state.preview) return; // 미리보기는 기록을 안 남긴다
    const send = (tries) =>
      fetch('api/show/problems/' + q.id + '/finish', { method: 'POST', credentials: 'include' }).then(
        (r) => {
          if (r.ok || r.status === 404) state.used.delete(q.id);
          else if (tries > 0) setTimeout(() => send(tries - 1), 3000);
        },
        () => tries > 0 && setTimeout(() => send(tries - 1), 3000),
      );
    send(3);
  }
  function renderStatus() {
    const box = $('keyHelp');
    box.innerHTML = '';
    LEVELS.forEach((l) => {
      const n = state.problems.filter((p) => p.difficulty === l.id).length;
      const na = (state.noAnswer || []).filter((p) => p.difficulty === l.id).length;
      const left = pool(l.id).length;
      const d = document.createElement('div');
      const total = (state.totals && state.totals[l.id] && state.totals[l.id].total) || n;
      d.textContent = `${l.name} (${l.key}) · ${state.loadError ? '서버 연결 실패' : left ? `${left}개 남음 / ${total}개` : total ? '다 냈음(소진)' : na ? `정답 미등록 ${na}개 — 쓸 수 없음` : '등록된 문제 없음'}`;
      box.appendChild(d);
    });
  }
  // ---- 과목 ----
  // 단원에서 괄호를 뗀 것이 과목이다("대수(수열)" → "대수"). 사전 등록 화면과 같은 규칙.
  const baseUnit = (u) => String(u || '').replace(/\s*\(.*\)\s*$/, '').trim();
  function subjectsOf(level) {
    const list = [];
    pool(level).forEach((p) => {
      const b = baseUnit(p.unit);
      if (b && !list.includes(b)) list.push(b);
    });
    return list;
  }
  function renderSubjects(level) {
    $('subjectLevel').textContent = '난이도 ' + LEVELS.find((l) => l.id === level).name;
    const wrap = $('subjects');
    wrap.innerHTML = '';
    const options = subjectsOf(level).map((name) => ({
      name,
      count: pool(level).filter((p) => baseUnit(p.unit) === name).length,
    }));
    options.push({ name: '', count: pool(level).length }); // 아무거나: 차례대로
    // 칸 크기를 고르게: 넷까지는 한 줄, 그 이상은 두 줄(남는 칸은 빈 칸으로 채운다)
    const cols = options.length <= 4 ? options.length : Math.ceil(options.length / 2);
    wrap.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
    options.forEach((o, i) => {
      const b = document.createElement('button');
      b.className = 'subject-btn';
      b.dataset.subject = o.name;
      b.style.cssText =
        'border:0;background:var(--color-bg);color:var(--color-text);padding:clamp(14px,2.4vh,22px);display:flex;flex-direction:column;justify-content:space-between;gap:8px;text-align:left;cursor:pointer;min-width:0';
      b.innerHTML = `<div style="display:flex;justify-content:space-between;gap:8px"><span style="font-size:12px;letter-spacing:.1em">${i + 1}</span><span style="font-size:12px">${o.count}문제</span></div><div style="font-family:var(--font-heading);font-size:clamp(22px,4vh,36px);font-weight:800;letter-spacing:-.02em">${esc(o.name || '아무거나')}</div>`;
      b.onclick = () => chooseSubject(o.name);
      wrap.appendChild(b);
    });
    for (let i = options.length; i % cols; i += 1) {
      const blank = document.createElement('div');
      blank.style.background = 'var(--color-bg)';
      wrap.appendChild(blank);
    }
  }
  // 고른 과목에서 아직 안 낸 문제를 차례대로(아무거나면 그 난이도 차례대로)
  function chooseSubject(name) {
    beep(880, 0.06);
    const p = pool(state.level);
    const q = (name && p.find((x) => baseUnit(x.unit) === name)) || p[0] || null;
    if (!q) return;
    state.subject = name;
    state.question = q;
    showConfirm();
  }
  function renderLevels() {
    const wrap = $('levels');
    wrap.innerHTML = '';
    LEVELS.forEach((l) => {
      const b = document.createElement('button');
      b.style.cssText =
        'border:0;border-right:2px solid var(--color-text);background:var(--color-bg);color:var(--color-text);padding:clamp(18px,3vh,28px);display:flex;flex-direction:column;gap:12px;text-align:left;cursor:pointer;min-width:0';
      if (l.id === 'hard') b.style.borderRight = '0';
      b.innerHTML = `<div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px"><div style="font-size:12px;letter-spacing:.12em;text-transform:uppercase">Level ${l.key}</div><div style="font-size:12px;border:2px solid currentColor;padding:2px 8px;letter-spacing:.08em">${l.key}</div></div><div style="font-family:var(--font-heading);font-size:clamp(34px,8vh,64px);font-weight:800;line-height:.95;letter-spacing:-.03em">${l.name}</div><div style="display:flex;align-items:baseline;gap:8px"><div style="font-family:var(--font-heading);font-size:clamp(20px,3.4vh,28px);font-weight:800">${fmt(l.time)}</div><div style="font-size:12px;letter-spacing:.08em">제한시간</div></div><div style="margin-top:auto;display:flex;flex-direction:column;gap:5px"><div style="font-size:12px;line-height:1.45">${l.notes[0]}</div><div style="font-size:12px;line-height:1.45">${l.notes[1]}</div><div style="font-size:13px;font-weight:700">${pool(l.id).length ? pool(l.id).length + '문제 남음' : '다 냈음'}</div></div>`;
      if (!pool(l.id).length) b.style.opacity = '0.45';
      b.onclick = () => chooseLevel(l.id);
      wrap.appendChild(b);
    });
  }
  async function chooseLevel(level) {
    if (state.loading) return; // 목록을 받는 중에 또 눌린 것
    beep(880, 0.06);
    // 난이도 화면에 머무는 동안 관리 화면에서 '다음 문제로 등록'했을 수 있다. 고르는 순간
    // 다시 확인한다. 예전에는 그 판을 그냥 지나쳐 고른 난이도의 일반 문제가 나갔다.
    state.loading = true;
    try {
      await loadProblems();
    } finally {
      state.loading = false;
    }
    if (reserved()) {
      state.question = state.next;
      state.level = state.next.difficulty;
      showConfirm();
      return;
    }
    state.level = level;
    state.subject = '';
    state.question = pick(level);
    state.index = 0;
    // 남은 문제의 과목이 둘 이상이면 과목을 고른다
    if (state.question && subjectsOf(level).length > 1) {
      renderSubjects(level);
      show('subject');
      return;
    }
    if (!state.question) {
      const na = (state.noAnswer || []).filter((p) => p.difficulty === level);
      const total = state.totals && state.totals[level] && state.totals[level].total;
      alert(
        state.loadError
          ? `문제를 불러오지 못했습니다 (${state.loadError}). 서버 연결을 확인하세요.`
          : na.length
            ? `이 난이도에 문제 ${na.length}개가 있지만 정답이 등록되어 있지 않아 쓸 수 없습니다.\n\n관리자 화면에서 정답을 넣어주세요: ${na.map((p) => p.title || '#' + p.id).join(', ')}`
            : total
              ? '이 난이도 문제를 다 냈습니다.\n\n다시 내려면 관리 화면에서 시작 지점을 정해주세요.'
              : '이 난이도에는 등록된 문제가 없습니다.',
      );
      return;
    }
    showConfirm();
  }
  // 정해진 문제(state.question)로 제한시간 확인 화면을 띄운다
  function showConfirm() {
    const level = state.level;
    $('limitLabel').textContent = fmt(levelObj().time);
    $('levelName').textContent = '난이도 ' + levelObj().name;
    $('confirmStats').innerHTML =
      `<div style="padding:16px;border-right:2px solid var(--color-divider)"><div style="font-size:11px;letter-spacing:.1em">유형</div><div style="font-family:var(--font-heading);font-size:26px;font-weight:800">${state.question.type === 'choice' ? '객관식' : '주관식'}</div></div><div style="padding:16px;border-right:2px solid var(--color-divider)"><div style="font-size:11px;letter-spacing:.1em">단원</div><div style="font-family:var(--font-heading);font-size:20px;font-weight:800">${esc(state.question.unit || '—')}</div></div><div style="padding:16px"><div style="font-size:11px;letter-spacing:.1em">남은 문제</div><div style="font-family:var(--font-heading);font-size:26px;font-weight:800">${pool(level).filter((p) => p.id !== state.question.id).length}개</div></div>`;
    $('levelNotes').innerHTML = levelObj()
      .notes.map((n) => `<div style="font-size:13px;line-height:1.5">${n}</div>`)
      .join('');
    show('confirm');
  }
  const levelObj = () => LEVELS.find((x) => x.id === state.level);
  const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  function startCountdown() {
    show('countdown');
    let n = 3;
    $('countdownNum').textContent = n;
    beep(660, 0.12);
    clearInterval(state.cd);
    state.cd = setInterval(() => {
      n--;
      if (n <= 0) {
        clearInterval(state.cd);
        beep(990, 0.2);
        showSolve();
      } else {
        $('countdownNum').textContent = n;
        beep(660, 0.12);
      }
    }, 900);
  }
  function showSolve() {
    if (!state.question) return;
    show('solve');
    state.shown.delete(state.question.id); // 다시 넣어 맨 뒤 순서로
    state.shown.add(state.question.id);
    state.answer = '';
    state.picked = null;
    state.remain = levelObj().time;
    state.elapsed = 0;
    state.strokes = [];
    state.acts = [];
    state.redo = [];
    state.zoom = 100;
    state.panX = 0;
    state.panY = 0;
    setTool('pen');
    $('answerPanel').style.display = 'none';
    state.gaveUp = false;
    // 2인 대결: 누가 탈락했는지, 각자 낸 답, 이긴 쪽
    state.out = { L: false, R: false };
    state.duelAnswers = { L: '', R: '' };
    state.winner = null;
    state.side = null;
    state.correct = null;
    $('duelBanner').style.display = 'none';
    resetDuel();
    renderAnswerButtons();
    armReveal(false);
    makeChoices();
    renderAnswer();
    updateSolveUI();
    loadQuestionImage();
    initCanvas();
    startTimer();
    beep(523, 0.1, 'square');
    setTimeout(() => beep(784, 0.16, 'square'), 110);
  }
  function startTimer() {
    clearInterval(state.timer);
    state.timer = setInterval(() => {
      state.remain--;
      state.elapsed++;
      updateSolveUI();
      if (state.remain <= 10 && state.remain > 0) beep(1180, 0.09, 'square');
      else if (state.remain > 10) beep(state.remain % 2 === 0 ? 700 : 620, 0.035, 'square');
      if (state.remain <= 0) {
        clearInterval(state.timer);
        beep(300, 0.5, 'sawtooth');
        setTimeout(() => beep(200, 0.6, 'sawtooth'), 260);
        submit(true);
      }
    }, 1000);
  }
  function setUrgent(on) {
    $('urgentRing').classList.toggle('on', Boolean(on));
  }
  function updateSolveUI() {
    $('clock').textContent = state.remain <= 0 ? '0:00' : fmt(state.remain);
    setUrgent(state.remain > 0 && state.remain <= 10);
    $('gauge').style.width = Math.max(0, (state.remain / levelObj().time) * 100) + '%';
    $('modeLabel').textContent = state.question.type === 'choice' ? '객관식' : '주관식';
    $('unitName').textContent = state.question.unit || '';
  }
  // 확대/축소에 위 한계를 두지 않는다. 강당 뒤에서 안 보이면 얼마든지 키운다.
  // 아래로만 바닥을 둔다(0%가 되면 사진이 사라져서 되돌릴 방법이 없다).
  const ZOOM_MIN = 5;
  const zoomBy = (f) => setZoom(state.zoom * f);
  // 사진 크기를 알아야 "판에 다 들어오는 크기"를 계산할 수 있다. 배경 이미지는
  // 크기를 알려주지 않으므로 같은 주소로 한 장 더 띄워서 원본 픽셀을 잰다
  // (브라우저 캐시에서 나오므로 사진을 두 번 받지는 않는다).
  function loadQuestionImage() {
    const q = state.question;
    // 사진은 크기를 안 다음에야 띄운다. 먼저 띄우면 판 전체 크기로 0.1초쯤 번쩍
    // 보였다가 제 크기로 줄어들었다.
    $('questionImg').style.backgroundImage = 'none';
    state.photoSize = null;
    const probe = new Image();
    probe.onload = () => {
      if (state.question === q) {
        state.photoSize = { w: probe.naturalWidth, h: probe.naturalHeight };
        centerPhoto();
        applyZoom();
        const u = `url(${JSON.stringify(q.image)})`;
        $('questionImg').style.backgroundImage = state.duel ? `${u}, ${u}` : u;
      }
    };
    // 사진을 못 받으면 빈 판만 남아서 무슨 일인지 알 수 없었다. 판 위에 이유를 띄운다
    // (그 사이에도 타이머와 필기는 그대로 돈다).
    probe.onerror = () => {
      if (state.question === q) photoNote('문제 사진을 불러오지 못했습니다 — 인터넷 연결을 확인하세요');
    };
    photoNote('');
    probe.src = q.image;
    applyZoom();
  }
  function photoNote(text) {
    let n = $('photoNote');
    if (!n) {
      n = document.createElement('div');
      n.id = 'photoNote';
      n.style.cssText =
        'position:absolute;left:16px;top:16px;z-index:5;border:2px solid var(--color-accent);background:var(--color-bg);color:var(--color-accent-700);padding:10px 14px;font-weight:700;pointer-events:none';
      $('boardWrap').appendChild(n);
    }
    n.textContent = text;
    n.style.display = text ? 'block' : 'none';
  }
  // 100%는 사진이 판의 가로 60% · 세로 65% 안에 통째로 들어오는 크기다.
  // 예전에는 판 전체에 맞췄는데, 가로로 긴 교과서 캡처가 판 너비를 다 먹어서 글자가
  // 지나치게 크고 풀 자리가 없었다. 작은 캡처를 원래보다 1.5배 넘게 늘리지도 않는다
  // (늘릴수록 흐려진다). 더 크게 봐야 하면 +나 두 손가락으로 키운다.
  const PHOTO_FIT = { w: 0.6, h: 0.65, maxScale: 1.5 };
  // 지금 판에 그려지는 사진의 크기(px)
  // 2인 대결: 판을 반으로 나눠 같은 사진을 양쪽에 하나씩. 각자 자기 앞 사진을 보고 그 아래에 푼다.
  const DUEL_FIT = { w: 0.9, h: 0.42, maxScale: 1.5 };
  const halfWidth = () => $('boardWrap').clientWidth / (state.duel ? 2 : 1);
  function photoBox() {
    const box = $('boardWrap'),
      p = state.photoSize;
    if (!p || !p.w || !p.h || !box.clientWidth || !box.clientHeight) return null;
    const fitTo = state.duel ? DUEL_FIT : PHOTO_FIT;
    const fit =
      (Math.min((halfWidth() * fitTo.w) / p.w, (box.clientHeight * fitTo.h) / p.h, fitTo.maxScale) *
        state.zoom) /
      100;
    return { w: p.w * fit, h: p.h * fit };
  }
  // 사진은 판 한가운데에 놓고 시작한다. 왼쪽 위에 붙여 두면 넓은 화면에서
  // 한쪽 구석에 박힌 것처럼 보인다.
  function centerPhoto() {
    const b = photoBox(),
      box = $('boardWrap');
    if (!b) return false;
    if (state.duel) {
      // 대결: 반쪽 가운데, 위쪽에 붙인다(아래가 풀이 자리)
      state.panX = (halfWidth() - b.w) / 2;
      state.panY = Math.min(24, box.clientHeight * 0.03);
      return true;
    }
    state.panX = (box.clientWidth - b.w) / 2;
    state.panY = (box.clientHeight - b.h) / 2;
    return true;
  }
  function applyZoom() {
    const el = $('questionImg'),
      b = photoBox();
    if (b && state.duel) {
      // 같은 사진 두 장: 왼쪽 반, 오른쪽 반(확대·이동은 두 장이 똑같이)
      const x = Math.round(state.panX),
        y = Math.round(state.panY),
        dx = Math.round(halfWidth());
      el.style.backgroundSize = `${b.w}px ${b.h}px, ${b.w}px ${b.h}px`;
      el.style.backgroundPosition = `${x}px ${y}px, ${x + dx}px ${y}px`;
    } else if (b) {
      el.style.backgroundSize = `${b.w}px ${b.h}px`;
      el.style.backgroundPosition = `${Math.round(state.panX)}px ${Math.round(state.panY)}px`;
    } else {
      // 사진 크기를 아직 모르는 짧은 순간. 브라우저가 판에 맞춰 주는 값으로 버틴다.
      el.style.backgroundSize = state.zoom === 100 ? 'contain' : 'auto ' + state.zoom + '%';
      el.style.backgroundPosition = 'center center';
    }
    $('zoomLabel').textContent = state.zoom + '%';
  }
  // 확대는 기준점(손가락 가운데, 없으면 판 한가운데)을 붙잡고 한다.
  // 그래야 키우는 동안 보고 있던 곳이 화면 밖으로 달아나지 않는다.
  function setZoom(next, fx, fy) {
    const z = Math.max(ZOOM_MIN, Math.round(next));
    if (z === state.zoom) return;
    const before = photoBox();
    state.zoom = z;
    const after = photoBox();
    if (before && after && before.w > 0) {
      const box = $('boardWrap'),
        k = after.w / before.w;
      const cx = fx == null ? box.clientWidth / 2 : fx,
        cy = fy == null ? box.clientHeight / 2 : fy;
      state.panX = cx - (cx - state.panX) * k;
      state.panY = cy - (cy - state.panY) * k;
    }
    applyZoom();
  }
  function panBy(dx, dy) {
    state.panX += dx;
    state.panY += dy;
    applyZoom();
  }
  // 사진을 판에 맞춰 한가운데로 되돌린다
  function resetView() {
    state.zoom = 100;
    if (!centerPhoto()) {
      state.panX = 0;
      state.panY = 0;
    }
    applyZoom();
  }
  function renderAnswer() {
    $('answerDisplay').textContent = state.answer || '';
    document
      .querySelectorAll('.choice-btn')
      .forEach(
        (b) => (b.style.background = b.dataset.i == state.picked ? 'var(--color-accent)' : 'transparent'),
      );
    $('shortPanel').style.display = state.question && state.question.type === 'short' ? 'flex' : 'none';
    $('choicePanel').style.display = state.question && state.question.type === 'choice' ? 'grid' : 'none';
    $('panelMode').textContent = state.question && state.question.type === 'choice' ? '객관식' : '주관식';
  }
  function makeKeypad() {
    // 네 줄 네 칸. π는 원의 넓이 같은 답(25π)을 치려고 넣었다.
    const keys = ['7', '8', '9', '⌫', '4', '5', '6', 'C', '1', '2', '3', '/', '0', '.', '-', 'π'];
    const box = $('keypad');
    box.innerHTML = '';
    keys.forEach((k) => {
      const b = document.createElement('button');
      b.textContent = k;
      b.style.cssText =
        'border:2px solid var(--color-divider);background:transparent;padding:0;font-size:clamp(14px,2.2vh,19px);font-weight:700;cursor:pointer;min-height:0'; // click은 누른 곳과 뗀 곳이 같아야 발생한다. 전자칠판에서 손가락이 조금만
      // 미끄러져도 입력이 통째로 씹혔다. 계산기처럼 누르는 순간 들어가게 한다.
      b.onpointerdown = (e) => {
        e.preventDefault();
        flash(b);
        if (k === 'C') state.answer = '';
        else if (k === '⌫') state.answer = state.answer.slice(0, -1);
        else if (state.answer.length < 24) {
          beep(1200, 0.03);
          state.answer += k;
        }
        renderAnswer();
      };
      box.appendChild(b);
    });
  }
  // 눌린 표시를 잠깐 켠다. 시간으로 끄니까 손가락을 어디서 떼든 안 남는다.
  function flash(b) {
    b.classList.add('pressed');
    clearTimeout(b._f);
    b._f = setTimeout(() => b.classList.remove('pressed'), 130);
  }
  function makeChoices() {
    const box = $('choicePanel');
    box.innerHTML = '';
    (state.question?.choices || []).forEach((c, i) => {
      const b = document.createElement('button');
      b.className = 'choice-btn';
      b.dataset.i = i;
      b.textContent = MARK[i] || c;
      b.style.cssText =
        'border:2px solid var(--color-divider);background:transparent;padding:0;font-size:clamp(18px,3vh,28px);font-weight:700;cursor:pointer';
      b.onpointerdown = (e) => {
        e.preventDefault();
        flash(b);
        beep(1200, 0.03);
        state.picked = i;
        renderAnswer();
      };
      box.appendChild(b);
    });
  }
  // 주관식 답을 견준다. 글자가 달라도 같은 수면 맞다("0.4"="2/5"=".4", "3/4"="0.75", "08"="8").
  // 예전에는 글자 그대로만 견줘서, 맞게 푼 학생이 강당 앞에서 오답 판정을 받았다.
  function toNumber(v) {
    const t = String(v ?? '')
      .trim()
      .replace(/\s+/g, '');
    if (!t) return NaN;
    const m = t.match(/^(-?\d*\.?\d+)\/(-?\d*\.?\d+)$/);
    if (m) {
      const d = Number(m[2]);
      return d ? Number(m[1]) / d : NaN;
    }
    return /^-?\d*\.?\d+$/.test(t) ? Number(t) : NaN;
  }
  function sameAnswer(typed, correct) {
    const a = String(typed ?? '')
        .trim()
        .replace(/\s+/g, ''),
      b = String(correct ?? '')
        .trim()
        .replace(/\s+/g, '');
    if (a === b) return true;
    const x = toNumber(a),
      y = toNumber(b);
    return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(y));
  }
  // ---- 2인 대결 ----
  // 같은 문제를 두 사람이 판의 왼쪽 반·오른쪽 반에서 동시에 푼다. 사진도 한 장씩, 펜·지우개·
  // 되돌리기·답 입력도 쪽마다 따로라서 서로 기다리지 않는다. 먼저 맞힌 사람이 이긴다. 먼저 냈는데
  // 틀리면 그 사람은 탈락하고, 상대는 남은 시간 동안 계속 푼다(규칙표 그대로).
  const SIDE_NAME = { L: '왼쪽', R: '오른쪽' };
  const SIDES = ['L', 'R'];
  const duelSide = { L: null, R: null }; // 쪽마다 { tool, answer, picked, open }
  const sideOf = (x) => (x < $('canvas').getBoundingClientRect().width / 2 ? 'L' : 'R');

  // 쪽마다 아래 도구 줄과 답 패널을 만든다(한 번만)
  // 상대가 판에 손을 대고 쓰는 중이면 브라우저가 click을 만들지 않는다(손가락이 둘이라서).
  // 그래서 대결 버튼은 그 손가락의 pointerdown→pointerup으로 직접 누름을 판정한다.
  function onTap(el, fn) {
    let pid = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.button === 0) pid = e.pointerId;
    });
    el.addEventListener('pointercancel', (e) => {
      if (e.pointerId === pid) pid = null;
    });
    el.addEventListener('pointerup', (e) => {
      if (e.pointerId !== pid) return;
      pid = null;
      const b = el.getBoundingClientRect();
      if (e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom) fn();
    });
    // 키보드(Tab+Enter)로 누른 click만 받는다. 터치·마우스 click은 위에서 이미 처리했다.
    el.addEventListener('click', (e) => {
      if (e.detail === 0) fn();
    });
  }
  function buildDuelUi() {
    if ($('duelBarL')) return;
    const root = $('duelUi');
    const btnCss =
      'border:2px solid var(--color-text);background:var(--color-bg);color:var(--color-text);padding:12px 14px;font-size:15px;font-weight:700;cursor:pointer';
    SIDES.forEach((side) => {
      const left = side === 'L';
      const bar = document.createElement('div');
      bar.id = 'duelBar' + side;
      bar.style.cssText = `position:absolute;${left ? 'left' : 'right'}:16px;bottom:16px;z-index:10;display:none;gap:6px;align-items:stretch`;
      bar.innerHTML = `<button data-act="pen" style="${btnCss}">펜</button><button data-act="eraser" style="${btnCss}">지우개</button><button data-act="undo" style="${btnCss}">되돌리기</button><button data-act="done" style="${btnCss};background:var(--color-accent);color:#fff">${SIDE_NAME[side]} 완료 ${left ? 'Q' : 'A'}</button>`;
      onTap(bar.querySelector('[data-act=pen]'), () => setDuelTool(side, 'pen'));
      onTap(bar.querySelector('[data-act=eraser]'), () => setDuelTool(side, 'eraser'));
      onTap(bar.querySelector('[data-act=undo]'), () => duelUndo(side));
      onTap(bar.querySelector('[data-act=done]'), () => toggleDuelPanel(side, true));
      root.appendChild(bar);

      const panel = document.createElement('div');
      panel.id = 'duelPanel' + side;
      // 반쪽의 아래 절반에 붙인다. 문제 사진은 위쪽에 있어서 패널을 열어도 문제가 보인다.
      panel.style.cssText = `position:absolute;${left ? 'left:0;border-right' : 'right:0;border-left'}:2px solid var(--color-text);border-top:2px solid var(--color-text);bottom:0;height:min(48%,560px);width:min(400px,calc(50% - 12px));background:var(--color-bg);display:none;flex-direction:column;z-index:20`;
      panel.innerHTML = `<div style="display:flex;align-items:center;border-bottom:2px solid var(--color-divider)"><div class="dp-mode" style="flex:1;padding:8px 12px;font-size:13px;font-weight:700"></div><button class="dp-close" style="border:0;border-left:2px solid var(--color-divider);background:transparent;padding:8px 14px;font-size:13px;cursor:pointer">닫기</button></div>
        <div class="dp-display" style="margin:8px 10px;border:2px solid var(--color-text);height:clamp(40px,6vh,60px);line-height:1;display:flex;align-items:center;justify-content:flex-end;padding:0 12px;font-family:var(--font-heading);font-size:clamp(22px,4vh,34px);font-weight:800;overflow:hidden;white-space:nowrap"></div>
        <div class="dp-keys" style="flex:1 1 0;min-height:0;margin:0 10px;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));grid-auto-rows:minmax(0,1fr);gap:6px"></div>
        <div class="dp-choices" style="flex:1 1 0;min-height:0;margin:0 10px;display:none;grid-template-columns:repeat(5,minmax(0,1fr));grid-auto-rows:minmax(0,1fr);gap:8px"></div>
        <div style="padding:8px 10px 10px"><button class="dp-submit" style="width:100%;border:2px solid var(--color-text);background:var(--color-accent);color:#fff;padding:12px;font-size:16px;font-weight:700;cursor:pointer">제출</button></div>`;
      const keys = ['7', '8', '9', '⌫', '4', '5', '6', 'C', '1', '2', '3', '/', '0', '.', '-', 'π'];
      keys.forEach((k) => {
        const b = document.createElement('button');
        b.textContent = k;
        b.style.cssText = 'border:2px solid var(--color-divider);background:transparent;padding:0;font-size:clamp(14px,2.2vh,19px);font-weight:700;cursor:pointer;min-height:0';
        b.onpointerdown = (e) => {
          e.preventDefault();
          flash(b);
          duelKey(side, k);
        };
        panel.querySelector('.dp-keys').appendChild(b);
      });
      MARK.forEach((m, i) => {
        const b = document.createElement('button');
        b.className = 'dp-choice';
        b.textContent = m;
        b.style.cssText = 'border:2px solid var(--color-divider);background:transparent;padding:0;font-size:clamp(18px,3vh,28px);font-weight:700;cursor:pointer';
        b.onpointerdown = (e) => {
          e.preventDefault();
          duelSide[side].picked = i;
          renderDuelPanel(side);
        };
        panel.querySelector('.dp-choices').appendChild(b);
      });
      onTap(panel.querySelector('.dp-submit'), () => duelSubmit(side));
      onTap(panel.querySelector('.dp-close'), () => toggleDuelPanel(side, false));
      root.appendChild(panel);
    });
  }
  function duelKey(side, k) {
    const d = duelSide[side];
    if (k === 'C') d.answer = '';
    else if (k === '⌫') d.answer = d.answer.slice(0, -1);
    else if (d.answer.length < 24) {
      beep(1200, 0.03);
      d.answer += k;
    }
    renderDuelPanel(side);
  }
  function renderDuelPanel(side) {
    const d = duelSide[side],
      panel = $('duelPanel' + side);
    const choice = state.question && state.question.type === 'choice';
    panel.style.display = d.open ? 'flex' : 'none';
    panel.querySelector('.dp-mode').textContent = `${SIDE_NAME[side]} · ${choice ? '객관식' : '주관식'}`;
    panel.querySelector('.dp-display').textContent = choice ? (d.picked != null ? MARK[d.picked] : '') : d.answer;
    panel.querySelector('.dp-keys').style.display = choice ? 'none' : 'grid';
    panel.querySelector('.dp-choices').style.display = choice ? 'grid' : 'none';
    panel.querySelectorAll('.dp-choice').forEach((b, i) => (b.style.background = i === d.picked ? 'var(--color-accent)' : 'transparent'));
  }
  function setDuelTool(side, tool) {
    duelSide[side].tool = tool;
    renderDuelBars();
  }
  function renderDuelBars() {
    SIDES.forEach((side) => {
      const bar = $('duelBar' + side);
      if (!bar) return;
      const d = duelSide[side];
      const show = state.duel && on('solve') && d && !state.out[side] && !d.open;
      bar.style.display = show ? 'flex' : 'none';
      if (!d) return;
      ['pen', 'eraser'].forEach((t) => {
        const b = bar.querySelector(`[data-act=${t}]`);
        b.style.background = d.tool === t ? 'var(--color-text)' : 'var(--color-bg)';
        b.style.color = d.tool === t ? 'var(--color-bg)' : 'var(--color-text)';
      });
    });
  }
  function toggleDuelPanel(side, open) {
    if (state.out[side]) return;
    const d = duelSide[side];
    d.open = open;
    if (open) {
      d.answer = '';
      d.picked = null;
      state.side = side; // 키보드로 치는 쪽
    }
    renderDuelPanel(side);
    renderDuelBars();
  }
  function closeDuelPanels() {
    SIDES.forEach((side) => {
      if (duelSide[side]) duelSide[side].open = false;
      if ($('duelPanel' + side)) renderDuelPanel(side);
    });
    renderDuelBars();
  }
  // 대결 판을 새로 연다(풀이 화면에 들어올 때마다)
  function resetDuel() {
    buildDuelUi();
    duelPtrs.clear(); // 지난 판이 끝날 때 떼지 않은 손·펜이 남아 새 판 터치를 막지 않게
    SIDES.forEach((side) => (duelSide[side] = { tool: 'pen', answer: '', picked: null, open: false }));
    $('duelDivider').style.display = state.duel ? 'block' : 'none';
    closeDuelPanels();
  }
  // 한 쪽이 답을 냈다
  function duelSubmit(side) {
    const q = state.question,
      d = duelSide[side];
    if (!q || state.out[side] || state.correct != null) return;
    const empty = q.type === 'choice' ? d.picked == null : !d.answer.trim();
    if (empty) return beep(220, 0.08, 'sawtooth');
    const label = q.type === 'choice' ? MARK[d.picked] : d.answer.trim();
    state.duelAnswers[side] = label;
    const ok = q.type === 'choice' ? d.picked === q.correctIndex : sameAnswer(d.answer, q.answer);
    if (ok) {
      state.winner = side;
      return runGrading(true, false, `${SIDE_NAME[side]} ${label}`);
    }
    state.out[side] = true;
    d.open = false;
    renderDuelPanel(side);
    const other = side === 'L' ? 'R' : 'L';
    if (state.out[other]) return runGrading(false, false, `${SIDE_NAME[side]} ${label}`); // 둘 다 틀렸다
    // 한 명만 틀렸다: 그 사람은 탈락, 상대는 계속
    melody([233, 175], 220, 'sawtooth');
    const banner = $('duelBanner');
    banner.textContent = `${SIDE_NAME[side]} 오답 — 탈락 · ${SIDE_NAME[other]}은 계속 풀어요`;
    banner.style.display = 'block';
    clearTimeout(state.bannerTimer);
    state.bannerTimer = setTimeout(() => (banner.style.display = 'none'), 4000);
    renderDuelBars();
  }

  // 대결 필기: 손가락·펜마다 따로 획을 긋는다(두 사람이 동시에 써도 된다). 두 손가락 확대는 끈다.
  // 손바닥 걸러내기는 쪽마다: 그쪽에 펜이 닿아 있거나 방금 뗐으면 그쪽 손가락 터치만 무시한다.
  const duelPtrs = new Map(); // pointerId → { side, tool, sid, last, erased, pen }
  const lastPenSide = { L: 0, R: 0 };
  function duelDown(e) {
    const p = pos(e),
      side = sideOf(p.x),
      d = duelSide[side];
    if (!d) return;
    const isPen = e.pointerType === 'pen';
    const penOnSide = [...duelPtrs.values()].some((r) => r.pen && r.side === side);
    if (e.pointerType === 'touch' && (penOnSide || Date.now() - lastPenSide[side] < PALM_MS)) return;
    if (isPen) {
      lastPenSide[side] = Date.now();
      // 그쪽에서 손바닥이 먼저 그은 것은 지운다
      for (const [id, r] of duelPtrs) {
        if (r.side === side && !r.pen) {
          if (r.tool === 'pen') state.strokes = state.strokes.filter((s) => s.sid !== r.sid);
          duelPtrs.delete(id);
          drawAll();
        }
      }
    }
    $('canvas').setPointerCapture(e.pointerId);
    const rec = { side, tool: d.tool, sid: ++strokeSeq, last: p, erased: [], pen: isPen };
    duelPtrs.set(e.pointerId, rec);
    state.redo = [];
    if (rec.tool === 'eraser') duelEraseAt(rec, p);
    else beep(1200, 0.03);
  }
  function duelMove(e) {
    const rec = duelPtrs.get(e.pointerId);
    if (!rec) return;
    if (rec.pen) lastPenSide[rec.side] = Date.now();
    const r = $('canvas').getBoundingClientRect();
    if (!r.width || !r.height) return;
    const samples = (e.getCoalescedEvents && e.getCoalescedEvents()) || [];
    for (const ev of samples.length ? samples : [e]) {
      const p = pos(ev);
      if (rec.tool === 'eraser') {
        duelEraseAt(rec, p);
        rec.last = p;
        continue;
      }
      if (Math.hypot(p.x - rec.last.x, p.y - rec.last.y) < 0.8) continue;
      state.strokes.push({
        sid: rec.sid,
        side: rec.side,
        x1: rec.last.x / r.width,
        y1: rec.last.y / r.height,
        x2: p.x / r.width,
        y2: p.y / r.height,
        w: penWidth(ev),
        c: '#201e1d',
      });
      rec.last = p;
      duelDrawTail(rec.sid);
    }
  }
  function duelUp(e) {
    const rec = duelPtrs.get(e.pointerId);
    if (!rec) return;
    duelPtrs.delete(e.pointerId);
    if (rec.pen) lastPenSide[rec.side] = Date.now();
    if (rec.tool === 'pen' && state.strokes.some((s) => s.sid === rec.sid)) state.acts.push({ t: 'd', sid: rec.sid, side: rec.side });
    if (rec.tool === 'eraser' && rec.erased.length) state.acts.push({ t: 'e', segs: rec.erased, side: rec.side });
    // 두 사람이 동시에 쓰면 조각이 섞여 쌓인다. 획끼리 다시 모아 곡선을 이어 그린다.
    byStroke(state.strokes);
    drawAll();
  }
  // 그쪽 사람이 쓴 획만 지운다(상대 풀이는 건드리지 않는다)
  function duelEraseAt(rec, p) {
    const r = $('canvas').getBoundingClientRect();
    const hit = new Set();
    state.strokes.forEach((s) => {
      if (s.side !== rec.side || hit.has(s.sid)) return;
      if (segDist(p.x, p.y, s.x1 * r.width, s.y1 * r.height, s.x2 * r.width, s.y2 * r.height) <= ERASER_R + s.w / 2)
        hit.add(s.sid);
    });
    if (!hit.size) return;
    rec.erased = rec.erased.concat(state.strokes.filter((s) => hit.has(s.sid)));
    state.strokes = state.strokes.filter((s) => !hit.has(s.sid));
    drawAll();
  }
  // 그 획의 마지막 두 조각만 덧그린다(다른 사람 조각이 사이에 끼어 있어도)
  function duelDrawTail(sid) {
    const list = state.strokes;
    let i = list.length - 1;
    while (i >= 0 && list[i].sid !== sid) i -= 1;
    if (i < 0) return;
    let j = i - 1;
    while (j >= 0 && list[j].sid !== sid) j -= 1;
    const segs = j >= 0 ? [list[j], list[i]] : [list[i]];
    const { ctx, w, h } = strokeCtx();
    drawPiece(ctx, w, h, segs, segs.length - 1, false);
  }
  // 그쪽 사람의 마지막 한 걸음만 되돌린다
  function duelUndo(side) {
    for (let k = state.acts.length - 1; k >= 0; k -= 1) {
      const a = state.acts[k];
      if (a.side !== side) continue;
      state.acts.splice(k, 1);
      if (a.t === 'd') state.strokes = state.strokes.filter((s) => s.sid !== a.sid);
      else state.strokes = byStroke(state.strokes.concat(a.segs));
      drawAll();
      return;
    }
  }

  // 객관식 번호는 문제지에 찍힌 모양(①~⑤)으로 보여준다
  const MARK = ['①', '②', '③', '④', '⑤'];
  const typedLabel = () => state.answer || (state.picked != null ? MARK[state.picked] : '—');
  function submit(timeout = false) {
    if (state.duel && !timeout) return; // 대결은 쪽마다 duelSubmit으로 낸다
    // 아무것도 안 넣고 제출을 누르면(손이 스쳤거나 Enter를 먼저 눌렀거나) 오답으로 처리돼
    // 그 학생 기회가 날아갔다. 시간이 다 된 경우가 아니면 빈 답은 받지 않는다.
    if (
      !timeout &&
      state.question &&
      (state.question.type === 'choice' ? state.picked == null : !state.answer.trim())
    ) {
      beep(220, 0.08, 'sawtooth');
      return;
    }
    state.answer = state.answer.trim();
    const q = state.question;
    const ok =
      !timeout &&
      (q.type === 'choice' ? state.picked === q.correctIndex : sameAnswer(state.answer, q.answer));
    runGrading(ok, timeout, typedLabel());
  }
  // 채점 화면(막대가 차오르고 결과로). 혼자 도전과 2인 대결이 같이 쓴다.
  function runGrading(ok, timeout, label) {
    clearInterval(state.timer);
    state.timedOut = timeout;
    state.correct = ok;
    const q = state.question;
    if (state.duel) closeDuelPanels();
    $('gradingMode').textContent = q.type === 'choice' ? '객관식' : '주관식';
    $('gradingAnswer').textContent = label;
    $('gradingElapsed').textContent = fmt(state.elapsed);
    $('gradeBar').style.width = '0%';
    $('gradeStep').textContent = '답안 확인';
    show('grading');
    let p = 0;
    clearInterval(state.gradeTimer);
    state.gradeTimer = setInterval(() => {
      p += 20;
      $('gradeBar').style.width = p + '%';
      $('gradeStep').textContent = p < 60 ? '계산 중' : p < 100 ? '판정 중' : '완료';
      if (p >= 100) {
        clearInterval(state.gradeTimer);
        if (!ok && !timeout) melody([233, 175], 220, 'sawtooth');
        showResult(ok, timeout);
      }
    }, 120);
  }
  // 오답이면 정답을 가린다. 같은 문제를 다음 사람이 푸는데 여기서 답을 띄우면
  // 강당에 앉은 학생들이 그대로 베껴 쓴다. 맞혔거나 시간이 다 됐을 때만 공개한다.
  function showResult(ok, timeout) {
    const q = state.question;
    const gaveUp = Boolean(state.gaveUp);
    // 끝나는 건 맞혔거나 진행자가 정답을 공개했을 때뿐이다. 그 문제는 소진된다.
    // 틀렸거나 시간이 다 됐으면 정답을 가리고 소진하지 않는다. 그 문제는 난이도 맨 뒤로 간다(pool).
    // 예전에는 시간 종료에도 정답을 공개하고 소진시켰다.
    // (끝났는지는 결과가 나오는 순간 정한다. '다음' 버튼에서 하면 Esc로 나가거나 두 번
    // 눌렸을 때 어긋났다.)
    const done = ok || gaveUp;
    if (done) {
      finishProblem(q);
    } else if (state.next && state.next.id === q.id) state.nextTried = q.id;
    show('result');
    $('resultTyped').textContent = state.duel
      ? `왼쪽 ${state.duelAnswers.L || '—'} · 오른쪽 ${state.duelAnswers.R || '—'}`
      : typedLabel();
    $('resultCorrect').textContent = done ? (q.type === 'choice' ? MARK[q.correctIndex] : q.answer) : '—';
    $('resultElapsed').textContent = fmt(state.elapsed);
    setUrgent(false);
    $('verdict').textContent = gaveUp
      ? '정답 공개'
      : ok
        ? state.duel
          ? `${SIDE_NAME[state.winner]} 승리`
          : '정답'
        : timeout
          ? '시간 종료'
          : state.duel
            ? '둘 다 오답'
            : '오답';
    // 정답을 공개할 때는 출제자·해설도 같이 보여준다(가릴 때는 정답과 함께 가린다)
    $('resultCredit').textContent = done ? q.description || '' : '';
    $('verdict').style.background = ok ? 'var(--color-accent)' : 'var(--color-text)';
    // 상품(규칙표): 승리·혼자 도전 성공 → 난이도별 상품, 패배·시간 초과 → 참가상,
    // 둘 다 시간 안에 못 풀면 두 사람 모두 참가상
    const other = state.winner === 'L' ? 'R' : 'L';
    $('prizeLabel').textContent = ok ? '상품 지급' : gaveUp ? '정답 공개' : '참가상';
    $('prizeNote').textContent = ok
      ? state.duel
        ? `${SIDE_NAME[state.winner]} 난이도별 상품 · ${SIDE_NAME[other]} 참가상`
        : '정답 — 난이도별 상품을 받아가세요'
      : gaveUp
        ? '정답을 확인하세요 — 다음 문제로 갑니다'
        : state.duel
          ? `${timeout ? '시간 종료' : '둘 다 오답'} — 두 사람 모두 참가상. 정답은 가려 둡니다`
          : `${timeout ? '시간 종료' : '오답'} — 참가상. 정답은 가려 둡니다`;
    // 틀렸거나 시간이 다 됐으면 '처음으로'만 남긴다(다음 판으로 떠밀지 않는다). 미리보기는 바로 다시 볼 수 있게 둔다.
    const canNext = done || state.preview;
    $('nextBtn').textContent = (done ? '다음 문제' : '다시 보기') + ' Enter';
    $('nextBtn').style.display = canNext ? '' : 'none';
    $('idleBtn').textContent = canNext ? '처음으로 Esc' : '처음으로 Enter';
    $('idleBtn').style.background = canNext ? 'transparent' : 'var(--color-accent)';
    $('idleBtn').style.borderColor = canNext ? 'var(--color-divider)' : 'var(--color-text)';
    $('idleBtn').style.color = canNext ? '' : '#fff';
    if (ok) celebrate();
  }
  // 정답 연출: 평면 색종이가 1.8초 쏟아지고 팡파레가 울린다. 시안대로 둥근 것도 그림자도 없다.
  function celebrate() {
    melody([523, 659, 784, 1046], 110, 'triangle');
    const c = $('fx'),
      ctx = c.getContext('2d');
    const W = (c.width = innerWidth),
      H = (c.height = innerHeight);
    const colors = ['#ec3013', '#201e1d', '#1f4fd1', '#f3f2f2'];
    const bits = Array.from({ length: 140 }, () => ({
      x: Math.random() * W,
      y: -Math.random() * H * 0.5,
      s: 8 + Math.random() * 14,
      vy: 4 + Math.random() * 7,
      vx: -2 + Math.random() * 4,
      c: colors[Math.floor(Math.random() * colors.length)],
    }));
    const t0 = performance.now();
    cancelAnimationFrame(state.fxFrame);
    const frame = (t) => {
      ctx.clearRect(0, 0, W, H);
      if (t - t0 > 1800 || !on('result')) return;
      bits.forEach((b) => {
        b.x += b.vx;
        b.y += b.vy;
        ctx.fillStyle = b.c;
        ctx.fillRect(b.x, b.y, b.s, b.s * 0.6);
      });
      state.fxFrame = requestAnimationFrame(frame);
    };
    state.fxFrame = requestAnimationFrame(frame);
  }
  // 다음 사람은 난이도 고르는 화면부터 다시 시작한다.
  // 바로 풀이로 들어가면 학생이 앞으로 나오는 동안 타이머가 이미 돌아간다.
  async function next() {
    // 미리보기 탭에서는 같은 문제를 처음부터 다시 띄운다
    if (state.preview) return showSolve();
    state.answer = '';
    state.picked = null;
    state.correct = null;
    state.timedOut = false;
    state.elapsed = 0;
    await beginRound();
  }
  // 판 시작: 목록을 새로 받고(관리 화면에서 방금 예약한 문제도 반영), 예약된 '다음 문제'가
  // 있으면 난이도 고르기 없이 그 문제로 바로 간다.
  async function beginRound() {
    if (state.loading) return;
    state.loading = true;
    try {
      await loadProblems();
    } finally {
      state.loading = false;
    }
    if (reserved()) {
      state.question = state.next;
      state.level = state.next.difficulty;
      beep(880, 0.06);
      showConfirm();
      return;
    }
    renderLevels();
    show('difficulty');
  }
  // 카운트다운·채점 막대 타이머도 같이 멈춘다. 안 그러면 Esc로 대기 화면에 나와도
  // 몇 초 뒤 풀이/결과 화면이 저절로 다시 튀어나왔다.
  function toIdle() {
    setUrgent(false);
    clearInterval(state.timer);
    clearInterval(state.cd);
    clearInterval(state.gradeTimer);
    show('idle');
    renderStatus();
  }
  function initCanvas() {
    const c = $('canvas'),
      w = $('boardWrap');
    const rect = w.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = devicePixelRatio || 1;
    c.width = rect.width * dpr;
    c.height = rect.height * dpr;
    c.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
    drawAll();
  }
  // 지금 펜인지 지우개인지 버튼에 표시한다. 예전에는 눌러도 생김새가 그대로여서
  // 지우개를 쥔 줄 모르고 계속 그었다.
  const TOOL_ON =
    'border:2px solid var(--color-text);background:var(--color-text);color:var(--color-bg);padding:6px 10px;font-size:12px;cursor:pointer';
  const TOOL_OFF =
    'border:2px solid var(--color-divider);background:transparent;padding:6px 10px;font-size:12px;cursor:pointer';
  function setTool(t) {
    state.tool = t;
    state.pen = t === 'pen';
    $('penBtn').style.cssText = t === 'pen' ? TOOL_ON : TOOL_OFF;
    $('eraserBtn').style.cssText = t === 'eraser' ? TOOL_ON : TOOL_OFF;
    $('moveBtn').style.cssText = t === 'move' ? TOOL_ON : TOOL_OFF;
    $('canvas').style.cursor = t === 'move' ? 'grab' : 'crosshair';
    renderColors();
  }
  // 펜 색. 검정으로 풀고, 빨강·파랑으로 표시한다(강당 뒤에서도 구분되는 세 가지만).
  const PEN_COLORS = [
    { key: 'black', color: '#201e1d', label: '검정' },
    { key: 'red', color: '#ec3013', label: '빨강' },
    { key: 'blue', color: '#1f4fd1', label: '파랑' },
  ];
  function renderColors() {
    document.querySelectorAll('.pen-color').forEach((b) => {
      const on = state.tool === 'pen' && b.dataset.color === state.color;
      b.style.outline = on ? '3px solid var(--color-text)' : 'none';
      b.style.outlineOffset = on ? '2px' : '0';
    });
  }
  function setColor(color) {
    state.color = color;
    setTool('pen');
  }
  function pos(e) {
    const r = $('canvas').getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  let drawing = false,
    moving = false,
    last = null;
  // 손가락 하나면 펜/지우개, 둘 이상이면 문제 확대/축소(벌렸다 오므렸다).
  const pts = new Map();
  let pinch = null,
    strokeSeq = 0,
    erasing = false,
    erased = [];
  const gap = () => {
    const [a, b] = [...pts.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  // 두 손가락 가운데(판 기준 좌표). 확대의 기준점이자 이동량의 잣대다.
  const mid = () => {
    const [a, b] = [...pts.values()];
    const r = $('canvas').getBoundingClientRect();
    return { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
  };

  // 지우개는 획 단위다. 스친 획을 통째로 지운다.
  // 픽셀을 파내던 예전 방식은 획을 반 토막 내고 지운 자리가 얼룩처럼 남았다.
  // 크기는 고정이다. 펜 굵기 슬라이더는 펜에만 쓴다(지우다가 펜이 굵어지지 않는다).
  const ERASER_R = 18;
  const segDist = (px, py, x1, y1, x2, y2) => {
    const dx = x2 - x1,
      dy = y2 - y1,
      L = dx * dx + dy * dy;
    let t = L ? ((px - x1) * dx + (py - y1) * dy) / L : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  };
  // 조각 순서는 안정 정렬이 지켜 준다(같은 획 안에서는 밀리지 않는다)
  const byStroke = (list) => list.sort((a, b) => a.sid - b.sid);
  function eraseAt(p) {
    const r = $('canvas').getBoundingClientRect();
    if (!r.width || !r.height) return;
    const hit = new Set();
    state.strokes.forEach((s) => {
      if (hit.has(s.sid)) return;
      if (
        segDist(p.x, p.y, s.x1 * r.width, s.y1 * r.height, s.x2 * r.width, s.y2 * r.height) <=
        ERASER_R + s.w / 2
      )
        hit.add(s.sid);
    });
    if (!hit.size) return;
    erased = erased.concat(state.strokes.filter((s) => hit.has(s.sid)));
    state.strokes = state.strokes.filter((s) => !hit.has(s.sid));
    drawAll();
  }

  // 손바닥 걸러내기. 전자칠판에 펜으로 쓰면 손바닥이 같이 닿는데, 예전에는 그게
  // "두 번째 손가락"으로 잡혀서 쓰던 획이 지워지고 사진이 확대됐다.
  // 펜이 닿아 있거나 방금 뗐으면 손가락 터치는 통째로 무시한다.
  const PALM_MS = 800;
  let lastPen = 0;
  const penDown = () => [...pts.values()].some((p) => p.pen);
  const ignoreTouch = (e) => e.pointerType === 'touch' && (penDown() || Date.now() - lastPen < PALM_MS);
  const duelDrawing = () => state.duel && on('solve');
  $('canvas').addEventListener('pointerdown', (e) => {
    if (duelDrawing()) return duelDown(e);
    if (ignoreTouch(e)) return;
    if (e.pointerType === 'pen') {
      lastPen = Date.now();
      // 손바닥이 펜보다 먼저 닿았으면 그 손바닥이 그은 것을 지우고 펜으로 시작한다
      if (pts.size) {
        if (drawing) state.strokes = state.strokes.filter((s) => s.sid !== strokeSeq);
        if (erasing && erased.length) state.strokes = byStroke(state.strokes.concat(erased));
        pts.clear();
        pinch = null;
        drawing = false;
        erasing = false;
        moving = false;
        erased = [];
        drawAll();
      }
    }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY, pen: e.pointerType === 'pen' });
    $('canvas').setPointerCapture(e.pointerId);
    if (pts.size === 1) {
      last = pos(e);
      // 이동은 사진만 옮긴다. 필기는 판에 그대로 있는다.
      if (state.tool === 'move') {
        moving = true;
        $('canvas').style.cursor = 'grabbing';
        return;
      }
      beep(1200, 0.03);
      state.redo = [];
      // 획 하나는 선 조각 수십 개로 쌓인다. 되돌리기가 획 단위로 돌도록 번호를 매긴다.
      if (state.tool === 'pen') {
        drawing = true;
        strokeSeq++;
      } else {
        erasing = true;
        erased = [];
        eraseAt(last);
      }
    } else if (pts.size === 2) {
      // 두 번째 손가락이 닿으면 확대다. 첫 손가락이 그은 것도, 지운 것도 되돌린다.
      if (drawing) state.strokes = state.strokes.filter((s) => s.sid !== strokeSeq);
      if (erasing && erased.length) {
        state.strokes = byStroke(state.strokes.concat(erased));
        erased = [];
      }
      drawing = false;
      erasing = false;
      moving = false;
      last = null;
      drawAll();
      pinch = { gap: gap(), zoom: state.zoom, mid: mid(), panX: state.panX, panY: state.panY };
    }
  });
  $('canvas').addEventListener('pointermove', (e) => {
    if (duelDrawing()) return duelMove(e);
    // 걸러낸 손바닥이 움직여도 펜 획에 끼어들면 안 된다
    if (!pts.has(e.pointerId)) return;
    if (e.pointerType === 'pen') lastPen = Date.now();
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY, pen: e.pointerType === 'pen' });
    if (pinch && pts.size >= 2) {
      // 벌린 만큼 키우고, 두 손가락 가운데가 움직인 만큼 사진도 따라 옮긴다.
      // 손가락 사이에 잡힌 지점이 계속 손가락 사이에 남는다.
      if (pinch.gap > 0) {
        const z = Math.max(ZOOM_MIN, Math.round((pinch.zoom * gap()) / pinch.gap)),
          m = mid(),
          k = z / pinch.zoom;
        state.zoom = z;
        state.panX = m.x - (pinch.mid.x - pinch.panX) * k;
        state.panY = m.y - (pinch.mid.y - pinch.panY) * k;
        applyZoom();
      }
      return;
    }
    if (moving) {
      const p = pos(e);
      panBy(p.x - last.x, p.y - last.y);
      last = p;
      return;
    }
    if (erasing) {
      const p = pos(e);
      eraseAt(p);
      last = p;
      return;
    }
    if (!drawing) return;
    const r = $('canvas').getBoundingClientRect();
    if (!r.width || !r.height) return;
    // 펜이 빠르게 움직이면 브라우저가 한 프레임에 여러 점을 묶어서 준다. 다 받아야
    // 곡선이 각지지 않는다.
    const samples = (e.getCoalescedEvents && e.getCoalescedEvents()) || [];
    for (const ev of samples.length ? samples : [e]) {
      const p = pos(ev);
      if (Math.hypot(p.x - last.x, p.y - last.y) < 0.8) continue; // 제자리 떨림은 버린다
      state.strokes.push({
        sid: strokeSeq,
        x1: last.x / r.width,
        y1: last.y / r.height,
        x2: p.x / r.width,
        y2: p.y / r.height,
        w: penWidth(ev),
        c: state.color,
      });
      last = p;
      drawTail(strokeSeq);
    }
  });
  // 펜은 누르는 힘에 따라 굵기가 조금 바뀐다(0.6배~1.4배). 손가락·마우스는 그대로.
  function penWidth(e) {
    if (e.pointerType !== 'pen' || !(e.pressure > 0)) return state.width;
    return Math.max(1, state.width * (0.6 + 0.8 * Math.min(1, e.pressure)));
  }
  ['pointerup', 'pointercancel'].forEach((ev) =>
    $('canvas').addEventListener(ev, (e) => {
      if (duelPtrs.has(e.pointerId)) return duelUp(e);
      // 걸러낸 손바닥을 뗄 때 쓰던 펜 획이 끊기면 안 된다
      if (!pts.has(e.pointerId)) return;
      if (e.pointerType === 'pen') lastPen = Date.now();
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = null;
      // 한 번에 그은 획, 한 번에 문질러 지운 획들을 각각 한 걸음으로 기록한다.
      if (drawing && state.strokes.some((s) => s.sid === strokeSeq)) {
        state.acts.push({ t: 'd', sid: strokeSeq });
        drawAll(); // 곡선의 마지막 반 토막까지 그린다
      }
      if (erasing && erased.length) state.acts.push({ t: 'e', segs: erased });
      erased = [];
      // 확대하다 손가락 하나를 떼도 남은 손가락으로 갑자기 선이 그어지면 안 된다
      drawing = false;
      erasing = false;
      moving = false;
      last = null;
      if (state.tool === 'move') $('canvas').style.cursor = 'grab';
    }),
  );
  // 획은 판 대비 비율로 들고 있다. 판이 커지거나 작아져도 사진 위 같은 자리에 남는다.
  //
  // 선 조각을 그대로 이으면 빠르게 쓴 글씨가 각지게 꺾인다. 조각과 조각의 가운데점을
  // 잇는 곡선으로 그린다(꺾이는 점이 곡선의 조절점이 된다). 끝 반 토막은 직선으로 닫는다.
  function strokeCtx() {
    const c = $('canvas'),
      ctx = c.getContext('2d'),
      r = c.getBoundingClientRect();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    return { ctx, w: r.width, h: r.height };
  }
  // 한 획의 i번째 조각이 맡는 곡선 한 토막: 앞 조각 가운데 → (조각 시작점) → 이 조각 가운데
  function drawPiece(ctx, W, H, segs, i, tail) {
    const s = segs[i],
      prev = segs[i - 1];
    const x1 = s.x1 * W,
      y1 = s.y1 * H,
      x2 = s.x2 * W,
      y2 = s.y2 * H;
    const fromX = prev ? (prev.x1 * W + x1) / 2 : x1,
      fromY = prev ? (prev.y1 * H + y1) / 2 : y1;
    const midX = (x1 + x2) / 2,
      midY = (y1 + y2) / 2;
    ctx.strokeStyle = s.c || '#201e1d';
    ctx.lineWidth = s.w;
    ctx.beginPath();
    ctx.moveTo(fromX, fromY);
    ctx.quadraticCurveTo(x1, y1, midX, midY);
    if (tail) ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  function drawAll() {
    const { ctx, w, h } = strokeCtx();
    ctx.clearRect(0, 0, w, h);
    // 조각은 획 번호 순으로 붙어 있다(byStroke가 지킨다). 획마다 끊어서 그린다.
    let start = 0;
    const list = state.strokes;
    for (let i = 1; i <= list.length; i += 1) {
      if (i === list.length || list[i].sid !== list[start].sid) {
        const segs = list.slice(start, i);
        for (let j = 0; j < segs.length; j += 1) drawPiece(ctx, w, h, segs, j, j === segs.length - 1);
        start = i;
      }
    }
  }
  // 쓰는 동안에는 방금 생긴 토막만 덧그린다. 예전에는 점 하나 들어올 때마다 판 전체를
  // 다시 그려서, 풀이가 길어질수록 전자칠판에서 펜이 눈에 띄게 따라오지 못했다.
  function drawTail(sid) {
    const list = state.strokes;
    let i = list.length - 1;
    if (i < 0 || list[i].sid !== sid) return;
    let first = i;
    while (first > 0 && list[first - 1].sid === sid && i - first < 1) first -= 1;
    const { ctx, w, h } = strokeCtx();
    drawPiece(ctx, w, h, list.slice(first, i + 1), i - first, false);
  }
  $('penBtn').onclick = () => setTool('pen');
  $('eraserBtn').onclick = () => setTool('eraser');
  $('moveBtn').onclick = () => setTool('move');
  document.querySelectorAll('.pen-color').forEach((b) => (b.onclick = () => setColor(b.dataset.color)));
  $('widthInput').oninput = (e) => {
    state.width = +e.target.value;
    $('widthLabel').textContent = '펜 ' + state.width + 'px';
  };
  // 되돌리기는 걸음 단위다: 그은 획 하나, 또는 한 번에 문질러 지운 획들.
  $('undoBtn').onclick = () => {
    const a = state.acts.pop();
    if (!a) return;
    if (a.t === 'd') {
      const segs = state.strokes.filter((s) => s.sid === a.sid);
      state.strokes = state.strokes.filter((s) => s.sid !== a.sid);
      state.redo.push({ t: 'd', sid: a.sid, segs });
    } else {
      state.strokes = byStroke(state.strokes.concat(a.segs));
      state.redo.push(a);
    }
    drawAll();
  };
  $('redoBtn').onclick = () => {
    const a = state.redo.pop();
    if (!a) return;
    if (a.t === 'd') {
      state.strokes = byStroke(state.strokes.concat(a.segs));
      state.acts.push({ t: 'd', sid: a.sid });
    } else {
      const ids = new Set(a.segs.map((s) => s.sid));
      state.strokes = state.strokes.filter((s) => !ids.has(s.sid));
      state.acts.push(a);
    }
    drawAll();
  };
  // 전체 지우기도 되돌릴 수 있다. 예전에는 기록까지 통째로 버려서, 'C'를 잘못 누르거나
  // 버튼이 스치면 학생이 쓴 풀이가 영영 사라졌다. 한 번에 문질러 지운 것과 똑같이 기록한다.
  $('clearBtn').onclick = () => {
    if (!state.strokes.length) return;
    state.acts.push({ t: 'e', segs: state.strokes });
    state.strokes = [];
    state.redo = [];
    drawAll();
  };
  $('zoomIn').onclick = () => zoomBy(1.15);
  $('zoomOut').onclick = () => zoomBy(1 / 1.15);
  $('zoomReset').onclick = resetView;
  // 답 패널. 혼자 도전이면 오른쪽에, 2인 대결이면 답을 내는 사람 쪽에 연다.
  function openPanel() {
    state.side = null;
    state.answer = '';
    state.picked = null;
    $('answerPanel').style.display = 'flex';
    $('answerOpenWrap').style.display = 'none';
    renderAnswer();
  }
  function renderAnswerButtons() {
    const duel = Boolean(state.duel);
    // 혼자: 오른쪽 아래 '정답 공개'·'답 입력하기'. 대결: 쪽마다 도구 줄, '정답 공개'만 가운데 아래.
    $('openAnswer').style.display = duel ? 'none' : '';
    const wrap = $('answerOpenWrap');
    wrap.style.display = 'flex';
    wrap.style.right = duel ? 'auto' : '16px';
    wrap.style.left = duel ? '50%' : 'auto';
    wrap.style.transform = duel ? 'translateX(-50%)' : 'none';
    $('modeBadge').textContent = duel ? '2인 대결' : '';
    // 대결 중엔 위쪽 공용 도구 대신 쪽마다 아래 도구 줄을 쓴다(줄 높이는 그대로 둬서 판 크기가 안 바뀜)
    $('soloTools').style.visibility = duel ? 'hidden' : 'visible';
    renderDuelBars();
  }
  $('openAnswer').onclick = () => openPanel();
  $('closeAnswer').onclick = () => {
    $('answerPanel').style.display = 'none';
    renderAnswerButtons();
  };
  // 아무도 못 풀 것 같으면 진행자가 정답을 공개하고 넘어간다. 실수로 스쳐서 판이
  // 끝나면 안 되므로 두 번 눌러야 한다(2초 안에).
  function armReveal(on) {
    clearTimeout(state.revealTimer);
    state.revealArmed = on;
    const b = $('revealBtn');
    b.textContent = on ? '한 번 더 누르면 공개' : '정답 공개';
    b.style.background = on ? 'var(--color-text)' : 'var(--color-bg)';
    b.style.color = on ? 'var(--color-bg)' : 'var(--color-text)';
    if (on) state.revealTimer = setTimeout(() => armReveal(false), 2000);
  }
  $('revealBtn').onclick = () => {
    if (!state.revealArmed) return armReveal(true);
    armReveal(false);
    state.gaveUp = true;
    submit(true);
  };
  $('submitBtn').onclick = () => submit(false);
  $('duelBtn').onclick = async () => {
    state.duel = true;
    $('modeBadge').textContent = '2인 대결';
    state.wantAwake = true;
    keepAwake();
    await beginRound();
  };
  $('startBtn').onclick = async () => {
    state.duel = false;
    $('modeBadge').textContent = '';
    // 처음 열 때 서버가 자고 있었으면(Render 무료 플랜) 목록을 못 받은 채로 남았다.
    // 시작할 때마다 다시 받는다. 관리 화면에서 방금 고친 문제도 바로 반영된다.
    state.wantAwake = true;
    keepAwake();
    await beginRound();
  };
  $('diffBack').onclick = () => show('idle');
  $('confirmGo').onclick = startCountdown;
  // 확인 화면에서 뒤로: 난이도 고르기로(예약 문제로 왔어도 난이도를 직접 고를 수 있게)
  $('subjectBack').onclick = () => backToLevels();
  const backToLevels = () => {
    renderLevels();
    show('difficulty');
  };
  $('confirmBack').onclick = backToLevels;
  $('nextBtn').onclick = next;
  $('idleBtn').onclick = toIdle;
  $('muteBtn').onclick = () => {
    state.muted = !state.muted;
    $('muteBtn').textContent = state.muted ? '소리 꺼짐' : '소리 켜짐';
  };
  $('fullBtn').onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else document.documentElement.requestFullscreen?.();
  };
  const on = (id) => $(id).classList.contains('active');
  document.addEventListener('keydown', (e) => {
    // Ctrl/Cmd/Alt가 같이 눌린 건 브라우저 단축키다. 예전에는 Ctrl+C(복사)가 칠판을
    // 통째로 지우고, Ctrl+R(새로고침)이 '다시'를, Ctrl+F(찾기)가 전체화면을 눌렀다.
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key,
      lower = k.toLowerCase();
    if (lower === 'f') {
      $('fullBtn').click();
      return;
    }
    // 2인 대결 풀이 중: Q/A로 왼쪽·오른쪽 답 패널, 숫자는 마지막에 연 패널로, Enter로 그쪽 제출
    if (state.duel && on('solve') && k !== 'Escape') {
      if (lower === 'q' || lower === 'a') {
        const side = lower === 'q' ? 'L' : 'R';
        toggleDuelPanel(side, !(duelSide[side] && duelSide[side].open));
        return;
      }
      const side = state.side;
      if (side && duelSide[side] && duelSide[side].open) {
        e.preventDefault();
        const choice = state.question && state.question.type === 'choice';
        if (k === 'Enter') duelSubmit(side);
        else if (choice && /^[1-5]$/.test(k)) {
          duelSide[side].picked = +k - 1;
          renderDuelPanel(side);
        } else if (!choice && (/^[0-9]$/.test(k) || k === '.' || k === '/' || k === '-')) duelKey(side, k);
        else if (!choice && lower === 'p') duelKey(side, 'π');
        else if (!choice && k === 'Backspace') duelKey(side, '⌫');
        return;
      }
    }
    if (k === 'Escape') {
      if (document.fullscreenElement) return;
      // 버튼에 적힌 대로 "뒤로" 한 칸만 간다. 예전에는 어디서든 대기 화면으로 튀었고,
      // 풀이 중에 답 패널을 닫으려고 Esc를 누르면 그 판이 통째로 날아갔다.
      if (on('difficulty')) toIdle();
      else if (on('confirm') || on('subject')) backToLevels();
      else if (on('countdown')) {
        clearInterval(state.cd);
        show('confirm');
      } else if (on('solve')) {
        if (state.duel) closeDuelPanels();
        else if ($('answerPanel').style.display === 'flex') $('closeAnswer').click();
      } else if (on('result')) toIdle();
      return;
    }
    if (k === 'Enter') {
      // 마지막으로 누른 버튼에 포커스가 남아 있으면 브라우저도 그 버튼을 한 번 더 누른다.
      // 결과 화면에서 '다음'이 두 번 눌려, 맞힌 문제가 다시 나오는 일이 있었다.
      const open = $('answerPanel').style.display === 'flex';
      if (on('idle') || on('confirm') || on('result') || (on('solve') && open)) e.preventDefault();
      if (on('idle')) $('startBtn').click();
      else if (on('confirm')) $('confirmGo').click();
      else if (on('result')) $($('nextBtn').style.display === 'none' ? 'idleBtn' : 'nextBtn').click();
      else if (on('solve') && open) $('submitBtn').click();
      return;
    }
    if (on('idle') && lower === 'd') {
      $('duelBtn').click();
      return;
    }
    if (on('subject') && /^[1-9]$/.test(k)) {
      const b = document.querySelectorAll('#subjects .subject-btn')[+k - 1];
      if (b) b.click();
      return;
    }
    if (on('difficulty') && ['1', '2', '3'].includes(k)) {
      chooseLevel(LEVELS[+k - 1].id);
      return;
    }
    if (!on('solve')) return;
    const open = $('answerPanel').style.display === 'flex';
    if (lower === 'a') {
      $(open ? 'closeAnswer' : 'openAnswer').click();
      return;
    }
    // 2인 대결: 왼쪽 사람 답(Q)

    if (lower === 'e') {
      setTool(state.tool === 'eraser' ? 'pen' : 'eraser');
      return;
    }
    if (lower === 'm') {
      setTool(state.tool === 'move' ? 'pen' : 'move');
      return;
    }
    if (lower === 'u') {
      $('undoBtn').click();
      return;
    }
    if (lower === 'r') {
      $('redoBtn').click();
      return;
    }
    if (lower === 'c') {
      $('clearBtn').click();
      return;
    }
    // 답 패널이 닫혀 있을 때 1·2·3은 펜 색(검정·빨강·파랑)
    if (!open && ['1', '2', '3'].includes(k)) {
      setColor(PEN_COLORS[+k - 1].color);
      return;
    }
    // 답 패널이 열려 있으면 화면 숫자판 말고 물리 키보드로도 넣는다.
    if (!open) return;
    if (state.question && state.question.type === 'choice') {
      if (/^[1-5]$/.test(k)) {
        state.picked = +k - 1;
        renderAnswer();
      }
      return;
    }
    if (/^[0-9]$/.test(k) || k === '.' || k === '/' || k === '-' || lower === 'p') {
      if (state.answer.length < 24) {
        state.answer += lower === 'p' ? 'π' : k;
        renderAnswer();
      }
      return;
    }
    if (k === 'Backspace') {
      e.preventDefault();
      state.answer = state.answer.slice(0, -1);
      renderAnswer();
    }
  });
  // 판 크기가 바뀌면(전체화면 켜고 끄기 등) 필기는 판 비율대로 늘어난다. 사진 위치도
  // 같은 비율로 옮겨야 학생이 사진 위에 쓴 표시가 사진에서 떨어지지 않는다.
  let boardSize = null;
  window.addEventListener('resize', () => {
    if (!on('solve')) return;
    const w = $('boardWrap');
    if (boardSize && boardSize.w && boardSize.h) {
      state.panX *= w.clientWidth / boardSize.w;
      state.panY *= w.clientHeight / boardSize.h;
    }
    boardSize = { w: w.clientWidth, h: w.clientHeight };
    initCanvas();
    applyZoom();
  });
  // 풀이 화면에 들어올 때마다 기준 크기를 다시 잡는다
  const rememberBoard = () => {
    const w = $('boardWrap');
    boardSize = { w: w.clientWidth, h: w.clientHeight };
  };
  // 미리보기: 문제 관리에서 '미리보기'를 누르면 show.html?preview=문제번호로 열린다.
  // 그 문제 하나를 바로 풀이 화면에 띄운다. 사진 크기와 정답 판정을 행사 전에 확인하는 용도라
  // 뺀 문제도 열리고(관리자 로그인 필요), 이 탭에서 푼 기록은 어디에도 안 남는다.
  async function startPreview(id) {
    try {
      const r = await fetch('api/problems/' + encodeURIComponent(id), { credentials: 'include' });
      if (r.status === 401) throw new Error('관리자로 로그인한 브라우저에서 열어주세요');
      if (!r.ok) throw new Error('문제를 찾을 수 없습니다');
      const { problem } = await r.json();
      state.question = toQuestion(problem);
      state.level = state.question.difficulty;
      state.preview = true;
      showSolve();
      LABELS.solve = LABELS.result = '미리보기';
      $('screenLabel').textContent = '미리보기';
    } catch (e) {
      alert('미리보기를 열 수 없습니다: ' + e.message);
      show('idle');
      loadProblems();
    }
  }

  makeKeypad();
  const previewId = new URLSearchParams(location.search).get('preview');
  if (previewId) startPreview(previewId);
  else {
    show('idle');
    loadProblems();
  }
})();
