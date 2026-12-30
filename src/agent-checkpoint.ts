// Only evidence numbers and fingerprints belong in a checkpoint. Raw tool replies stay in memory.
export type Evidence = { no: number; tool: string; ok: boolean; digest: string }
export type Checkpoint = { version: 1; round: number; stalled: number; proof: Evidence[]; digest: string }
export async function fingerprint(value: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (n) =>
    n.toString(16).padStart(2, '0')
  ).join('')
}
export async function checkpoint(
  goal: string,
  round: number,
  stalled: number,
  proof: Evidence[]
): Promise<Checkpoint> {
  const data = { version: 1 as const, round, stalled, proof: proof.map((e) => ({ ...e })) }
  return { ...data, digest: await fingerprint([goal, data]) }
}
export async function verifyCheckpoint(goal: string, value: Checkpoint) {
  if (
    value.version !== 1 ||
    !Number.isSafeInteger(value.round) ||
    !Number.isSafeInteger(value.stalled) ||
    value.round < 1 ||
    value.stalled < 0 ||
    value.stalled > 4 ||
    value.proof.length > 16
  )
    return false
  if (
    value.proof.some(
      (p, i) => p.no !== i + 1 || typeof p.ok !== 'boolean' || !/^[a-f0-9]{64}$/.test(p.digest)
    )
  )
    return false
  return value.digest === (await checkpoint(goal, value.round, value.stalled, value.proof)).digest
}
