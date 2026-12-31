import { editTools } from './production/editing-orders.ts'
import { instructions, observations } from './production/direction.ts'
import {
  checkpoint,
  fingerprint,
  verifyCheckpoint,
  type Checkpoint,
  type Evidence,
} from './agent-checkpoint.ts'

export type Call = { tool: string; args: Record<string, string> }
export type Receipt = { no: number; tool: string; ok: boolean; result: unknown }
export type Proposal = {
  tool: 'project_create' | 'status_md_update' | 'script_edit' | 'scene_edit' | 'timeline_edit'
  scope?: string
  scene?: string
  cut?: string
  text: string
  title?: string
}
export type ConversationLine = {
  role: 'user' | 'assistant' | 'notice'
  body: string
  at: number
  proof?: Checkpoint
  proposals?: Proposal[]
}
type Options = {
  goal: string
  ask: (receipts: Receipt[], round: number) => Promise<unknown>
  execute: (call: Call) => Promise<unknown>
  observe: (receipt: Receipt, snapshot: Checkpoint) => void
  stopped: () => boolean
}
const tools: Record<string, string[]> = {
  ...Object.fromEntries(observations.map((key) => [key, []])),
  ...Object.fromEntries([...instructions, ...editTools].map((key) => [key, ['text']])),
  wiki_l0_context: [],
  wiki_query: ['q'],
  wiki_read: ['rel'],
  rule_list: [],
  project_list: [],
  project_status_read: [],
  asset_search: ['q'],
  asset_inspect: ['rel'],
  budget_status: [],
  addon_status: [],
  project_create: ['title', 'summary'],
  status_md_update: ['text'],
  script_edit: ['text'],
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function parseCall(value: unknown): Call {
  if (
    !record(value) ||
    typeof value.tool !== 'string' ||
    !Object.hasOwn(tools, value.tool) ||
    Object.keys(value).some((k) => !['tool', 'args'].includes(k))
  )
    throw Error('허용하지 않은 도구 요청입니다.')
  const args = value.args ?? {},
    keys = tools[value.tool]
  if (
    !record(args) ||
    Object.keys(args).some((k) => !keys.includes(k)) ||
    keys.some(
      (k) =>
        typeof args[k] !== 'string' ||
        (!(args[k] as string).trim() && k !== 'summary') ||
        (args[k] as string).length > (k === 'text' ? 64000 : 512)
    )
  )
    throw Error('도구 입력값을 확인할 수 없습니다.')
  return { tool: value.tool, args: args as Record<string, string> }
}
export function validReceipts(checked: unknown, proof: Evidence[]) {
  const verified = new Set(proof.filter((r) => r.ok).map((r) => r.no))
  return (
    Array.isArray(checked) &&
    new Set(checked).size === checked.length &&
    checked.length === verified.size &&
    checked.every((n) => Number.isSafeInteger(n) && verified.has(n)) &&
    (!proof.length || proof.at(-1)!.ok)
  )
}
export async function runAgent(options: Options) {
  const receipts: Receipt[] = [],
    proof: Evidence[] = [],
    seen = new Set<string>()
  let stalled = 0,
    snapshot: Checkpoint | undefined
  const guard = () => {
    if (options.stopped()) throw Error('요청을 중지했습니다.')
  }
  for (let round = 1; round <= 17; round++) {
    guard()
    if (snapshot && !(await verifyCheckpoint(options.goal, snapshot)))
      throw Error('검증 기록이 바뀌어 중단했습니다.')
    const response = await options.ask(
      receipts.map((r) => ({ ...r })),
      round
    )
    guard()
    if (
      !record(response) ||
      ['calls', 'done', 'handoff', 'incomplete'].filter((k) => Object.hasOwn(response, k)).length !== 1
    )
      throw Error('응답 형식이 올바르지 않습니다.')
    if ('done' in response) {
      if (
        typeof response.done !== 'string' ||
        !response.done.trim() ||
        !validReceipts(response.checked, proof)
      )
        throw Error('확인되지 않은 결과 번호가 있어 완료 처리를 거절했습니다.')
      return { body: response.done, verified: true, proof: snapshot }
    }
    if ('handoff' in response || 'incomplete' in response) {
      const note = response.handoff ?? response.incomplete
      if (typeof note !== 'string' || !note.trim()) throw Error('설명이 없는 미완료 응답입니다.')
      return { body: note, verified: false, proof: snapshot }
    }
    if (!Array.isArray(response.calls) || response.calls.length + proof.length > 16)
      throw Error('도구 호출은 한 요청에 최대 16개입니다.')
    const batch = response.calls.map(parseCall)
    let progress = false
    for (const call of batch) {
      guard()
      let result: unknown,
        ok = true
      try {
        result = await options.execute(call)
        if (result == null) throw Error('결과 없음')
      } catch {
        ok = false
        result = '실패했습니다. 나머지 요청은 실행하지 않았습니다.'
      }
      guard()
      const digest = await fingerprint([call, result])
      if (ok && !seen.has(digest)) {
        progress = true
        seen.add(digest)
      }
      const no = proof.length + 1
      const receipt = { no, tool: call.tool, ok, result }
      receipts.push(receipt)
      proof.push({ no, tool: call.tool, ok, digest })
      snapshot = await checkpoint(options.goal, round, stalled, proof)
      options.observe(receipt, snapshot)
      if (!ok) break
    }
    stalled = progress ? 0 : stalled + 1
    if (stalled >= 4) throw Error('네 번 연속 새로운 결과가 없어 멈췄습니다.')
  }
  throw Error('응답 횟수 한도에 도달했습니다.')
}
