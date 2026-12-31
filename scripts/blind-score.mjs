// 한 계획은 한 과제, 한 설정, 제품별 고정 조건이다. 순서는 각 회차의 runs 순서다.
export const PRODUCTS = ['studio', 'sume', 'shoty', 'cozyclay']
export const CRITICAL = ['outsideApproval', 'originalDamage', 'duplicateCharge', 'unauthorizedTransfer']
export const UNKNOWN = '미검증'
export class InputError extends Error {}
export function check(ok, message) {
  if (!ok) throw new InputError(message)
}
export function fields(value, keys, label) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k)),
  label + ' 항목을 확인하세요. ' + keys.join(', '))
}

const unique = list => new Set(list).size === list.length
const text = s => typeof s === 'string' && s.length > 0 && s.length <= 160 && s.trim() === s && !/[\p{C}]/u.test(s)
const amount = x => Number.isSafeInteger(x) && x >= 0
function sum(list) {
  if (list.includes(null)) return null
  const total = list.reduce((a, b) => a + b, 0)
  check(Number.isSafeInteger(total), '시간 또는 실비의 합계가 정수 범위를 초과합니다.')
  return total
}
const values = (rows, key) => rows.map(row => row[key])

function stats(raw) {
  const sorted = raw.filter(n => n !== null).sort((a, b) => a - b)
  const n = sorted.length
  const mid = Math.floor(n / 2)
  return { raw, n, median: n ? (sorted[mid] + sorted[Math.floor((n - 1) / 2)]) / 2 : null,
    min: sorted[0] ?? null, max: sorted.at(-1) ?? null }
}

export function validatePlan(plan) {
  fields(plan, ['task', 'mode', 'products', 'rounds'], '계획')
  check(['A', 'B', 'C', 'D', 'E'].includes(plan.task) && ['common', 'best'].includes(plan.mode),
    '과제 A~E와 common 또는 best를 선택하세요.')
  check(Array.isArray(plan.products) && plan.products.length >= 1 && plan.products.length <= 4, '제품 수를 확인하세요.')
  const ids = new Set()
  for (const p of plan.products) {
    fields(p, ['id', 'source', 'device', 'version', 'materials', 'model', 'quality', 'capWon', 'screened', 'files'], '제품')
    check(PRODUCTS.includes(p.id) && !ids.has(p.id), '제품 코드가 잘못됐거나 중복됐습니다.')
    ids.add(p.id)
    check(['direct', 'tool', 'history', 'substitute', 'unrun', 'blocked'].includes(p.source), '실행 경로를 확인하세요.')
    check([p.device, p.version, p.model, p.quality].every(s => s === null || text(s)), '제품 조건은 문자열 또는 null입니다.')
    check(p.materials === null || (typeof p.materials === 'string' && /^[a-f0-9]{64}$/.test(p.materials)), '소재 묶음 SHA-256을 확인하세요.')
    check(p.capWon === null || amount(p.capWon), '비용 상한을 확인하세요.')
    check(typeof p.screened === 'boolean' && Array.isArray(p.files) && p.files.every(text) &&
      (p.files.length === 0 || (p.screened && !['unrun', 'blocked'].includes(p.source) &&
        p.files.length === ({ B: 2, D: 3 }[plan.task] ?? 1))),
    '시청본 수와 영상·음성 식별 표시 사전 확인을 점검하세요. B는 2개, D는 3개, 그 외에는 1개입니다.')
  }
  check(ids.has('studio') && Array.isArray(plan.rounds), 'studio와 rounds 배열이 필요합니다.')
  const rounds = new Set()
  const people = new Map()
  for (const r of plan.rounds) {
    const auto = r?.group === 'auto'
    fields(r, ['id', 'group', auto ? 'window' : 'person', 'runs'], '회차')
    check(text(r.id) && /^[A-Z0-9_-]{1,32}$/.test(r.id) && !rounds.has(r.id), '회차 코드를 확인하세요. 중복은 허용하지 않습니다.')
    rounds.add(r.id)
    if (auto) check(text(r.window), '자동 측정 구간이 필요합니다.')
    else {
      check(['new', 'expert'].includes(r.group) && text(r.person) && /^P[0-9]{3,6}$/.test(r.person) &&
        (!people.has(r.person) || people.get(r.person) === r.group), '사람 그룹과 익명 작업자 번호를 확인하세요.')
      people.set(r.person, r.group)
    }
    check(Array.isArray(r.runs) && r.runs.length > 0 && r.runs.length <= ids.size, '회차별 실행 수를 확인하세요.')
    const seen = new Set()
    for (const run of r.runs) {
      fields(run, ['product', 'attempts'], '실행')
      const p = plan.products.find(p => p.id === run.product)
      check(p && !seen.has(p.id) && !['unrun', 'blocked'].includes(p.source), '미등록·미실행·중복 제품이 있습니다.')
      seen.add(p.id)
      check(Array.isArray(run.attempts) && run.attempts.length > 0, '시도 내역이 필요합니다.')
      for (const [i, attempt] of run.attempts.entries()) {
        const times = auto ? ['elapsedMs'] : ['workMs', 'assistMs', 'waitMs']
        fields(attempt, ['status', 'critical', 'costWon', ...times], '시도')
        check(['failed', 'rejected', 'accepted'].includes(attempt.status) &&
          (attempt.status !== 'accepted' || i === run.attempts.length - 1), '채택은 실행의 마지막 시도에서만 가능합니다.')
        check(Array.isArray(attempt.critical) && unique(attempt.critical) &&
          attempt.critical.every(k => CRITICAL.includes(k)), '중대 실패 목록을 확인하세요.')
        check([...times, 'costWon'].every(k => attempt[k] === null || amount(attempt[k])), '시간과 실비는 0 이상의 정수 또는 null입니다.')
      }
    }
  }
}

