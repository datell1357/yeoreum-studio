// Read-only QA. Decode with system tools independently of the app and its bundled encoder.
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync, realpathSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const [run, scenario] = process.argv.slice(2)
assert.match(run, /^P3-s5[a-z0-9]+$/)
assert.match(scenario, /^edit[a-z]+$/)
const root = realpathSync('_검수')
const dir = realpathSync(join(root, '앱-' + run))
assert.equal(dirname(dir), root)
const file = (path) => readFileSync(path, 'utf8')
const json = (path) => JSON.parse(file(path))
const report = (name) => {
  const a = json(join(dir, name + '.json'))
  assert.ok(a.background && a.ok && !a.errors?.length)
  return a
}
const t = report(scenario)
const home = join(dir, '봄날 작업실/작품/01_파도_우체국/01화')
const local = (rel) => {
  const p = realpathSync(join(home, rel))
  assert.ok(p.normalize('NFC').startsWith(home.normalize('NFC') + '/'))
  return p
}
const raw = (cmd, args) => execFileSync(cmd, args, { maxBuffer: 120 * 1024 * 1024, timeout: 480000 })
const ff = (path, ...args) =>
  raw('ffmpeg', [
    '-v',
    'error',
    '-xerror',
    '-nostdin',
    '-cpucount',
    '1',
    '-threads',
    '1',
    '-filter_threads',
    '1',
    '-i',
    path,
    ...args,
    '-',
  ])
