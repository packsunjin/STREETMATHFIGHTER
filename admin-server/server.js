require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const path = require('path');
const { Readable } = require('stream');
const express = require('express');
const session = require('express-session');
const pgSession = require('connect-pg-simple')(session);
const multer = require('multer');
const helmet = require('helmet');
const compression = require('compression');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const cloudinary = require('cloudinary').v2;

const {
  pool,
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
} = require('../shared/db');
const { applyProblemSet, LOCAL_IMAGE_PREFIX, MEMBERS } = require('../shared/problem-set');
const queue = require('../shared/queue');

const PORT = process.env.ADMIN_PORT || 4000;
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'changeme123';
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-secret-please-change';

if (!process.env.CLOUDINARY_URL) {
  throw new Error(
    'CLOUDINARY_URL 환경변수가 설정되지 않았습니다. .env에 무료 Cloudinary 계정의 연결 문자열을 넣어주세요.'
  );
}
cloudinary.config({ secure: true });

const { requireAuth } = require('./middleware/auth');

const app = express();

// Render 등 리버스 프록시 뒤에서 실행되므로, secure 쿠키 판별/레이트리밋 IP 확인이
// 프록시가 아니라 실제 클라이언트 기준으로 동작하게 함.
app.set('trust proxy', 1);

// 인라인 스크립트가 없어져서(진행 화면 스크립트를 js/stage.js로 꺼냄) CSP를 켠다.
// 스크립트는 우리 서버 것만. 화면이 style 속성을 많이 써서 스타일만 inline을 허용한다.
// 사진은 Cloudinary, 일괄 등록 미리보기는 blob:, favicon은 data:.
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https://res.cloudinary.com'],
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'self'"],
      },
    },
  })
);
app.use(compression());
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));
// 관리자 페이지(정적 파일+API)는 항상 같은 오리진에서만 호출되므로 CORS는 필요 없고,
// 오히려 켜두면 다른 사이트가 관리자 세션 쿠키를 실어 API를 호출할 수 있어 위험함.
// (이전에 cors({ origin: true, credentials: true })로 아무 출처나 허용하고 있었음)
app.use(express.json({ limit: '2mb' }));
app.use(
  session({
    // 기본 MemoryStore는 메모리가 계속 쌓이고(누수) 재시작하면 로그인이 다 풀리는 데다
    // 서버 인스턴스가 여러 개면 세션 공유도 안 돼서, 이미 떠 있는 Postgres를 세션
    // 저장소로 재사용함(연결 정보 그대로, 새 DB를 따로 안 늘려도 됨).
    store: new pgSession({ pool, tableName: 'session', createTableIfMissing: true }),
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      // 전자칠판에 한 번 로그인해두면 학기 내내 유지되게 길게 잡는다.
      // 짧게 잡으면 하필 점심시간에 세션이 풀려서, 학생들 앞에서 로그인부터
      // 하고 있어야 한다. 기기가 강당에 고정돼 있고 쓰는 사람이 진행자
      // 한 명이라 이 길이가 실제 위험을 늘리지 않는다.
      maxAge: 1000 * 60 * 60 * 24 * 60, // 60일
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
    },
  })
);

// 로그인 무차별 대입 시도를 막기 위해 IP당 "틀린" 시도 횟수를 제한.
//
// 성공한 로그인까지 세면 안 된다. 학교는 전교생이 공인 IP 하나를 같이 쓰는
// 경우가 많아서, 제대로 로그인한 것만으로도 한도가 차서 정작 행사 진행자가
// 강당에서 잠기는 일이 생긴다. 무차별 대입은 "틀린" 시도로 이뤄지므로
// 실패만 세도 막는 효과는 그대로다.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: '비밀번호를 너무 많이 틀렸습니다. 15분 뒤에 다시 시도해주세요.' },
});

const ALLOWED_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

// 확장자가 안 맞는 파일. 예전에는 그냥 Error라서 오류 처리기가 "요청을 처리할 수
// 없습니다"(500)로 바꿔 버렸고, 선생님은 뭘 고쳐야 하는지 알 수 없었다.
class BadImageError extends Error {
  constructor() {
    super('이미지 파일(png, jpg, jpeg, gif, webp)만 업로드할 수 있습니다.');
    this.name = 'BadImageError';
    this.status = 400;
  }
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return cb(new BadImageError());
    }
    cb(null, true);
  },
});

