const form = document.querySelector('form');
const input = form.elements.message;
const button = form.querySelector('button');
const list = document.querySelector('#messages');
const mode = document.querySelector('#mode');
fetch('/api/config').then((res) => {
  if (!res.ok) throw new Error();
  return res.json();
}).then((config) => {
  mode.textContent = config.mode === 'gemini'
    ? 'Gemini 모드 · 질문이 Google로 전송됩니다. 가상 실습 문장만 입력하세요.'
    : '오프라인 데모 모드 · 질문이 외부로 전송되지 않습니다.';
  button.disabled = false;
}).catch(() => { mode.textContent = '서버 연결을 확인하고 새로고침해 주세요.'; });
function add(role, value) {
  const row = document.createElement('li');
  row.textContent = role + ': ' + value;
  list.append(row);
}
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (button.disabled) return;
  const message = input.value.trim();
  if (!message) return;
  add('나', message);
  input.value = '';
  button.disabled = true;
  document.querySelector('#audit').textContent = '';
  try {
    const res = await fetch('/api/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message }),
    });
    const result = await res.json();
    if (result.evidence) {
      const { decision, code, ruleVersion, requestId } = result.evidence;
      document.querySelector('#audit').textContent = '정책 판정: ' + decision + ' / ' + code + ' · ' + ruleVersion + '\n요청 ID: ' + requestId;
    }
    add(res.ok ? '챗봇' : '안내', res.ok ? result.answer : result.error.message);
  } catch {
    add('안내', '연결을 확인하고 다시 시도해 주세요.');
  } finally {
    button.disabled = false;
    input.focus();
  }
});
