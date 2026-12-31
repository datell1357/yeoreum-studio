// Uses the native QA app's isolated workspace and release fixtures only.
window.updateTest = async function ({ scenario, trace, $, all, call, assert, until, click, el, size, write, snap, wait, finishTransitions, close }) {
  const newer = scenario === 'updatenew'
  await el('#connect')
  await size(1280, 800)
  await write('#workspace-label', '업데이트 검사 작업실의 긴 제목')
  await click('#connect')
  await el('.library')
  const button = await el('.top-actions .app-update')
  const settings = button.previousElementSibling
  const info = () => call('release_log')
  const { current } = await info()
  const [major, minor] = current.split('.').map(Number)
  const next = [major, minor + 1, 0].join('.')
  const status = (text) => until(() => $('.toast span')?.textContent.includes(text), text)
  const dismiss = async () => {
    if ($('.toast button')) await click('.toast button')
  }
  const appearance = async (available) => {
    await until(() => !button.disabled && button.dataset.available === String(available), '상태 갱신')
    await wait(260)
    finishTransitions()
    const label = available ? '새 버전 ' + next + ' 받기' : '업데이트 확인'
    assert(button.title === label + ' · 지금 ' + current && button.getAttribute('aria-label') === label,
      '이름과 현재 버전', button.title)
    const dot = button.querySelector('i')
    const color = getComputedStyle(button).color
    assert(color === (available ? 'rgb(98, 175, 255)' : 'rgb(154, 164, 178)'), '상태 색상', color)
    assert(!!dot === available && (!dot || getComputedStyle(dot).backgroundColor === color), '점 표시')
  }
  const layout = () => {
    const r = (n) => n.getBoundingClientRect()
    const area = r(button)
    const actions = all('.topbar button').map(r)
    assert(settings.title.includes('설정') && r(settings).right + 4 === area.left &&
      area.width === 32 && area.height === 32, '설정 바로 오른쪽의 32픽셀 버튼')
    assert(actions.every((b,i) => b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= 48 &&
      (i === 0 || actions[i - 1].right <= b.left + 0.5)), '상단 버튼 간섭 없음 · ' + innerWidth,
      actions.map(b=>[Math.round(b.left), Math.round(b.right)]))
    assert(all('.steps button').length === 6 && all('.steps button').every(b => b.scrollWidth <= b.clientWidth + 1),
      '제작 단계 여섯 개 유지')
  }
  await appearance(newer)
  assert(button instanceof HTMLButtonElement && button.tabIndex === 0 && button.getAttribute('aria-busy') === 'false',
    '키보드로 접근 가능한 기본 버튼')
  assert((await info()).checks === 1 && !$('.toast'), '시작 시 한 번 확인하고 조용히 유지')
  if (!newer) {
    for (const w of [768, 820, 821, 935, 936, 1063, 1064, 1215, 1216, 1440, 1280]) {
      await size(w, w <= 820 ? 600 : w === 1440 ? 900 : 800)
      layout()
      if (w === 768 || w === 1280) await snap('grey_' + w)
    }
    await click(settings)
    await el('.settings-body')
    await close()
    button.click()
    button.click()
    await status('최신 버전 ' + current)
    assert((await info()).checks === 2, '연속 확인 병합')
    await snap('current')
    await click(button)
    await status('공개된 업데이트')
    await snap('missing')
    await click(button)
    await status('업데이트 확인 실패')
    await appearance(false)
    await snap('failed')
    await click(button)
    await status('한 번 더 누르면')
    await appearance(true)
    assert((await info()).checks === 5, '수동 확인은 간격 제한 없음')
    await snap('available')
    await dismiss()
  } else {
    await size(1440, 900)
    layout()
    await snap('automatic')
    const real = Date.now
    try {
      window.dispatchEvent(new Event('focus'))
      await wait(140)
      assert((await info()).checks === 1, '즉시 복귀 시 재요청 없음')
      Date.now = () => real() + 601000
      window.dispatchEvent(new Event('focus'))
      await wait(420)
      await appearance(true)
      assert((await info()).checks === 2 && !$('.toast'), '복귀 확인 실패에도 기존 새 버전 유지')
    } finally {
      Date.now = real
    }
    await size(768, 600)
    layout()
    await snap('blue_768')
  }
  assert((await info()).urls.length === 0, '자동 내려받기 없음')
  const blocked = await window.__TAURI_INTERNALS__.invoke('open_update', { version: '99.99.99' })
    .then(() => false, () => true)
  assert(blocked && !(await info()).urls.length, '확인되지 않은 버전 차단')
  button.click()
  button.click()
  await status('브라우저에 요청')
  trace.release = await info()
  assert(trace.release.urls.length === 1 && decodeURIComponent(trace.release.urls[0]) ===
    'https://github.com/datell1357/yeoreum-studio-releases/releases/download/v' + next + '/여름스튜디오-' + next + '-macOS-arm64.zip',
    '해당 버전의 공식 앱 파일만 한 번 요청')
  await snap('requested')
}
