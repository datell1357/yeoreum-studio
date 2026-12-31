// Only loaded in the non-activating QA binary. No live run, approval token, or payment path.
window.generationTest = async function (ctx) {
  const {
    scenario,
    trace,
    $,
    all,
    button,
    click,
    el,
    snap,
    size,
    wait,
    assert,
    until,
    verify,
    query,
    take,
    load,
    press,
    input,
    go,
    dismiss,
    idle,
    refused,
    confirm,
    budget,
  } = ctx
  const call = (kind, params = {}) => query({ op: 'connect', request: { kind, ...params } })
  const fake = (name) => verify('order_fixture', name)
  const tools = async () => {
    await go(4)
    await press('제작 도구', '.production-panel')
  }
  const scroll = async (element) => {
    element.scrollIntoView({ block: 'center' })
    await wait(180)
  }
  const checkpoint = async (name, element) => {
    await scroll(element)
    assert(
      element.getBoundingClientRect().bottom <= innerHeight + 1 &&
        element.getBoundingClientRect().top >= 0 &&
        element.scrollWidth <= element.clientWidth + 2,
      name + ' 가림 없음'
    )
    await snap(name)
  }
  async function local() {
    await size(1440, 900)
    await tools()
    await el('#lv-source')
    const doc = await load()
    const v = doc.versions.find(
      (v) => v.scene === doc.doc.value.current && v.preview && v.preview.frames === 60
    )
    assert(v && v.preview.fps === 24, '실제 60프레임 발행 프리비즈')
    const op = (kind, params = {}) => query({ op: 'local_video', request: { kind, ...params } })
    const source = { version: v.id, take: null, hash: v.preview.digest }
    await ctx.write('#lv-source', v.id)
    await click('#lv-probe')
    await idle()
    assert(
      $('.local-video .p-ok')?.innerText.includes('realesr-general-x4v3.pth'),
      '실제 AI 모델 및 노드 확인',
      $('.local-video .p-ok')?.innerText ?? $('.toast')?.innerText
    )
    await refused(() => op('submit', { ...source, approved: false }), '승인 없는 로컬 제출 거절')
    await refused(
      () => op('submit', { ...source, hash: '3'.repeat(64), approved: true }),
      '입력 해시 불일치 차단'
    )
    const before = await op('list')
    const start = performance.now()
    if (!before.length) {
      await click('#lv-submit')
      await el('#proceed')
      await snap('local_approval')
      await confirm()
    }
    const [row] = await op('list')
    assert(
      !!row && ['queued', 'running', 'ready', 'received'].includes(row.state),
      '로컬 서버 영상 한 건 접수',
      row?.state || $('.toast')?.innerText
    )
    trace.timing.upload = Math.round(performance.now() - start)
    trace.local = {
      job: row.job,
      source: v.preview.file,
      hash: v.preview.digest,
      clip: row.clip,
      state: row.state,
      model: row.model,
    }
    const repeat = await op('submit', { ...source, approved: true })
    assert(repeat.job === row.job && (await op('list')).length === 1, '중복 요청은 기존 번호 유지')
    await refused(() => op('collect', { job: row.job, approved: false }), '미승인 수령 거절')
    await checkpoint('local_job_1440', await el('#lv-state'))
  }
  async function restore() {
    const op = (kind, params = {}) => query({ op: 'local_video', request: { kind, ...params } })
    const [first] = await op('list')
    assert(first?.job, '종료 전 요청 기록 복원')
    const t = performance.now()
    await size(1280, 800)
    await tools()
    await el('#lv-state')
    assert($('#lv-state').dataset.job === first.job, '원래 작업 번호로 복귀')
    await until(
      () =>
        $('#lv-collect') ||
        $('#lv-review') ||
        $('#lv-state')?.dataset.state === 'failed' ||
        $('.local-video [role=alert]'),
      '로컬 AI 영상 회수 대기',
      210000
    )
    trace.timing.wait = Math.round(performance.now() - t)
    assert($('#lv-collect') || $('#lv-review'), '공식 이력과 MP4 파일 일치', $('.local-video')?.innerText)
    const t2 = performance.now()
    if (!$('#lv-review')) {
      await click('#lv-collect')
      await idle()
    }
    trace.timing.collect = Math.round(performance.now() - t2)
    assert($('#lv-review'), '무음 480p 테이크 수령', $('.toast')?.innerText)
    const [row] = await op('list')
    const result = (await op('collect', { job: first.job, approved: true })).result
    const vs = (await load()).versions
    const parent = vs.find((v) => v.id === row.version)
    const video = parent.results.find((r) => r.id === result.id)
    trace.local = { ...row, source: parent.preview.file, video }
    assert(
      row.state === 'received' &&
        row.result.id === result.id &&
        parent.results.filter((r) => r.id === result.id).length === 1,
      '로컬 영상 중복 수령 방지'
    )
    assert(
      video.status === 'pending' &&
        !video.locked &&
        video.hash !== parent.preview.digest &&
        video.fps === 24 &&
        video.duration === 2.5 &&
        Math.min(video.width, video.height) === 480,
      '60프레임 원본 보존과 새 검수 대기',
      video
    )
    assert(vs.flatMap((v) => v.results).filter((t) => t.locked).length === 1, '기존 테이크 잠금 유지')
    await dismiss()
    await checkpoint('local_received_1280', $('#lv-review'))
    await click('#lv-review')
    await el('.phase-5')
    await until(() => $('.proof-seek'), '05 검수 준비', 45000)
    const proof = await take('inspect', { id: result.id })
    assert(
      proof.left === 60 && proof.right === 60 && proof.fps === 24,
      '실제 프리비즈와 보정본 양쪽 프레임 추출',
      [proof.left, proof.right]
    )
    await click('[aria-label="마지막으로"]')
    await until(() => +$('.proof-seek').value === 59, '양쪽 마지막 프레임')
    await snap('local_pair_1280')
  }
  async function changes() {
    const v = (await load()).versions[0]
    const file = '변화 대조.mp4'
    let item = v.results.find((r) => r.file.endsWith('/' + file))
    if (!item) item = await take('import', { file, version: v.id, approved: true })
    const id = item.id
    const proof = await take('inspect', { id })
    const change = (kind, params = {}) =>
      query({ op: 'changes', request: { kind, id, proof: proof.proof, ...params } })
    const get = () => change('load')
    const select = async () => {
      await go(5)
      await el('[aria-label="검수 테이크"]')
      await input('검수 테이크', id, 'select')
      await until(
        () => $('.proof-player')?.dataset.right === '96' && $('[data-change="toggle"]'),
        '05 영상 준비',
        35000
      )
      await click('[data-change="toggle"]')
      await el('form.review-changes')
    }
    const source = 'controlled',
      ranges = [
        [13, 14],
        [24, 48],
        [72, 84],
      ]
    const basic = { start: 0, end: 96, reference: 0, threshold: 10, labels: { source, ranges } }
    const set = async (settings) => {
      const s = await get()
      const out = await change('scan', { rev: s.rev, settings })
      return out.reports[settings.category]
    }
    if (scenario === 's6marks') {
      const prior = await get()
      assert(
        Object.values(prior.reports.face.marks).sort().join(',') === 'allow,false_alarm,problem',
        '세 가지 판정 재시작 복원'
      )
      await select()
      await el('.change-evidence')
      assert($('.change-evidence').dataset.mark === 'problem', '저장한 변화 판정 화면 복귀')
      const t = performance.now()
      await ctx.write('[data-change="sampling"]', 'full')
      await click('[data-change="scan"]')
      await until(() => $('.change-evidence')?.dataset.frame === '13', '전체 검사에서 한 프레임 경고')
      await click('[data-change="seek"]')
      await until(() => +$('.proof-seek').value === 13, '13번 프레임 직접 이동')
      await checkpoint('full_24fps', $('.change-evidence'))
      trace.metrics = {}
      for (const name of ['face', 'costume', 'prop', 'background']) {
        const r =
          name === 'face'
            ? (await get()).reports.face
            : await set({ ...prior.reports[name].settings, full: true })
        trace.metrics[name] = { samples: r.samples, events: r.events, metrics: r.metrics }
        assert(
          r.samples === 96 &&
            r.metrics.hits === 3 &&
            r.metrics.misses === 0 &&
            r.metrics.false_alarms === 1 &&
            r.events[0].start === 13 &&
            r.events[0].end === 14 &&
            r.run !== prior.reports[name].run &&
            Object.keys(r.marks).length === 0,
          name + ' 전체 96장과 판정 분리',
          r.metrics
        )
      }
      trace.timing.full = Math.round(performance.now() - t)
      const full = (await get()).reports.face
      const current = await set({ ...full.settings, reference: 13 })
      assert(current.peak.reference === 13, '표본 사이의 프레임도 기준으로 지정')
      const settings = { ...prior.reports.face.settings, region: [0, 0, 50, 50] }
      const scan = await set(settings)
      assert(
        scan.run !== prior.reports.face.run && Object.keys(scan.marks).length === 0,
        '다른 영역에 이전 허용 재사용 없음'
      )
      await refused(
        async () =>
          change('mark', {
            rev: (await get()).rev,
            run: prior.reports.face.run,
            frame: prior.reports.face.events[0].frame,
            decision: 'allow',
          }),
        '이전 검사 허용 재전송 차단'
      )
      await refused(() => change('load', { proof: 'a'.repeat(64) }), '다른 증거 해시 차단')
      const unlabeled = await set({ ...settings, labels: null })
      assert(unlabeled.metrics === null, '라벨이 없으면 정확도 제외')
      const stored = (await load()).versions[0].results.find((t) => t.id === id)
      assert(stored.status === 'pending' && !stored.locked, '표시로 채택·잠금 발생 안 함')
      return
    }
    await size(1440, 900)
    trace.metrics = {}
    const t = performance.now()
    for (const [category, region] of [
      ['costume', [25, 38, 50, 40]],
      ['background', [0, 0, 20, 30]],
      ['prop', [50, 45, 40, 35]],
    ]) {
      const result = await set({ ...basic, category, region })
      trace.metrics[category] = { metrics: result.metrics, samples: result.samples, events: result.events }
      assert(
        result.samples === 40 &&
          result.metrics.hits === 2 &&
          result.metrics.misses === 1 &&
          result.metrics.false_alarms === 1,
        category + ' 통제 구간과 표본 사이 누락, 의도한 변화 구분',
        trace.metrics[category]
      )
    }
    const motion = await set({
      category: 'motion',
      region: [0, 0, 100, 100],
      start: 0,
      end: 36,
      threshold: 10,
      expected: 12,
      tolerance: 2,
      labels: { source, ranges: [[24, 25]] },
    })
    trace.metrics.motion = motion
    assert(
      motion.events.length === 1 &&
        motion.delta === 12 &&
        motion.peak.frame === 24 &&
        motion.metrics.hits === 1,
      '동작 시점 기준 대비 12프레임 늦음',
      motion.peak
    )
    trace.timing.measure = Math.round(performance.now() - t)
    await select()
    const field = (name) => '[data-change="' + name + '"]'
    await ctx.write(field('category'), 'face')
    assert($(field('sampling')).value === 'full', '짧은 영상은 전체 검사로 시작')
    await ctx.write(field('sampling'), 'sample')
    await ctx.write(field('threshold'), '10')
    await ctx.write(field('width'), '35')
    await ctx.write(field('height'), '35')
    await ctx.write(field('x'), '32')
    await ctx.write(field('y'), '20')
    await ctx.write(field('source'), 'controlled')
    await ctx.write(field('ranges'), '13-14, 24-48, 72-84')
    await click(field('scan'))
    await el('.change-evidence')
    const report = (await get()).reports.face
    trace.metrics.face = report
    assert(
      report.samples === 40 &&
        report.metrics.hits === 2 &&
        report.metrics.misses === 1 &&
        report.metrics.false_alarms === 1 &&
        report.events.length === 3,
      '얼굴 영역의 세 표본 구간 실측',
      report.metrics
    )
    await click(field('seek'))
    await until(() => +$('.proof-seek').value === report.events[0].frame, '근거 위치 이동')
    await checkpoint('changes_1440', $('.change-evidence'))
    for (const [i, decision] of ['problem', 'false_alarm', 'allow'].entries()) {
      if (i) await ctx.write(field('event'), String(i))
      await until(() => +$('.change-evidence')?.dataset.frame === report.events[i].frame, '근거 변경')
      await click('button[data-mark="' + decision + '"]')
      await until(() => $('.change-evidence')?.dataset.mark === decision, '표시 저장 ' + decision)
    }
    await size(1280, 800)
    await checkpoint('changes_1280', $('.change-evidence'))
    const saved = await get()
    assert(Object.keys(saved.reports.face.marks).length === 3, '세 판정 영속화')
    await refused(
      () => change('scan', { settings: report.settings, rev: saved.rev - 1 }),
      '오래된 표시 상태 저장 차단'
    )
    await refused(() => set({ ...basic, category: 'face', region: [0, 1, 20, 101] }), '화면 밖 영역 차단')
    await refused(
      () => set({ ...basic, category: 'face', region: [0, 1, 20, 30], reference: 13 }),
      '표본 사이 기준 프레임 거절'
    )
    await refused(
      () =>
        set({
          ...basic,
          category: 'face',
          region: [0, 1, 20, 30],
          labels: {
            source,
            ranges: [
              [12, 17],
              [14, 26],
            ],
          },
        }),
      '정답 중복 집계 차단'
    )
  }
  async function revision() {
    const before = await load()
    const original = before.doc.value.timeline
    const locked = (d) =>
      d.versions
        .flatMap((v) => v.results)
        .filter((t) => t.locked)
        .map((t) => [t.id, t.hash, t.scores.proof])
        .sort()
    assert(original.clips.length === 3 && locked(before).length === 3, '기존 잠금 3개와 3컷')
    const clip = original.clips[1]
    const frame = original.clips[0].end - original.clips[0].start + 12
    const saved = JSON.stringify(locked(before))
    await size(1440, 900)
    await go(6)
    await el('.assembly .source-row')
    await click('.clip-column[data-at="1"] .video-track')
    await input('타임라인 프레임', frame)
    await el('.revision-plan')
    const plan = $('.revision-plan')
    const offset = Number(plan.dataset.source)
    const version = before.versions.find((v) => v.id === plan.dataset.version)
    assert(
      plan.dataset.take === clip.take &&
        offset === clip.start + 12 &&
        plan.dataset.scene === version?.scene &&
        version.results.some((t) => t.id === clip.take),
      '선택 컷과 발행판·원본 위치 일치',
      [frame, offset]
    )
    assert(
      all('.revision-plan button').length === 3 &&
        (plan.innerText.match(/0원/g) || []).length === 2 &&
        plan.innerText.includes('견적 미확정'),
      '재사용·발음·새 영상 비용 구분'
    )
    await checkpoint('options_1440', plan)
    await click('[data-revision="trim"]')
    await wait(160)
    assert(
      document.activeElement?.getAttribute('aria-label') === '시작',
      '트림 시작 위치에 초점',
      document.activeElement?.getAttribute('aria-label')
    )
    await click('[data-revision="speech"]')
    await el('[aria-label="교체 시작"]')
    const first = +$('[aria-label="교체 시작"]').value,
      last = +$('[aria-label="교체 끝"]').value
    assert(first <= offset && last >= offset, '선택 위치가 포함된 기존 또는 새 교체 구간', [
      offset,
      first,
      last,
    ])
    await checkpoint('speech_position', $('[aria-label="교체 시작"]'))
    await press('편집', '.assembly-dock > .p-tabs')
    await size(1280, 800)
    await input('타임라인 프레임', frame)
    await checkpoint('options_1280', $('.revision-plan'))
    await click('[data-revision="branch"]')
    await el('.phase-5')
    await until(() => +$('.proof-seek')?.value === offset, '05 선택 원본 프레임 복귀', 30000)
    assert($('[aria-label="검수 테이크"]').value === clip.take, '다른 씬 대신 선택한 테이크 검수')
    await click('[data-revision="return"]')
    await el('.phase-6')
    await until(() => +$('.revision-plan')?.dataset.frame === frame, '06 선택 프레임 복구')
    assert($('.revision-plan').dataset.take === clip.take, '분기 전 같은 컷으로 복귀')
    await click('[data-revision="branch"]')
    await el('.proof-seek')
    if ($('[data-revision="save"]')) {
      await click('[data-revision="save"]')
      await idle()
      await dismiss()
    }
    await checkpoint('branch_source', $('.review-branches'))
    await press('작은 수정', '.review-branches')
    await el('.phase-4')
    const oldCount = before.versions.length
    const text = $('[aria-label="모델 원문"]')
    assert(!!text?.value && text.value.startsWith(version.raw), '선택한 판의 원문 복원')
    await input('모델 원문', text.value + '\n선택한 구간의 손동작만 늦춘다.', 'textarea')
    await ctx.publish(
      1 + Math.max(...before.versions.filter((v) => v.scene === version.scene).map((v) => v.number))
    )
    const after = await load()
    const child = after.versions.find((v) => !before.versions.some((u) => u.id === v.id))
    assert(
      after.versions.length === oldCount + 1 &&
        child?.branch?.take === clip.take &&
        child.branch.hash === locked(before).find((row) => row[0] === clip.take)[1] &&
        child.scene === version.scene,
      '해당 씬의 새 판만 발행'
    )
    assert(
      JSON.stringify(after.doc.value.timeline) === JSON.stringify(original) &&
        saved === JSON.stringify(locked(after)),
      '타임라인, 기존 잠금 세 건과 검수 원본 해시 유지'
    )
    assert(
      !child.results.length &&
        !(await call('jobs')).length &&
        !(await query({ op: 'local_video', request: { kind: 'list' } })).length,
      '추가 영상 생성 0건'
    )
    trace.revision = {
      frame,
      offset,
      child: child.id,
      parent: child.branch.take,
      locks: locked(after).length,
    }
    await snap('revised_one_scene')
  }
  async function external() {
    await size(1440, 900)
    const v = (await load()).versions[0]
    assert(
      v.raw ===
        '이른 아침 햇살이 비치는 창가. 하얀 도자기 잔 위로 가느다란 수증기가 오른다. 고정 카메라, 4초, 대사 없음.',
      '실행한 시험 문장과 발행판 일치'
    )
    const file = '외부 생성 원본.mp4'
    const prior = v.results.find((t) => t.file.endsWith('/' + file))
    const { id } = prior || (await take('import', { file, version: v.id, approved: true }))
    const takeRow = (await load()).versions[0].results.find((r) => r.id === id)
    assert(
      takeRow.adapter === 'manual_import' &&
        takeRow.status === 'pending' &&
        !takeRow.locked &&
        takeRow.hash === '4942285d638da8e3ed6b7dd9768f2259ed498ce85c46ebb460299f3ebe4d4129',
      '원본 해시와 외부 파일 등록 경로 확인'
    )
    assert(!(await call('jobs')).length, '별도 서비스의 유료 작업으로 오인하지 않음')
    const t = performance.now()
    const proof = await take('inspect', { id })
    trace.timing.inspect = Math.round(performance.now() - t)
    assert(proof.right === 97 && proof.fps === 24, '97프레임 24fps 원본 유지', proof.right)
    const check = (kind, params = {}) =>
      query({ op: 'changes', request: { kind, id, proof: proof.proof, ...params } })
    const { rev } = await check('load')
    const result = await check('scan', {
      rev,
      settings: {
        category: 'motion',
        threshold: 1,
        expected: 24,
        tolerance: 2,
        start: 0,
        end: 97,
        full: true,
        region: [20, 10, 60, 55],
        labels: null,
        reference: null,
      },
    })
    trace.original = { take: takeRow, frames: proof.right, motion: result.reports.motion }
    assert(result.reports.motion.metrics === null, '미라벨 원본의 성능 수치 없음')
    await go(5)
    await until(() => $('.proof-seek'), '05 실제 영상 준비', 30000)
    await click('[aria-label="마지막으로"]')
    await until(() => +$('.proof-seek')?.value === 96, '끝 화면 준비')
    assert(
      $('.proof-pair').innerText.includes('외부 영상') && +$('.proof-pair').dataset.frame === 96,
      '외부 영상 97번째 끝 프레임 표시'
    )
    await snap('external_97')
  }
  async function publish() {
    const init = await load()
    let rev = init.doc?.rev ?? 0
    if (!init.versions.length) {
      const fresh = await fake('scene')
      assert(
        fresh.body.blocks[0].scenes[0].refs.length === 0 && fresh.body.blocks.length === 1,
        '참조 없는 시험 씬'
      )
      rev = await query({ op: 'save', rev, ...fresh })
    }
    const r = await query({ op: 'check', rev, action: 'inspect', exceptions: [] })
    assert(
      !r.report.hard && !r.report.rubrics.length,
      '발행 검사',
      r.report.issues.map((i) => i.id)
    )
    if (!init.versions.length)
      await query({ op: 'publish', rev, summary: '여름스튜디오 6단계 시험', exceptions: [] })
    return { rev, version: (await load()).versions[0].id }
  }
  async function live() {
    const { rev, version } = await publish()
    const remote = await verify('live_canvas')
    const doc = await load(),
      v = doc.versions[0]
    assert(
      remote &&
        v.raw ===
          '이른 아침 햇살이 비치는 창가. 하얀 도자기 잔 위로 가느다란 수증기가 오른다. 고정 카메라, 4초, 대사 없음.' &&
        v.model === 'seedance_2.5_draft' &&
        !v.refs.length &&
        doc.versions.length === 1,
      '승인한 시험 문장 한 건과 모델만 사용'
    )
    await refused(
      () => call('prepare', { rev, version, remote, approved: false }),
      '승인 누락 시 초안 저장 거절'
    )
    await size(1440, 900)
    await go(4)
    await press('저장하고 검사')
    await idle()
    await press('제작 도구', '.production-panel')
    await press('Dreamina 연결 확인')
    await idle()
    assert(!!$('.connect-info .p-ok'), '공식 도구와 모델 목록 확인', $('.connect-info')?.innerText)
    const saved = await call('ledger')
    if (saved.length) {
      const [existing] = saved
      assert(
        saved.length === 1 && existing.draft && !existing.blocked && existing.state === 'saved' &&
          existing.remote === remote && existing.version === version,
        '기존 공식 초안과 발행판 일치'
      )
      await press('초안 번호 불러오기', '.generation-order')
      assert($('input[aria-label="노드 ID"]')?.value === existing.node, '저장한 초안 복귀')
      await dismiss()
    } else {
      await input('프로젝트 UUID', remote)
      const start = performance.now()
      await press('영상 초안 저장')
      await el('#proceed')
      assert($('#proceed').innerText.includes('초안'), '저장 승인과 제출 분리')
      await snap('draft_approval')
      await confirm()
      const node = $('input[aria-label="노드 ID"]')?.value
      assert(!!node, '공식 노드 저장 및 재조회', $('.toast')?.innerText)
      trace.node = node
      trace.timing.prepare = Math.round(performance.now() - start)
      await dismiss()
      const repeat = await call('prepare', { version, rev, remote, existing: node, approved: true })
      assert(repeat.node === node, '동일 초안 다시 열면 노드 번호 유지')
    }
    const t = performance.now()
    await press('저장된 노드 견적 확인')
    await idle()
    trace.timing.price = Math.round(performance.now() - t)
    // Keep the account label out of the persisted trace.
    trace.price = $('.quoted-cost')?.innerText.split('\n')[0]
    assert(
      trace.price?.includes('크레딧') && $('.quoted-cost').innerText.includes('미제출') &&
        !!button('한 건 승인 검토'),
      '실제 견적과 승인 전 정지',
      trace.price
    )
    if (saved.length)
      assert(JSON.stringify(await call('ledger')) === JSON.stringify(saved), '조회 전후 초안과 원장 불변')
    await checkpoint('quote_1440', $('.quoted-cost'))
    assert(!(await call('jobs')).length && (await budget()).reserved === '0', '제출과 비용 예약 없음')
  }
  async function receipt() {
    const request = {
      ...(await publish()),
      node: 'test-video',
      remote: '35d51577-3aae-4058-8b29-39f5a8b644d9',
    }
    await query({ op: 'mode', mode: 'auto', limit: '6', confirmed: true })
    await query({ op: 'mode', mode: 'manual', limit: '6', confirmed: true })
    await query({ op: 'check', rev: request.rev, action: 'inspect', exceptions: [] })
    const price = await call('quote', request)
    const run = (extra = {}) =>
      call('run', { ...request, approved: true, quote: price.quote, ceiling: price.ceiling, ...extra })
    for (const [opt, why] of [
      [{ approved: false }, '미승인'],
      [{ quote: 'a'.repeat(64) }, '견적 변경'],
      [{ rev: request.rev + 1 }, '다른 촬영값'],
      [{ ceiling: 3 }, '비용 상향'],
    ])
      await refused(() => run(opt), why + ' 차단')
    await fake('switched')
    await refused(() => run(), '다른 계정에서 견적 재사용 거절')
    await fake('unknown')
    await refused(() => run(), '접수 응답 유실 재현')
    const list = await call('jobs')
    assert(
      list.length === 1 && list[0].state === 'unknown' && (await budget()).reserved === '2',
      '접수 번호와 금액 예약을 함께 보존',
      await budget()
    )
    const { submit } = list[0]
    await fake('normal')
    await refused(() => run(), '같은 요청 재제출 차단')
    await fake('switched')
    await refused(() => call('status_of', { submit }), '다른 계정으로 조회 거절')
    await fake('failed')
    const failed = await call('status_of', { submit })
    assert(failed.state === 'failed' && failed.settled == null, '실패를 완료 처리하지 않음')
    await fake('ambiguous')
    const duplicate = await call('status_of', { submit })
    assert(duplicate.results === 2 && duplicate.settled == null, '복수 결과 무정산')
    await refused(() => call('candidates', { submit }), '불분명한 결과는 연결 차단')
    assert((await fake('count')) === 1 && (await budget()).reserved === '2', '실행 한 건 유지 후 앱 종료')
  }
  async function resume() {
    await size(1280, 800)
    const [job] = await call('jobs')
    const { submit } = job
    assert((await budget()).mode === 'manual', '재시작 시 자동 승인 해제 유지')
    if (job.settled == null) {
      await fake('wrong_cost')
      await tools()
      await until(
        () => $('.generation-order')?.innerText.includes('규격 확인 필요'),
        '재진입 시 상태만 자동 조회'
      )
      await refused(() => call('candidates', { submit }), '공식 결과 비용 불일치 시 파일 연결 거절')
      await fake('normal')
      await press('결과 조회')
      await idle()
    } else await tools()
    await el('.generation-order')
    const result = await call('status_of', { submit })
    assert(
      result.video?.duration === 4 &&
        result.settled === 2 &&
        (await budget()).spent === '2' &&
        (await budget()).reserved === '0',
      '상태 조회로 한 번만 정산'
    )
    const check = await call('candidates', { submit })
    const candidates = check.rows.filter((r) => r.info)
    assert(
      candidates.length === 3 && check.rows.length === 4 && !check.rows.some((c) => c.file === '링크.mp4'),
      '실제 영상 후보 3개와 규격 불일치 1개, 링크 제외',
      check.rows.map((c) => [c.file, c.reason])
    )
    const a = candidates.find((c) => c.file === '결과A.mp4'),
      b = candidates.find((c) => c.file === '결과B.mp4')
    const attach = (param) =>
      call('attach', { submit, file: a.file, hash: a.info.hash, selection: a.selection, approved: true, ...param })
    await refused(() => attach({ selection: undefined }), '파일 선택 누락')
    await refused(() => attach({ selection: b.selection }), '다른 파일 선택 정보 차단')
    await refused(() => attach({ approved: false }), '연결 승인 누락')
    await refused(() => attach({ file: b.file }), '다른 파일과 이전 해시 조합 차단')
    await refused(() => attach({ file: '../' + a.file }), '작품 폴더 이탈 차단')
    await refused(() => attach({ submit: '35d51577-3aae-4058-8b29-39f5a8b644d9' }), '다른 접수 번호 차단')
    await press('영상 후보 확인')
    await idle()
    const list = all('.generation-files > div')
    assert(list.length === 4 && (await load()).versions[0].results.length === 0, '여러 후보 중 자동 등록 0개')
    const entry = list.find((e) => e.innerText.includes('결과A.mp4'))
    await checkpoint('candidates_1280', entry)
    await click(entry.querySelector('button'))
    await el('#proceed')
    await snap('link_approval')
    await confirm()
    await el('.phase-5')
    await until(() => $('.proof-seek'), '수령 후 실제 검수 영상 로드', 45000)
    const receipt = (await call('jobs'))[0]
    const proof = await take('inspect', { id: receipt.take })
    trace.frames = proof.right
    assert(proof.right === 96 && proof.fps === 24, '실제 4초 24fps 검수 프레임', proof.right)
    trace.scan = proof.scan
    const saved = (await load()).versions[0].results
    assert(
      receipt.method === 'user_confirmed' &&
        saved.length === 1 &&
        saved[0].hash === a.info.hash &&
        saved[0].status === 'pending' &&
        !saved[0].locked,
      '접수와 파일 연결, 검수 전 상태 보존',
      saved[0].file
    )
    assert((await attach({})).id === receipt.take, '동일 수령 재시도는 이전 결과로 복귀')
    await refused(() => attach({ file: '원본복제.mp4' }), '중복 원본 재등록 거절')
    assert(
      (await load()).versions[0].results.length === 1 && (await fake('count')) === 1,
      '재시작 후 재제출 0건'
    )
    await snap('receipt_review')
  }
  async function linked() {
    const [row] = await call('jobs')
    await tools()
    await el('.generation-order')
    assert(
      row.take && row.settled === 2 && $('.generation-order').innerText.includes('사용자 확인'),
      '정산과 연결 근거 재시작 후 복원'
    )
    await press('검수 열기')
    await el('.phase-5')
    await until(() => $('.proof-seek'), '검수 복귀', 30000)
    await click('[aria-label="마지막으로"]')
    await until(() => +$('.proof-seek').value === 95, '끝 화면 준비')
    assert(+$('.proof-seek').value === 95, '4초 96프레임 끝 이동')
    await snap('reopen_frame95')
  }
  if (scenario === 's6probe') {
    trace.services = {}
    for (const target of ['dreamina', 'newtake', 'local']) {
      const start = performance.now()
      const r = await call('status', { target })
      trace.services[target] = {
        ready: r.ready,
        version: r.version,
        reason: r.reason,
        images: r.images?.length,
        videos: r.videos?.length,
        tools: r.tools,
        canBind: r.canBind,
        bound: r.bound,
        queue: r.queue,
        models: r.models?.length,
        ms: Math.round(performance.now() - start),
      }
      assert(r.ready || !!r.reason, target + ' 연결 응답')
    }
    return
  }
  return {
    s6changes: changes,
    s6marks: changes,
    s6revision: revision,
    s6external: external,
    s6local: local,
    s6restore: restore,
    s6live: live,
    s6receipt: receipt,
    s6resume: resume,
    s6linked: linked,
  }[scenario]()
}
