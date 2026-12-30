// Only combine native application test previews with local, file-only Korean speech.
import { execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import {
  realpathSync,
  copyFileSync,
  constants,
  existsSync,
  statSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
const [run, kind, origin] = process.argv.slice(2)
const root = realpathSync('_검수')
function dir(key) {
  assert.match(key, /^P3-[a-z0-9_-]{1,32}$/)
  const path = realpathSync(join(root, '앱-' + key))
  assert.equal(dirname(path), root)
  const t = JSON.parse(readFileSync(join(path, 'create.json')))
  assert.ok(t.ok && t.background)
  return path
}
const base = dir(run)
function safe(parent, ...parts) {
  const path = join(parent, ...parts)
  assert.equal(realpathSync(path).normalize('NFC'), path.normalize('NFC'))
  return path
}
const studio = safe(base, '봄날 작업실')
const media = safe(studio, '에셋')
const work = safe(studio, '작품', '01_파도_우체국', '01화')
const bytes = (f) => statSync(f).size
const hash = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')
const ff = (...args) =>
  execFileSync('ffmpeg', [
    '-nostdin',
    '-n',
    '-v',
    'error',
    '-threads',
    '1',
    '-cpucount',
    '1',
    '-filter_threads',
    '1',
    '-filter_complex_threads',
    '1',
    ...args,
  ])
const probe = (path) =>
  JSON.parse(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-count_frames',
      '-show_entries',
      'stream=codec_type,duration,nb_read_frames,sample_rate,start_time',
      '-of',
      'json',
      path,
    ])
  ).streams
const assets = join(media, '단편', '파도 우체국')
if (kind === 'sheets') {
  const reference = safe(dir(origin), '봄날 작업실', '에셋', '단편', '파도 우체국')
  for (const [folder, file] of [
    ['캐릭터', '동선 확인.png'],
    ['공간', '세트 정면.png'],
    ['의상', '색상 기준.png'],
  ]) {
    const out = join(assets, folder)
    mkdirSync(out, { recursive: true })
    safe(assets, folder)
    copyFileSync(safe(reference, folder, file), join(out, file), constants.COPYFILE_EXCL)
  }
  console.log('격리 시험용 원본 3건 준비')
} else if (kind === 'takes') {
  const report = JSON.parse(readFileSync(safe(base, 'editprep.json')))
  assert.ok(report.ok && report.background)
  const voices = join(base, '음성시험')
  mkdirSync(voices)
  const dialog = ['안녕하세요.', '오늘은', '날씨가 나쁩니다.', '내일 다시 만나요.']
  const clips = dialog.map((s, i) => {
    const dest = join(voices, String(i) + '.aiff')
    assert.ok(!existsSync(dest))
    execFileSync('/usr/bin/say', ['-v', 'Yuna', '-r', '165', '-o', dest, '-f', '-'], { input: s })
    assert.ok(bytes(dest) > 4096)
    return dest
  })
  const recording = join(assets, '보이스')
  mkdirSync(recording, { recursive: true })
  const wave = join(safe(assets, '보이스'), '다음 인사.wav')
  ff('-i', clips[3], '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', wave)
  const result = { dialog, audio: clips.map((q) => probe(q)[0].duration), sound: hash(wave), movies: [] }
  const names = ['인사 & 손짓.mp4', '오늘 날씨.mp4', '다음 약속.mp4']
  for (const [i, output] of report.sources.entries()) {
    const src = safe(work, output.file)
    assert.equal(hash(src), output.digest)
    const dest = join(safe(work, '03_테이크'), names[i])
    const args = ['-i', src]
    if (i === 0) args.push('-i', clips[0], '-filter_complex', '[1:a]aresample=48000,adelay=540:all=1,apad[a]')
    if (i === 1)
      args.push(
        '-i',
        clips[1],
        '-i',
        clips[2],
        '-filter_complex',
        '[1:a]aresample=48000,apad,atrim=end_sample=40000,asetpts=PTS-STARTPTS[a0];[2:a]aresample=48000,asetpts=PTS-STARTPTS[a1];[a0][a1]concat=n=2:v=0:a=1,apad[a]'
      )
    args.push('-map', '0:v:0', '-c:v', 'copy')
    if (i < 2)
      args.push(
        '-map',
        '[a]',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-t',
        String(output.frames / 24)
      )
    else args.push('-an')
    ff(...args, '-map_metadata', '-1', dest)
    const streams = probe(dest)
    assert.equal(Number(streams[0].nb_read_frames), output.frames)
    assert.equal(streams.length, i === 2 ? 1 : 2)
    result.movies.push({ name: names[i], hash: hash(dest), streams })
  }
  writeFileSync(join(base, '입력자료.json'), JSON.stringify(result, null, 2), { flag: 'wx' })
  console.log(JSON.stringify(result))
} else throw Error('지원하지 않는 검증 자료')
