import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Download } from 'lucide-react'
import { updateMonitor, type ReleaseCheck } from './app-update'
import { native } from './bridge'
import { IconButton } from './ui'
import { useStudio } from './workbench'

const updates = updateMonitor(
  () => invoke<ReleaseCheck>('check_update'),
  (version) => invoke<void>('open_update', { version }),
)

export function watchUpdates() {
  if (!native) return
  void updates.check('start')
  const focus = () => void updates.check('focus')
  window.addEventListener('focus', focus)
  const timer = window.setInterval(() => void updates.check('timer'), 60_000)
  return () => {
    window.removeEventListener('focus', focus)
    window.clearInterval(timer)
  }
}

export default function UpdateButton() {
  const { notice } = useStudio()
  const { current, latest, busy } = useSyncExternalStore(updates.subscribe, updates.snapshot)
  const label = latest ? '새 버전 ' + latest + ' 받기' : busy ? '업데이트 확인 중' : '업데이트 확인'
  return (
    <IconButton
      label={label}
      title={current ? label + ' · 지금 ' + current : label}
      className="app-update"
      data-available={!!latest}
      aria-busy={!!busy}
      disabled={!native || !!busy}
      onClick={() => void updates.press(notice)}
    >
      <Download key={latest} aria-hidden="true" />
      {latest && <i aria-hidden="true" />}
    </IconButton>
  )
}
