// Same player and real extracted images. Only the file transport is supplied by the local fixture.
import React from 'react'
import { createRoot } from 'react-dom/client'
import { ReviewPlayer } from '../src/production/ReviewPlayer'
import { Workbench } from '../src/workbench'
import { ProductionContext } from '../src/production/session'
import '../src/base.css'
import '../src/production/workspace.css'
import '../src/production/review.css'
const meta = { id: 'video', left: 72, right: 72, count: 72, blocking: null, proof: 'test' }
const subject = {
  take: { kind: 'video', width: 768, height: 432, code: 'T001' },
  version: { number: 3, preview: { width: 768, height: 432 }, refs: [] },
}
async function query({ op, request }) {
  if (op !== 'take' || request.kind !== 'images') throw Error('지정된 검수 자료가 아닙니다.')
  const path = './' + (request.strip ? 'thumb' : 'pair') + '/' + request.frames.join(',')
  const response = await fetch(path)
  if (!response.ok) throw Error('표본이 없습니다.')
  return await response.json()
}
const fail = () => {
  window.loadError = true
}
createRoot(document.querySelector('main')).render(
  <Workbench.Provider value={{ fail }}>
    <ProductionContext.Provider value={{ query }}>
      <ReviewPlayer meta={meta} subject={subject} notes={[]} reload={fail} />
    </ProductionContext.Provider>
  </Workbench.Provider>
)
const hash = async (uri) => {
  const bytes = Uint8Array.from(atob(uri.split(',')[1]), (c) => c.charCodeAt(0))
  const value = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(value), (b) => b.toString(16).padStart(2, '0')).join('')
}
window.playTrial = async () => {
  const pair = document.querySelector('.proof-pair')
  const rows = []
  for (let i = 0; i < 12; i++) await new Promise((resolve) => requestAnimationFrame(resolve))
  const epoch = performance.now()
  const seen = () => {
    const frame = Number(pair.dataset.frame)
    const images = Array.from(pair.querySelectorAll('.compare-source'))
    if (
      images.length === 2 &&
      frame !== rows.at(-1)?.frame &&
      images.every(
        (im) =>
          im.currentSrc === im.src &&
          im.complete &&
          im.naturalWidth > 0 &&
          im.getBoundingClientRect().width > 250
      )
    ) {
      rows.push({
        frame,
        ms: Math.round(performance.now() - epoch),
        bytes: images.map((im) => im.currentSrc),
      })
    }
  }
  seen()
  document.querySelector('.proof-play').click()
  await new Promise((ok, bad) => {
    function tick() {
      seen()
      if (rows.at(-1)?.frame === 71) return ok()
      if (performance.now() - epoch > 8300) return bad(Error('재생 시간 초과'))
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  return await Promise.all(
    rows.map(async ({ frame, ms, bytes }) => ({ frame, ms, pair: await Promise.all(bytes.map(hash)) }))
  )
}
