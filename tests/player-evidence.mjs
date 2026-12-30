import { serve, start, waitFor } from './extension-browser.mjs'
import { paths, read, sha } from './review-assets.mjs'
import { join } from 'node:path'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { build } from 'vite'
import assert from 'node:assert/strict'
const { root, work } = paths(process.argv[2])
const base = join(work, '05_검수')
const proof = join(
  base,
  readdirSync(base).find((p) => p.startsWith('검수_T001_'))
)
const m = read(join(proof, 'frames.json'))
assert.equal(m.b.length, 72)
const artifact = (
  await build({
    configFile: false,
    logLevel: 'error',
    build: {
      write: false,
      rollupOptions: {
        input: 'tests/player-check.jsx',
        output: { entryFileNames: 'check.js', assetFileNames: '[name][extname]' },
      },
    },
  })
).output
const route = '/' + randomUUID() + '/'
function frame(track, i) {
  const buffer = readFileSync(join(proof, track + String(i).padStart(5, '0') + '.png'))
  assert.equal(sha(buffer), m[track][i])
  return 'data:image/png;base64,' + buffer.toString('base64')
}
const server = await serve((req, res) => {
  const reject = () => {
    res.writeHead(404)
    res.end()
  }
  if (req.method !== 'GET' || !req.url.startsWith(route)) return reject()
  const path = req.url.slice(route.length)
  const send = (type, data) => {
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' })
    res.end(data)
  }
  if (!path) {
    const links = artifact
      .filter((r) => r.fileName.endsWith('.css'))
      .map((r) => '<link rel=stylesheet href="' + r.fileName + '">')
      .join('')
    return send(
      'text/html',
      '<!doctype html><meta charset=utf-8>' +
        links +
        '<main class="production" style="height:752px;width:912px;display:flex"></main><script type=module src="check.js"></script>'
    )
  }
  const resource = artifact.find((r) => r.fileName === path)
  if (resource)
    return send(path.endsWith('.css') ? 'text/css' : 'text/javascript', resource.code || resource.source)
  const match = /^(pair|thumb)\/(\d+(,\d+){0,47})$/.exec(path)
  if (!match) return reject()
  const ids = match[2].split(',').map(Number)
  if (ids.some((n) => n >= 72)) return reject()
  const strip = match[1] === 'thumb'
  const data = ids.map((index) => ({
    index,
    left: strip ? null : frame('a', index),
    right: frame(strip ? 's' : 'b', index),
  }))
  send('application/json', JSON.stringify(data))
})
const b = await start()
try {
  const p = await b.page(server.origin + route)
  const product = (await b.cdp('Browser.getVersion')).product
  assert.ok(await p.evaluate('navigator.userAgent.includes("HeadlessChrome")'))
  await b.cdp('Target.activateTarget', { targetId: p.targetId })
  await p.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 800,
    mobile: false,
    deviceScaleFactor: 1,
  })
  await waitFor(() =>
    p.evaluate(
      'document.visibilityState==="visible"&&document.querySelectorAll(".proof-sample img").length===30'
    )
  )
  await new Promise((r) => setTimeout(r, 400))
  const rows = await p.evaluate('window.playTrial()')
  assert.ok(!(await p.evaluate('window.loadError')))
  const end = rows.at(-1).ms
  const max = Math.max(
    ...rows.map(({ frame, pair }) => {
      const a = m.a.indexOf(pair[0]),
        b = m.b.indexOf(pair[1])
      assert.ok(a >= 0 && b >= 0)
      return Math.max(Math.abs(a - b), Math.abs(frame - a), Math.abs(frame - b))
    })
  )
  const proof = { product, rows, ms: end, count: rows.length, max }
  console.log('화면 밖 재생', product, rows.length + '쌍', end + 'ms', '최대 차이', max)
  writeFileSync(join(root, 'headless-player.json'), JSON.stringify(proof, null, 2))
  assert.ok(rows.length >= 68 && end >= 2800 && end <= 3500 && max <= 1)
} finally {
  await b.close()
  server.close()
}