// 재시도는 새 표본이 아니다. 채택까지 든 시간과 실비에 실패·기각분을 더한다.
function trial(round, run) {
  const a = run.attempts
  const total = k => sum(values(a, k))
  const accepted = a.at(-1).status === 'accepted' && a.every(t => !t.critical.length)
  const rejected = a.filter(t => t.status === 'rejected' && !t.critical.length).length
  const failed = a.length - rejected - Number(accepted)
  const raw = { round: round.id, failed, rejected, accepted, costWon: total('costWon'),
    failureRate: (failed + rejected) / a.length }
  if (round.group === 'auto') return { ...raw, elapsedMs: total('elapsedMs') }
  const workMs = total('workMs'), assistMs = total('assistMs')
  return { ...raw, person: round.person, workMs, assistMs, waitMs: total('waitMs'), humanMs: sum([workMs, assistMs]) }
}

function summarize(rounds, product, auto) {
  const rows = rounds.flatMap(r => r.runs.filter(a => a.product === product.id).map(a => trial(r, a)))
  const total = k => sum(values(rows, k))
  const adopted = rows.filter(x => x.accepted).length
  const failed = total('failed'), rejected = total('rejected')
  const costWon = rows.length ? total('costWon') : null
  const metrics = auto ? ['elapsedMs'] : ['workMs', 'assistMs', 'humanMs', 'waitMs']
  const duration = Object.fromEntries(metrics.map(k => [k, stats(values(rows, k))]))
  const people = auto ? [] : Map.groupBy(rows, r => r.person)
  const byPerson = Object.fromEntries([...people].map(([person, group]) => {
    return [person, Object.fromEntries(metrics.map(k => [k, stats(values(group, k))]))]
  }))
  return {
    n: rows.length, adopted, failed, rejected, rows, ...duration, byPerson,
    costWon, perAdoptionWon: adopted && costWon !== null ? costWon / adopted : null,
    cost: stats(values(rows, 'costWon')), overCap: product.capWon !== null && rows.some(r => r.costWon > product.capWon),
    failureRate: rows.length ? (failed + rejected) / (adopted + failed + rejected) : null,
    failures: stats(values(rows, 'failureRate')),
  }
}

