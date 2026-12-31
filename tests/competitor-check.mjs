// 완성된 시험 파일만 읽는다. 편집기·OCR 실행, 덮어쓰기, 네트워크 요청이 없다.
import fs from 'node:fs'
import { homedir } from 'node:os'
import { join, basename } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { evidence, root, take, hash, fresh, plain, save } from './competitor-local.mjs'

const tool = join(homedir(), '.agents/skills/ffmpeg-skill/scripts')
const python = '/opt/homebrew/bin/python3'
const dir = fresh('QC', '0')
const load = name => JSON.parse(fs.readFileSync(plain(name), 'utf8'))
const sha = buffer => createHash('sha256').update(buffer).digest('hex')
const round = x => +x.toFixed(6)
const inputs = ['인사 & 손짓.mp4','오늘 날씨.mp4','다음 약속.mp4'].map(s => take('s4cmp30', s))
const manifest = load(join(root, '_검수/앱-P3-s4cmp30/입력자료.json')).movies
assert.deepEqual(inputs.map(hash), manifest.map(m => m.hash))
const runs = fs.readdirSync(evidence).filter(d => /^SA[1-5]-[a-zA-Z0-9]{6}$/.test(d)).sort()
assert(runs.length && new Set(runs.map(d => d[2])).size === runs.length)
console.log('검증 위치', basename(dir), runs)

// ffmpeg-skill이 제공하는 장면·음성 측정용 디코더를 사용한다. 메모리에서만 수치를 계산한다.
const w = 240, h = 427, pixels = w * h
const decode = `import sys
sys.path.insert(0,sys.argv[1])
from _common.probe import decode_gray_frames, decode_pcm_mono
path, kind = sys.argv[2:]
if kind == 'video':
    for f in decode_gray_frames(path, 24, ${w}, ${h}):
        sys.stdout.buffer.write(f)
else:
    sys.stdout.buffer.write(decode_pcm_mono(path, 48000).tobytes())`
function skill(...args) {
  return execFileSync('/usr/bin/nice', ['-n','15',python,'-B','-S',...args], {
    cwd: dir, env: { PATH: '/opt/homebrew/bin:/usr/bin:/bin', HOME: dir, TMPDIR: dir + '/', LANG: 'en_US.UTF-8',
      OMP_NUM_THREADS: '1', VECLIB_MAXIMUM_THREADS: '1' },
    stdio: ['ignore','pipe','pipe'], timeout: 90000, maxBuffer: 18 << 20,
  })
}
function info(path) {
  const {video, audio, subtitle_streams, duration} = JSON.parse(skill(join(tool,'probe.py'), path, '--json'))
  assert.equal(video.fps, 24)
  return {video, audio, subtitle_streams, duration}
}
function frames(path, count) {
  const values = skill('-c', decode, tool, path, 'video')
  assert.equal(values.length, count * pixels)
  return Array.from({length:count}, (_, n) => values.subarray(n*pixels, (n+1)*pixels))
}
function audio(path) {
  const values = skill('-c',decode,tool,path,'audio')
  const samples = new Float32Array(values.buffer, values.byteOffset, values.length / 4)
  return { samples: samples.length, sha256: sha(values), rms: Array.from({length:164}, (_, k) => {
    let sq = 0
    for (const v of samples.subarray(k*2000, k*2000+2000)) sq += v*v
    return round(Math.sqrt(sq / 2000))
  }) }
}
const sources = inputs.map((file,i) => ({ name:basename(file), sha256:hash(file), ...info(file),
  frames:frames(file, [60,72,60][i]) }))
const expected = [[0,12,56],[1,0,72],[2,0,48]].flatMap(([s,a,b]) =>
  Array.from({length:b-a}, (_,i) => [s,a+i]))
const refs = sources.flatMap(({frames},s) => frames.map((y,n) => ({s,n,y})))
function error(a, b, step) {
  let sum = 0, count = 0
  for (let row = 8; row < Math.floor(h*0.60); row+=step)
    for (let p = row*w+2; p < (row+1)*w-2; p+=step) { sum+=Math.abs(a[p]-b[p]); count++ }
  return sum / count
}
function match(y,k) {
  // 192프레임을 모두 후보로 삼고 상위 8개는 자막을 뺀 영역의 모든 화소로 재평가한다.
  const rank = refs.map(({s,n,y: ref}) => ({s,n,e:error(y, ref, 4)})).sort((a,b) => a.e-b.e).slice(0,8)
  for (const r of rank) r.e = error(y,sources[r.s].frames[r.n],1)
  rank.sort((a,b) => a.e-b.e)
  const {s,n,e} = rank[0], margin = rank[1].e - e
  return { k,s,n,mae:round(e),margin:round(margin),hit:s===expected[k][0] && n===expected[k][1] && margin>0 }
}
function inspect(path) {
  const probe = info(path)
  const v = probe.video
  assert.deepEqual([v.width,v.height,v.nb_frames,v.start_time], [480,854,164,0])
  const ys = frames(path,164)
  const vid = createHash('sha256')
  for (const frame of ys) vid.update(frame)
  const mapping = ys.map(match)
  const misses = mapping.filter(f => !f.hit).map(f => f.k)
  const cuts = mapping.filter(({s,n},i) => i===0 || mapping[i-1].s !== s || mapping[i-1].n+1 !== n)
  return { ys, evidence: { sha256:hash(path), ...probe, mono:audio(path), graySha256:vid.digest('hex'),
    hits:164-misses.length, misses, cuts, tail:mapping.filter(f => f.s===2 && f.n>=48).map(f => f.k),
    smallestMargin:Math.min(...mapping.map(f => f.margin)),mapping } }
}

