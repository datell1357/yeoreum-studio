// 같은 입력·위치·시각을 동봉 도구로 처리한다. 편집기 저장·재개와 구분한다.
import fs from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { root, fresh, take, trial, save, hash, flags, readFile, encode, probe } from './competitor-local.mjs'

const [task, index] = process.argv.slice(2)
assert(['B', 'C'].includes(task))
const files = task === 'B' ? [join(root, '_검수/7단계/광고입력/회전.mp4')]
  : ['촬영 시험.mp4', '다음 약속.mp4'].map(n => take('s6reg01', n))
if (task === 'C') assert.deepEqual(files.map(hash), [
  '86b5cac0ac699fa37b38c06e304972c97b89f8f4ce69d443a13783bdb18c9619',
  '70babd3813a1f36cafdaf3d0d2f96f13662c73817148e6fa3dc22f0570a68f52',
])
const dir = fresh(task, index)
const { run, finish } = trial(dir, files)
const write = (name, data) => save(join(dir, name), data)
const read = name => fs.readFileSync(join(dir, name), 'utf8')
const tracks = task === 'B' ? [
  ['kor', '1\n00:00:00,500 --> 00:00:14,500\n여름스튜디오\n'],
] : [
  ['kor', '1\n00:00:00,000 --> 00:00:00,958\n안녕하세요.\n\n2\n00:00:00,958 --> 00:00:04,000\n오늘은 날씨가 나쁩니다.\n'],
  ['eng', '1\n00:00:00,000 --> 00:00:00,958\nHello.\n\n2\n00:00:00,958 --> 00:00:04,000\nThe weather is bad today.\n'],
]
const details = { task, index, directDesktop: false, outputs: {}, passed: false }
function verify(name, w, h) {
  const file = name + '.mp4'
  const streams = probe(run, file)
  details.outputs[name] = streams
  const [video] = streams
  assert.deepEqual([video.width, video.height, video.avg_frame_rate, +video.nb_read_frames],
    [w, h, '24/1', task === 'C' ? 96 : 360])
  assert.equal(streams.filter(s => s.codec_name === 'mov_text').length, tracks.length)
  tracks.forEach(([lang, value], i) => {
    const label = name + '-' + lang + '.srt'
    run('sume', 'extract-' + label, [...flags, ...readFile(file), '-map', '0:s:' + i, '-c:s', 'srt', label])
    assert.equal(read(label).replaceAll('\r', '').trim(), value.trim())
  })
}
function spot() {
  const [v] = probe(run, files[0])
  assert.deepEqual([v.avg_frame_rate, +v.nb_read_frames], ['24/1', 360])
  for (const [name, w, h] of [['vertical', 480, 854], ['horizontal', 854, 480]]) {
    const filter = 'scale=' + w + ':' + h + ':force_original_aspect_ratio=decrease:force_divisible_by=2,' +
      'pad=' + w + ':' + h + ':(ow-iw)/2:(oh-ih)/2,setsar=1'
    run('sume', name, [...flags, ...readFile(files[0]), ...readFile('kor.srt'), '-vf', filter,
      '-map', '0:v:0', '-map', '0:a:0?', '-map', '1:s:0', ...encode,
      '-c:s', 'mov_text', '-metadata:s:s:0', 'language=kor', '-disposition:s:0', 'default', name + '.mp4'])
    verify(name, w, h)
  }
}
function interview() {
  const cut = [
    '[0:v]split=2[v1][v2]', '[0:a]asplit=2[a1][a2]',
    '[v1]trim=end_frame=23,setpts=PTS-STARTPTS[v3]',
    '[v2]trim=start_frame=43:end_frame=116,setpts=PTS-STARTPTS[v4]',
    '[a1]atrim=end_sample=46000,asetpts=PTS-STARTPTS[a3]',
    '[a2]atrim=start_sample=86000:end_sample=232000,asetpts=PTS-STARTPTS[a4]',
    '[v3][v4]concat=n=2:v=1:a=0,settb=1/24,setpts=N[main]',
    '[a3][a4]concat=n=2:v=0:a=1[a]',
  ].join(';')
  const overlay = [
    '[1:v]trim=end_frame=20,scale=168:298:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,settb=1/24,setpts=N+36[pip]',
    "[main][pip]overlay=x='(W-w)/2+W*0.19':y='(H-h)/2+H*0.08':eof_action=pass:repeatlast=0:enable='between(n,36,55)'[v]",
  ].join(';')
  for (const name of ['speech', 'insert']) {
    const insert = name === 'insert'
    const plan = name + '.txt'
    write(plan, insert ? cut + ';' + overlay : cut)
    const inputs = insert ? files : files.slice(0, 1)
    const sources = [...inputs, 'kor.srt', 'eng.srt'].flatMap(readFile)
    run('sume', name, [...flags, ...sources, '-filter_complex', read(plan),
      '-map', insert ? '[v]' : '[main]', '-map', '[a]',
      '-map', inputs.length + ':s:0', '-map', (inputs.length + 1) + ':s:0',
      '-r', '24', ...encode, '-c:s', 'mov_text', '-metadata:s:s:0', 'language=kor',
      '-metadata:s:s:1', 'language=eng', '-disposition:s:0', 'default', name + '.mp4'])
    verify(name, 480, 854)
  }
}
try {
  for (const [lang, data] of tracks) write(lang + '.srt', data)
  if (task === 'C') interview()
  else spot()
  details.passed = true
} finally { finish(details) }
