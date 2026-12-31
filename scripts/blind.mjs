import { createHash } from 'node:crypto'
import {
  chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, readSync, readdirSync, renameSync, writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { check, CRITICAL, fields, InputError, PRODUCTS, validatePlan } from './blind-score.mjs'
import { draw, evaluate, viewer } from './blind-review.mjs'
import { inspectSamples, remux } from './blind-media.mjs'

const root = resolve(import.meta.dirname, '..')
const json = value => JSON.stringify(value, null, 2) + '\n'
const save = (path, data) => writeFileSync(path, data, { flag: 'wx', mode: 0o600, flush: true })

// 파일 선택 범위는 프로젝트의 시험 자료뿐이다. 경로 구성요소의 링크도 허용하지 않는다.
function local(path, directory = false) {
  const parts = relative(root, resolve(path)).split(sep)
  check(['_검수', '_작업'].includes(parts[0].normalize('NFC')) &&
    parts.every(p => p && !p.startsWith('.') && !/[:\\\p{C}]/u.test(p)), '프로젝트 내부 시험 경로를 사용하세요.')
  let current = root
  for (const [i, part] of parts.entries()) {
    current = join(current, part)
    const stat = lstatSync(current)
    check(directory || i < parts.length - 1 ? stat.isDirectory() : stat.isFile() && stat.nlink === 1,
      '링크나 특수 파일은 허용되지 않습니다.')
  }
  return current
}

function read(path, action) {
  const fd = openSync(local(path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    check(stat.isFile() && stat.nlink === 1 && stat.size, '비었거나 연결된 파일입니다.')
    return action(fd, stat.size)
  } finally {
    closeSync(fd)
  }
}

function digest(path) {
  return read(path, fd => {
    const hash = createHash('sha256')
    const data = Buffer.allocUnsafe(256 * 1024)
    for (let n; (n = readSync(fd, data, 0, data.length, null));) hash.update(data.subarray(0, n))
    return hash.digest('hex')
  })
}

// JSON.parse가 덮어 버리는 중복 키(이스케이프 표기 포함)도 거절한다.
export function parse(text) {
  let data
  try { data = JSON.parse(text) } catch { throw new InputError('JSON 형식이 올바르지 않습니다.') }
  const stack = []
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/gu)) {
    if (token === '{') stack.push(new Set())
    else if (token === '}') stack.pop()
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1))
      check(!stack.at(-1).has(key), 'JSON 항목이 중복됐습니다.')
      stack.at(-1).add(key)
    }
  }
  return data
}

function load(path, max = 4 * 1024 * 1024) {
  check(path.endsWith('.json'), 'JSON 파일을 지정하세요.')
  return read(path, (fd, size) => {
    check(size <= max, 'JSON 파일 크기를 확인하세요.')
    return parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(fd)))
  })
}

function sourcePath(base, name) {
  check(!name.startsWith('/') && !name.split('/').some(p => p.startsWith('.') || !p) &&
    !/[:\\]/.test(name) && /\.mp4$/i.test(name), '계획 폴더 아래의 상대 MP4 경로만 사용하세요.')
  return local(join(base, name))
}

