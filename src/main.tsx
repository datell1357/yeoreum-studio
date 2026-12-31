import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { client, native } from './bridge'
import { errorText, type Boot } from './model'
import { Busy } from './ui'
import Welcome from './Welcome'
import './base.css'
import Studio from './Studio'
import { watchUpdates } from './UpdateButton'

document.documentElement.classList.add('m-enter')
setTimeout(() => document.documentElement.classList.add('m-enter-done'), 700)

function App() {
  useEffect(watchUpdates, [])
  const [state, setState] = useState<Boot | null>(native ? null : { profile: null, profiles: [] })
  useEffect(() => {
    if (native)
      void client()<Boot>({ type: 'boot' })
        .then(setState)
        .catch((e) => setState({ profile: null, profiles: [], error: errorText(e) }))
  }, [])
  if (!state)
    return (
      <div className="loading" id="main" role="status">
        <img src="/studio.png" width="96" height="96" alt="여름스튜디오" />
        <Busy>작품과 위키를 읽는 중</Busy>
      </div>
    )
  if (!state.profile) return <Welcome profiles={state.profiles} error={state.error} onReady={setState} />
  return <Studio key={state.profile.id} initial={state} activate={setState} />
}
createRoot(document.getElementById('root')!).render(<App />)
