const $ = (id) => document.getElementById(id)
const states = {
  idle: ['앱 연결', '04 캔버스의 웹 연결에서 일회용 코드를 복사하세요.', '연결하기'],
  connected: ['입력할 탭 선택', '열려 있는 빈 원문 칸에 승인한 문구와 참조를 넣습니다.', '이 탭에 입력'],
  waiting: [
    '생성은 직접 눌러 주세요',
    '모델과 비용을 확인하고 직접 생성하세요. 완료 후 새로 고침을 눌러 받을 결과를 선택하세요.',
    '선택한 결과 받기',
  ],
  receiving: ['파일 확인 중', '다운로드가 끝나면 앱에서 작업실로 옮깁니다.', '확인 중'],
  done: ['작업실로 옮겼습니다', '여름스튜디오에서 받은 결과를 검수하세요.', '다른 작업 연결'],
}
let phase = 'idle',
  timer
function view(data) {
  phase = data.phase
  document.body.dataset.phase = phase
  $('service').textContent = data.name || '브라우저 연결'
  const [title, note, action] = states[phase]
  $('title').textContent = title
  $('description').textContent = note
  $('primary').textContent = action
  $('link').hidden = phase !== 'idle'
  $('reset').hidden = phase === 'idle'
  const items = data.tabs || data.results
  $('pick').hidden = !items
  $('choice').replaceChildren()
  if (items) {
    $('caption').textContent = data.tabs ? '열린 탭' : '화면에 표시된 결과'
    $('choice').add(new Option(items.length ? '항목을 선택하세요' : '선택할 항목이 없습니다', ''))
    for (const item of items) $('choice').add(new Option(item.label, String(item.id)))
  }
  $('primary').disabled = phase === 'receiving' || !!items
  if (phase === 'receiving') timer = setTimeout(() => request('view'), 900)
}
async function request(action) {
  clearTimeout(timer)
  const code = $('code').value
  $('code').value = ''
  $('error').textContent = ''
  $('primary').disabled = true
  $('primary').textContent = '확인 중…'
  try {
    const response = await chrome.runtime.sendMessage({
      action,
      code,
      tab: Number($('choice').value),
      result: $('choice').value,
    })
    if (!response || response.error) throw Error(response?.error || '앱 연결을 확인하세요.')
    view(response)
  } catch (error) {
    $('error').textContent = error.message
    $('primary').textContent = states[phase][2]
    $('primary').disabled = false
    $('reset').hidden = false
  }
}
$('choice').onchange = () => {
  $('primary').disabled = !$('choice').value
}
$('refresh').onclick = () => request('view')
$('reset').onclick = () => request('reset')
$('primary').onclick = () =>
  request({ idle: 'pair', connected: 'fill', waiting: 'receive', done: 'reset' }[phase])
request('view')