export function prepare(input) {
  const base = dirname(local(input))
  const plan = load(input)
  const key = draw(plan)
  const { samples, ballot, guide } = viewer(plan, key)
  const paths = new Set()
  for (const p of plan.products) for (const file of p.files) {
    const path = sourcePath(base, file)
    const stat = lstatSync(path)
    const id = stat.dev + '/' + stat.ino
    check(!paths.has(id), '같은 시청 원본을 중복 등록할 수 없습니다.')
    paths.add(id)
  }
  const folder = mkdtempSync(join(base, 'blind-'))
  const admin = join(folder, 'private')
  const staged = join(admin, 'pending')
  for (const dir of [admin, staged, join(folder, 'responses')]) mkdirSync(dir, { mode: 0o700 })
  const files = {}
  for (const sample of samples) {
    const product = plan.products.find(p => p.id === key.mapping[sample.id])
    for (const [i, name] of sample.files.entries()) {
      const original = sourcePath(base, product.files[i])
      const before = lstatSync(original, { bigint: true })
      const output = join(staged, name)
      const info = remux(original, output)
      const after = lstatSync(sourcePath(base, product.files[i]), { bigint: true })
      check(['dev', 'ino', 'size', 'ctimeNs'].every(k => before[k] === after[k]), '시청 원본이 변경됐습니다.')
      chmodSync(output, 0o600)
      files[name] = { ...info, sha256: digest(output) }
    }
    // 정답표에도 원래 파일명과 경로를 남기지 않는다.
    product.files = sample.files
  }
  save(join(staged, 'guide.txt'), guide)
  save(join(staged, 'ballot.json'), json(ballot))
  const keyPath = join(admin, 'key.json')
  save(keyPath, json({ key, plan, files }))
  save(join(admin, 'checksum.json'), json(digest(keyPath)))
  // 도중 실패 시 검증을 통과하지 않은 파일이 viewer에 나타나지 않는다.
  renameSync(staged, join(folder, 'viewer'))
  return relative(root, folder)
}

export function score(folder) {
  const dir = local(folder, true)
  const admin = join(dir, 'private')
  const keyPath = join(admin, 'key.json')
  check(digest(keyPath) === load(join(admin, 'checksum.json')), '정답표가 변경됐습니다.')
  const { plan, key, files } = load(keyPath, 8 * 1024 * 1024)
  validatePlan(plan)
  const { samples, ballot, guide } = viewer(plan, key)
  const names = samples.flatMap(s => s.files)
  fields(files, names, '시청본')
  const view = local(join(dir, 'viewer'), true)
  const entries = readdirSync(view)
  check(entries.length === names.length + 2 && entries.every(n => names.includes(n) || ['guide.txt', 'ballot.json'].includes(n)),
    '시청자 폴더에 누락 또는 추가 파일이 있습니다.')
  for (const name of names) check(digest(join(view, name)) === files[name].sha256, '시청본이 변경됐습니다.')
  for (const [name, expected] of [['guide.txt', guide], ['ballot.json', json(ballot)]]) {
    check(digest(join(view, name)) === createHash('sha256').update(expected).digest('hex'),
      '시청자 안내나 응답 원본이 변경됐습니다. 응답은 사본에 작성하세요.')
  }
  const box = local(join(dir, 'responses'), true)
  const submissions = readdirSync(box).sort()
  check(submissions.length <= 1000, '심사자 번호 범위를 초과했습니다.')
  const ballots = submissions.map(name => load(join(box, name), 8192))
  return evaluate(plan, key, ballots, inspectSamples(plan.task, samples, files))
}

export function template() {
  const products = PRODUCTS.map(id => ({ id, source: 'direct', device: null, version: null, materials: null,
    model: null, quality: null, capWon: null, screened: false, files: [] }))
  const rounds = ['new', 'expert', 'auto'].map((group, i) => ({
    id: 'R' + (i + 1), group, ...(group === 'auto' ? { window: '측정 시작부터 끝까지' } : { person: 'P00' + (i + 1) }),
    runs: PRODUCTS.map(product => ({ product, attempts: [{ status: 'accepted', critical: [], costWon: null,
      ...(group === 'auto' ? { elapsedMs: null } : { workMs: null, assistMs: null, waitMs: null }) }] })),
  }))
  return { task: 'A', mode: 'common', products, rounds }
}

