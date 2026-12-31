// 0은 예비 시험, 1~5는 교차 회차. Desktop에 연결하거나 앱을 실행하지 않는다.
import { join } from 'node:path'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { root, hash, save, trial, fresh, take, flags, readFile, encode, probe } from './competitor-local.mjs'

const index = process.argv[2]
const files = ['인사 & 손짓.mp4', '오늘 날씨.mp4', '다음 약속.mp4'].map(n => take('s4cmp30', n))
const manifest = JSON.parse(fs.readFileSync(join(root, '_검수/앱-P3-s4cmp30/입력자료.json')))
assert.deepEqual(files.map(hash), manifest.movies.map(m => m.hash))
const dir = fresh('A', index)
const { run, finish } = trial(dir, files)
const details = { task: 'A', index, directDesktop: false, passed: false }
const write = (name, data) => save(join(dir, name), data)
const read = name => fs.readFileSync(join(dir, name), 'utf8')
const cue = '1\n00:00:02,500 --> 00:00:03,333\n한 구절만\n'
const shoty = () => {
  const review = { html: '<strong>한 구절만</strong>',
    overlays: [{ kind: 'subtitle', start: 60 / 24, end: 80 / 24, text: '한 구절만' }] }
  write('cue.json', review)
  const result = JSON.parse(run('shoty', 'critique', ['critique', '--stdin'], read('cue.json')))
  write('critique.json', result)
  details.critique = result.passed ?? result.result?.passed ?? null
}
const sume = () => {
  const recipe = [
    '[0:v]trim=start_frame=12:end_frame=56,setpts=PTS-STARTPTS[v0]',
    '[1:v]trim=end_frame=72,setpts=PTS-STARTPTS[v1]',
    '[2:v]trim=end_frame=48,setpts=PTS-STARTPTS[v2]',
    '[0:a]atrim=start_sample=24000:end_sample=112000,asetpts=PTS-STARTPTS[a0]',
    '[1:a]atrim=end_sample=144000,asetpts=PTS-STARTPTS[a1]',
    'anullsrc=r=48000:cl=stereo,atrim=end_sample=96000[a2]',
    '[v0][v1][v2]concat=n=3:v=1:a=0,scale=480:854,setsar=1[v]',
    '[a0][a1][a2]concat=n=3:v=0:a=1[a]',
  ].join(';')
  write('cut.txt', recipe)
  write('caption.srt', cue)
  run('sume', 'cut', [...flags, ...files.flatMap(readFile), '-filter_complex', read('cut.txt'),
    '-map', '[v]', '-map', '[a]', '-r', '24', ...encode, 'base.mp4'])
  run('sume', 'mux', [...flags, ...readFile('base.mp4'), ...readFile('caption.srt'),
    '-map', '0:v', '-map', '0:a', '-map', '1:s', '-c', 'copy', '-c:s', 'mov_text',
    '-metadata:s:s:0', 'language=kor', '-disposition:s:0', 'default', 'A.mp4'])
  run('sume', 'roundtrip', [...flags, ...readFile('A.mp4'), '-map', '0:s:0', '-c:s', 'srt', 'reopened.srt'])
  details.streams = probe(run, 'A.mp4')
  assert.equal(read('reopened.srt').replaceAll('\r', '').trim(), cue.trim())
  assert.equal(details.streams[0].nb_read_frames, '164')
  assert.equal(details.streams[0].avg_frame_rate, '24/1')
  assert.equal(details.streams[2].codec_name, 'mov_text')
  details.passed = true
}
try {
  for (const test of Number(index) % 2 ? [shoty, sume] : [sume, shoty]) {
    try { test() } catch (e) {
      console.error(test.name, e.message)
      process.exitCode = 1
    }
  }
} finally { finish(details) }
