// Runs inside the isolated app-qa build. Each step is a new native process.
window.benchmarkTest = async function ({
  scenario,
  trace,
  assert,
  until,
  refuse,
  load,
  go,
  cut,
  schedule,
  panel,
  input,
  press,
  saveUi,
  agenda,
  matchingBoard,
  baseClip,
  setEdit,
  overlay,
  output,
  size,
  snap,
  click,
  write,
  $,
  all,
  wait,
  fit,
  idle,
}) {
  const task = scenario.slice('editbench'.length)
  const now = () => Math.round(performance.now())
  const state = await load()
  const current = state.doc.value.timeline
  const boardOnly = async () => {
    const b = await matchingBoard()
    await go(4)
    return b
  }
  const catalog = () => cut('catalog')
  const locked = (await catalog()).list.filter((s) => !s.camera)
  const [first, second, third] = locked
  assert(locked.length === 3, '3개 확정 원본 유지')
  const approved = async (name, total, end = total) => {
    const f = await cut('footage_info', { name })
    assert(f.frames === total, '촬영본 길이', f)
    const reg = await cut('register_footage', { name: f.name, hash: f.hash, start: 0, end, approved: true })
    ;(trace.inputs ??= []).push(reg)
    return reg
  }
  const edit = (clips) => ({ clips, burn: true, cues: [], aspect: '9:16', size: 480 })
  const save = async (board, t) => {
    const at = now()
    const rev = await setEdit(board, t)
    ;(trace.saves ??= []).push({ rev, ms: now() - at })
    return rev
  }
  const writeMovie = async (board, name, t, len) => {
    const rev = await save(board, t)
    trace[name] = await output(rev)
    assert(trace[name].frames === len, name + ' 프레임 수', trace[name].frames)
    return rev
  }
  const caption = (lang, start, end, text) => ({ lang, start, end, text })
  const base = () => edit([baseClip(first, 12, 56), baseClip(second, 0, 72), baseClip(third, 0, 48)])
  if (task === 'real') {
    const board = await boardOnly()
    const source = await approved('외부 생성 원본.mp4', 97, 96)
    const t = edit([baseClip(source, 0, 96)])
    t.cues = [caption('ko', 12, 84, '오후의 작업실')]
    await writeMovie(board, 'before', t, 96)
    t.cues[0].text = '늦은 오후, 작업실'
    await writeMovie(board, 'after', t, 96)
    assert(trace.before.hash !== trace.after.hash, '수정 전후 별도 영상')
    assert((await load()).doc.value.timeline.cues[0].text === t.cues[0].text, '새 자막 저장')
    return
  }
  if (task === 'pair') {
    const want = base()
    want.cues = [caption('ko', 60, 80, '한 구절만')]
    assert(
      current.cues.length === 1 && Object.entries(want.cues[0]).every(([k, v]) => current.cues[0][k] === v),
      '자막 재열기'
    )
    assert(
      current.burn &&
        current.clips.length === 3 &&
        current.clips.every((c, i) => ['start', 'end', 'take'].every((k) => c[k] === want.clips[i][k])),
      '공통 컷 재열기'
    )
    trace.captioned = await output(state.doc.rev)
    assert(trace.captioned.frames === 164 && trace.captioned.burn, '재실행 후 구간 자막 출력')
    return
  }
  if (task === 'same') {
    const old = state.delivery.final
    assert(
      state.doc.rev === 26 &&
        old.frames === 164 &&
        current.cues[0].text === '한 구절만' &&
        current.clips[1].patches.length === 1 &&
        current.overlays.length === 1 &&
        current.clips[0].motion.length === 2,
      '0.6.0 저장판 호환'
    )
    trace.prior = old
    trace.upgrade = await output(state.doc.rev)
    const board = await boardOnly()
    const t = base()
    const start = now()
    await writeMovie(board, 'plain', t, 164)
    trace.plainMs = now() - start
    t.cues = [caption('ko', 60, 80, '한 구절만')]
    const at = now()
    await writeMovie(board, 'captioned', t, 164)
    trace.captionMs = now() - at
    return
  }
  if (task === 'change') {
    const board = await boardOnly()
    const t = base()
    const line = '오늘은 날씨가 나쁩니다.'
    t.clips[1].script = line
    t.cues = [caption('ko', 44, 64, '오늘은'), caption('ko', 64, 112, '날씨가 나쁩니다.')]
    await writeMovie(board, 'original', t, 164)
    const snap = await schedule('folder')
    assert(snap.folder && snap.backups.length === 1 && !snap.error, '수정 전 판 보관')
    const alternative = await approved('긴 대체본.mp4', 60, 48)
    t.clips[2] = baseClip(alternative, 0, 60)
    await refuse(() => setEdit(board, t), '후반 12프레임 미승인 구간 저장 거절', /확인 범위/)
    t.clips[2].end = 48
    const word = '날씨가 좋습니다.'
    t.clips[1].script = '오늘은 ' + word
    t.clips[1].patches = [{ start: 20, end: 68, word, reading: word, sound: null }]
    t.cues[1].text = word
    trace.edit = t
    trace.rev = await save(board, t)
    assert(!(await cut('latest')).final, '수정 후 이전 출력 분리')
    return
  }
  if (task === 'reopen') {
    const t = current
    assert(
      !state.delivery.final && t.clips[1].patches[0].word === t.cues[1].text && t.clips[2].end === 48,
      '수정 범위 재실행 후 보존'
    )
    trace.fixed = await output(state.doc.rev)
    assert(trace.fixed.frames === 164, '교체 후 164프레임')
    trace.mix = await output(state.doc.rev, 'exchange')
    const a = await agenda()
    assert(!a.error && a.backups.length >= 2, '수정 전후 백업')
    const restore = await schedule('restore', {
      id: a.backups.at(-1).id,
      stamp: a.stamp,
      rev: a.rev,
      approved: true,
    })
    const d = await load()
    assert(
      restore.backups.some((s) => s.before) &&
        d.doc.value.timeline.cues[1].text === '날씨가 나쁩니다.' &&
        d.doc.value.timeline.clips[2].take === third.id &&
        !d.doc.value.timeline.clips[1].patches.length,
      '최초 승인본 원본·문구·음성 복원'
    )
    trace.prior = d.delivery.final
    trace.restored = await output(d.doc.rev)
    await schedule('disable')
    return
  }
  if (task === 'spot') {
    const board = await boardOnly()
    const ad = await approved('회전.mp4', 360)
    const t = edit([baseClip(ad, 0, 360)])
    t.cues = [caption('ko', 12, 348, '여름스튜디오')]
    await writeMovie(board, 'vertical', t, 360)
    t.aspect = '16:9'
    await writeMovie(board, 'horizontal', t, 360)
    const { aspect, ...after } = (await load()).doc.value.timeline
    assert(
      aspect === '16:9' && after.cues[0].text === t.cues[0].text && after.clips[0].take === ad.id,
      '문구·원본 유지'
    )
    return
  }
  if (task === 'reading') {
    await size(1280, 800)
    await go(6)
    await panel('자막')
    const pick = async (index) => {
      const text = current.cues[index].text
      const item = all('select[aria-label="자막 선택"] option').find((o) => o.innerText.includes(text))
      assert(!!item, '등록 자막 선택 · ' + text)
      await input('자막 선택', item.value, 'select')
      await until(() => $('[aria-label="자막 문구"]').value === text, '자막 불러오기')
    }
    await pick(0)
    assert($('.cue-editor').innerText.includes('292ms'), '한국어 7프레임 부족 표시')
    await press('늘리기')
    assert($('.cue-editor').innerText.includes('겹칩니다'), '겹침 경고')
    await press('교정 취소')
    await pick(1)
    await input('자막 시작 프레임', 30)
    await press('자막 적용')
    await pick(0)
    await press('늘리기')
    await press('교정 적용')
    await saveUi()
    const updated = await load()
    const t = updated.doc.value.timeline
    assert(
      t.cues.length === 4 &&
        t.cues.find((c) => c.text === '안녕하세요.').end === 30 &&
        t.cues.find((c) => c.text.startsWith('오늘은')).start === 30 &&
        t.cues.find((c) => c.text === 'Hello.').end === 23,
      '한국어 경계만 7프레임 조정'
    )
    trace.edit = t
    trace.readable = await output(updated.doc.rev)
    assert(trace.readable.frames === 96, '길이 유지')
    return
  }
  if (task === 'talk') {
    const board = await boardOnly()
    const camera = await approved('촬영 시험.mp4', 164)
    const t = edit([baseClip(camera, 0, 23), baseClip(camera, 43, 116)])
    t.clips[0].script = '안녕하세요.'
    t.clips[1].script = '오늘은 날씨가 나쁩니다.'
    t.cues = [
      caption('ko', 0, 23, '안녕하세요.'),
      caption('ko', 23, 96, t.clips[1].script),
      caption('en', 0, 23, 'Hello.'),
      caption('en', 23, 96, 'The weather is bad today.'),
    ]
    await writeMovie(board, 'speech', t, 96)
    t.overlays = [{ ...overlay(third, 36), opacity: 100 }]
    const rev = await writeMovie(board, 'insert', t, 96)
    trace.handoff = await output(rev, 'exchange')
    trace.edit = t
    return
  }
  if (['one', 'two', 'three'].includes(task)) {
    const board = await boardOnly()
    const ep = ['one', 'two', 'three'].indexOf(task)
    const phrases = ['편지가 왔어요.', '우표를 붙여요.', '편지를 보냈어요.']
    const revised = ['편지가 왔네요.', '우표를 붙이죠.', '편지를 보냈죠.']
    const t = base()
    t.cues = [caption('ko', 64, 112, phrases[ep])]
    const adapt = (word) => {
      t.clips[1].script = '오늘은 ' + word
      t.clips[1].patches = [{ start: 20, end: 68, word, reading: word, sound: null }]
    }
    adapt(phrases[ep])
    await writeMovie(board, 'draft', t, 164)
    adapt(revised[ep])
    const rev = await save(board, t)
    assert((await load()).doc.rev === rev, '대사 수정 저장')
    t.cues[0].text = revised[ep]
    await writeMovie(board, 'episode', t, 164)
    trace.edit = t
    trace.references = state.doc.value.blocks.flatMap((b) =>
      b.scenes.map((s) => ({ id: s.id, refs: s.refs }))
    )
    return
  }
  if (task === 'size') {
    const board = await boardOnly()
    const cam =
      (await catalog()).list.find((s) => s.camera && s.label === '촬영 시험.mp4') ??
      (await approved('촬영 시험.mp4', 164))
    const t = edit(Array.from({ length: 300 }, () => baseClip(cam, 0, 144)))
    trace.rev = await save(board, t)
    assert((await load()).doc.value.timeline.clips.length === 300, '300컷 저장')
    return
  }
  if (task === 'lost') {
    const list = await catalog()
    const m = list.missing[0]
    assert(
      list.invalid === 1 &&
        list.missing.length === 1 &&
        m.id === current.clips[0].take &&
        m.name === '촬영 시험.mp4',
      '누락 원본과 연결된 컷 식별',
      m
    )
    await refuse(() => output(state.doc.rev), '누락 상태 출력 차단')
    const p = {
      id: m.id,
      proof: m.proof,
      linkRev: m.linkRev,
      rev: state.doc.rev,
      name: '이동한 촬영본.mp4',
      approved: true,
    }
    for (const [bad, label] of [
      [{ approved: false }, '승인 전'],
      [{ linkRev: m.linkRev + 1 }, '연결 판 경합'],
      [{ rev: state.doc.rev - 1 }, '저장 판 경합'],
      [{ proof: '0'.repeat(64) }, '지문 불일치'],
      [{ name: '../이동한 촬영본.mp4' }, '경로 이탈'],
      [{ name: '임시 연결.mp4' }, '링크'],
    ])
      await refuse(() => cut('relink_footage', { ...p, ...bad }), label + ' 차단')
    await size(1280, 800)
    await go(6)
    await click('[data-relink="open"]')
    const pick = 'select[aria-label="다시 연결할 파일"]'
    const choose = async (name) => {
      await until(
        () => all(pick + ' option').some((o) => o.value.normalize('NFC') === name),
        '목록 · ' + name
      )
      await write(pick, all(pick + ' option').find((o) => o.value.normalize('NFC') === name).value)
      await click('[data-relink="confirm"]')
    }
    await choose('긴 대체본.mp4')
    await until(() => $('.camera-relink [role="alert"]')?.innerText.includes('다릅니다'), '다른 촬영 거절')
    await snap('relink_wrong')
    assert((await catalog()).missing.length === 1, '잘못된 파일 시도 뒤 재시도 가능')
    const t = now()
    await choose(p.name)
    await until(() => !$('.camera-relink') && !$('.camera-missing'), '재연결 화면 갱신')
    trace.restoreMs = now() - t
    await idle()
    fit('1280 원본 복구 뒤 넘침')
    await snap('relinked')
    await refuse(() => cut('relink_footage', { ...p, linkRev: 1 }), '정상인 기존 연결 변경 거절')
    const good = (await catalog()).list.find((s) => s.id === m.id)
    const d = await load()
    trace.link = good
    assert(
      good.proof === m.proof &&
        good.label.normalize('NFC') === p.name &&
        good.first === m.first &&
        good.frames === m.frames &&
        d.doc.rev === state.doc.rev &&
        JSON.stringify(current) === JSON.stringify(d.doc.value.timeline),
      '등록 지문·편집판·승인 범위 보존'
    )
    assert(!d.delivery.exchange && !d.delivery.evidence, '이전 경로의 인계본과 증거 분리')
    return
  }
  if (task === 'check') {
    const currentSource = (await catalog()).list.find((c) => c.id === current.clips[0].take)
    assert(currentSource.label.normalize('NFC') === '이동한 촬영본.mp4', '재실행 후 연결 유지')
    await go(6)
    await until(
      () => $('.paused-frame')?.naturalWidth > 0 || $('.program video')?.readyState >= 2,
      '복구 후 미디어'
    )
    await size(768, 680)
    fit('768 복구 화면')
    await snap('restore_narrow')
    return
  }
  assert(current.clips.length === 300, '저장 후 장편 300컷 유지')
  if (task === 'long') {
    trace.long = await output(state.doc.rev)
    assert(
      trace.long.count === 300 && trace.long.frames === 43200 && Math.abs(trace.long.videoSec - 1800) < 0.05,
      '30분 전량 출력'
    )
    trace.handoff = await output(state.doc.rev, 'exchange')
    return
  }
  if (task === 'stop') {
    const start = now()
    const job = cut('produce', { rev: state.doc.rev, action: 'final', approved: true }).then(
      () => false,
      (e) => String(e)
    )
    await wait(1250)
    await cut('stop')
    const result = await job
    trace.abortMs = now() - start
    trace.abort = result
    assert(
      result && /취소|중단|중지|멈/.test(result) && !(await cut('latest')).final,
      '출력 중단 후 불완전 파일 제외',
      result
    )
    return
  }
  throw Error('미등록 시험')
}
