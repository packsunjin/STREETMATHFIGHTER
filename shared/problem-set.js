// 행사용 문제 묶음(구글 슬라이드 "스트릿매쓰파이터 문제 수합"에서 옮김)과 동아리원 명단.
// 슬라이드 16~22는 하에서 중으로 바뀌었고, 31~50에 하 추가 문제 20개가 들어왔다(12월 21일 반영).
//
// 문제는 관리 화면에서 등록하지 않고 여기서 관리한다(사진은 admin-server/public/problem-set/).
// 서버가 뜰 때 syncProblemSet()이 DB를 이 목록에 맞춘다. 사진 파일 이름이 문제의 열쇠라서,
// 내용이 바뀐 문제는 고치고, 새 문제는 넣고, 목록에서 빠진 문제는 지운다.
// 이미 낸(소진된) 표시와 '다음 문제' 예약은 건드리지 않는다. 재배포해도 진행 상황이 그대로다.
//
// member: 그 동아리원에게 맡겨 둔 문제. 무작위로 안 나오고 관리 화면 그 이름 칸에 들어간다.

const crypto = require('crypto');
const { pool, ready } = require('./db');

// 관리 화면에 이름 칸으로 뜨는 동아리원. "2026 수학 축제 스트릿매쓰파이터 운영 역할분담표"의
// 1부·2부 순서(사회자·스태프·시상품 도우미). 프로그램 관리자(605 박선진)는 관리 화면을 쓰는 사람이라 뺐다.
// 문제에 명단에 없는 이름이 붙어 있으면 관리 화면이 그 이름 칸도 따로 만든다.
const MEMBERS = [
  '정지혜', // 421
  '오현준', // 416
  '이유수', // 514
  '손일준', // 512
  '서태흠', // 214
  '김도훈', // 103
  '김태완', // 208
  '진승민', // 520
  '박성민', // 211
  '김예찬', // 505
  '이유준', // 515
  '구현지', // 302
  '김지영', // 308
  '김다연', // 403
];

// 사진이 우리 서버에 있는 문제는 image_public_id가 이 접두어로 시작한다.
// Cloudinary에 지우라고 보내면 안 되는 표시이자, 이 목록이 관리하는 문제라는 표시다.
const LOCAL_IMAGE_PREFIX = 'local:';

