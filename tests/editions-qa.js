// Runs only in the isolated native test webview. The player is always muted.
window.editionsTest = async function ({
  scenario, trace, assert, until, refuse, load, go, cut, take, panel, size, snap,
  click, write, $, all, wait, fit, idle, frame, seek, matchingBoard, setEdit
}) {
  const now = () => performance.now()
  const ready = (img) => img?.complete && img.naturalWidth > 0
  const sel = (part) => '[data-editions="' + part + '"]'
  const control = (part) => $(sel(part))
  const act = async (part) => {
    await until(() => control(part) && !control(part).disabled, part + ' 제어')
    await click(sel(part))
  }

  if (scenario === 'editseek') {
    await size(1280, 800)
    // Capture the actual image event, independently of the legacy input helper's waits.
    const loaded = new WeakMap()
    const record = (event) => {
      const img = event.target
      if (img instanceof HTMLImageElement && img.matches('.paused-frame') && ready(img))
        loaded.set(img, now())
    }
    document.addEventListener('load', record, true)
    const start = now()
    await go(6)
    await until(() => ready($('.paused-frame')), '첫 프레임 준비', 30000)
    trace.imageMs = Math.round(now() - start)
    await until(() => loaded.has($('.paused-frame')), '첫 프레임 표시 시점')
    trace.firstLoadMs = Math.round(loaded.get($('.paused-frame')) - start)
    const movie = (await cut('latest')).final
    assert(movie.frames === 43200 && frame() === 0, '30분 처음')
    trace.seeks = []
    for (const index of [43199, 0, 143, 144, 7201, 21600, 30991, 43198, 5, 12, 28799, 28800, 963, 40131, 43199, 1, 30000, 30001, 21631, 43199]) {
      const before = $('.paused-frame')
      const t = now()
      await seek(index)
      const inputMs = Math.round(now() - t)
      await until(() => frame() === index && before !== $('.paused-frame') && ready($('.paused-frame')), '새 정지 프레임')
      const ms = Math.round(now() - t)
      const img = $('.paused-frame')
      await until(() => loaded.has(img), '이미지 디코딩 시점')
      const loadMs = Math.round(loaded.get(img) - t)
      const src = img.src
      const expected = await cut('still', { key: 'final', hash: movie.hash, index, small: false })
      assert(expected === src && frame() === index, '정지 화면 대조 ' + index)
      trace.seeks.push({ index, ms, inputMs, loadMs })
    }
    await snap('end_frame')
    const v = $('.program video')
    trace.beforePlay = { time: v.currentTime, state: v.readyState, preload: v.preload }
    const previous = $('.paused-frame')
    await seek(43000)
    await until(() => ready($('.paused-frame')) && previous !== $('.paused-frame'), '재생할 프레임')
    document.removeEventListener('load', record, true)
    assert(v.muted, '장편 재생 전 음소거')
    const begin = now()
    await click('[aria-label="영상 재생"]')
    await until(() => !v.paused && v.readyState >= 2 && !v.seeking && v.currentTime > 43000 / 24 + 0.3 &&
      frame() > 43000 && $('[aria-label="일시정지"]'), '지정한 위치에서 무음 재생', 20000)
    trace.playMs = Math.round(now() - begin)
    await click('[aria-label="일시정지"]')
    await until(() => v.paused && ready($('.paused-frame')), '정지 화면 복귀')
    trace.paused = { time: v.currentTime, index: frame() }
    assert(v.muted && Math.abs(v.currentTime * 24 - frame()) < 4 && frame() < 43199, '장편 재생과 재정지 동기화')
    return
  }

  const state = await load()
  const rev = state.doc.rev
  const list = () => cut('editions', { rev })
  const choices = await list()
  const movie = state.delivery.final
  if (scenario === 'editempty') {
    assert(!movie && !choices.length, '새 편집은 이전 출력본에서 제외')
    await go(6)
    await panel('출력')
    await act('open')
    await until(() => $('.edition-empty strong'), '출력본이 없을 때 안내')
    assert(!control('approve') && !control('choose'), '후보 없는 납품 차단')
    await snap('empty')
    return
  }
  if (scenario === 'editrace') {
    const board = await matchingBoard()
    const timeline = state.doc.value.timeline
    const {id, hash} = choices[0]
    const started = now()
    const outcome = cut('redeliver', { rev, id, hash, approved: true }).then(() => '', String)
    await wait(500)
    const changed = await setEdit(board, { ...timeline, burn: !timeline.burn })
    trace.saveAfterMs = Math.round(now() - started)
    const message = await outcome
    trace.rejectAfterMs = Math.round(now() - started)
    trace.rejected = message
    assert(changed === rev + 1 && /문서가 바뀌었습니다/.test(message), '작업 도중 다른 편집판 저장으로 발행 거부', message)
    assert(!(await cut('latest')).final && !(await cut('editions', {rev:changed})).length, '새 편집에 잘못된 납품본 없음')
    return
  }
  if (scenario === 'editcancel') {
    const {id, hash} = choices[0]
    const outcome = cut('redeliver', { rev, id, hash, approved: true }).then(() => '', String)
    await wait(300)
    await cut('stop')
    const message = await outcome
    assert(message === '요청을 중지했습니다.', '발행 도중 중단', message)
    assert((await list()).length === choices.length && (await cut('latest')).final.file === movie.file, '중단 후 목록과 최종본 보존')
    return
  }
  const original = choices.find((v) => v.rev === 29)
  assert(original?.frames === 164 && original.id === 82, '이전 판과 원본 연결')
  assert(choices.every((v) => v.rev === 29 || v.rev === 31), '다른 편집 제외')
  const {id, hash} = original
  const request = {rev,id,hash,approved:true}
  const publish = (change = {}) => cut('redeliver', {...request,...change})
  const picture = (index) => cut('edition_frame', {rev,id,hash,index})
  if (scenario === 'editunlock') {
    const still = () => cut('still', { key: 'final', hash: movie.hash, index: 0, small: false })
    assert((await still()).startsWith('data:image/'), '잠긴 원본으로 재생 준비')
    assert((await picture(0)).startsWith('data:image/'), '이전판 비교 준비')
    const takeId = state.doc.value.timeline.clips[0].take
    const selected = await take('inspect', { id: takeId })
    await take('lock', { id: takeId, hash: selected.hash, approved: true, locked: false })
    await refuse(still, '잠금 해제 후 같은 프레임 재생 거부')
    await refuse(() => picture(0), '잠금 해제 후 같은 이전판 비교 거부')
    await refuse(() => publish(), '잠금 해제 후 기존 지문으로 재납품 거부')
    assert(!(await cut('latest')).final, '권한이 바뀐 완성 영상 숨김')
    return
  }
  if (scenario === 'editdamaged') {
    await refuse(() => picture(0), '손상 파일 비교 거부')
    await refuse(() => publish(), '손상 파일 납품 거부')
    assert((await list()).length === choices.length && (await cut('latest')).final.file === movie.file, '직전 정상판 보존')
    return
  }
  if (scenario === 'editinvalid') {
    assert(!movie, '손상된 최신 출력은 노출하지 않음')
    const damaged = choices.find((v) => v.rev === 31)
    await refuse(() => cut('still', {key:'final',hash:damaged.hash,index:1,small:false}), '깨진 완성 영상 재생 거부')
    await go(6)
    await panel('출력')
    await act('open')
    await until(() => control('choose')?.options.length === 2, '이력에서 복구 가능')
    await until(() => $('.editions [role=alert]') && control('approve').disabled, '손상된 후보 납품 비활성')
    await write(sel('choose'), String(id))
    await until(() => ready(control('candidate')) && !control('current'), '현재 출력본 없이 이전판 확인')
    await snap('recover')
    await act('approve')
    await act('confirm')
    await until(() => control('result'), '복구 성공')
    const recovery = (await cut('latest')).final
    assert(recovery.hash === hash && recovery.origin.id === id, '과거 정상판에서 복구')
    return
  }
  if (scenario === 'editreceipt') {
    assert(movie.origin?.id === id && movie.origin.hash === hash && movie.hash === hash && movie.origin.rev === 29, '재실행 후에도 원본의 판과 해시 유지')
    assert(choices.length === 3 && choices[0].file === movie.file && movie.file !== original.file, '독립 폴더와 새 이력')
    await go(6)
    await until(() => ready($('.paused-frame')), '납품 영상 재생 가능')
    await panel('출력')
    await until(() => control('result'), '동일본 결과')
    control('result').scrollIntoView({block:'center'})
    await snap('delivered')
    trace.receipt = movie
    return
  }

  assert(rev === 31 && choices.length === 2 && movie.rev === 31, '0.7.0 복원 후 편집 상태')
  trace.before = movie
  trace.choices = choices
  await refuse(() => publish({approved:false}), '직접 승인 필요')
  await refuse(() => publish({rev:rev-1}), '저장판 충돌')
  await refuse(() => publish({id:85}), '다른 편집판 거부')
  await refuse(() => publish({hash:'0'.repeat(64)}), '다른 지문 거부')
  await refuse(() => publish({file:'unexpected.mp4'}), '임의 경로 거부')
  await refuse(() => picture(164), '범위 초과 요청 거부')
  assert((await list()).length === 2, '거절 후 발행 없음')

  const expected = await picture(71)
  await size(1280, 800)
  await go(6)
  await panel('출력')
  const open = async () => {
    await until(() => control('open') && !control('open').disabled, '이전 출력본 열기 가능')
    control('open').scrollIntoView({block:'center'})
    control('open').focus()
    await act('open')
    await until(() => control('choose')?.options.length === 2, '같은 편집 2판')
    await write(sel('choose'), String(id))
    await write(sel('seek'), '71')
    await until(() => ready(control('candidate')) && ready(control('current')) && control('candidate').src === expected, '이전 출력본과 현재 같은 시점')
  }
  await open()
  const current = await cut('still', {key:'final',hash:movie.hash,index:71,small:false})
  assert(control('current').src === current && +control('choose').value === id, '같은 71프레임과 판 선택')
  const layout = async (width) => {
    const dialog = control('choose').closest('dialog')
    const rect = dialog.getBoundingClientRect()
    const overflow = all('dialog[open],dialog[open] [data-editions]').filter((el) => {
      const r=el.getBoundingClientRect()
      return r.left < -1 || r.right > innerWidth+1 || el.scrollWidth > el.clientWidth + 2
    }).map((el) => el.dataset.editions || el.tagName)
    assert(!overflow.length && rect.top >= -1 && rect.bottom <= innerHeight+1,'비교 창 크기 '+width,overflow)
    fit('트랙·패널 너비 '+width)
    await snap('compare_'+width)
  }
  await layout(1280)
  const key = (key) => control('seek').dispatchEvent(new KeyboardEvent('keydown', {key,bubbles:true,cancelable:true}))
  key('ArrowRight')
  await until(() => control('seek').value === '72' && !control('candidate') && control('approve').disabled, '이동 직후 이전 프레임과 승인 숨김')
  key('End')
  key('Home')
  await until(() => ready(control('candidate')) && control('candidate').dataset.index === '0', '연속 키보드 이동 후 첫 프레임')
  assert(control('candidate').src === await picture(0), '연속 이동 결과 대조')
  await act('approve')
  await act('cancel')
  await until(() => !control('confirm'), '선택 취소')
  assert((await list()).length === 2 && (await cut('latest')).final.file === movie.file, '취소 후 발행 없음')
  if (control('close')) await act('close')
  await until(() => !control('choose') && document.activeElement === control('open'), '닫기 후 초점 복귀')
  await size(1440,900)
  await panel('출력')
  await open()
  await layout(1440)
  await act('approve')
  await snap('approval')
  const at = now()
  await act('confirm')
  await until(() => control('result') && !control('confirm'), '동일본 발행 완료',30000)
  trace.deliverMs = Math.round(now()-at)
  await idle()
  const result = await cut('latest')
  trace.receipt = result.final
  assert(result.final.origin.id === id && result.final.hash === hash && result.final.file !== original.file, '선택한 판의 파일 지문 일치')
  assert(!result.listen && !result.verify && !result.evidence, '이전 확인 결과 분리')
  assert((await list()).length === 3 && (await load()).doc.rev === rev, '한 건만 발행하고 편집판 유지')
}