// 업로드가 실패하는 이유는 대부분 Cloudinary 키가 잘못됐거나 용량 초과인데,
// 라이브러리 메시지("Server returned unexpected status code - 403")를 그대로
// 보여주면 선생님이 뭘 해야 하는지 알 수 없다. 사람이 읽을 문장으로 바꾼다.
class ImageUploadError extends Error {
  constructor(cause) {
    super('사진 업로드에 실패했습니다. 잠시 후 다시 시도해주세요.');
    this.name = 'ImageUploadError';
    this.status = 502;
    this.cause = cause;
  }
}

function uploadImageToCloudinary(buffer) {
  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      { folder: 'streetmathfighter', resource_type: 'image' },
      (err, result) => {
        if (err) return reject(new ImageUploadError(err));
        resolve(result);
      }
    );
    Readable.from(buffer).pipe(uploadStream);
  });
}

// 문제 사진을 지운다. 행사용 묶음 사진(우리 서버에 있는 것)은 Cloudinary에 없으니
// 보내지 않는다. 실패해도 문제 삭제/수정 자체는 이미 끝났으므로 무시한다.
function destroyImage(publicId) {
  if (!publicId || publicId.startsWith(LOCAL_IMAGE_PREFIX)) return;
  cloudinary.uploader.destroy(publicId).catch(() => {});
}

// 서버가 뜰 때 DB를 행사용 문제 묶음으로 갈아끼운다(버전마다 한 번, shared/problem-set.js).
async function installProblemSet() {
  const result = await applyProblemSet();
  if (result.applied) {
    console.log(
      `[admin-server] 문제 묶음을 새로 넣었습니다: 기존 ${result.removed}개 삭제, ${result.inserted}개 등록`
    );
    result.removedPublicIds.forEach(destroyImage);
  }
  return result;
}

// public 아래에 화면과 vendor(글꼴/애니메이션 라이브러리)가 같이 있다.
// 단독 실행이든 /admin 마운트든 같은 상대경로로 잡히도록 여기서만 서빙한다.
// 행사용 문제 사진과 글꼴은 바뀔 일이 거의 없다. 브라우저가 들고 있게 해서 다시 열 때
// 사진이 바로 뜨게 한다(문제 묶음을 바꾸면 파일 이름도 바뀌므로 하루면 충분).
app.use('/problem-set', express.static(path.join(__dirname, 'public', 'problem-set'), { maxAge: '1d' }));
app.use('/vendor', express.static(path.join(__dirname, 'public', 'vendor'), { maxAge: '30d' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/stats', express.static(path.join(__dirname, 'admin-dashboard-app', 'dist')));

// 진행 화면 숫자판에 있는 것(숫자 . / -)으로 칠 수 있는 답: 정수, 소수, 분수, 음수.
// "9분의 4"나 "③"처럼 숫자판으로 칠 수 없는 정답이 들어가면 학생이 맞게 풀어도
// 정답을 입력할 방법이 없다. 실제로 문제 수합 슬라이드에 "9분의 4"가 있었다.
const KEYPAD_ANSWER = /^-?\d*\.?\d+(\/-?\d*\.?\d+)?$/;

// 정답 문자열 정규화. 미입력이면 null(채점 기능 없음), 객관식이면 1~5만 허용.
function normalizeAnswer(questionType, rawAnswer) {
  if (rawAnswer === undefined || rawAnswer === null) return { ok: true, value: undefined };
  const trimmed = String(rawAnswer).trim().replace(/\s+/g, '');
  if (!trimmed) return { ok: true, value: null };
  if (questionType === 'objective' && !OBJECTIVE_CHOICES.includes(trimmed)) {
    return { ok: false, error: '객관식 정답은 ①~⑤ 중 하나를 선택해주세요.' };
  }
  if (questionType !== 'objective' && !KEYPAD_ANSWER.test(trimmed)) {
    return {
      ok: false,
      error: '주관식 정답은 진행 화면 숫자판으로 칠 수 있게 숫자로 적어주세요 (예: 42, 0.4, 3/4, -2).',
    };
  }
  return { ok: true, value: trimmed };
}

// 텍스트 필드 길이 제한: 특별한 제약이 없으면 관리자가 실수로(또는 악의적으로)
// 지나치게 긴 값을 넣어 DB/화면을 어지럽힐 수 있어 상식적인 상한선을 둠.
const FIELD_LIMITS = { title: 200, description: 5000, unit: 100, answer: 500 };

function validateFieldLengths(fields) {
  for (const [key, max] of Object.entries(FIELD_LIMITS)) {
    const value = fields[key];
    if (typeof value === 'string' && value.length > max) {
      return `${key}은(는) ${max}자를 넘을 수 없습니다.`;
    }
  }
  return null;
}

app.get('/healthz', (req, res) => res.json({ ok: true }));

function parseId(req, res, next) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: '올바르지 않은 문제 번호입니다.' });
  }
  req.problemId = id;
  next();
}

