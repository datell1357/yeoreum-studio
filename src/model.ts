export type Cover = { source: 'work' | 'asset'; rel: string }
export type Project = {
  id: string
  title: string
  genre: string
  series_group: string | null
  episode_code: string | null
  relative: string
  summary: string
  updated_at: number
  covers: Cover[]
  final_video: string | null
  final_count: number
  final_mtime: number
  card_count: number
  asset_count: number
  slots: number[]
  documents: string[]
}
export type Prefs = {
  project: string | null
  document: string | null
  provider: string | null
  model: string | null
  bins: Record<string, string>
  whisper_model: string | null
  disabled_rules: string[]
}
export type Profile = {
  id: string
  name: string
  wiki_root: string
  assets_root: string
  works_root: string
  wiki_mode: string
  asset_server_url: string | null
  backup_dir: string | null
  active_rule_packs: string[]
  prefs: Prefs
}
export type Rule = {
  id: string
  title: string
  message: string
  severity: 'hard' | 'soft'
  override_policy: string
  scope: { steps: number[] }
  source_wiki: string | null
  auto_fix_hint: string | null
  check: { engine: string; op: string }
}
export type Pack = {
  pack_id: string
  pack_name: string
  version: string | number
  enabled: boolean
  description: string
  rel: string
  rules: Rule[]
}
export type ProfileItem = { id: string; name: string; active: boolean }
export type Upcoming = {
  id: string
  project: string | null
  title: string
  channel: string
  date: number
  status: string
}
export type Studio = {
  profile: Profile
  profiles: ProfileItem[]
  projects: Project[]
  packs: Pack[]
  wikiCount: number
  assetCount: number
  linkedFiles: number
  slots: string[]
  areas: string[]
  calendar: Upcoming[]
  error?: string | null
  revision: number
}
export type Boot = Studio | { profile: null; profiles: ProfileItem[]; error?: string }
export type Asset = {
  id: string
  rel: string
  work: string
  kind: 'image' | 'video' | 'audio'
  category: string
  bytes: number
  sha1: string | null
  sha256: string | null
  width: number | null
  height: number | null
  duration: number | null
  favorite: boolean
  mtime: number
}
export type WikiTitle = { rel: string; title: string; category: string; summary: string }
export type Hit = WikiTitle & {
  heading: string
  line: number
  excerpt: string
  decision: [number, string] | null
  neighbors: string[]
}
export type WikiContext = {
  l0: string
  l1: string
  l2: string
  read: string[]
  hits: Hit[]
  bounds: number[]
}
export type FileDoc = { rel: string; text: string; hash: string | null; mtime: number; readonly: boolean }
export type Editing = {
  project: string | null
  file: FileDoc
  body: string
  external?: FileDoc | 'missing'
  compare?: boolean
}
export type Exception = { id: string; reason: string; checked: boolean }
export type Issue = {
  id: string
  title: string
  message: string
  source: string | null
  hint: string | null
  severity: 'hard' | 'soft'
  can_override: boolean
}
export type Report = {
  issues: Issue[]
  rubrics: Issue[]
  overrides: string[]
  suggestion: string | null
  hard: number
  soft: number
  passed: boolean
}
export type Budget = {
  mode: 'manual' | 'auto' | 'unattended'
  epoch?: string
  stopped?: string | null
  remaining: string | null
  limit: string | null
  spent: string
  reserved: string
  pending: number
}
export type Log = {
  id: number
  kind: string
  file: string
  actor: string
  hash: string | null
  summary: string
  time: number
}
export type Addon = {
  id: string
  status: string
  version: string | null
  path: string | null
  custom: boolean
}
export type SidebarTab = '위키' | '에셋' | '규칙' | '캘린더'
export type SettingsTab = '작업 공간' | 'AI 연결' | '런타임 및 애드온'
export type Reference = { type: 'asset' | 'wiki'; rel: string; title: string; image?: boolean }
export type NewProject = {
  title: string
  summary: string
  area: string
  series: boolean
  parent: string | null
}
export type RawAction = { type: string; [option: string]: unknown }
export type Send = <T = void>(action: RawAction) => Promise<T>

export const STATUS = '상태.md'
export const DOCS = ['대본', '콘티', '샷리스트']
export const PROVIDERS: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  agy: 'AGY',
  openai: 'OpenAI API',
  anthropic: 'Anthropic API',
  google: 'Gemini API',
}
export const isAPI = (id: string) => ['openai', 'anthropic', 'google'].includes(id)
export const count = (n: number) => n.toLocaleString('ko-KR')
export const displayName = (s: string) => s.replace(/^\d{2}_/, '').replaceAll('_', ' ')
export const basename = (s: string) => s.split('/').at(-1) ?? s
export const stem = (s: string) => displayName(basename(s).replace(/\.(md|yaml|txt)$/i, ''))
export const titleOf = (p: Project) => [p.title, p.episode_code].filter(Boolean).join(' · ')
export const matches = (q: string, text: string) =>
  text.normalize('NFC').toLowerCase().includes(q.trim().normalize('NFC').toLowerCase())
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
export const bytes = (n: number) =>
  n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB'
const dates = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' })
const dateTimes = new Intl.DateTimeFormat('ko-KR', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})
export const date = (n: number) => dates.format(n)
export const dateTime = (n: number) => dateTimes.format(n)
export const textKey = (s: string) =>
  displayName(s.normalize('NFC'))
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase()
export function resolveDoc(p: Project, name: string) {
  return p.documents.find((f) => stem(f) === name) ?? p.documents.find((f) => stem(f).includes(name))
}
export const newDoc = (rel: string, body = ''): FileDoc => ({
  rel,
  text: body,
  hash: null,
  mtime: 0,
  readonly: false,
})
export function isDirty(d: Editing | null) {
  return !!d && (d.body !== d.file.text || !d.file.hash)
}
export function mergeUpdate(d: Editing, f: FileDoc): Editing {
  if (d.file.rel !== f.rel) return d
  if (d.file.hash === f.hash) return { ...d, external: undefined, compare: false }
  if (!isDirty(d) || f.text === d.body)
    return { ...d, file: f, body: f.text, compare: false, external: undefined }
  return { ...d, external: f }
}
export function chosenUpdate(d: Editing, choice: 'reload' | 'keep' | 'compare'): Editing {
  if (!d.external || d.external === 'missing') return d
  if (choice === 'compare') return { ...d, compare: !d.compare }
  if (choice === 'keep' && d.external.readonly) return d
  return { project: d.project, file: d.external, body: choice === 'reload' ? d.external.text : d.body }
}
export function layout(width: number, left: boolean, right: boolean) {
  const compact = width < 1280,
    wide = width >= 1440
  const rail = compact || (!wide && right) || !left
  const dock = wide && right
  return { rail, dock, drawer: !wide && right, stage: width - (rail ? 48 : 240) - (dock ? 320 : 0) }
}
export function listed(projects: Project[], q: string, mode: string, genre: string, sort: string) {
  const list = projects.filter(
    (p) =>
      (mode === '전체' || (mode === '시리즈') === !!p.series_group) &&
      (!genre || p.genre === genre) &&
      matches(q, [p.title, p.genre, p.episode_code, p.summary].join(' '))
  )
  if (sort === '이름순') list.sort((a, b) => titleOf(a).localeCompare(titleOf(b), 'ko', { numeric: true }))
  if (sort === '에셋순') list.sort((a, b) => b.asset_count - a.asset_count)
  return list
}
