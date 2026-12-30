import { fingerprint } from '../agent-checkpoint.ts'
import type { Session } from './session.ts'
import {
  actions,
  editProblem,
  splitAt,
  assemble,
  checkPatch,
  draftOnly,
  emptyAssembly,
  runTimeline,
  spans,
  type Assembly,
  type Catalog,
  type Product,
} from './timeline.ts'

import { cutCues, reviseCues } from './cues.ts'
const orders: Record<string, string> = {
  '/씬조립': 'timeline_assemble',
  '/분할': 'timeline_trim',
  '/구간자막': 'timeline_trim',
  '/트림': 'timeline_trim',
  '/외부편집': 'timeline_export_otio',
  '/가편집': 'timeline_render_ffmpeg',
  '/최종영상': 'timeline_render_ffmpeg',
  '/소명자료': 'copyright_md_export',
  '/발음교체': 'audio_pronunciation_repatch',
  '/전사대조': 'audio_stt_verify',
  '/일정': 'calendar_upsert',
}
export const editTools = Array.from(new Set(Object.values(orders)))
const products: Record<string, Product> = {
  '/가편집': 'preview',
  '/최종영상': 'final',
  '/외부편집': 'exchange',
  '/소명자료': 'evidence',
  '/전사대조': 'verify',
}
const normalize = (s: string) =>
  s
    .replace(/^(\d+)프레임에서 (?:컷을? )?(?:나눠|분할)(?:해|줘|해줘)?$/, '/분할 $1')
    .replace(/^(\d+)번 컷을? (\d+)부터 (\d+)까지 트림(?:해|해줘)?$/, '/트림 $1 $2 $3')
export const isOrder = (command: string) => Object.hasOwn(orders, normalize(command).split(/\s/)[0])