// ---- 인증 ----

app.post('/api/login', loginLimiter, (req, res) => {
  const { username, password } = req.body || {};
  if (username === ADMIN_USERNAME && password === ADMIN_PASSWORD) {
    req.session.isAdmin = true;
    req.session.username = username;
    return res.json({ ok: true, username });
  }
  return res.status(401).json({ error: '아이디 또는 비밀번호가 올바르지 않습니다.' });
});

app.post('/api/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    res.json({ ok: true });
  });
});

app.get('/api/me', (req, res) => {
  if (req.session && req.session.isAdmin) {
    return res.json({ authenticated: true, username: req.session.username });
  }
  return res.json({ authenticated: false });
});

// ---- 문제 관리 ----

function toPublicProblem(problem) {
  if (!problem) return null;
  return {
    id: problem.id,
    title: problem.title,
    difficulty: problem.difficulty,
    imageUrl: problem.image_path,
    description: problem.description,
    questionType: problem.question_type,
    answer: problem.answer,
    unit: problem.unit || null,
    active: problem.active !== false,
    createdAt: problem.created_at,
    updatedAt: problem.updated_at,
  };
}

app.get('/api/problems', requireAuth, async (req, res, next) => {
  try {
    const { difficulty } = req.query;
    if (difficulty && !DIFFICULTIES.includes(difficulty)) {
      return res.status(400).json({ error: '난이도 값이 올바르지 않습니다.' });
    }
    const problems = (await listProblems({ difficulty })).map(toPublicProblem);
    res.json({ problems });
  } catch (err) {
    next(err);
  }
});

app.get('/api/units', requireAuth, async (req, res, next) => {
  try {
    const units = await listUnits({});
    res.json({ units });
  } catch (err) {
    next(err);
  }
});

app.get('/api/stats/problem-counts', requireAuth, async (req, res, next) => {
  try {
    const problems = await listProblems({});
    const byDifficulty = {};
    DIFFICULTIES.forEach((d) => (byDifficulty[d] = 0));
    const byUnitMap = new Map();

    problems.forEach((p) => {
      byDifficulty[p.difficulty] = (byDifficulty[p.difficulty] || 0) + 1;

      const unitKey = p.unit && p.unit.trim() ? p.unit.trim() : '(미분류)';
      if (!byUnitMap.has(unitKey)) {
        const counts = {};
        DIFFICULTIES.forEach((d) => (counts[d] = 0));
        byUnitMap.set(unitKey, counts);
      }
      byUnitMap.get(unitKey)[p.difficulty] += 1;
    });

    const byDifficultyList = DIFFICULTIES.map((difficulty) => ({
      difficulty,
      count: byDifficulty[difficulty],
    }));

    const byUnitList = Array.from(byUnitMap.entries()).map(([unit, counts]) => ({
      unit,
      ...counts,
      total: DIFFICULTIES.reduce((sum, d) => sum + counts[d], 0),
    }));
    byUnitList.sort((a, b) => b.total - a.total);

    res.json({ byDifficulty: byDifficultyList, byUnit: byUnitList, total: problems.length });
  } catch (err) {
    next(err);
  }
});

// ---- 강당 라이브 이벤트(진행 화면) ----
// 진행 화면은 정답을 미리 알고 있어야 한다(타이머 끝나면 그 자리에서 공개).
// 문제 목록만은 로그인 없이 연다. 시안 진행 화면에 로그인 자리가 없어서,
// 로그인이 풀려 있으면 문제가 0개인 채로 조용히 돌아갔다(강당에서 알아챌 방법이 없다).
// 정답이 같이 내려가는 건 감수하기로 정했다. 문제를 끝냈다는 알림(finish)도 같은 이유로 로그인 없이 받는다.

// 진행 화면이 쓰는 문제 한 줄
function toShowProblem(p) {
  return {
    id: p.id,
    title: p.title,
    difficulty: p.difficulty,
    unit: p.unit || null,
    imageUrl: p.image_path,
    questionType: p.question_type,
    answer: p.answer,
    // 정답을 공개할 때 출제자·해설을 같이 띄운다
    description: p.description || null,
  };
}

