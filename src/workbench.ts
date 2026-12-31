import { createContext, useContext } from 'react'
import type {
  Studio,
  Budget,
  Project,
  Editing,
  Asset,
  Send,
  SidebarTab,
  Reference,
  SettingsTab,
  NewProject,
  WikiTitle,
  Report,
  Exception,
} from './model'
export type Dialog =
  | { kind: 'schedule'; backup?: boolean; event?: string }
  | { kind: 'settings'; tab: SettingsTab }
  | { kind: 'create'; seed?: Partial<NewProject> }
  | { kind: 'file'; wiki: boolean; rule?: boolean }
  | { kind: 'asset'; item: Asset }
  | { kind: 'budget' | 'profiles' | 'connect' | 'palette' | 'history' }
  | { kind: 'confirm'; title: string; note: string; action: string; run: () => void; destructive?: boolean }
export type Toolset = {
  budget: Budget | null
  syncDocument: () => Promise<void>
  state: Studio
  send: Send
  titles: WikiTitle[]
  active: Project | null
  selected: Project | null
  doc: Editing | null
  tab: SidebarTab
  changeTab: (next: SidebarTab, work?: string) => void
  dockOpen: boolean
  inspect: (project?: Project) => void
  open: (p: Project, rel?: string) => void
  home: () => void
  wiki: (rel: string, line?: number) => void
  draft: (project: string | null, rel: string, body: string) => void
  modal: (d: Dialog | null) => void
  notice: (s: string, bad?: boolean) => void
  fail: (e: unknown) => void
  update: (s: Studio) => void
  refresh: () => Promise<void>
  apply: (s: string) => void
  mention: (r: Reference) => void
  assetScope: string
  setAssetScope: (title: string) => void
  report: Report | null
  check: (op?: 'inspect' | 'judge' | 'correct', exceptions?: Exception[], value?: string) => Promise<void>
  checking: boolean
  save: () => Promise<void>
  saving: boolean
  merge: (choice: 'keep' | 'compare' | 'reload') => void
  guard: (run: () => void) => void
  mark: (p: Project) => void
}
export const Workbench = createContext<Toolset | null>(null)
export function useStudio() {
  const state = useContext(Workbench)
  if (!state) throw Error('작업 공간을 확인하세요.')
  return state
}
