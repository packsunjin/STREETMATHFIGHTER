/* 공용 태블릿 등록 화면.
   학번·이름·과목·난이도 → POST api/register → 대기 순서를 크게 보여주고, 다음 사람을 위해
   몇 초 뒤 저절로 비운다(앞사람 이름이 남아 있으면 다음 사람이 그대로 눌러 버린다). */

const $ = (id) => document.getElementById(id);
const RESET_MS = 8000;
const choice = { subject: '', difficulty: '' };
let resetTimer = null;

function renderSubjects(subjects) {
  const box = $('subjects');
  box.innerHTML = '';
  // '아무거나'는 과목을 가리지 않는다(진행자가 그 난이도에서 차례대로 낸다)
  [''].concat(subjects).forEach((s) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'reg-chip' + (choice.subject === s ? ' on' : '');
    b.textContent = s || '아무거나';
    b.addEventListener('click', () => {
      choice.subject = s;
      renderSubjects(subjects);
    });
    box.appendChild(b);
  });
}

document.querySelectorAll('.reg-level').forEach((b) => {
  b.addEventListener('click', () => {
    choice.difficulty = b.dataset.level;
    document.querySelectorAll('.reg-level').forEach((x) => x.classList.toggle('on', x === b));
  });
});

// 학번 칸에는 숫자만
$('studentNo').addEventListener('input', (e) => {
  e.target.value = e.target.value.replace(/\D/g, '').slice(0, 5);
});

async function loadInfo() {
  try {
    const info = await (await fetch('api/register/info')).json();
    $('closedView').hidden = info.open;
    if (!info.open) {
      $('formView').hidden = true;
      $('doneView').hidden = true;
      return;
    }
    if ($('doneView').hidden) $('formView').hidden = false;
    $('waitingCount').textContent = `지금 대기 ${info.waitingCount}명`;
    if (!info.subjects.includes(choice.subject)) choice.subject = '';
    renderSubjects(info.subjects);
  } catch (err) {
    $('error').textContent = '서버에 연결할 수 없습니다. 잠시 후 다시 시도해주세요.';
  }
}

function resetForm() {
  clearTimeout(resetTimer);
  $('regForm').reset();
  choice.subject = '';
  choice.difficulty = '';
  document.querySelectorAll('.reg-level').forEach((x) => x.classList.remove('on'));
  $('error').textContent = '';
  $('doneView').hidden = true;
  $('formView').hidden = false;
  loadInfo();
}

$('regForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const studentNo = $('studentNo').value.trim();
  const name = $('name').value.trim();
  $('error').textContent = '';
  if (!/^\d{3,5}$/.test(studentNo)) return ($('error').textContent = '학번을 숫자로 넣어주세요 (예: 10315).');
  if (!name) return ($('error').textContent = '이름을 넣어주세요.');
  if (!choice.difficulty) return ($('error').textContent = '난이도를 골라주세요.');

  $('submitBtn').disabled = true;
  try {
    const res = await fetch('api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentNo, name, subject: choice.subject, difficulty: choice.difficulty }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 403) return loadInfo();
    if (!res.ok && res.status !== 409) {
      $('error').textContent = data.error || '등록하지 못했습니다.';
      return;
    }
    // 이미 등록된 학번이면(409) 새로 넣지 않고 그 사람의 자리를 보여준다
    $('doneName').textContent = `${studentNo} ${name}`;
    $('donePos').textContent =
      data.position === 0 ? '지금 도전할 차례입니다' : data.position ? `대기 ${data.position}번째` : '등록되어 있습니다';
    document.querySelector('#doneView .reg-done-label').textContent = res.status === 409 ? '이미 등록됨' : '등록 완료';
    $('formView').hidden = true;
    $('doneView').hidden = false;
    resetTimer = setTimeout(resetForm, RESET_MS);
  } catch (err) {
    $('error').textContent = '서버에 연결할 수 없습니다. 잠시 후 다시 시도해주세요.';
  } finally {
    $('submitBtn').disabled = false;
  }
});

$('nextBtn').addEventListener('click', resetForm);

loadInfo();
// 대기 인원·접수 여부가 바뀌면 따라가게(입력 중에는 칸을 건드리지 않는다)
setInterval(() => {
  if (!document.activeElement || document.activeElement.tagName !== 'INPUT') loadInfo();
}, 20000);