// 관리 화면에서 '다음 문제로 등록'한 문제. 이미 냈거나 지워졌으면 예약을 푼다.
const NEXT_KEY = 'next_problem_id';
async function getNextProblem() {
  const id = Number(await getMeta(NEXT_KEY));
  if (!id) return null;
  const p = await getProblem(id);
  if (!p || p.consumed_at || !p.answer || p.active === false) {
    await setMeta(NEXT_KEY, null);
    return null;
  }
  return p;
}

// 진행 화면에 낼 문제: 차례대로(난이도마다 번호 순), 이미 낸 것과 동아리원에게 맡겨 둔 것은 뺀다.
// 문제는 돌지 않는다. 다 내면 그 난이도는 끝이다(관리 화면에서 시작 지점을 다시 정한다).
// 예약된 '다음 문제'는 따로 next로 준다. 진행 화면은 그 문제를 난이도와 상관없이 먼저 낸다.
app.get('/api/show/problems', async (req, res, next) => {
  try {
    const difficulty = req.query.difficulty;
    if (difficulty && !DIFFICULTIES.includes(difficulty)) {
      return res.status(400).json({ error: '올바르지 않은 난이도입니다.' });
    }

    const all = (await listProblemsInOrder()).filter(
      (p) => p.active !== false && (!difficulty || p.difficulty === difficulty)
    );
    const pool = all.filter((p) => !p.member && !p.consumed_at);

    // 정답이 없으면 채점을 못 하니 쇼에서 쓸 수 없다. 다만 조용히 버리면
    // 진행 화면에는 "등록된 문제 없음"으로만 뜨고 왜 그런지 알 방법이 없다.
    // 그래서 못 쓰는 문제도 같이 알려준다.
    const nextProblem = await getNextProblem();
    res.json({
      problems: pool.filter((p) => p.answer).map(toShowProblem),
      next: nextProblem ? toShowProblem(nextProblem) : null,
      // 사전 등록 대기열: 지금 도전자와 그다음 사람(진행 화면이 이름을 부르고, 도전자가 고른 난이도로 시작한다)
      ...(await challengerInfo()),
      // 난이도마다 전체/이미 낸 수(진행 화면이 "소진"을 말할 수 있게)
      totals: DIFFICULTIES.map((d) => ({
        difficulty: d,
        total: all.filter((p) => p.difficulty === d && !p.member).length,
        consumed: all.filter((p) => p.difficulty === d && !p.member && p.consumed_at).length,
      })),
      noAnswer: pool
        .filter((p) => !p.answer)
        .map((p) => ({ id: p.id, title: p.title, difficulty: p.difficulty })),
    });
  } catch (err) {
    next(err);
  }
});

// 진행 화면이 한 문제를 끝냈다(맞혔다). 그 문제는 소진된다.
// 진행 화면은 로그인 없이 돌기 때문에 이것도 로그인 없이 받는다. 대신 마구 부를 수 없게
// 횟수를 막는다(점심시간 한 번에 문제를 수십 개 낼 일은 없다).
const finishLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  // 한 판에 끝냄 알림·도전자 넘기기가 몇 번씩 오고, 학교는 공인 IP 하나를 같이 쓴다
  limit: 150,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: '요청이 너무 많습니다.' },
});