const help = `프로젝트 루트에서 실행합니다. 모든 자료는 _검수 또는 _작업 아래에 둡니다.
  node scripts/blind.mjs template _검수/계획.json    새 입력 예시 저장 (경로 생략 시 표준 출력)
  node scripts/blind.mjs prepare _검수/계획.json     새 평가 폴더 생성
  node scripts/blind.mjs score _검수/blind-XXXXXX    응답 검증 및 관리자용 결과 JSON 출력
  node scripts/blind.mjs measure _검수/계획.json     영상·응답 없이 측정 기록만 집계

한 계획에는 과제 A~E 중 하나와 설정 common(동일 모델) 또는 best(각 앱 최선) 하나를 기록합니다.
제품별 고정 기기·버전·소재 묶음 SHA-256(소문자)·모델·요구 품질·실비 상한(원)을 적습니다.
모델을 쓰지 않으면 none, 모르는 값은 null입니다. 직접 수행은 direct, 번들 단독은 tool,
이력은 history, 대체 소재는 substitute, 미실행은 unrun, 원격·창 제어 등 제약은 blocked입니다.
files에는 계획 파일 기준 상대 MP4 경로를 적습니다. B는 세로와 가로, D는 1~3회, 나머지는 한 편입니다.
제품명·개인정보·워터마크가 화면과 음성에 없음을 직접 확인한 뒤에만 screened를 true로 설정하세요.
내장 도구로 H.264와 선택 AAC를 복사합니다. 별도 자막은 화면에 포함하세요.
준비할 때 계획이 확정됩니다. 영상 파일 목록이 없는 제품도 시간·비용 집계는 가능합니다.

예시 회차는 실제 기록으로 교체하세요. 기록이 없으면 rounds를 빈 배열로 둡니다.
회차 id는 고유한 대문자·숫자·밑줄·붙임표, runs는 실제 순서입니다. 새 사용자(new)와 숙련자(expert)는
익명 person(P001 등)별 조작 workMs, 보조 assistMs, 대기 waitMs를 적습니다. 자동(auto)은 구간 window와
elapsedMs만 적습니다. 모든 시간은 밀리초, costWon은 실제 지출 원 단위이며 미확정은 null입니다.
attempts에 실패(failed)·기각(rejected)부터 채택(accepted)까지 빠짐없이 적습니다. 중대 실패 critical은
승인 외 유입, 원본 손상, 중복 결제, 무단 전송 순서로 ${CRITICAL.join(', ')}입니다.

시청자에게는 viewer만 제공합니다. 공통 기준과 수정 지시는 식별 정보를 빼고 따로 제시하세요.
각 심사자에게 고유한 J 세 자리 번호를 배정하고 작성한 ballot.json 사본을 responses에 다른 이름으로 둡니다.
private은 관리자 전용입니다. score는 원본과 제출 자료를 수정하지 않으며 무응답 항목은 미검증입니다.
각 그룹에서 네 제품을 5회 이상 같은 조건으로 비교하고 모든 쌍의 선후 순서를 교차하세요.
품질 우세는 해당 항목에서 유효 심사자 전원이 단독 선호한 경우로 제한합니다.
사람 시간은 조작과 보조의 합계 중앙값, 비용은 실패를 포함한 지출을 채택 수로 나눈 값,
안정성은 전체 시도 중 실패·기각 비율로 비교합니다. 범위가 겹치면 우세로 판정하지 않습니다.`

if (import.meta.main) {
  try {
    const [command, input, ...extra] = process.argv.slice(2)
    check(!extra.length, '명령 인수를 확인하세요.')
    if (command === 'template' && input) {
      local(dirname(input), true)
      check(input.endsWith('.json'), '새 JSON 경로를 지정하세요.')
      save(input, json(template()))
    } else if (command === 'template') process.stdout.write(json(template()))
    else if (command === 'prepare' && input) console.log(prepare(input))
    else if (command === 'score' && input) process.stdout.write(json(score(input)))
    else if (command === 'measure' && input) process.stdout.write(json(evaluate(load(input))))
    else if ((!command || command === '--help') && !input) console.log(help)
    else throw new InputError('node scripts/blind.mjs --help 로 사용법을 확인하세요.')
  } catch (e) {
    console.error(e instanceof InputError ? e.message : '파일 경로, 권한, 형식과 내장 도구를 확인하세요.')
    process.exitCode = 1
  }
}
