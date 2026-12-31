// Decode both streams, without displaying a window or playing sound.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { resolve, join } from 'node:path'

const root = resolve(import.meta.dirname, '../_검수/15단계')
const proof = JSON.parse(readFileSync(join(root,'이동독립대조.json')))
assert(proof.ok && proof.passed===proof.total && proof.total>0)
const results=[]
for(const {run,frames,ok,moved} of proof.results) {
  assert(ok && moved===2 && /^P3-s15[a-z0-9]+$/.test(run))
  const path=join(root,'이동검사',run,'추출/media/final.mp4')
  const data=execFileSync('ffprobe',['-v','error','-threads','1','-show_entries',
    'stream=codec_type,codec_name,r_frame_rate,nb_frames,width,height,duration,time_base,sample_rate,channels',
    '-of','json',path],{encoding:'utf8'})
  const {streams}=JSON.parse(data)
  const video=streams.find(s=>s.codec_type==='video')
  const audio=streams.find(s=>s.codec_type==='audio')
  assert.equal(streams.length,2)
  assert.equal(video.codec_name,'h264')
  assert.equal(video.r_frame_rate,'24/1')
  assert.equal(+video.nb_frames,frames)
  assert.equal(audio.codec_name,'aac')
  assert.equal(audio.sample_rate,'48000')
  assert.equal(audio.channels,2)
  assert(Math.abs(Number(video.duration)-frames/24)<.001)
  assert(Math.abs(Number(audio.duration)-frames/24)<.04)
  const progress=execFileSync('ffmpeg',['-hide_banner','-nostdin','-v','error','-xerror','-cpucount','1',
    '-threads','1','-filter_threads','1','-i',path,'-map','0:v:0','-map','0:a:0',
    '-fps_mode','passthrough','-progress','pipe:1','-nostats','-f','null','-'],{encoding:'utf8'})
  const decoded=Number(progress.match(/^frame=\s*\d+$/gm).at(-1).split('=')[1])
  assert(progress.includes('progress=end') && decoded===frames)
  results.push({run,ok:true,decoded,width:video.width,height:video.height,
    video:video.codec_name,audio:audio.codec_name,rate:video.r_frame_rate,
    sampleRate:audio.sample_rate,channels:audio.channels,videoSec:+video.duration,audioSec:+audio.duration})
}
console.log(JSON.stringify(results,null,2))