app.post('/api/show/problems/:id/finish', finishLimiter, parseId, async (req, res, next) => {
  try {
    const problem = await setProblemConsumed(req.problemId, true);
    if (!problem) return res.status(404).json({ error: '문제를 찾을 수 없습니다.' });
    if (Number(await getMeta(NEXT_KEY)) === problem.id) await setMeta(NEXT_KEY, null);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---- 사전 등록(공용 태블릿)과 도전자 대기열 ----

const REGISTER_OPEN_KEY = 'register_open';
const isRegisterOpen = async () => (await getMeta(REGISTER_OPEN_KEY)) !== 'false'; // 기본은 받는다

// 등록 화면에 보여줄 과목: 지금 낼 수 있는 문제의 단원에서 괄호를 뗀 것("대수(수열)" → "대수")
async function registerSubjects() {
  const all = await listProblemsInOrder();
  const subjects = [];
  all
    .filter((p) => p.active !== false && !p.member && !p.consumed_at && p.answer && p.unit)
    .forEach((p) => {
      const base = p.unit.replace(/\s*\(.*\)\s*$/, '').trim();
      if (base && !subjects.includes(base)) subjects.push(base);
    });
  return subjects;
}

const publicChallenger = (e) =>
  e && { id: e.id, name: e.name, studentNo: e.studentNo, subject: e.subject, difficulty: e.difficulty };

// 예약제: 켜져 있으면(기본) 진행 화면은 사전 등록한 사람만 차례대로 부른다. 대기열이 비면
// 진행자가 난이도를 골라 아무나 내보내지 않는다. 태블릿이 말썽이면 관리 화면에서 끈다.
const RESERVATION_KEY = 'reservation_only';
const isReservationOnly = async () => (await getMeta(RESERVATION_KEY)) !== 'false';

async function challengerInfo() {
  const current = await queue.getCurrent();
  const waiting = await queue.listWaiting();
  return {
    reservationOnly: await isReservationOnly(),
    challenger: publicChallenger(current),
    upNext: waiting[0] ? { name: waiting[0].name, studentNo: waiting[0].studentNo } : null,
    waitingCount: waiting.length,
  };
}

// 공용 태블릿에서 학교 전체가 같은 공인 IP로 들어오므로 넉넉하게 잡는다(막는 건 마구잡이 호출뿐)
const registerLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: '요청이 너무 많습니다. 잠시 후 다시 시도해주세요.' },
});

app.get('/register', (req, res) => res.sendFile(path.join(__dirname, 'public', 'register.html')));