const out = {
  run,
  scenario,
  checks: t.checks.length,
  background: t.background,
  timings: t.timings,
  files: {},
  reader: raw('ffmpeg', ['-version']).toString().split('\n')[0],
}
const path = (key) => local(t[key].file)
const hash = (buf) => createHash('sha256').update(buf).digest('hex')
function verify(key, n) {
  const p = path(key)
  const digest = raw('shasum', ['-a', '256', p]).toString().split(' ')[0]
  assert.equal(digest, t[key].hash)
  const [v, a] = JSON.parse(
    raw('ffprobe', [
      '-v',
      'error',
      '-threads',
      '1',
      '-show_entries',
      'stream=codec_name,width,height,nb_frames,duration,avg_frame_rate,sample_rate,channels,start_time',
      '-of',
      'json',
      p,
    ])
  ).streams
  assert.equal(v.codec_name, 'h264')
  assert.equal(a.codec_name, 'aac')
  assert.equal(+v.nb_frames, n)
  assert.equal(+v.width, t[key].width)
  assert.equal(+v.height, t[key].height)
  assert.equal(v.avg_frame_rate, '24/1')
  assert.equal(+a.sample_rate, 48000)
  assert.equal(a.channels, 2)
  assert.ok(Math.abs(+a.duration - n / 24) <= 0.023)
  assert.ok(Math.abs(+v.duration - n / 24) < 0.0001)
  out.files[key] = { v, a, bytes: statSync(p).size, sha256: digest }
}
const fixed = (x) => +x.toFixed(6)
const planes = (p, w = 480, h = 854) => {
  const pix = ff(
    p,
    '-map',
    '0:v:0',
    '-an',
    '-vf',
    'scale=' +
      w +
      ':' +
      h +
      ':force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1,pad=' +
      w +
      ':' +
      h +
      ':(ow-iw)/2:(oh-ih)/2,format=yuv420p,extractplanes=y',
    '-fps_mode',
    'passthrough',
    '-f',
    'rawvideo'
  )
  assert.equal(pix.length % (w * h), 0)
  return Array.from({ length: pix.length / (w * h) }, (_, i) => pix.subarray(i * w * h, (i + 1) * w * h))
}
const pcm = (p) => ff(p, '-map', '0:a:0', '-vn', '-ar', '48000', '-ac', '2', '-f', 's16le')
const from = (key, name) => join(dirname(path(key)), name)
function delta(a, b, step = 7, limit = a.length) {
  let sum = 0,
    count = 0
  for (let i = 0; i < limit; i += step) {
    sum += Math.abs(a[i] - b[i])
    count++
  }
  return sum / count
}
function meanY(a) {
  let sum = 0
  for (let i = 0; i < a.length; i += 5) sum += a[i] - 16
  return sum / Math.ceil(a.length / 5)
}
function nearest(a, sources) {
  const ranks = sources
    .map((b, i) => ({ i, err: delta(a, b, 23) }))
    .sort((a, b) => a.err - b.err)
    .slice(0, 5)
  for (const r of ranks) r.err = delta(a, sources[r.i], 2)
  return ranks.sort((a, b) => a.err - b.err)[0]
}
const stamp = (n) => new Date(Math.round((1000 * n) / 24)).toISOString().slice(11, 23).replace('.', ',')
const cue = (n, start, end, text) => [n, stamp(start) + ' --> ' + stamp(end), text, '', ''].join('\r\n')
const seq = (n, offset = 0) => Array.from({ length: n }, (_, i) => i + offset)
function rms(buf, start, end) {
  let sq = 0
  for (let i = start; i < end; i += 2) sq += buf.readInt16LE(i) ** 2
  return Math.sqrt((2 * sq) / (end - start))
}
function srt(key) {
  return file(from(key, '자막.ko.srt'))
}
if (scenario === 'editlong' || scenario === 'editscale') {
  verify('long', 43200)
  const distinct = scenario === 'editscale'
  if (!distinct) verify('multi', 3168)
  const r = report('editload')
  out.load = { checks: r.checks.length, saveMs: t.saveMs, openMs: r.openMs, seekMs: r.seekMs }
  if (distinct) {
    assert.equal(t.long.reusedParts, 0)
    assert.equal(
      srt('long'),
      seq(300)
        .map((i) => cue(i + 1, i * 144 + 60, i * 144 + 80, '구간 ' + (i + 1)))
        .join('')
    )
    const region = (p) =>
      ff(
        p,
        '-map',
        '0:v',
        '-an',
        '-vf',
        'scale=120:214,format=yuv420p,crop=64:40:28:126,extractplanes=y',
        '-fps_mode',
        'passthrough',
        '-f',
        'rawvideo'
      )
    const a = region(local('03_테이크/촬영 시험.mp4'))
    const b = region(path('long'))
    const n = 64 * 40
    assert.equal(b.length, 43200 * n)
    const strengths = seq(43200).map((i) => {
      let count = 0
      for (let j = 0; j < n; j++) if (Math.abs(b[i * n + j] - a[(i % 144) * n + j]) > 32) count++
      return count
    })
    const lit = strengths.flatMap((x, i) => (x > 16 ? [i] : []))
    const target = seq(300).flatMap((i) => seq(20, i * 144 + 60))
    out.cues = {
      decoded: strengths.length,
      lit: lit.length,
      first: lit.slice(0, 2),
      last: lit.slice(-2),
      weakestInside: Math.min(...target.map((i) => strengths[i])),
      strongestOutside: Math.max(...strengths.filter((x, i) => i % 144 < 60 || i % 144 >= 80)),
    }
    assert.deepEqual(lit, target)
  } else {
    const titles = seq(22)
      .map((i) => cue(i + 1, i * 144 + 60, i * 144 + 80, '한 구절만 ' + (i + 1)))
      .join('')
    assert.equal(srt('multi'), titles)
    const repeat = planes(local('03_테이크/촬영 시험.mp4'), 120, 214)
    const multi = planes(path('multi'), 120, 214)
    const active = multi.flatMap((f, i) => {
      let count = 0
      for (let j = 120 * 126; j < 120 * 177; j++) if (Math.abs(f[j] - repeat[i % 144][j]) > 32) count++
      return count > 16 ? [i] : []
    })
    out.cues = {
      decoded: multi.length,
      lit: active.length,
      first: active.slice(0, 2),
      last: active.slice(-2),
    }
    assert.deepEqual(
      active,
      seq(22).flatMap((i) => seq(20, i * 144 + 60))
    )
  }
  const hashes = ff(
    path('long'),
    '-map',
    '0:v',
    '-an',
    '-vf',
    'scale=64:114,format=yuv420p,extractplanes=y',
    '-fps_mode',
    'passthrough',
    '-f',
    'framehash'
  ).toString()
  assert.match(hashes, /#tb 0: 1\/24/)
  const rows = hashes
    .trim()
    .split('\n')
    .filter((l) => !l.startsWith('#'))
    .map((line) => line.split(',').map((a) => a.trim()))
  const broken = rows.flatMap((row, i) =>
    +row[2] !== i || +row[3] !== 1 || (!distinct && row[5] !== rows[i % 144][5]) ? [i] : []
  )
  const snd = ff(path('long'), '-map', '0:a:0', '-vn', '-ar', '8000', '-ac', '1', '-f', 's16le')
  const chunks = seq(300).map((i) => rms(snd, i * 96000, (i + 1) * 96000))
  out.long = {
    decoded: rows.length,
    framesPerClip: 144,
    distinctFrames: new Set(rows.slice(0, 144).map((a) => a[5])).size,
    reused: t.long.reusedParts,
    bad: broken.length,
    firstBad: broken.slice(0, 8),
    audioSamples8k: snd.length / 2,
    minRms: Math.min(...chunks),
    maxRms: Math.max(...chunks),
  }
  assert.equal(rows.length, 43200)
  if (distinct) {
    out.long.uniqueMidCaption = new Set(seq(300).map((i) => rows[i * 144 + 70][5])).size
    assert.equal(out.long.uniqueMidCaption, 300)
  }
  assert.equal(broken.length, 0)
  assert.ok(out.long.distinctFrames > 100)
  assert.ok(out.long.minRms > 30)
  assert.ok(Math.abs(out.long.audioSamples8k - 14400000) < 200)
}
if (scenario === 'edittail') {
  const sources = planes(local('03_테이크/긴테이크.mp4'))
  assert.equal(sources.length, 72)
  for (const [key, length] of [
    ['excluded', 48],
    ['included', 60],
  ]) {
    verify(key, length)
    const frames = planes(path(key))
    const match = frames.map((f) => nearest(f, sources))
    out[key] = {
      decoded: frames.length,
      map: match.map((x) => x.i),
      unmatched: match.filter((x, i) => x.i !== 12 + i).length,
      tail: match.filter((x) => x.i >= 60).length,
      maxError: fixed(Math.max(...match.map((x) => x.err))),
    }
    assert.deepEqual(out[key].map, seq(length, 12))
  }
  const evidence = json(from('evidence', '모델과_검수.json'))[0].review.range
  assert.equal(evidence.end, 72)
  assert.equal(evidence.common, 60)
  assert.equal(evidence.last.frame, 71)
  out.confirmation = evidence
}
if (scenario === 'editfootage') {
  verify('movie', 144)
  const broken = report('editbroken')
  const record = json(from('evidence', '편집_타임라인.json'))
  const exchange = json(from('exchange', '상세편집.json'))
  assert.deepEqual(exchange.edit, record.edit)
  assert.equal(record.sources.length, 2)
  const source = record.sources.find((x) => x.route === 'camera')
  assert.equal(source.first, 5)
  assert.equal(source.end, 149)
  assert.equal(source.sha256, hash(readFileSync(local(source.file))))
  const model = json(from('evidence', '모델과_검수.json')).find((q) => q.route === 'camera')
  assert.ok(!model.review && !model.model && model.proof === source.proof)
  out.camera = {
    start: source.first,
    end: source.end,
    sources: record.sources.length,
    brokenChecks: broken.checks.length,
  }
}
if (scenario === 'editpro') {
  const resume = report('editresume')
  out.restartChecks = resume.checks.length
  for (const key of ['base', 'short', 'opacity', 'full', 'preview']) verify(key, 164)
  assert.equal(t.shortEdit.clips.length, 3)
  assert.equal(srt('short'), cue(1, 60, 80, '한 구절만'))
  const base = planes(path('base')),
    short = planes(path('short')),
    opacity = planes(path('opacity')),
    full = planes(path('full'))
  const names = ['인사 & 손짓.mp4', '오늘 날씨.mp4', '다음 약속.mp4']
  const refs = names.map((n) => planes(local('03_테이크/' + n)))
  const all = refs.flat()
  const order = short.map((f) => {
    const total = all
      .map((s, i) => ({ i, err: delta(f, s, 37, 480 * 490) }))
      .sort((a, b) => a.err - b.err)
      .slice(0, 6)
    total.forEach((x) => (x.err = delta(f, all[x.i], 2, 480 * 490)))
    return total.sort((a, b) => a.err - b.err)[0].i
  })
  assert.deepEqual(order, [...seq(44, 12), ...seq(72, 60), ...seq(48, 132)])
  const caption = short.map((f, i) => {
    let n = 0
    for (let j = 480 * 500; j < 480 * 710; j++) if (Math.abs(f[j] - base[i][j]) >= 54) n++
    return n
  })
  const marked = caption.flatMap((n, i) => (n > 50 ? [i] : []))
  assert.deepEqual(marked, seq(20, 60))
  out.short = {
    cuts: t.shortEdit.clips.length,
    decoded: short.length,
    boundaries: [0, 43, 44, 115, 116, 163].map((i) => [i, order[i]]),
    errors: 0,
    marked,
    strongestOutside: Math.max(...caption.filter((n, i) => i < 60 || i >= 80)),
    weakestInside: Math.min(...caption.slice(60, 80)),
    srt: srt('short'),
  }
  const ratios = opacity.slice(0, 44).map((f, i) => fixed(meanY(f) / meanY(short[i])))
  const changes = opacity.map((f, i) => delta(f, short[i], 2))
  const errors = ratios.map((v, i) => Math.abs(v - (0.35 + (0.65 * i) / 43)))
  const audioHashes = ['base', 'short', 'opacity'].map((k) => hash(pcm(path(k))))
  const pcmReference = pcm(local('03_테이크/' + names[0])).subarray(12 * 8000, 56 * 8000)
  const peaks = seq(96).map((i) => {
    let peak = 0
    for (
      let j = Math.floor((i * pcmReference.length) / 192);
      j < Math.floor(((i + 1) * pcmReference.length) / 192);
      j++
    )
      peak = Math.max(peak, Math.abs(pcmReference.readInt16LE(j * 2)))
    return peak / 32768
  })
  out.opacity = {
    ratios,
    peakError: fixed(Math.max(...errors)),
    maxOutsideMAE: fixed(Math.max(...changes.slice(44))),
    firstMAE: fixed(changes[0]),
    sameAudio: new Set(audioHashes).size === 1,
    audioHashes,
    waveformMaxError: fixed(Math.max(...peaks.map((v, i) => Math.abs(t.peaks[i] - v)))),
  }
  const track = pcm(path('full'))
  const a = pcm(path('opacity'))
  const fade = seq(72).map((i) => {
    const pos = (44 + i) * 8000
    return fixed(rms(track, pos, pos + 8000) / Math.max(1, rms(a, pos, pos + 8000)))
  })
  const exchange = json(from('external', '상세편집.json'))
  const proof = json(from('proof', '편집_타임라인.json'))
  assert.deepEqual(exchange.edit, t.effects)
  assert.deepEqual(proof.edit, t.effects)
  assert.equal(proof.sources.length, 3)
  const fadeY = [43, 44, 45, 52, 109, 114, 115, 116].map((i) => [i, fixed(meanY(full[i]))])
  const preview = planes(path('preview'), 180, 320)
  const final = planes(path('full'), 180, 320)
  const diff = preview.map((f, i) => delta(f, final[i], 2))
  out.effects = {
    fadeY,
    fade,
    avgProxyDiff: fixed(diff.reduce((v, x) => v + x, 0) / 164),
    maxProxyDiff: fixed(Math.max(...diff)),
    overlay: t.effects.overlays,
    sidecars: true,
  }
  assert.ok(out.opacity.peakError < 0.025 && out.opacity.maxOutsideMAE < 3 && out.opacity.firstMAE > 25)
  assert.ok(out.opacity.sameAudio && out.opacity.waveformMaxError < 0.005)
  assert.ok(meanY(full[44]) < 3 && meanY(full[115]) < 3 && meanY(full[52]) > 30)
  assert.ok(out.effects.avgProxyDiff < 5)
}

if (scenario === 'editfx') {
  for (const key of ['plain', 'over', 'speed', 'cross', 'fade']) verify(key, 72)
  verify('unique', 117)
  const frames = planes(path('plain'))
  const snd = hash(pcm(path('plain')))
  const speed = planes(path('speed'))
  const over = planes(path('over'))
  const across = planes(path('cross'))
  const overFrames = over.flatMap((f, i) =>
    delta(f.subarray(480 * 300, 480 * 540), frames[i].subarray(480 * 300, 480 * 540), 3) > 4 ? [i] : []
  )
  const captionFrames = across.flatMap((f, i) =>
    delta(f.subarray(480 * 435), frames[i].subarray(480 * 435), 3) > 1.2 ? [i] : []
  )
  out.overFrames = overFrames
  out.captionFrames = captionFrames
  assert.deepEqual(overFrames, seq(20, 22))
  assert.deepEqual(captionFrames, seq(24, 24))
  for (const [k, s] of [
    ['ko', '첫째 줄\r\n둘째 줄'],
    ['en', 'Across'],
    ['ja', '確認'],
  ]) {
    assert.equal(file(from('cross', '자막.' + k + '.srt')), cue(1, 24, 48, s))
  }
  const source = planes(local('03_테이크/오늘 날씨.mp4'))
  const expected = seq(72).map((n) => Math.round(0.5 * n + (0.5 * n * n) / 71))
  out.speed = speed.map((f) => nearest(f, source).i)
  assert.deepEqual(out.speed, expected)
  assert.deepEqual(
    planes(path('unique')).map((f) => nearest(f, source).i),
    seq(9).flatMap((n) => seq(13, n))
  )
  out.unique = 117
  for (const name of ['speed', 'over', 'cross']) assert.equal(hash(pcm(path(name))), snd)
  out.identicalSound = true
  const before = pcm(from('crossMix', '편집음성.wav')),
    after = pcm(from('fadeMix', '편집음성.wav'))
  assert.equal(before.length, 72 * 8000)
  let diff = 0,
    measured = 0
  for (let i = 0; i < before.length; i += 2) {
    const weight = Math.min(1, Math.floor(i / 4) / 47999, Math.floor((before.length - i - 1) / 4) / 47999)
    const x = before.readInt16LE(i),
      y = after.readInt16LE(i)
    if (Math.abs(x) > 20) measured++
    if (Math.abs(y - Math.trunc(x * weight)) > 1) diff++
  }
  out.audio = { measured, checked: before.length / 2, diff }
  assert.ok(measured > 5000 && diff === 0)
}
if (scenario === 'editstart') {
  verify('final', 164)
  assert.equal(srt('final'), cue(1, 19, 43, '첫 장면'))
  const { width: w, height: h } = out.files.final.v
  const frames = planes(path('final'), w, h)
  const source = planes(local('03_테이크/촬영 시험.mp4'), w, h)
  const order = frames.map((f) => nearest(f, source).i)
  assert.deepEqual(order, seq(164))
  out.ordered = order.length
  const signal = frames.map((f, i) => {
    let n = 0
    for (let j = w * Math.floor(h * 0.7); j < w * h; j++) if (Math.abs(f[j] - source[i][j]) >= 54) n++
    return n
  })
  out.weakestInside = Math.min(...signal.slice(19, 43))
  out.strongestOutside = Math.max(...signal.filter((_, i) => i < 19 || i >= 43))
  const lit = signal.flatMap((n, i) => (n > 50 ? [i] : []))
  out.lit = lit
  assert.deepEqual(lit, seq(24, 19))
}
console.log(JSON.stringify(out, null, 2))
