import { randomInt, randomUUID } from 'node:crypto'
import { check, fields, measure, PRODUCTS, UNKNOWN, validatePlan } from './blind-score.mjs'

const questions = {
  fidelity: '기준 인물이나 상품의 외형과 세부 표기를 충실히 유지했나요?',
  motion: '움직임과 연기가 자연스럽고 요청한 동작을 보여 주나요?',
  audio: '목소리와 배경음이 잘 들리고 말맛과 호흡이 자연스러운가요?',
  subtitles: '자막 내용과 타이밍이 맞고 충분히 읽을 수 있나요?',
  revision: '요청한 수정만 반영하고 다른 구간을 보존했나요?',
}
const axes = Object.keys(questions)
const code = i => String(i + 1).padStart(2, '0')

export function draw(plan) {
  validatePlan(plan)
  const ids = plan.products.filter(p => p.files.length).map(p => p.id)
  check(ids.length >= 2 && ids.includes('studio'), '시청용 표본에 studio와 비교 제품이 필요합니다.')
  for (let i = ids.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    const temp = ids[i]
    ids[i] = ids[j]
    ids[j] = temp
  }
  return { panel: randomUUID(), mapping: Object.fromEntries(ids.map((id, i) => [code(i), id])) }
}

function checkKey(plan, key) {
  fields(key, ['panel', 'mapping'], '정답표')
  check(typeof key.panel === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key.panel), '평가 번호를 확인하세요.')
  const ids = plan.products.filter(p => p.files.length).map(p => p.id)
  fields(key.mapping, ids.map((_, i) => code(i)), '표본 번호')
  check(ids.length >= 2 && ids.includes('studio') && ids.every(id => Object.values(key.mapping).includes(id)),
    '정답표에 중복 또는 누락 제품이 있습니다.')
}

// 시청자 자료는 고정된 질문과 순번으로만 만든다. 자유 입력값은 가져오지 않는다.
export function viewer(plan, key) {
  checkKey(plan, key)
  const samples = Object.entries(key.mapping).map(([id, product]) => {
    const p = plan.products.find(p => p.id === product)
    return { id, files: p.files.map((_, i) => id + '-' + code(i) + '.mp4') }
  })
  const ballot = { panel: key.panel, judge: '', human: false,
    answers: Object.fromEntries(axes.map(axis => [axis, { top: [], reject: [] }])) }
  const guide = [
    '모든 표본을 아래 순서로 보고 같은 기준 자료와 수정 요청에 맞춰 평가하세요.',
    ...samples.map(s => s.id + '  ' + s.files.join('  ')), '',
    ...axes.map(axis => axis + '   ' + questions[axis]), '',
    'ballot.json 사본에 배정받은 익명 번호(예 J001)를 judge에 적으세요.',
    '직접 보고 평가했고 제작 도구를 알 수 없었을 때만 human을 true로 바꾸세요.',
    '각 항목의 top에 가장 나은 번호 한 개 또는 공동 1위 번호들을, reject에 탈락 번호들을 적으세요.',
    '예시  "top": ["01"], "reject": ["02"]   번호는 반드시 따옴표 안에 씁니다.',
    '나머지는 보통입니다. 모두 탈락한 경우에만 top을 비우고 reject에 전부 적으세요.',
    '판단할 수 없는 항목은 해당 답 전체를 null로 바꾸세요. 이름 등 개인정보는 적지 마세요.',
  ].join('\n') + '\n'
  return { samples, ballot, guide }
}

