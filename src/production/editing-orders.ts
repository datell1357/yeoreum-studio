import { fingerprint } from '../agent-checkpoint.ts'
import type { Session } from './session.ts'
import {
  actions,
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

const orders: Record<string, string> = {
  '/씬조립': 'timeline_assemble',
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
export const isOrder = (command: string) => Object.hasOwn(orders, command.split(/\s/)[0])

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
    draft.clips = assemble(source)
    if (!draft.clips.length || draft.clips.length > 64 || spans(draft.clips).frames > 86400)
      throw Error('씬별 확정 영상과 개수를 확인하세요.')
    if (source.some((r) => draft.clips.some((c) => c.take === r.id) && draftOnly(r.model))) draft.size = 480
    return {
      tool,
      scope,
      next: draft,
      title:
        '씬 순서로 ' +
        draft.clips.length +
        '컷을 조립합니다. 기존 타임라인의 구간, 음향과 자막도 바뀝니다.\n' +
        draft.clips
          .map((c) => {
            const s = source.find((r) => r.id === c.take)!
            return s.label + ' · ' + s.code + ' · ' + c.start + ' ~ ' + c.end + ' f'
          })
          .join('\n'),
    }
  }
  if (!draft.clips.length) throw Error('확정 영상을 먼저 조립하세요.')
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
        (product === 'exchange' ? ' 편집본에는 원본 파일 위치가 포함됩니다.' : ''),
    }
  }
  const args = /^\/(트림|발음교체) (\d{1,2}) (\d{1,5}) (\d{1,5})(?: ([^|]{1,300})\|([^|]{1,300}))?$/.exec(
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
    title += '\n이 구간만 남깁니다.'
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
