import { startProduction, current, rawKey } from '../src/production/production.ts'
import { makeBoard, checkBoard } from '../src/production/board.ts'
import { realpathSync, writeFileSync, readFileSync, copyFileSync, symlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
const [run, mode] = process.argv.slice(2)
assert.match(run, /^P3-s6[a-z0-9]+$/)
assert(['live', 'video'].includes(mode))
const dir = realpathSync('_검수/앱-' + run)
assert.equal(dirname(dir), realpathSync('_검수'))
const created = JSON.parse(readFileSync(join(dir, 'create.json'), 'utf8'))
assert(created.ok && created.background)
const body = startProduction()
const shot = current(body).shot
const live = mode === 'live'
Object.assign(shot, {
  platform: 'dreamina',
  web: false,
  model: live ? 'seedance_2.5_draft' : 'local-fixture',
  aspect: '9:16',
  mode: 'raw',
})
shot.cuts[0].frames = 96
shot.originals[rawKey(shot)] = live
  ? '이른 아침 햇살이 비치는 창가. 하얀 도자기 잔 위로 가느다란 수증기가 오른다. 고정 카메라, 4초, 대사 없음.'
  : '격리 시험'
const board = makeBoard(body)
writeFileSync(join(dir, 'orders.json.input'), JSON.stringify({ body, board }), { flag: 'wx' })
console.log(checkBoard(board))
if (!live) {
  const sub = '봄날 작업실/작품/01_파도_우체국/01화/03_테이크'
  const dst = join(dir, sub)
  const src = realpathSync(join('_검수/앱-P3-s4tail30', sub))
  copyFileSync(join(src, '긴테이크.mp4'), join(dst, '길이불일치.mp4'), 1)
  symlinkSync(join(src, '긴테이크.mp4'), join(dst, '링크.mp4'))
  for (const [file, source] of [
    ['결과A', '인사 & 손짓'],
    ['결과B', '다음 약속'],
  ]) {
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-nostdin',
      '-n',
      '-threads',
      '1',
      '-stream_loop',
      '1',
      '-i',
      join(src, source + '.mp4'),
      '-an',
      '-vf',
      'setpts=N/(24*TB)',
      '-r',
      '24',
      '-frames:v',
      '96',
      '-c:v',
      'libx264',
      '-threads',
      '1',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      join(dst, file + '.mp4'),
    ])
  }
  copyFileSync(join(dst, '결과A.mp4'), join(dst, '원본복제.mp4'), 1)
}