function tally(mapping, ballots, ready) {
  const results = {}
  for (const axis of axes) {
    const products = Object.fromEntries(Object.values(mapping).map(id =>
      [id, { preferred: 0, tied: 0, rejected: 0, other: 0 }]))
    const counts = { judges: 0, preferences: 0, ties: 0, rejected: 0, allRejected: 0 }
    for (const { answers } of ballots) {
      const answer = answers[axis]
      if (answer === null) continue
      fields(answer, ['top', 'reject'], axis)
      const { top, reject } = answer
      check(Array.isArray(top) && Array.isArray(reject), axis + ' 응답은 배열이어야 합니다.')
      const marks = [...top, ...reject]
      check(marks.every(id => typeof id === 'string' && Object.hasOwn(mapping, id)) &&
        marks.length === new Set(marks).size && (top.length || reject.length === Object.keys(mapping).length),
      axis + '에 잘못된 번호, 중복 선택 또는 선호 누락이 있습니다.')
      counts.judges++
      counts.rejected += reject.length
      if (top.length === 0) counts.allRejected++
      else if (top.length === 1) counts.preferences++
      else counts.ties++
      for (const [id, product] of Object.entries(mapping)) {
        if (reject.includes(id)) products[product].rejected++
        else if (!top.includes(id)) products[product].other++
        else if (top.length === 1) products[product].preferred++
        else products[product].tied++
      }
    }
    const eliminated = Object.keys(products).filter(id => counts.judges && products[id].rejected === counts.judges)
    const result = { ...counts, products, eliminated, verdict: UNKNOWN, leaders: [] }
    results[axis] = result
    if (!counts.judges || !ready || counts.allRejected === counts.judges) {
      result.reason = !counts.judges ? '심사자 없음' : !ready ? '표본 또는 측정 조건 미충족' : '모든 표본 탈락'
      continue
    }
    // 공동 1위는 단독 선호 수에 더하지 않는다. 동일한 분포는 동률이다.
    const topCount = id => products[id].preferred + products[id].tied
    const rank = (a, b) => topCount(b) - topCount(a) || products[a].rejected - products[b].rejected
    const others = PRODUCTS.slice(1).sort(rank)
    result.leaders = others.filter(id => rank(id, others[0]) === 0)
    const diff = rank('studio', others[0])
    if (diff === 0) result.verdict = '동률'
    else if (diff > 0) result.verdict = '열세'
    else if (topCount('studio') === counts.judges && others.every(id => !topCount(id))) result.verdict = '우세'
    else result.reason = '선호 범위 중첩'
  }
  return results
}

export function evaluate(plan, key = null, ballots = [], sampleIssues = []) {
  const report = measure(plan)
  if (key) checkKey(plan, key)
  check(Array.isArray(ballots) && (key || !ballots.length), '응답을 집계하려면 정답표가 필요합니다.')
  const judges = new Set()
  for (const b of ballots) {
    fields(b, ['panel', 'judge', 'human', 'answers'], '응답')
    check(b.panel === key.panel && b.human === true && typeof b.judge === 'string' && /^J[0-9]{3}$/.test(b.judge),
      '평가 번호, 직접 시청 확인과 심사자 번호를 확인하세요.')
    check(!judges.has(b.judge), '중복 심사자입니다.')
    judges.add(b.judge)
    fields(b.answers, axes, '질문')
    check(axes.some(axis => b.answers[axis] !== null), '판정한 항목이 없습니다.')
  }
  const groups = Object.values(report.human)
  const measured = [...groups, ...report.automation]
  const ready = Boolean(key && Object.keys(key.mapping).length === 4 && !sampleIssues.length &&
    measured.some(g => !g.reasons.length && Object.values(g.products).every(p => p.adopted >= 5)))
  const quality = tally(key?.mapping ?? {}, ballots, ready)
  const ratings = Object.values(quality)
  // 자동 측정도 실패·실비 근거에 남긴다. 시간 단축 목표는 사람 그룹에만 적용한다.
  const tests = [...ratings, ...groups.map(g => g.time), ...measured.flatMap(g => [g.stability, g.cost])]
  let goal = UNKNOWN
  if (report.incidents.length || (ready && ratings.some(m => m.eliminated.includes('studio')))) {
    goal = '실패'
  } else if (judges.size && (tests.some(m => m.verdict === '열세') ||
    groups.some(g => ['우세', '동률'].includes(g.time.verdict) && !g.time.met30))) {
    goal = '실패'
  } else if (tests.every(m => ['우세', '동률'].includes(m.verdict)) &&
    groups.every(g => g.time.met30 && g.cost.extraWon <= 0)) {
    goal = '달성'
  }
  return { goal, judges: judges.size, sampleIssues, quality, ...report }
}
