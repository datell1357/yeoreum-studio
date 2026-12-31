import { pad, verdicts, type Take } from './production.ts'
import type { Query } from './session.ts'

export type Media = { width: number; height: number; fps: number; duration: number }
export type Receipt = {
  submit: string | null
  draft?: boolean
  draftVersion?: number
  authScope: string | null
  node: string
  remote: string
  image: boolean | null
  state: string
  version: string
  model: string
  number: number | null
  scene: string
  ceiling: number | null
  settled: number | null
  resource: string | null
  results: number | null
  video?: Media | null
  take?: string | null
  code?: string
  method?: string
  qa?: Take['status']
  locked?: boolean
  created?: number
  received?: number
  issue?: string
  blocked?: string
  aspect?: string
  frames?: number
}
export const jobKey = (row: Receipt) => row.submit || [row.version, row.remote, row.node].join('/')
export const edition = (row: Receipt) => row.number == null ? '판본 미확인' : 'v' + pad(row.number)
export const needsLookup = (row: Receipt) =>
  !!row.submit && !row.draft && !row.take && !row.blocked && !!row.authScope &&
  (row.settled == null || !row.resource || (!row.image && !row.video))

export async function verifiedTake(query: Query, row: Receipt) {
  if (!row.take || !row.submit || row.blocked) throw new Error('일치하는 수령 기록을 확인하세요.')
  const found = await query<{ id: string; scene: string; version: string }>({
    op: 'connect', request: { kind: 'verify_receipt', submit: row.submit },
  })
  if (found.scene !== row.scene || found.version !== row.version || found.id !== row.take)
    throw new Error('수령 기록이 변경됐습니다. 목록을 새로 고치세요.')
  return found.id
}

export function jobStatus(row: Receipt) {
  if (row.blocked) return '기록 확인 필요'
  if (row.take) return row.locked ? '확정 잠금' : row.qa ? verdicts[row.qa] : '수령'
  if (!row.authScope) return '계정 범위 미확인'
  if (row.draft) return row.state === 'saved' ? '초안 저장됨' : '저장 확인 필요'
  if (row.state === 'failed') return '생성 실패 · 정산 확인'
  if (row.issue === 'cost_conflict') return row.image ? '비용 불일치' : '비용 불일치 · 규격 확인 필요'
  if (row.issue === 'cost_missing') return '실제 비용 미확인'
  if (row.settled != null)
    return row.image ? '시트 수령 대기' : row.video ? '영상 연결 대기' : '규격 확인 필요'
  if (row.state === 'succeeded') return '결과 대조 필요'
  if (!row.state || row.state === 'unknown') return '접수 확인 필요'
  return row.state === 'submitted' ? '접수됨' : '진행 중'
}

export function costText(row: Receipt) {
  if (row.draft) return '미제출 · 비용 예약 없음'
  const cap = row.ceiling == null ? '미확인' : row.ceiling + ' 크레딧'
  if (row.blocked) return '상한 ' + cap + ' · 원장 대조 필요'
  const usage = row.settled == null ? '전액 보류 · 실제 미확인' : '실제 ' + row.settled + ' 크레딧'
  return '상한 ' + cap + ' · ' + usage
}

export const filters = ['전체', '현재 씬', '미수령', '미정산', '초안', '검수 전', '수령 완료'] as const
export type Filter = (typeof filters)[number]
export function byFilter(rows: Receipt[], filter: Filter, scene: string) {
  switch (filter) {
    case '현재 씬': return rows.filter((r) => r.scene === scene)
    case '미수령': return rows.filter((r) => !r.draft && !r.take)
    case '미정산': return rows.filter((r) => !r.draft && (r.settled == null || r.blocked))
    case '초안': return rows.filter((r) => r.draft)
    case '검수 전': return rows.filter((r) => r.take && r.qa === 'pending')
    case '수령 완료': return rows.filter((r) => r.take)
    default: return rows
  }
}

export function summarize(rows: Receipt[]) {
  const summary = { drafts: 0, pending: 0, unreceived: 0, held: 0, spent: 0, unresolved: 0 }
  for (const r of rows) {
    if (r.draft) {
      summary.drafts++
      continue
    }
    if (!r.take) summary.unreceived++
    if (r.blocked || r.ceiling == null) summary.unresolved++
    else if (r.settled == null) {
      summary.pending++
      summary.held += r.ceiling
    } else summary.spent += r.settled
  }
  return summary
}
