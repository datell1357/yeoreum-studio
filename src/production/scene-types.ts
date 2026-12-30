export type V3 = [number, number, number]
export type View = 'camera' | 'free' | 'top'
export type Aspect = '16:9' | '9:16' | '1:1'
export type Pose = 'stand' | 'walk' | 'reach' | 'sit' | 'run'
export type Actor = {
  id: string
  name: string
  height: number
  color: string
  from: V3
  to: V3
  yaw: number
  pose: Pose
  head: number
  leftArm: number
  rightArm: number
  leftElbow: number
  rightElbow: number
  leftKnee: number
  rightKnee: number
  lean: number
}
export type Prop = {
  id: string
  name: string
  kind: 'box' | 'chair' | 'table' | 'wall' | 'plant' | 'door' | 'window' | 'model'
  position: V3
  yaw: number
  size: V3
  color: string
  model?: string
}
export type Cut = {
  id: string
  title: string
  frames: number
  camera: {
    from: V3
    to: V3
    target: V3
    aim: V3
    lens: number
    roll: number
    move: 'fixed' | 'dolly' | 'truck' | 'crane' | 'custom'
  }
  set: { width: number; depth: number; height: number }
  light: { position: V3; intensity: number; color: string; note: string }
  actors: Actor[]
  props: Prop[]
  composition: string
  action: string
  edit: string
  sound: string
  dialogue: string
}
export type RenderParams = {
  cut: Cut
  frame: number
  view: View
  aspect: Aspect
  selected?: string
  guides: boolean
}
