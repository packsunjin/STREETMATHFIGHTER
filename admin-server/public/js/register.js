/* 공용 태블릿 등록 화면.
   학번·이름 → POST api/register → 번호표를 크게 보여주고, 다음 사람을 위해
   몇 초 뒤 저절로 비운다(앞사람 이름이 남아 있으면 다음 사람이 그대로 눌러 버린다). */

const $ = (id) => document.getElementById(id);
const RESET_MS = 8000;
let resetTimer = null;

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
  } catch (err) {
    $('error').textContent = '서버에 연결할 수 없습니다. 잠시 후 다시 시도해주세요.';
  }
}

function resetForm() {
  clearTimeout(resetTimer);
  $('regForm').reset();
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

  $('submitBtn').disabled = true;
  try {
    const res = await fetch('api/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentNo, name }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 403) return loadInfo();
    if (!res.ok && res.status !== 409) {
      $('error').textContent = data.error || '등록하지 못했습니다.';
      return;
    }
    // 이미 등록된 학번이면(409) 새로 넣지 않고 그 사람의 자리를 보여준다
    $('doneTicket').textContent = `${data.ticket}번`;
    $('doneName').textContent = `${studentNo} ${name}`;
    $('donePos').textContent =
      data.position > 1 ? `앞에 ${data.position - 1}명 기다리는 중` : '바로 다음 차례입니다';
    document.querySelector('#doneView .reg-done-label').textContent = res.status === 409 ? '이미 받은 번호표' : '번호표';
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