type Plan = { title: string; tool: string; scope: string; next?: Assembly; product?: Product; event?: object }
export async function editingOrder(command: string, session: Session): Promise<Plan> {
  if (
    !session.ready ||
    session.flags.current.busy ||
    session.phase !== 6 ||
    !isOrder(command) ||
    command.length > 730 ||
    /[\u0000-\u001f]/.test(command)
  )
    throw Error('06 타임라인에서 편집 명령을 확인하세요.')
  command = normalize(command)
  const data = session.latest.current
  const order = command.split(/\s/)[0],
    tool = orders[order]
  const q = session.query
  const draft = structuredClone(data.timeline ?? emptyAssembly(session.shot.aspect))
  if (order === '/일정') {
    const r = /^\/일정 (\d{4}-\d\d-\d\d) (\d\d:\d\d) ([^|]{1,50})\|([^|]{1,100})$/.exec(command)
    if (!r || !r[3].trim() || !r[4].trim())
      throw Error('일시, 채널, 제목을 확인하세요. /일정 2027-03-05 18:00 채널 | 제목')
    const date = new Date(r[1] + 'T' + r[2])
    const [y, m, d, h, min] = [...r[1].split('-'), ...r[2].split(':')].map(Number)
    if (
      !Number.isFinite(date.getTime()) ||
      date.getFullYear() !== y ||
      y < 2000 ||
      y > 2099 ||
      date.getMonth() !== m - 1 ||
      date.getDate() !== d ||
      date.getHours() !== h ||
      date.getMinutes() !== min
    )
      throw Error('현지 시각을 확인하세요.')
    const { stamp, events } = await q<{
      stamp: string
      events: { id: string; channel: string; date: number; title: string; status: string }[]
    }>({ op: 'schedule', request: { kind: 'list' } })
    const channel = r[3].trim(),
      title = r[4].trim()
    if (
      events.some(
        (e) =>
          e.channel === channel && e.date === date.getTime() && e.title === title && e.status === 'scheduled'
      )
    )
      throw Error('같은 일정이 이미 있습니다.')
    return {
      tool,
      scope: await fingerprint([command, stamp, data.current]),
      title:
        '일정 추가 · ' +
        r[1] +
        ' ' +
        r[2] +
        ' · ' +
        channel +
        ' · ' +
        title +
        '\n작품에 기록합니다. 자동 게시하지 않습니다.',
      event: {
        kind: 'upsert',
        stamp,
        event: { title, channel, date: date.getTime(), status: 'scheduled', notes: '' },
      },
    }
  }
  const source = (await runTimeline<Catalog>(q, 'catalog')).list
  const scope = await fingerprint([
    command,
    data.current,
    draft,
    session.rev,
    source,
    session.delivery.final?.hash,
  ])
  if (command === '/씬조립') {
    delete draft.cues
    delete draft.overlays
    draft.clips = assemble(source)
    if (!draft.clips.length || draft.clips.length > 512 || spans(draft.clips).frames > 86400)
      throw Error('씬별 확정 영상과 개수를 확인하세요.')
    if (source.some((r) => draft.clips.some((c) => c.take === r.id) && draftOnly(r.model))) draft.size = 480
    return {
      tool,
      scope,
      next: draft,
      title:
        '씬 순서로 ' +
        draft.clips.length +
        '컷을 조립합니다. 기존 타임라인의 구간, 음향, 자막, 효과와 겹침 영상을 초기화합니다.\n' +
        draft.clips
          .map((c) => {
            const s = source.find((r) => r.id === c.take)!
            return s.label + ' · ' + s.code + ' · ' + c.start + ' ~ ' + c.end + ' f'
          })
          .join('\n'),
    }
  }
  if (!draft.clips.length) throw Error('확정 영상을 먼저 조립하세요.')
  if (order === '/분할') {
    const match = /^\/분할 (\d{1,5})$/.exec(command)
    if (!match) throw Error('전체 영상의 분할 위치를 입력하세요. /분할 60')
    splitAt(draft, Number(match[1]))
    return {
      tool,
      scope,
      next: draft,
      title: match[1] + '프레임에서 컷을 나눕니다. 전체 길이와 원본 시각은 유지됩니다.',
    }
  }
  if (order === '/구간자막') {
    const m = /^\/구간자막 (?:(ko|en|ja) )?(\d{1,5}) (\d{1,5}) (.+)$/.exec(command)
    if (!m) throw Error('언어, 시작, 끝, 문구를 입력하세요. /구간자막 ko 60 80 한 구절만')
    const lang = m[1] === 'en' || m[1] === 'ja' ? m[1] : 'ko'
    draft.cues = reviseCues(draft.cues ?? cutCues(draft.clips), spans(draft.clips).frames, -1, {
      lang,
      start: +m[2],
      end: +m[3],
      text: m[4],
    })
    return {
      tool,
      scope,
      next: draft,
      title: '독립 자막 ' + lang + ' · ' + m[2] + ' ~ ' + m[3] + ' f (끝 제외) · ' + m[4],
    }
  }
  if (Object.hasOwn(products, command)) {
    const product = products[command]
    if (product === 'verify' && !session.delivery.final)
      throw Error('현재 편집판의 최종 영상을 먼저 출력하세요.')
    return {
      tool,
      scope,
      product,
      title:
        actions[product] +
        ' · ' +
        draft.clips.length +
        '컷 · ' +
        spans(draft.clips).frames +
        ' f · ' +
        draft.aspect +
        ' · ' +
        draft.size +
        'p\n현재 편집판을 저장하고 이 Mac에서 실행합니다.' +
        (product === 'exchange'
          ? ' 편집본에는 원본 파일 위치가 포함됩니다. 효과와 겹침 영상은 별도 상세편집 파일을 참조하세요.'
          : ''),
    }
  }
  const args = /^\/(트림|발음교체) (\d{1,3}) (\d{1,5}) (\d{1,5})(?: ([^|]{1,300})\|([^|]{1,300}))?$/.exec(
    command
  )
  if (!args || (order === '/트림') === !!args[5])
    throw Error('컷 번호와 원본의 시작, 끝 프레임을 순서대로 입력하세요.')
  const [index, start, end] = args.slice(2, 5).map(Number)
  const c = draft.clips[index - 1],
    s = source.find((v) => v.id === c?.take)
  if (!s || start < s.first || end > s.frames || end <= start) throw Error('원본 영상과 프레임을 확인하세요.')
  let title =
    index + '번 컷 · ' + s.label + ' · ' + s.code + ' · 원본 ' + start + ' ~ ' + end + ' f (끝 제외)'
  if (order === '/트림') {
    if (c.patches.some((p) => p.start < start || p.end > end))
      throw Error('교체한 음성이 구간 밖에 있습니다.')
    c.start = start
    c.end = end
    if (spans(draft.clips).frames > 86400) throw Error('타임라인 최대 길이는 60분입니다.')
    const problem = editProblem(draft)
    if (problem) throw Error(problem)
    title += '\n이 구간만 남깁니다. 독립 자막과 겹침 영상의 시각은 유지합니다.'
  } else {
    const patch = { start, end, word: args[5].trim(), reading: args[6].trim(), sound: null }
    const err = checkPatch(c, patch)
    if (err) throw Error(err)
    c.patches.push(patch)
    c.patches.sort((a, b) => a.start - b.start)
    title += '\n' + patch.word + ' → ' + patch.reading + ' · 렌더할 때 Mac 음성으로 교체합니다.'
  }
  return { tool, scope, title, next: draft }
}