app.get('/api/register/info', async (req, res, next) => {
  try {
    res.json({
      open: await isRegisterOpen(),
      subjects: await registerSubjects(),
      waitingCount: (await queue.listWaiting()).length,
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/register', registerLimiter, async (req, res, next) => {
  try {
    if (!(await isRegisterOpen())) {
      return res.status(403).json({ error: '지금은 등록을 받지 않습니다.' });
    }
    const body = req.body || {};
    const studentNo = String(body.studentNo ?? '').trim();
    const name = String(body.name ?? '').trim().replace(/\s+/g, ' ');
    const subject = String(body.subject ?? '').trim();
    const difficulty = String(body.difficulty ?? '').trim();
    if (!/^\d{3,5}$/.test(studentNo)) {
      return res.status(400).json({ error: '학번을 숫자 3~5자리로 넣어주세요 (예: 10315).' });
    }
    if (!name || name.length > 20 || /\d/.test(name)) {
      return res.status(400).json({ error: '이름을 넣어주세요.' });
    }
    if (!DIFFICULTIES.includes(difficulty)) {
      return res.status(400).json({ error: '난이도(상·중·하)를 골라주세요.' });
    }
    if (subject && !(await registerSubjects()).includes(subject)) {
      return res.status(400).json({ error: '과목을 다시 골라주세요.' });
    }
    // 같은 학번이 아직 기다리는 중이면 또 넣지 않고 그 자리를 알려준다
    const existing = await queue.findActiveByStudentNo(studentNo);
    if (existing) {
      return res.status(409).json({
        error: `${existing.name}(${studentNo})은(는) 이미 등록되어 있습니다.`,
        position: await queue.positionOf(existing.id),
      });
    }
    const entry = await queue.addRegistration({ studentNo, name, subject, difficulty });
    res.status(201).json({ id: entry.id, position: await queue.positionOf(entry.id) });
  } catch (err) {
    next(err);
  }
});

// 진행 화면: 도전자가 없으면 다음 대기자를 부르고(finishedId 없음), 도전이 끝나면 다음 사람으로
// 넘긴다(finishedId, as=done/skipped). 진행 화면이 로그인 없이 돌아서 이것도 로그인 없이 받는다.
app.post('/api/show/challenger/advance', finishLimiter, async (req, res, next) => {
  try {
    const { finishedId, as } = req.body || {};
    if (finishedId != null && (!Number.isInteger(finishedId) || finishedId <= 0)) {
      return res.status(400).json({ error: 'finishedId가 올바르지 않습니다.' });
    }
    await queue.advance({ finishedId: finishedId ?? null, as: as === 'skipped' ? 'skipped' : 'done' });
    res.json(await challengerInfo());
  } catch (err) {
    next(err);
  }
});

// 관리 화면: 대기열 전체
app.get('/api/queue', requireAuth, async (req, res, next) => {
  try {
    res.json({
      open: await isRegisterOpen(),
      reservationOnly: await isReservationOnly(),
      current: await queue.getCurrent(),
      waiting: await queue.listWaiting(),
      finished: await queue.listFinished(),
    });
  } catch (err) {
    next(err);
  }
});

app.post('/api/queue/mode', requireAuth, async (req, res, next) => {
  try {
    const { reservationOnly } = req.body || {};
    if (typeof reservationOnly !== 'boolean') {
      return res.status(400).json({ error: 'reservationOnly는 true/false여야 합니다.' });
    }
    await setMeta(RESERVATION_KEY, reservationOnly ? 'true' : 'false');
    res.json({ reservationOnly });
  } catch (err) {
    next(err);
  }
});

app.post('/api/queue/open', requireAuth, async (req, res, next) => {
  try {
    const { open } = req.body || {};
    if (typeof open !== 'boolean') return res.status(400).json({ error: 'open은 true/false여야 합니다.' });
    await setMeta(REGISTER_OPEN_KEY, open ? 'true' : 'false');
    res.json({ open });
  } catch (err) {
    next(err);
  }
});

const QUEUE_ACTIONS = ['call', 'skip', 'done', 'requeue', 'remove'];
app.post('/api/queue/:id', requireAuth, parseId, async (req, res, next) => {
  try {
    const { action } = req.body || {};
    if (!QUEUE_ACTIONS.includes(action)) return res.status(400).json({ error: '알 수 없는 동작입니다.' });
    const ok = await queue.act(req.problemId, action);
    if (!ok) return res.status(404).json({ error: '등록을 찾을 수 없습니다.' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---- 관리 화면: 이름별 칸, 다음 문제 예약, 순서와 시작 지점 ----

function toBoardProblem(p) {
  return {
    id: p.id,
    title: p.title,
    difficulty: p.difficulty,
    unit: p.unit || null,
    imageUrl: p.image_path,
    questionType: p.question_type,
    answer: p.answer,
    member: p.member || null,
    consumed: Boolean(p.consumed_at),
    active: p.active !== false,
  };
}

app.get('/api/board', requireAuth, async (req, res, next) => {
  try {
    const all = await listProblemsInOrder();
    const nextProblem = await getNextProblem();
    // 명단에 없는 이름이 문제에 붙어 있으면 그 이름 칸도 만든다(빠뜨리지 않게)
    const names = [...MEMBERS];
    all.forEach((p) => {
      if (p.member && !names.includes(p.member)) names.push(p.member);
    });
    res.json({
      // 동아리원 칸: 아직 안 낸 문제만(풀면 칸에서 빠진다)
      members: names.map((name) => ({
        name,
        problems: all.filter((p) => p.member === name && !p.consumed_at).map(toBoardProblem),
      })),
      // 난이도별 차례(동아리원에게 맡긴 문제는 빼고). 이미 낸 것도 그대로 보여준다.
      levels: DIFFICULTIES.map((d) => ({
        difficulty: d,
        problems: all.filter((p) => p.difficulty === d && !p.member).map(toBoardProblem),
      })),
      next: nextProblem ? toBoardProblem(nextProblem) : null,
    });
  } catch (err) {
    next(err);
  }
});

// 다음 판에 이 문제를 낸다(id: null이면 예약 취소)
app.post('/api/board/next', requireAuth, async (req, res, next) => {
  try {
    const { id } = req.body || {};
    if (id === null) {
      await setMeta(NEXT_KEY, null);
      return res.json({ next: null });
    }
    const problem = Number.isInteger(id) && id > 0 ? await getProblem(id) : null;
    if (!problem) return res.status(404).json({ error: '문제를 찾을 수 없습니다.' });
    if (problem.consumed_at) return res.status(400).json({ error: '이미 낸 문제입니다. 먼저 되살려주세요.' });
    if (!problem.answer) return res.status(400).json({ error: '정답이 없는 문제는 낼 수 없습니다.' });
    await setMeta(NEXT_KEY, problem.id);
    res.json({ next: toBoardProblem(problem) });
  } catch (err) {
    next(err);
  }
});

// 그 난이도를 이 문제부터 다시 시작한다(앞 차례는 소진, 이 문제부터는 안 낸 것으로)
app.post('/api/board/start', requireAuth, async (req, res, next) => {
  try {
    const { id } = req.body || {};
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: '문제 번호가 필요합니다.' });
    const problem = await setStartPoint(id);
    if (!problem) {
      return res.status(400).json({ error: '시작 지점은 난이도 차례에 있는 문제로만 정할 수 있습니다.' });
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// 한 문제만 소진/되살리기
app.post('/api/board/consumed', requireAuth, async (req, res, next) => {
  try {
    const { id, consumed } = req.body || {};
    if (!Number.isInteger(id) || id <= 0 || typeof consumed !== 'boolean') {
      return res.status(400).json({ error: 'id와 consumed(true/false)가 필요합니다.' });
    }
    const problem = await setProblemConsumed(id, consumed);
    if (!problem) return res.status(404).json({ error: '문제를 찾을 수 없습니다.' });
    if (consumed && Number(await getMeta(NEXT_KEY)) === problem.id) await setMeta(NEXT_KEY, null);
    res.json({ problem: toBoardProblem(problem) });
  } catch (err) {
    next(err);
  }
});

app.get('/api/problems/:id', requireAuth, parseId, async (req, res, next) => {
  try {
    const problem = await getProblem(req.problemId);
    if (!problem) return res.status(404).json({ error: '문제를 찾을 수 없습니다.' });
    res.json({ problem: toPublicProblem(problem) });
  } catch (err) {
    next(err);
  }
});

app.post('/api/problems', requireAuth, upload.single('image'), async (req, res, next) => {
  try {
    const { title, difficulty, description, questionType, answer, unit } = req.body || {};

    if (!title || !title.trim()) {
      return res.status(400).json({ error: '제목을 입력해주세요.' });
    }
    if (!DIFFICULTIES.includes(difficulty)) {
      return res.status(400).json({ error: '난이도는 상/중/하 중 하나여야 합니다.' });
    }
    if (questionType && !QUESTION_TYPES.includes(questionType)) {
      return res.status(400).json({ error: '문제 유형이 올바르지 않습니다.' });
    }
    const normalizedAnswer = normalizeAnswer(questionType || 'subjective', answer);
    if (!normalizedAnswer.ok) {
      return res.status(400).json({ error: normalizedAnswer.error });
    }
    // 정답이 없으면 진행 화면이 채점을 못 해서 그 문제를 아예 안 쓴다.
    // 예전에는 그냥 등록됐고, 관리자 목록에만 보이고 진행 화면에서는
    // 말없이 사라졌다. 여기서 막는다.
    if (!normalizedAnswer.value) {
      return res.status(400).json({ error: '정답을 입력해주세요. 정답이 없으면 진행 화면에 문제가 뜨지 않습니다.' });
    }
    const lengthError = validateFieldLengths({ title, description, unit, answer });
    if (lengthError) {
      return res.status(400).json({ error: lengthError });
    }
    if (!req.file) {
      return res.status(400).json({ error: '문제 이미지를 업로드해주세요.' });
    }

    const uploaded = await uploadImageToCloudinary(req.file.buffer);

    const problem = await createProblem({
      title: title.trim(),
      difficulty,
      image_path: uploaded.secure_url,
      image_public_id: uploaded.public_id,
      description: description ? description.trim() : null,
      question_type: questionType || 'subjective',
      answer: normalizedAnswer.value,
      unit: unit ? unit.trim() : null,
    });

    res.status(201).json({ problem: toPublicProblem(problem) });
  } catch (err) {
    next(err);
  }
});

app.put('/api/problems/:id', requireAuth, parseId, upload.single('image'), async (req, res, next) => {
  try {
    const existing = await getProblem(req.problemId);
    if (!existing) return res.status(404).json({ error: '문제를 찾을 수 없습니다.' });

    const { title, difficulty, description, questionType, answer, unit } = req.body || {};

    // 수정에서 제목을 지우고 저장하면 빈 제목이 그대로 들어가, 목록에 이름 없는 줄이 생겼다.
    if (title !== undefined && !String(title).trim()) {
      return res.status(400).json({ error: '제목을 입력해주세요.' });
    }
    if (difficulty && !DIFFICULTIES.includes(difficulty)) {
      return res.status(400).json({ error: '난이도는 상/중/하 중 하나여야 합니다.' });
    }
    if (questionType && !QUESTION_TYPES.includes(questionType)) {
      return res.status(400).json({ error: '문제 유형이 올바르지 않습니다.' });
    }
    const effectiveType = questionType || existing.question_type;
    const normalizedAnswer = normalizeAnswer(effectiveType, answer);
    if (!normalizedAnswer.ok) {
      return res.status(400).json({ error: normalizedAnswer.error });
    }
    // 유형만 객관식으로 바꾸고 정답은 그대로 두면, 예전 주관식 정답("7/10")이
    // 객관식 정답 자리에 남는다. 진행 화면은 그걸 ①로 읽어서 엉뚱하게 채점한다.
    const effectiveAnswer =
      normalizedAnswer.value !== undefined ? normalizedAnswer.value : existing.answer;
    if (effectiveType === 'objective' && !OBJECTIVE_CHOICES.includes(String(effectiveAnswer || '').trim())) {
      return res.status(400).json({ error: '객관식으로 바꾸려면 정답을 ①~⑤ 중 하나로 다시 지정해주세요.' });
    }
    // 정답 칸을 비워서 저장하면 그 문제는 진행 화면에서 사라진다. 지우지는 못하게 한다.
    // (answer를 아예 안 보낸 경우는 value가 undefined라서 기존 정답을 그대로 둔다)
    if (normalizedAnswer.value === null) {
      return res.status(400).json({ error: '정답을 입력해주세요. 정답이 없으면 진행 화면에 문제가 뜨지 않습니다.' });
    }
    const lengthError = validateFieldLengths({ title, description, unit, answer });
    if (lengthError) {
      return res.status(400).json({ error: lengthError });
    }

    let image_path;
    let image_public_id;
    if (req.file) {
      const uploaded = await uploadImageToCloudinary(req.file.buffer);
      image_path = uploaded.secure_url;
      image_public_id = uploaded.public_id;
      destroyImage(existing.image_public_id);
    }

    const problem = await updateProblem(req.problemId, {
      title: title !== undefined ? title.trim() : undefined,
      difficulty: difficulty || undefined,
      image_path,
      image_public_id,
      description: description !== undefined ? description.trim() : undefined,
      question_type: questionType || undefined,
      answer: normalizedAnswer.value,
      unit: unit !== undefined ? unit.trim() : undefined,
    });

    res.json({ problem: toPublicProblem(problem) });
  } catch (err) {
    next(err);
  }
});

// 이번 행사에 낼지 켜고 끈다. 목록에서 바로 누르는 스위치라 다른 칸은 건드리지 않는다.
app.patch('/api/problems/:id/active', requireAuth, parseId, async (req, res, next) => {
  try {
    const { active } = req.body || {};
    if (typeof active !== 'boolean') {
      return res.status(400).json({ error: 'active는 true/false여야 합니다.' });
    }
    const problem = await setProblemActive(req.problemId, active);
    if (!problem) return res.status(404).json({ error: '문제를 찾을 수 없습니다.' });
    res.json({ problem: toPublicProblem(problem) });
  } catch (err) {
    next(err);
  }
});

app.delete('/api/problems/:id', requireAuth, parseId, async (req, res, next) => {
  try {
    const deleted = await deleteProblem(req.problemId);
    if (!deleted) return res.status(404).json({ error: '문제를 찾을 수 없습니다.' });

    destroyImage(deleted.image_public_id);

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// 파일 업로드 관련 오류는 무엇을 고쳐야 하는지 알려줘야 의미가 있다.
const MULTER_MESSAGES = {
  LIMIT_FILE_SIZE: '사진 용량이 너무 큽니다. 더 작은 사진으로 올려주세요.',
  LIMIT_FILE_COUNT: '사진은 한 장만 올릴 수 있습니다.',
  LIMIT_UNEXPECTED_FILE: '예상하지 못한 파일이 들어왔습니다.',
};

app.use((err, req, res, next) => {
  console.error(err);

  if (err instanceof multer.MulterError) {
    return res
      .status(400)
      .json({ error: MULTER_MESSAGES[err.code] || '파일을 처리할 수 없습니다.' });
  }

  // 우리가 직접 만든 오류만 메시지를 그대로 내보낸다.
  // 그 외에는 라이브러리/DB 내부 메시지가 브라우저로 새지 않도록 막는다.
  if (err instanceof ImageUploadError || err instanceof BadImageError) {
    return res.status(err.status).json({ error: err.message });
  }

  res.status(500).json({ error: '요청을 처리할 수 없습니다. 잠시 후 다시 시도해주세요.' });
});

if (require.main === module) {
  installProblemSet().catch((err) => console.error('[admin-server] 문제 묶음을 넣지 못했습니다:', err));
  const server = app.listen(PORT, () => {
    console.log(`[admin-server] 관리자 서버 실행 중: http://localhost:${PORT}`);
  });

  function shutdown(signal) {
    console.log(`[admin-server] ${signal} 수신, 진행 중인 요청을 마저 처리하고 종료합니다...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

module.exports = app;
module.exports.installProblemSet = installProblemSet;
