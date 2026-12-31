import { invoke, isTauri } from '@tauri-apps/api/core'
import type { RawAction, Send } from './model'
export const native = isTauri()
export function client(profile?: string): Send {
  return async <T>(action: RawAction) => {
    if (!native) throw Error('Mac에서 여름스튜디오 앱을 열어 폴더를 선택하세요.')
    return invoke<T>('studio', { request: { profile: profile ?? null, action } })
  }
}

// A bounded queue keeps offscreen originals from blocking editing or exhausting image memory.
const pending = new Map<string, Promise<string>>()
const cache = new Map<string, string>()
const tasks: (() => void)[] = []
let busy = 0
function pump() {
  while (busy < 2 && tasks.length) {
    busy++
    tasks.shift()?.()
  }
}
export function preview(
  send: Send,
  profile: string,
  project: string | null,
  source: string,
  rel: string,
  stamp: number,
  large = false
) {
  const id = JSON.stringify([profile, project, source, rel, stamp, large])
  if (cache.has(id)) return Promise.resolve(cache.get(id)!)
  if (pending.has(id)) return pending.get(id)!
  const result = new Promise<string>((resolve, reject) => {
    tasks.push(() =>
      send<string>({ type: 'preview', project, source, rel, large })
        .then((value) => {
          if (!large) {
            if (cache.size >= 128) cache.delete(cache.keys().next().value!)
            cache.set(id, value)
          }
          resolve(value)
        }, reject)
        .finally(() => {
          pending.delete(id)
          busy--
          pump()
        })
    )
    pump()
  })
  pending.set(id, result)
  return result
}