// 순서가 곧 내는 차례다(난이도마다 위에서부터). 번호(제목 앞 01.)도 이 순서로 붙는다.
// file: 사진 파일, answer: 객관식이면 '1'~'5', 주관식이면 숫자판으로 칠 수 있는 형태
const PROBLEM_SET = [
  { file: '01.jpg', difficulty: '상', unit: '중3 수학', author: '김태완', type: 'subjective', answer: '2' },
  { file: '02.jpg', difficulty: '상', unit: '대수', author: '김다연', type: 'subjective', answer: '47' },
  { file: '03.jpg', difficulty: '상', unit: '공통수학1', author: '구현지', type: 'objective', answer: '3' },
  { file: '04.jpg', difficulty: '상', unit: '공통수학2', author: '김다연', type: 'subjective', answer: '38' },
  // 슬라이드에는 "9분의 4"로 적혀 있지만 S(t)=½(t²-√t)(t-1)이라 극한은 3/4이다.
  { file: '05.jpg', difficulty: '상', unit: '미적분', author: '한성률', type: 'subjective', answer: '3/4' },
  { file: '06.jpg', difficulty: '중', unit: '공통수학1', author: '구현지', type: 'subjective', answer: '23' },
  { file: '07.jpg', difficulty: '중', unit: '대수', author: '김다연', type: 'objective', answer: '3' },
  { file: '08.jpg', difficulty: '중', unit: '대수', author: '구현지', type: 'subjective', answer: '12' },
  { file: '09.jpg', difficulty: '중', unit: '대수(삼각함수)', author: '김지영', type: 'objective', answer: '4' },
  { file: '11.jpg', difficulty: '중', unit: '기하', author: '김태완', type: 'objective', answer: '3' },
  { file: '12.jpg', difficulty: '중', unit: '대수', author: '김다연', type: 'objective', answer: '3' },
  { file: '13.jpg', difficulty: '중', unit: '기하', author: '김태완', type: 'objective', answer: '5' },
  { file: '14.jpg', difficulty: '중', unit: '기하', author: '', type: 'objective', answer: '4' },
  { file: '15.jpg', difficulty: '중', unit: '기하', author: '', type: 'subjective', answer: '10' },
  // 슬라이드에는 0.8로 적혀 있지만 0.064 = 0.4³이라 실수인 세제곱근은 0.4다.
  { file: '16.jpg', difficulty: '중', unit: '대수', author: '구현지', type: 'subjective', answer: '0.4' },
  { file: '17.jpg', difficulty: '중', unit: '공통수학1', author: '김다연', type: 'objective', answer: '2' },
  { file: '18.jpg', difficulty: '중', unit: '공통수학1', author: '구현지', type: 'objective', answer: '4' },
  { file: '19.jpg', difficulty: '중', unit: '공통수학2', author: '구현지', type: 'objective', answer: '4' },
  { file: '20.jpg', difficulty: '중', unit: '대수(수열)', author: '김지영', type: 'subjective', answer: '462' },
  // 김지영·김다연 두 슬라이드에 똑같이 들어 있던 문제라 한 번만 낸다.
  { file: '21.jpg', difficulty: '중', unit: '대수(삼각함수)', author: '김지영, 김다연', type: 'objective', answer: '1' },
  { file: '22.jpg', difficulty: '중', unit: '공통수학1', author: '오현준', type: 'subjective', answer: '29' },
  // 슬라이드 31~50 '추가 문제 1~20'(하: 암산·도형·규칙 찾기). 도형 8·13번 정답은 슬라이드에
  // 120°·90°로 적혀 있지만 숫자판에 ° 가 없어 숫자만 받는다. 11번(25π)은 숫자판 π 키로 친다.
  { file: 'a01.jpg', difficulty: '하', unit: '암산', author: '', type: 'subjective', answer: '1200' },
  { file: 'a02.jpg', difficulty: '하', unit: '암산', author: '', type: 'subjective', answer: '9801' },
  { file: 'a03.jpg', difficulty: '하', unit: '암산', author: '', type: 'subjective', answer: '210' },
  { file: 'a04.jpg', difficulty: '하', unit: '암산', author: '', type: 'subjective', answer: '4000' },
  { file: 'a05.jpg', difficulty: '하', unit: '암산', author: '', type: 'subjective', answer: '120' },
  { file: 'a06.jpg', difficulty: '하', unit: '암산', author: '', type: 'subjective', answer: '4747' },
  { file: 'a07.jpg', difficulty: '하', unit: '암산', author: '', type: 'subjective', answer: '240' },
  { file: 'a08.jpg', difficulty: '하', unit: '도형', author: '', type: 'subjective', answer: '120' },
  { file: 'a09.jpg', difficulty: '하', unit: '도형', author: '', type: 'subjective', answer: '10' },
  { file: 'a10.jpg', difficulty: '하', unit: '도형', author: '', type: 'subjective', answer: '20' },
  { file: 'a11.jpg', difficulty: '하', unit: '도형', author: '', type: 'subjective', answer: '25π' },
  { file: 'a12.jpg', difficulty: '하', unit: '도형', author: '', type: 'subjective', answer: '5' },
  { file: 'a13.jpg', difficulty: '하', unit: '도형', author: '', type: 'subjective', answer: '90' },
  { file: 'a14.jpg', difficulty: '하', unit: '도형', author: '', type: 'subjective', answer: '30' },
  { file: 'a15.jpg', difficulty: '하', unit: '규칙 찾기', author: '', type: 'subjective', answer: '21' },
  { file: 'a16.jpg', difficulty: '하', unit: '규칙 찾기', author: '', type: 'subjective', answer: '42' },
  { file: 'a17.jpg', difficulty: '하', unit: '규칙 찾기', author: '', type: 'subjective', answer: '65' },
  { file: 'a18.jpg', difficulty: '하', unit: '규칙 찾기', author: '', type: 'subjective', answer: '17' },
  { file: 'a19.jpg', difficulty: '하', unit: '규칙 찾기', author: '', type: 'subjective', answer: '22' },
  { file: 'a20.jpg', difficulty: '하', unit: '규칙 찾기', author: '', type: 'subjective', answer: '9' },
];

