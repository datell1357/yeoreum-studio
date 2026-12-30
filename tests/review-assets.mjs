import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync, realpathSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
export const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
export function paths(run) {
  assert.match(run || '', /^P3-[a-zA-Z0-9_-]{1,32}$/)
  const root = realpathSync('_검수/앱-' + run)
  assert.equal(dirname(root), realpathSync('_검수'))
  const studio = join(root, '봄날 작업실')
  const work = join(studio, '작품', '01_파도_우체국', '01화')
  const assets = join(studio, '에셋'),
    wiki = join(studio, '위키')
  const stage = read(join(root, 'stage.json'))
  assert.ok(stage.ok && stage.background && read(join(root, 'restore.json')).ok)
  const preview = realpathSync(join(work, stage.render.file))
  assert.ok(preview.startsWith(root + '/'))
  const fixtures = join(root, 'fixtures')
  const inbox = join(root, '수신함')
  mkdirSync(inbox, { recursive: true })
  for (const f of [inbox, fixtures, work, assets, wiki])
    assert.equal(realpathSync(f).normalize('NFC'), f.normalize('NFC'))
  return { root, work, assets, wiki, studio, preview, fixtures, inbox, db: join(root, 'studio.sqlite') }
}
export function media(paths) {
  const { preview, fixtures } = paths
  const video = join(fixtures, '비교.mp4')
  const image = join(dirname(preview), 'key_000047.png')
  const short = join(fixtures, '짧은영상.mp4')
  for (const [dest, filter] of [
    [video, 'hflip'],
    [short, 'trim=duration=1.75,fps=30,setpts=PTS+0.25/TB'],
  ]) {
    if (!existsSync(dest))
      execFileSync(
        'ffmpeg',
        [
          '-v',
          'error',
          '-n',
          '-nostdin',
          '-cpucount',
          '1',
          '-threads',
          '1',
          '-filter_threads',
          '1',
          '-i',
          preview,
          '-vf',
          filter,
          '-fps_mode',
          'passthrough',
          '-an',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '17',
          '-threads',
          '1',
          dest,
        ],
        { timeout: 20000 }
      )
  }
  assert.notEqual(sha(readFileSync(preview)), sha(readFileSync(video)))
  return { video, image, short }
}