function compare(products, ready, metric, value = s => s[metric].median) {
  if (!ready || PRODUCTS.some(id => value(products[id]) === null)) return { verdict: UNKNOWN }
  const own = products.studio
  const others = PRODUCTS.slice(1).sort((a, b) => value(products[a]) - value(products[b]))
  const best = value(products[others[0]])
  const leaders = others.filter(id => value(products[id]) === best)
  const current = value(own)
  const overlap = others.some(id => own[metric].max >= products[id][metric].min && own[metric].min <= products[id][metric].max)
  // 세 경쟁 제품 중 하나와라도 범위가 겹치면 우세를 확정할 수 없다.
  const verdict = current === best ? '동률' : current > best ? '열세' : overlap ? UNKNOWN : '우세'
  return { verdict, leaders, best, current, overlap }
}

function measureGroup(plan, rounds, issues, auto) {
  const products = Object.fromEntries(plan.products.map(p => [p.id, summarize(rounds, p, auto)]))
  const all = Object.values(products)
  const reasons = [...issues]
  if (all.some(s => s.n < 5 || s.n !== rounds.length)) reasons.push('제품별 같은 회차 5회 미충족')
  const orders = rounds.map(r => values(r.runs, 'product'))
  if (!PRODUCTS.every(a => PRODUCTS.every(b => a === b || orders.some(order =>
    order.includes(a) && order.indexOf(a) < order.indexOf(b))))) reasons.push('제품 순서 교차 부족')
  if (all.some(s => s.overCap)) reasons.push('상한 초과')
  const ready = !reasons.length
  const completed = ready && all.every(s => s.adopted === s.n)
  const timeKnown = completed && all.every(s => auto
    ? s.elapsedMs.n === s.n && s.elapsedMs.min > 0
    : s.humanMs.n === s.n && s.humanMs.min > 0 && s.waitMs.n === s.n)
  const time = compare(products, timeKnown, auto ? 'elapsedMs' : 'humanMs')
  if (ready && !timeKnown) time.reason = completed ? '시간 미확인 또는 작업 시간 0' : '채택 없이 끝난 회차 포함'
  if (time.verdict === UNKNOWN && time.overlap) time.reason = '시간 범위 중첩'
  if (!auto && timeKnown) {
    time.savingPercent = (time.best - time.current) * 100 / time.best
    time.met30 = time.verdict === '우세' && time.current * 10 <= time.best * 7
  }
  const cost = compare(products, ready, 'cost', s => s.perAdoptionWon)
  if (cost.best !== undefined) cost.extraWon = cost.current - cost.best
  else if (ready) cost.reason = '실비 미확인 또는 채택본 없음'
  if (cost.verdict === UNKNOWN && cost.overlap) cost.reason = '비용 범위 중첩'
  const stability = compare(products, ready, 'failures', s => s.failureRate)
  if (stability.verdict === UNKNOWN && stability.overlap) stability.reason = '실패율 범위 중첩'
  return { reasons, orders, products, time, cost, stability }
}

export function measure(plan) {
  validatePlan(plan)
  const { task, mode, products, rounds } = plan
  const incidents = []
  for (const r of rounds) for (const run of r.runs) for (const [i, a] of run.attempts.entries()) {
    for (const reason of a.critical) incidents.push({ round: r.id, product: run.product, attempt: i + 1, reason })
  }
  const issues = []
  if (products.length !== 4) issues.push('네 제품 미충족')
  if (products.some(p => p.source !== 'direct')) issues.push('직접 수행 외 사례 포함')
  if (products.some(p => p.version === null || p.model === null)) issues.push('버전 또는 모델 미확인')
  for (const key of ['device', 'materials', 'quality', 'capWon', ...(mode === 'common' ? ['model'] : [])]) {
    if (products.some(p => p[key] === null || p[key] !== products[0][key])) issues.push(key + ' 미확인 또는 불일치')
  }
  if (incidents.length) issues.push('중대 실패')
  const human = Object.fromEntries(['new', 'expert'].map(g =>
    [g, measureGroup(plan, rounds.filter(r => r.group === g), issues, false)]))
  const automated = rounds.filter(r => r.group === 'auto')
  const automation = [...Map.groupBy(automated, r => r.window)].map(([window, group]) =>
    ({ window, ...measureGroup(plan, group, issues, true) }))
  const conditions = products.map(({ files, screened, ...condition }) => condition)
  return { task, mode, conditions, issues, incidents, human, automation }
}