const keyOf = (p) => `${LOCAL_IMAGE_PREFIX}problem-set/${p.file}`;

function rowOf(p, i) {
  const no = String(i + 1).padStart(2, '0');
  return {
    title: `${no}. ${p.unit}`,
    difficulty: p.difficulty,
    image_path: `/problem-set/${p.file}`,
    description: p.author ? `출제자: ${p.author}` : null,
    question_type: p.type,
    answer: p.answer,
    unit: p.unit,
    seq: i + 1,
    member: p.member || null,
  };
}

// 목록 내용이 바뀌었는지 알아보는 지문. 바뀌었을 때만 DB를 맞춘다.
const PROBLEM_SET_VERSION = crypto
  .createHash('sha1')
  .update(JSON.stringify(PROBLEM_SET))
  .digest('hex')
  .slice(0, 12);

// 다른 인스턴스와 동시에 맞추지 않도록 잡는 자문 잠금 번호(db.js와 다른 값)
const PROBLEM_SET_LOCK_ID = 771103;

/**
 * DB를 이 목록에 맞춘다. 같은 내용이면 아무것도 안 한다(force면 그래도 맞춘다).
 * 돌려주는 값: { applied, inserted, updated, removed, removedPublicIds }
 *   removedPublicIds는 지워진 문제 중 Cloudinary에 사진이 있던 것(호출한 쪽이 지운다).
 */
async function syncProblemSet({ force = false } = {}) {
  await ready; // problems·app_meta 표가 먼저 있어야 한다
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [PROBLEM_SET_LOCK_ID]);
    const { rows: meta } = await client.query("SELECT value FROM app_meta WHERE key = 'problem_set'");
    if (!force && meta[0] && meta[0].value === PROBLEM_SET_VERSION) {
      return { applied: false, inserted: 0, updated: 0, removed: 0, removedPublicIds: [] };
    }

    await client.query('BEGIN');
    try {
      let inserted = 0;
      let updated = 0;
      const keys = [];
      for (const [i, p] of PROBLEM_SET.entries()) {
        const key = keyOf(p);
        keys.push(key);
        const r = rowOf(p, i);
        const values = [r.title, r.difficulty, r.image_path, r.description, r.question_type, r.answer, r.unit, r.seq, r.member, key];
        const res = await client.query(
          `UPDATE problems SET title = $1, difficulty = $2, image_path = $3, description = $4,
                  question_type = $5, answer = $6, unit = $7, seq = $8, member = $9, updated_at = now()
            WHERE image_public_id = $10`,
          values
        );
        if (res.rowCount) {
          updated += res.rowCount;
        } else {
          await client.query(
            `INSERT INTO problems
               (title, difficulty, image_path, description, question_type, answer, unit, seq, member, image_public_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            values
          );
          inserted += 1;
        }
      }
      // 목록에서 빠진 묶음 문제는 지운다. 관리 화면에서 따로 올린 문제(Cloudinary)는 건드리지 않는다.
      const { rows: removed } = await client.query(
        `DELETE FROM problems
          WHERE image_public_id LIKE $1 AND NOT (image_public_id = ANY($2))
          RETURNING id, image_public_id`,
        [`${LOCAL_IMAGE_PREFIX}%`, keys]
      );
      // 지운 문제가 '다음 문제'로 예약돼 있었으면 예약도 푼다
      if (removed.length) {
        await client.query(
          "DELETE FROM app_meta WHERE key = 'next_problem_id' AND value = ANY($1)",
          [removed.map((r) => String(r.id))]
        );
      }
      await client.query(
        `INSERT INTO app_meta (key, value) VALUES ('problem_set', $1)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [PROBLEM_SET_VERSION]
      );
      await client.query('COMMIT');
      return { applied: true, inserted, updated, removed: removed.length, removedPublicIds: [] };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [PROBLEM_SET_LOCK_ID]).catch(() => {});
    client.release();
  }
}

module.exports = {
  MEMBERS,
  PROBLEM_SET,
  PROBLEM_SET_VERSION,
  LOCAL_IMAGE_PREFIX,
  syncProblemSet,
  // 예전 이름(서버가 부르는 곳)
  applyProblemSet: syncProblemSet,
};
