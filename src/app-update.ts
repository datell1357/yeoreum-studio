export type ReleaseCheck = {
  current: string
  latest: string | null
  status: 'ok' | 'missing' | 'failed'
}

type State = { current: string; latest: string | null; busy: 'check' | 'open' | null }
type Notice = (message: string, error?: boolean) => void

// One session per main window, independent of the selected workspace.
export function updateMonitor(read: () => Promise<ReleaseCheck>, open: (version: string) => Promise<void>) {
  let state: State = { current: '', latest: null, busy: null }
  let checkedAt: number | undefined
  const listeners = new Set<() => void>()
  function change(next: Partial<State>) {
    state = { ...state, ...next }
    listeners.forEach((notify) => notify())
  }

  async function check(reason: 'start' | 'focus' | 'timer' | 'manual', notice?: Notice) {
    if (state.busy) return
    const now = Date.now()
    const gap = reason === 'manual' ? 0 : reason === 'focus' ? 600_000 : 3_600_000
    if (checkedAt !== undefined && now >= checkedAt && now - checkedAt < gap) return
    checkedAt = now
    change({ busy: 'check' })
    try {
      const { current, latest, status } = await read()
      if (status === 'ok') {
        change({ current, latest })
        notice?.(latest ? '새 버전 ' + latest + ' · 한 번 더 누르면 받기' : '최신 버전 ' + current)
      } else {
        // A temporary outage must not hide an already verified release.
        change({ current })
        notice?.(status === 'missing' ? '아직 공개된 업데이트를 찾을 수 없습니다.' : '업데이트 확인 실패 · 잠시 후 다시 시도하세요.', true)
      }
    } catch {
      notice?.('업데이트를 확인하지 못했습니다. 연결을 확인하세요.', true)
    } finally {
      change({ busy: null })
    }
  }

  async function press(notice: Notice) {
    if (state.busy) return
    const { latest } = state
    if (!latest) return check('manual', notice)
    change({ busy: 'open' })
    try {
      await open(latest)
      notice(latest + ' 다운로드를 브라우저에 요청했습니다.')
    } catch {
      notice('다운로드 링크를 열지 못했습니다. 다시 시도하세요.', true)
    } finally {
      change({ busy: null })
    }
  }

  return {
    check,
    press,
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
