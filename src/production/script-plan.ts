import { describe, id, listScenes, pad, shot, type Block, type Production } from './production.ts'
import type { Aspect, Pose, V3 } from './scene-types.ts'

export const sampleScript = [
  '[3초] 늦은 오후, 작업실로 천천히 걸어온다.',
  '[2초] 책상 앞에서 멈춘다. “아직 여기 있네.”',
  '[3초] 손을 뻗는다. “내일 다시 올게.”',
].join('\n')

export type Beat = { text: string; frames: number; pose: Pose; dialogue: string }

function readPose(action: string): Pose {
  if (/멈추|멈춘|그대로|가만히|서 있/.test(action)) return 'stand'
  if (/앉/.test(action)) return 'sit'
  if (/뻗|내밀|건넨|건네|잡는다/.test(action)) return 'reach'
  if (/뛰|달려|달린/.test(action)) return 'run'
  if (/걷|걸어|걸음|다가|이동/.test(action)) return 'walk'
  return 'stand'
}

export function parseScript(raw: string, seconds: number) {
  const beats: Beat[] = []
  const issue = (error: string) => ({ beats: [] as Beat[], frames: 0, error })
  if (raw.length > 12000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(raw))
    return issue('제어 문자를 빼고 대본을 12,000자 이내로 나눠 주세요.')
  const lines = raw.split(/\r\n?|\n/).map((s) => s.trim()).filter(Boolean)
  if (!lines.length) return issue('한 줄에 한 장면씩 대본을 써 주세요.')
  if (lines.length > 24) return issue('한 번에 24개 장면까지 나눌 수 있습니다.')
  let frames = 0
  for (const [i, line] of lines.entries()) {
    const mark = line.match(/^\[\s*(\d+(?:\.\d+)?)\s*초\s*\]\s*/)
    const text = line.slice(mark?.[0].length ?? 0)
    const duration = mark ? Number(mark[1]) : seconds
    if ((!mark && /^\[\s*[-+.\d]/.test(line)) || !Number.isFinite(duration) || duration < 1 || duration > 12)
      return issue((i + 1) + '번째 길이를 [3초]처럼 1~12초로 적어 주세요.')
    if (!text || Array.from(text).length > 240)
      return issue((i + 1) + '번째 장면은 한 줄에 1~240자로 적어 주세요.')
    const length = Math.round(duration * 24)
    const quotes = /“([^”]+)”|"([^"]+)"/gu
    const dialogue = Array.from(text.matchAll(quotes), (m) => m[1] ?? m[2]).join(' ')
    beats.push({ text, frames: length, pose: readPose(text.replace(quotes, '')), dialogue })
    frames += length
  }
  if (frames > 1440) return issue('시안이 60초를 넘습니다. 대본을 두 블록으로 나눠 주세요.')
  return { beats, frames, error: '' }
}

export function fromScript(beats: Beat[], aspect: Aspect, genre: string): Block {
  let x = 0
  const scenes = beats.map(({ text, frames, pose, dialogue }, index) => {
    const title = Array.from(text).slice(0, 28).join('')
    const scene = shot(title)
    scene.aspect = aspect
    scene.scriptLine = text
    const c = scene.cuts[0]
    c.title = '장면 ' + pad(index + 1)
    c.frames = frames
    c.action = text.replace(/“[^”]+”|"[^"]+"/gu, '').trim()
    c.dialogue = dialogue
    c.sound = ''
    const actor = c.actors[0]
    const moving = pose === 'walk' || pose === 'run'
    if (moving && !index) x = /왼쪽으로/.test(text) ? 1 : -1
    const start = x
    if (moving) {
      const sign = /왼쪽으로/.test(text) ? -1 : /오른쪽으로/.test(text) ? 1 : (x > 0.5 ? -1 : 1)
      x = Math.max(-1.6, Math.min(1.6, x + sign * (pose === 'run' ? 2.4 : 1.4)))
    }
    actor.pose = pose
    actor.from = [start, 0, 0.25]
    actor.to = [x, 0, 0.25]
    // The rig already turns toward the movement vector.
    actor.yaw = moving ? 0 : 10
    if (pose === 'sit') {
      const chair = c.props.find((p) => p.kind === 'chair')!
      chair.position = [x, 0, 0]
      chair.yaw = actor.yaw
    }
    const close = /클로즈업|가까이/.test(text) || (!!dialogue && !moving && pose === 'stand')
    const eye = (at: number): V3 => [at, close ? 1.48 : pose === 'sit' ? 0.78 : 0.94, 0.25]
    const cam = (at: number): V3 => [at + 0.55, close ? 1.6 : 1.4, close ? 2.15 : 3.7]
    c.camera = {
      ...c.camera, lens: close ? 48 : aspect === '9:16' ? 26 : 30,
      target: eye(start), aim: eye(x), from: cam(start), to: cam(x),
      move: moving ? 'truck' : 'fixed',
    }
    c.composition = close ? '클로즈업' : moving ? '이동 전신' : '전신'
    scene.fields = describe(scene, genre)
    return scene
  })
  return { id: id(), title: '대본 · ' + scenes[0].title, scenes }
}

export function insertScript(body: Production, block: Block, fresh: boolean) {
  const count = fresh ? 0 : listScenes(body).length
  if (count + block.scenes.length > 250 || (!fresh && body.blocks.length >= 99))
    throw Error('작품당 블록 99개, 씬 250개까지 저장할 수 있습니다.')
  if (fresh) body.blocks = [block]
  else body.blocks.push(block)
  body.current = block.scenes[0].id
}
