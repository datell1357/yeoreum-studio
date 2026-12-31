import { startProduction, current, rawKey } from '../src/production/production.ts'
import { makeBoard } from '../src/production/board.ts'
import { join, dirname } from 'node:path'
import { copyFileSync, constants, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

const [run, source] = process.argv.slice(2)
for (const name of [run, source]) assert.match(name, /^P3-[a-zA-Z0-9_-]{1,30}$/)
const dir = realpathSync('_검수/앱-' + run)
assert.equal(dirname(dir), realpathSync('_검수'))
const src = realpathSync('_검수/앱-' + source)
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
assert.ok(read(join(dir, 'create.json')).ok)
const stage = read(join(src, 'stage.json'))
assert.ok(stage.ok && stage.background)
const work = join(src, '봄날 작업실', '작품', '01_파도_우체국', '01화')
const input = realpathSync(join(work, dirname(stage.render.file), 'key_000047.png'))
assert.ok(input.startsWith(src + '/'))
const actual = join(dir, 'actual.png')
copyFileSync(input, actual, constants.COPYFILE_EXCL)
// Repeated pixel from an actual test frame to exercise flat-image rejection.
execFileSync('ffmpeg', [
  '-hide_banner',
  '-nostdin',
  '-v',
  'error',
  '-n',
  '-threads',
  '1',
  '-filter_threads',
  '1',
  '-i',
  actual,
  '-vf',
  'crop=2:2,scale=1:1,scale=96:54:flags=neighbor',
  '-frames:v',
  '1',
  '-threads',
  '1',
  join(dir, 'blank.png'),
])
const body = startProduction()
const shot = current(body).shot
Object.assign(shot, { platform: 'dreamina', web: false, model: 'local-fixture', mode: 'raw' })
shot.originals[rawKey(shot)] = '격리 시험'
writeFileSync(join(dir, 'orders.json.input'), JSON.stringify({ body, board: makeBoard(body) }), {
  flag: 'wx',
})
