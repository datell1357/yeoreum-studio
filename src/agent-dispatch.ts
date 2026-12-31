import { editingOrder, editTools } from './production/editing-orders.ts'
import type { Session } from './production/session.ts'
import { direction, observeScene, instructions, observations } from './production/direction.ts'
import type { Call, Proposal } from './agent-loop.ts'
import {
  STATUS,
  type Addon,
  type Asset,
  type FileDoc,
  type Project,
  type Send,
  type Studio,
  type WikiContext,
} from './model.ts'
export function dispatcher(
  send: Send,
  state: Studio,
  project: Project | null,
  propose: (p: Proposal) => void,
  session?: () => Session
) {
  const id = project?.id
  return async function execute({ tool, args }: Call): Promise<unknown> {
    const { q, rel } = args
    if (editTools.includes(tool)) {
      const editor = session?.()
      if (!id || !editor) throw Error('열린 작품이 없습니다.')
      const plan = await editingOrder(args.text, editor)
      if (plan.tool !== tool) throw Error('편집 요청과 도구가 다릅니다.')
      propose({ tool: 'timeline_edit', text: args.text, scope: plan.scope })
      return {
        proposed: true,
        saved: false,
        approval: '작품별 실행 확인 대기',
        preview: plan.title.slice(0, 280),
      }
    }
    if (observations.includes(tool) || instructions.includes(tool)) {
      const editor = session?.()
      if (!id || !editor?.ready || editor.phase === 1 || editor.flags.current.busy)
        throw Error('제작 화면에서 사용할 수 있습니다.')
      const data = editor.latest.current,
        frame = editor.time.current()
      if (observations.includes(tool)) return observeScene(tool, data, frame, editor.allVersions)
      const plan = direction(args.text, data, frame)
      if (plan.tool !== tool) throw Error('제작 명령과 도구가 다릅니다.')
      propose({ tool: 'scene_edit', text: args.text, scene: plan.scene, cut: plan.cut })
      return {
        proposed: true,
        saved: false,
        approval: '사용자의 적용 확인 대기',
        preview: plan.title.slice(0, 280),
      }
    }
    switch (tool) {
      case 'wiki_l0_context':
        return (await send<WikiContext>({ type: 'context', project: id, query: { text: '' } })).l0
      case 'wiki_query':
        return (await send<WikiContext>({ type: 'context', project: id, query: { text: q } })).l1
      case 'wiki_read':
        return (await send<WikiContext>({ type: 'context', project: id, query: { focus: [rel] } })).l2
      case 'project_status_read': {
        if (!id) throw Error('열린 작품 없음')
        const d = await send<FileDoc>({ type: 'read', project: id, rel: STATUS })
        return { status: d.text.slice(0, 2400), truncated: d.text.length > 2400 }
      }
      case 'rule_list':
        return state.packs
          .filter((p) => state.profile.active_rule_packs.includes(p.pack_id))
          .flatMap((p) =>
            p.rules
              .filter((r) => !state.profile.prefs.disabled_rules.includes(p.pack_id + '.' + r.id))
              .map((r) => r.message)
          )
          .slice(0, 32)
      case 'project_list':
        return state.projects
          .slice(0, 40)
          .map(({ title, episode_code, genre }) => ({ title, episode_code, genre }))
      case 'asset_search':
        return (await send<Asset[]>({ type: 'assets', q, offset: 0 }))
          .slice(0, 12)
          .map((f) => ({ name: f.rel, category: f.category, kind: f.kind }))
      case 'asset_inspect': {
        const f = (await send<Asset[]>({ type: 'assets', q: rel, offset: 0 })).find((f) => f.rel === rel)
        if (!f) throw Error('파일 없음')
        return {
          name: f.rel,
          width: f.width,
          height: f.height,
          duration: f.duration,
          kind: f.kind,
          bytes: f.bytes,
        }
      }
      case 'budget_status':
        if (!id) throw Error('열린 작품 없음')
        return send({ type: 'budget', project: id })
      case 'addon_status':
        return (await send<Addon[]>({ type: 'probe' })).map(({ id, status }) => ({ id, status }))
      case 'project_create':
      case 'script_edit':
      case 'status_md_update':
        if (tool !== 'project_create' && !id) throw Error('열린 작품 없음')
        propose({ tool, title: args.title, text: args.text ?? args.summary })
        return { proposed: true, saved: false, approval: '직접 저장 대기' }
      default:
        throw Error('지원하지 않는 도구입니다.')
    }
  }
}
