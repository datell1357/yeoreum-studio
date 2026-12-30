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
} from './model'
export function dispatcher(
  send: Send,
  state: Studio,
  project: Project | null,
  propose: (p: Proposal) => void
) {
  const id = project?.id
  return async function execute({ tool, args }: Call): Promise<unknown> {
    const { q, rel } = args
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