// 하단에 새로 생긴 밝은 글자를 검출한다. 참조 문자는 직접 확인한 SA1의 70프레임이다.
// 글자가 위아래로 이동하고 밝기가 달라져도 판정할 수 있게 정규화 상관계수를 함께 기록한다.
function glyph(frame, dy) {
  const data = []
  for (let y=284; y<301; y++) for(let x=93; x<147; x++) data.push(frame[(y+dy)*w+x])
  const m = data.reduce((a,b) => a+b) / data.length
  const centered = data.map(x=>x-m)
  const scale = Math.sqrt(centered.reduce((a,b) => a+b*b, 0)) || 1
  return centered.map(x => x/scale)
}
let sample
function difference(a,b,k) {
  let strong=0, bright=0, peak=0
  for(let p=Math.floor(h*.61)*w; p<pixels; p++){
    const value=b[p]-a[p]
    if (Math.abs(value)>=48) strong++
    if (value>=32 && p%w>=90 && p%w<150 && p>=w*280 && p<w*310) bright++
    peak=Math.max(peak,Math.abs(value))
  }
  let correlation=-1, offset=0
  for(let dy=-3;dy<=6;dy++){
    const value=glyph(b,dy).reduce((sum,px,j) => sum+px*sample[j],0)
    if (value>correlation) { correlation=value; offset=dy }
  }
  return {k,strong,peak,bright,offset,correlation:round(correlation),visible:bright>12 && correlation>=0.75}
}
const records=[]
for(const run of runs){
  const path=plain(join(evidence,run))
  const receipt=load(join(path,'receipt.json'))
  assert(receipt.passed && receipt.intact && receipt.saves===2)
  assert.deepEqual(receipt.inputs.map(i=>i.sha256),sources.map(i=>i.sha256))
  const [base,caption]=['base','caption'].map(label=>{
    const file=plain(join(path,label+'.mp4'))
    assert.equal(hash(file),receipt.outputs.find(o=>o.label===label).sha256)
    return inspect(file)
  })
  if(!sample) {
    assert.equal(run,'SA1-fJoMCM')
    sample=glyph(caption.ys[70],0)
  }
  const changes=base.ys.map((a,k)=>difference(a,caption.ys[k],k))
  const visible=changes.filter(d=>d.visible).map(d=>d.k)
  const missing=changes.filter(d=>!d.visible && d.k>=60 && d.k<80).map(d=>d.k)
  const outside=visible.filter(k=>k<60 || k>=80)
  const check=JSON.parse(skill(join(tool,'check.py'),join(path,'caption.mp4'),'--compare',join(path,'base.mp4'),
    '--expect-changed','2.5-3.333333','--json'))
  const raw={ run,receiptSha256:hash(join(path,'receipt.json')),base:base.evidence,caption:caption.evidence,
    sameMono:base.evidence.mono.sha256===caption.evidence.mono.sha256,visible,missing,outside,changes,
    skill:{ ok:check.ok,checks:check.checks.map(({check,status,value})=>({check,status,value})),scope:check.change_scope } }
  save(join(dir,run+'.json'),raw)
  console.log(run,raw.base.hits,raw.caption.hits,raw.sameMono,'visible',visible,'missing',missing,'outside',outside,raw.skill.scope?.observed)
  records.push({run,hits:[raw.base.hits,raw.caption.hits],sameMono:raw.sameMono,visible,missing,outside})
}
assert.deepEqual(inputs.map(hash),sources.map(s=>s.sha256))
save(join(dir,'frames.json'),{ runs:records,sources:sources.map(({frames,...s})=>s),
  decoder:'ffmpeg-skill decode_gray_frames 24fps 240x427, decode_pcm_mono 48kHz',expected,
  reference:'SA1-fJoMCM caption.mp4 frame 70', originalHashesIntact:true })
