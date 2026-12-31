import { FPS, listScenes, type Production } from './production.ts'
import type { Pose } from './scene-types.ts'

export type Rail = '고정' | '전진' | '후진' | '횡이동' | '상승'
export type Change =
  | { key: 'lens' | 'light'; value: number }
  | { key: 'rail'; value: Rail }
  | { key: 'composition'; value: string }
  | { key: 'pose'; value: Pose; actor?: number }
  | { key: 'frames'; value: number; relative: boolean; direction: number }
  | { key: 'volume'; value: number | 'unmute'; original: boolean }

type Target = {
  kind: 'scene' | 'clip'
  indices: number[]
  cut?: number | 'all' | 'last'
}
type Order = { target: Target; change: Change }
const ordinals = ['첫', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉', '열']
const ordinal = (s: string) => {
  const word = s.replace(/번째$|번$|째$/, '').replace(/^둘$/, '두').replace(/^셋$/, '세').replace(/^넷$/, '네')
  return /^\d+$/.test(word) ? Number(word) : ordinals.indexOf(word) + 1
}
function integer(n: number, min: number, max: number, field: string) {
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw Error(field + ' 범위는 ' + min + '~' + max + '입니다.')
  return n
}

// 숫자와 단위가 모두 붙은 앞부분만 읽는다. 뒤에 남는 글자는 다음 규칙이 전부 소비해야 한다.
function selector(text: string, body: Production, rows: ReturnType<typeof listScenes>, prior?: Target) {
  const prefix = /^(?:타임라인|편집판|편집본)(?:에서|의|은|는)?/.exec(text)
  let rest = text.slice(prefix?.[0].length ?? 0)
  const group = /^(첫|앞의?|뒤의?|마지막)(두|세|네|다섯|여섯|일곱|여덟|아홉|열|\d+)개?(씬|장면|컷|클립)/.exec(rest)
  if (group) {
    const [, side, amount, unit] = group
    const n = ordinal(amount)
    const count = /^(컷|클립)$/.test(unit) ? body.timeline?.clips.length ?? 0 : rows.length
    integer(n, 1, count, '대상 수')
    const last = /뒤|마지막/.test(side) ? count : n
    rest = (last - n + 1) + '~' + last + '번' + unit + rest.slice(group[0].length)
  }
  if (prior?.kind === 'scene' && prior.cut === undefined && !prefix && /^각(?:씬|장면)/.test(rest)) {
    return { target: prior, rest: rest.replace(/^각(?:씬|장면)[은는을를의]?/, '') }
  }
  let kind: Target['kind'] | undefined
  const ranges: [string, string][] = []
  function endpoint(input: string) {
    const m = /^(씬|장면|컷|클립)?(b\d{2}-s\d{2}|\d+(?:번째|번|째)?|첫(?:번째|째)?|(?:두|세|네|다섯|여섯|일곱|여덟|아홉|열)번째|둘째|셋째|넷째|마지막|현재|지금|전체|모든)(씬|장면|컷|클립)?/.exec(input)
    if (!m) return
    const [, lead, value, tail] = m
    const next = input.slice(m[0].length)
    if (!lead && !tail && /^(?:초|프레임|f|mm|밀리|%|퍼센트|배우|인물|\.\d)/.test(next)) return
    if (lead && tail) throw Error('씬과 컷 번호를 나눠 적어 주세요.')
    const unit = lead || tail
    const code = value.startsWith('b')
    if (unit || code) {
      const found = unit === '컷' || unit === '클립' ? 'clip' : 'scene'
      if ((kind && kind !== found) || (code && found !== 'scene'))
        throw Error('촬영할 씬과 편집할 컷은 지시를 나눠 주세요.')
      kind = found
    }
    rest = next
    return value
  }
  let first = endpoint(rest)
  while (first) {
    let last = first
    const between = /^(부터|~|-|에서(?=[^,;\n.]{1,14}까지))/.exec(rest)
    if (between) {
      const end = endpoint(rest.slice(between[0].length))
      if (!end || (['부터', '에서'].includes(between[0]) && !rest.startsWith('까지')))
        throw Error('범위의 시작과 끝을 적어 주세요. 예) 1번 씬부터 3번 씬까지')
      const suffix = /^까지(?:의?(씬|장면|컷|클립))?/.exec(rest)
      if (suffix) {
        const unit = suffix[1]
        if (unit) {
          const type = unit === '컷' || unit === '클립' ? 'clip' : 'scene'
          if (kind && kind !== type) throw Error('씬과 컷 번호를 나눠 적어 주세요.')
          kind = type
        }
        rest = rest.slice(suffix[0].length)
      }
      last = end
    }
    ranges.push([first, last])
    const join = /^(?:과|와|하고|이랑|랑|및|,|·)/.exec(rest)
    first = join && !between ? endpoint(rest.slice(join[0].length)) : undefined
  }
  // ‘1번 씬 35mm, 2번은 50mm’처럼 뒤 값이 대상을 분명히 할 때만 단위를 이어받는다.
  if (!kind && !prefix && prior && prior.cut === undefined && ranges.length === 1 &&
      /^\d+번[은는](?:렌즈|초점거리|카메라|조명|구도|길이|원음|음량|음소거|무음|\d+(?:\.\d+)?(?:mm|밀리|초|프레임))/.test(text))
    kind = prior.kind
  if (!kind) return
  const scene = kind === 'scene'
  if (prefix && scene) throw Error('타임라인은 씬 대신 컷 번호로 지정하세요.')
  const count = scene ? rows.length : body.timeline?.clips.length ?? 0
  if (!count) throw Error(scene ? '작품에 씬이 없습니다.' : '06 타임라인에서 먼저 컷을 조립하세요.')
  function position(token: string) {
    let n = ordinal(token)
    if (token.startsWith('b')) n = rows.findIndex((v) => v.code === token.toUpperCase()) + 1
    if (token === '마지막') n = count
    if (token === '현재' || token === '지금') {
      if (!scene) throw Error('현재 컷은 번호로 지정하세요.')
      n = rows.findIndex((v) => v.shot.id === body.current) + 1
    }
    return integer(n, 1, count, scene ? '씬 번호' : '타임라인 컷 번호')
  }
  const indices = new Set<number>()
  for (const [a, b] of ranges) {
    const all = /^(?:모든|전체)$/.test(a) && a === b && ranges.length === 1
    const start = all ? 1 : position(a)
    const end = all ? count : position(b)
    if (end < start) throw Error('작은 번호부터 순서대로 범위를 적어 주세요.')
    for (let i = start - 1; i < end; i++) {
      if (indices.has(i)) throw Error('같은 대상을 두 번 지정했습니다.')
      indices.add(i)
    }
  }
  const target: Target = { kind, indices: [...indices] }
  const cut = scene && /^(?:의|은|는|에서는|에선|에서|에)?(첫(?:번째)?|두번째|세번째|마지막|\d+번?|각|모든|전체)컷/.exec(rest)
  if (cut) {
    target.cut = cut[1] === '마지막' ? 'last' : /^(각|모든|전체)$/.test(cut[1]) ? 'all' : ordinal(cut[1])
    rest = rest.slice(cut[0].length)
  }
  rest = rest.replace(/^(?:에서는|에서|에선|에는|에도|만|은|는|의|을|를|에|도)?(?:모두|각각|전부|전체|각(?=\d))?/, '')
  return { target, rest: rest.replace(/^,/, '').trimStart() }
}

const rails: Record<string, Rail> = {
  고정: '고정', 고정샷: '고정', 전진: '전진', 달리인: '전진', 후진: '후진', 달리아웃: '후진',
  횡이동: '횡이동', 트럭: '횡이동', 상승: '상승', 크레인업: '상승',
}
const poses: [RegExp, Pose][] = [
  [/^손을?내밀(?:기|게|도록|는동작)/, 'reach'],
  [/^걷(?:기|게|도록|는동작)/, 'walk'],
  [/^(?:뛰|달리)(?:기|게|도록|는동작)/, 'run'],
  [/^(?:서기|서게|서도록|세워|세우)/, 'stand'],
  [/^(?:앉기|앉게|앉도록|앉혀|앉히)/, 'sit'],
]
function action(s: string): { change: Change; rest: string } {
  function read(m: RegExpExecArray, change: Change) {
    return { change, rest: s.slice(m[0].length) }
  }
  const volume = /^(?:(원음|원본소리|소리|오디오|음량|볼륨)(?:의?음량|볼륨)?[을를은는]?)?(음소거(?:해제|풀어|풀(?=고))?|무음(?:해제)?|꺼|끄(?=고)|켜|틀어|\d+(?:%|퍼센트))/.exec(s)
  if (volume && (volume[1] || /^(?:음소거|무음)/.test(volume[2]))) {
    const v = volume[2]
    const value = /^\d/.test(v) ? integer(parseInt(v), 0, 150, '원음 음량(%)')
      : /해제|풀|켜|틀어/.test(v) ? 'unmute' : 0
    return read(volume, { key: 'volume', value, original: volume[1]?.startsWith('원') ?? false })
  }
  const duration = /^(?:(?:컷)?(?:길이|시간|지속시간|분량)[을를은는도]?)?(?:각각)?(\d+(?:\.\d{1,3})?)(초|프레임|f)(?:씩)?(?:(으?로)?((?:더)?(?:늘려|늘리|줄여|줄이|연장|단축|짧게|길게)))?/.exec(s)
  if (duration) {
    const [, n, unit, to, verb] = duration
    const value = Number(n) * (unit === '초' ? FPS : 1)
    if (!Number.isInteger(value)) throw Error('24fps에서 딱 맞는 초 수나 정수 프레임을 적어 주세요.')
    const direction = !verb ? 0 : /늘|연장|길게/.test(verb) ? 1 : -1
    return read(duration, {
      key: 'frames', value: integer(value, 1, 1440, '컷 길이(프레임)'), relative: !!verb && !to, direction,
    })
  }
  const lens = /^(?:카메라[의는를]?)?(?:(렌즈|초점거리|화각)[을를은는도]?)?(\d+)(mm|밀리미터|밀리)?(?:렌즈)?/i.exec(s)
  if (lens && (lens[1] || lens[3]))
    return read(lens, { key: 'lens', value: integer(+lens[2], 8, 300, '렌즈(mm)') })
  const light = /^(?:조명|빛)(?:의?강도|밝기)?[을를은는]?(\d+(?:\.\d{1,3})?)/.exec(s)
  if (light) {
    if (+light[1] > 12) throw Error('조명 강도는 0~12로 입력하세요.')
    return read(light, { key: 'light', value: +light[1] })
  }
  const dolly = /^카메라[를는]?(앞으로(?:밀어|밀(?=고)|이동)|뒤로(?:빼|이동))/.exec(s)
  if (dolly) return read(dolly, { key: 'rail', value: dolly[1].startsWith('앞') ? '전진' : '후진' })
  const rail = /^(카메라(?:의?움직임|이동|무빙)?[를을는은]?)?(고정샷|고정|달리인|달리아웃|전진|후진|횡이동|트럭|상승|크레인업)/.exec(s)
  if (rail && (rail[1] || rail[2] !== '고정')) return read(rail, { key: 'rail', value: rails[rail[2]] })
  const composition = /^(?:(?:카메라)?(?:구도|프레이밍|샷)[을를은는]?)?(클로즈업(?:샷)?|전신샷?|상반신샷?|미디엄와이드|와이드샷?|미디엄샷|롱샷|풀샷)/.exec(s)
  if (composition) return read(composition, { key: 'composition', value: composition[1].replace('미디엄와이드', '미디엄 와이드') })
  const who = /^(?:(?:(\d+)번(?:배우|인물)|(?:배우|인물)(?:(\d+)번?|한명)?)[이가은는를을의]?)?(?:(?:동작|자세|행동|포즈)[을를은는]?)?/.exec(s)!
  for (const [pattern, value] of poses) {
    const pose = pattern.exec(s.slice(who[0].length))
    if (pose) {
      const actor = who[1] || who[2]
      return {
        change: { key: 'pose', value, actor: actor ? integer(+actor, 1, 12, '배우 번호') : undefined },
        rest: s.slice(who[0].length + pose[0].length),
      }
    }
  }
  throw Error('바꿀 항목과 값을 확인하세요. 예) 렌즈를 50mm로, 길이는 3초로')
}

// 검색으로 일치한 부분만 뽑지 않는다. 부정, 조건, 모르는 어미가 남으면 지시 전체가 무효다.
export function parseOrders(text: string, body: Production): Order[] {
  if (!text.trim() || text.length > 1000) throw Error('지시를 1~1,000자로 적어 주세요.')
  let s = text.normalize('NFC').toLowerCase().trim()
    .replace(/[ \t]+/g, ' ').replace(/(?<!\d) | (?!\d)/g, '')
    .replace(/～/g, '~').replace(/，/g, ',')
  if (/말고|하지마|지말|아니|않|제외|빼고|대신|경우|만약|거나|또는|대로|금지/.test(s))
    throw Error('부정이나 조건이 있는 지시는 적용하지 않습니다. 바꿀 대상과 값만 적어 주세요.')
  const rows = listScenes(body)
  const orders: Order[] = []
  let target: Target | undefined
  while (s) {
    const found = selector(s, body, rows, target)
    if (found) {
      target = found.target
      s = found.rest
    }
    if (!target) throw Error('씬이나 타임라인 컷 번호부터 적어 주세요. 예) 1~3번 씬, 첫 번째 컷')
    const { change, rest } = action(s)
    if (target.kind === 'clip' && change.key !== 'volume')
      throw Error('타임라인 컷은 원음만 조절합니다. 촬영 설정은 씬 번호를 적어 주세요.')
    if (target.kind === 'scene' && change.key === 'volume')
      throw Error('원음을 바꿀 타임라인 컷 번호를 적어 주세요.')
    orders.push({ target, change })
    if (/^\.\d/.test(rest) && /\d$/.test(s.slice(0, s.length - rest.length)))
      throw Error('숫자의 단위와 소수 자릿수를 확인하세요.')
    const tail = /^(?:으로|로)?(?:바꿔|바꾸(?=고)|맞춰|맞추(?=고)|설정|변경|조정|통일|수정|처리|만들어|만들(?=고)|잡아|잡(?=고)|찍어|찍(?=고))?(?:해|하(?=고)|시켜|시키(?=고))?(?:줘요?|주세요|주시(?=고)|주(?=고))?/.exec(rest)![0]
    if (change.key === 'volume' && tail.includes('찍')) throw Error('편집 컷에는 원음 설정만 적어 주세요.')
    s = rest.slice(tail.length)
    if (/^[.!。]?$/.test(s)) break
    const join = /^(?:고,?|한(?:다음|뒤)에?|에(?=길이|조명|렌즈|카메라)|[,;·.。]|[\r\n]+|그리고|다음으로)(?:[\r\n]+)?(?:그리고)?/.exec(s)
    if (join) s = s.slice(join[0].length)
    else if (!tail.endsWith('로')) throw Error('해석하지 못한 표현이 있습니다. 지시를 쉼표로 구분해 주세요.')
    if (!s) throw Error('마지막 지시를 마저 적어 주세요.')
  }
  return orders
}
