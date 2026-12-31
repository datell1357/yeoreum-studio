import * as THREE from 'three'
import type { Actor } from './scene-types'
import { finish, part, type StageKit } from './set-props'

const DEG = Math.PI / 180
const HEIGHT = 1.76
const SEGMENT = 0.428
const SOLE = 0.08
const REACH = 2 * SEGMENT
const { clamp, lerp, smoothstep } = THREE.MathUtils

function profile(...points: [number, number][]) {
  return new THREE.LatheGeometry(
    points.map(([r, y]) => new THREE.Vector2(r, y)),
    24
  )
}

// 기준 신장 1.76m. 인체 곡면은 모든 배우가 같은 버퍼를 참조한다.
export class BodyForms {
  readonly chest = profile(
    [0, 0.126],
    [0.107, 0.137],
    [0.124, 0.169],
    [0.131, 0.235],
    [0.17, 0.344],
    [0.184, 0.41],
    [0.171, 0.474],
    [0.137, 0.5],
    [0.06, 0.532],
    [0, 0.532]
  )
  readonly head = profile(
    [0, 0.017],
    [0.05, 0.028],
    [0.071, 0.069],
    [0.087, 0.128],
    [0.09, 0.173],
    [0.081, 0.213],
    [0.061, 0.24],
    [0.031, 0.254],
    [0, 0.258]
  )
  readonly limb = profile(
    [0, -0.5],
    [0.244, -0.482],
    [0.328, -0.435],
    [0.354, -0.356],
    [0.465, 0.04],
    [0.5, 0.22],
    [0.456, 0.383],
    [0.321, 0.465],
    [0, 0.5]
  )

  dispose() {
    this.chest.dispose()
    this.head.dispose()
    this.limb.dispose()
  }
}

function pivot(parent: THREE.Group, x: number, y: number, z = 0) {
  const joint = new THREE.Group()
  joint.position.set(x, y, z)
  parent.add(joint)
  return joint
}

function makeSide(
  kit: StageKit,
  forms: BodyForms,
  paint: THREE.Material,
  root: THREE.Group,
  pelvis: THREE.Group,
  torso: THREE.Group,
  side: number
) {
  const shoulder = pivot(torso, side * 0.197, 0.461)
  const elbow = pivot(shoulder, 0, -0.302)
  const hand = pivot(elbow, 0, -0.26)
  const hip = pivot(pelvis, side * 0.091, 0)
  const knee = pivot(hip, 0, -SEGMENT)
  const ankle = pivot(knee, 0, -SEGMENT)
  const shadow = kit.shadow(root, 0.25, 0.44)
  const hinge = (parent: THREE.Group, size: number) => {
    part(parent, kit.ball, kit.hinge, 0, 0, 0, size, size, size)
    part(
      parent,
      kit.rod,
      kit.enamel,
      side * size * 0.44,
      0,
      0,
      size * 0.53,
      size * 0.14,
      size * 0.53
    ).rotation.z = Math.PI / 2
  }
  hinge(shoulder, 0.109)
  hinge(elbow, 0.073)
  hinge(knee, 0.105)
  part(shoulder, forms.limb, paint, 0, -0.157, 0, 0.103, 0.252, 0.111)
  part(elbow, forms.limb, paint, 0, -0.129, 0, 0.087, 0.225, 0.084)
  part(hand, kit.ball, kit.hinge, 0, 0, 0, 0.052, 0.052, 0.052)
  part(hand, kit.ball, kit.enamel, 0, -0.083, 0.007, 0.058, 0.154, 0.086)
  part(hand, kit.ball, paint, -side * 0.02, -0.062, 0.05, 0.028, 0.072, 0.032).rotation.x = -0.45

  part(hip, kit.ball, kit.hinge, 0, 0, 0, 0.129, 0.129, 0.129)
  part(hip, forms.limb, paint, 0, -0.216, 0, 0.152, 0.377, 0.17)
  part(knee, forms.limb, paint, 0, -0.216, -0.009, 0.116, 0.387, 0.123)
  part(ankle, kit.ball, kit.hinge, 0, 0, 0, 0.079, 0.079, 0.079)
  part(ankle, kit.pad, kit.graphite, 0, -0.067, 0.056, 0.112, 0.026, 0.258)
  part(ankle, kit.pad, kit.enamel, 0, -0.038, 0.054, 0.111, 0.061, 0.253)
  part(ankle, kit.ball, paint, 0, -0.02, 0.006, 0.1, 0.078, 0.139)
  return {
    side,
    shoulder,
    elbow,
    hand,
    hip,
    knee,
    ankle,
    shadow,
    dx: 0,
    dz: 0,
    lift: 0,
    drop: 0,
    bend: 0,
    offset: 0,
  }
}

export class Mannequin {
  readonly root = new THREE.Group()
  private readonly pelvis = pivot(this.root, 0, 0)
  private readonly torso = pivot(this.pelvis, 0, 0)
  private readonly head = pivot(this.torso, 0, 0.566)
  private readonly paint = finish(0xffe7a6, 0.36, 0.07)
  private readonly sides: ReturnType<typeof makeSide>[]
  private color = ''

  constructor(kit: StageKit, forms: BodyForms) {
    const { ball, rod, hinge, enamel } = kit
    part(this.pelvis, ball, this.paint, 0, 0.028, -0.008, 0.321, 0.206, 0.228)
    part(this.torso, rod, hinge, 0, 0.126, 0, 0.196, 0.061, 0.15)
    part(this.torso, forms.chest, this.paint, 0, 0, 0, 1, 1, 0.662)
    part(this.torso, rod, enamel, 0, 0.523, 0, 0.149, 0.018, 0.124)
    part(this.torso, rod, hinge, 0, 0.557, 0, 0.096, 0.084, 0.096)
    part(this.head, forms.head, enamel, 0, 0, 0.008, 1, 1, 1.114)
    part(this.head, ball, this.paint, 0, 0.112, 0.102, 0.029, 0.043, 0.036)
    this.sides = [1, -1].map((side) => {
      part(this.head, ball, kit.graphite, 0.033 * side, 0.142, 0.098, 0.014, 0.016, 0.01)
      part(this.head, ball, this.paint, 0.085 * side, 0.122, 0, 0.024, 0.05, 0.035)
      return makeSide(kit, forms, this.paint, this.root, this.pelvis, this.torso, side)
    })
  }

  update(actor: Actor, t: number, frame: number) {
    const { from, to, pose } = actor
    if (this.color !== actor.color) {
      this.color = actor.color
      this.paint.color.set(actor.color || 0xffe7a6)
    }
    const scale = actor.height / HEIGHT
    const x = to[0] - from[0],
      z = to[2] - from[2]
    const travel = Math.hypot(x, z) / scale
    const run = pose === 'run',
      moving = run || pose === 'walk'
    const sit = pose === 'sit',
      reach = pose === 'reach'
    const yaw = actor.yaw * DEG
    this.root.scale.setScalar(scale)
    this.root.position.set(lerp(from[0], to[0], t), lerp(from[1], to[1], t), lerp(from[2], to[2], t))
    this.root.rotation.y = yaw + (moving && travel > 0 ? Math.atan2(x, z) : 0)

    const stride = run ? 2.04 : 1.27
    const stance = run ? 0.395 : 0.58
    const cycles = moving ? (travel > 0 ? (travel * t) / stride : frame / (run ? 16 : 25)) : 0
    const twist = moving ? Math.cos(2 * Math.PI * (cycles - stance / 2)) : 0
    this.torso.rotation.set(
      (actor.lean + (run ? 13 : reach ? 7 : 0)) * DEG,
      -Math.sin(2 * Math.PI * cycles) * (run ? 0.15 : 0.085),
      -twist * 0.027,
      'YXZ'
    )
    this.head.rotation.set(-this.torso.rotation.x * 0.63, actor.head * DEG, 0, 'YXZ')

    // 지지 구간에는 이동량을 발에서 정확히 빼고, 유각 구간에만 한 보폭 전진시킨다.
    let hipHeight = moving ? (run ? 0.733 : 0.824) + 0.022 * (1 - twist * twist) : REACH
    for (const limb of this.sides) {
      const left = limb.side > 0
      const phase = (cycles + (left ? 0 : 0.5)) % 1
      const swing = clamp((phase - stance) / (1 - stance), 0, 1)
      const advance = moving ? stride * (stance / 2 - phase + smoothstep(swing, 0, 1)) : 0
      limb.dx = -Math.sin(yaw) * advance
      limb.dz = sit ? SEGMENT : Math.cos(yaw) * advance
      limb.lift = moving ? (run ? 0.258 : 0.103) * Math.sin(Math.PI * swing) ** 2 : 0
      limb.offset = (left ? actor.leftKnee : actor.rightKnee) * DEG
      const radius = Math.hypot(limb.dx, limb.dz)
      hipHeight = Math.min(hipHeight, Math.sqrt(Math.max(0, REACH ** 2 - radius ** 2)) + limb.lift)

      const counter = -advance / ((stride * stance) / 2)
      const arm = (left ? actor.leftArm : actor.rightArm) + (run ? 45 : 26) * counter
      const flex = (left ? actor.leftElbow : actor.rightElbow) + (run ? 78 : moving ? 17 : sit ? 58 : 0)
      limb.shoulder.rotation.set(
        -(arm + (reach && !left ? 81 : sit ? 16 : 0)) * DEG,
        0,
        limb.side * (run ? 0.14 : 0.074),
        'ZXY'
      )
      limb.elbow.rotation.x = -clamp(flex, 0, 155) * DEG
      limb.hand.rotation.x = reach && !left ? 0.16 : 0
    }

    // 두 다리의 무릎 각을 먼저 풀고 발바닥이 지면을 뚫지 않도록 골반 높이를 맞춘다.
    let ground = 0
    for (const limb of this.sides) {
      const span = Math.hypot(limb.dx, limb.dz)
      const distance = Math.hypot(hipHeight - limb.lift, span)
      const base = sit ? Math.PI / 2 : 2 * Math.acos(clamp(distance / REACH, 0, 1))
      limb.bend = clamp(base + limb.offset, 0, 2.76)
      const length = REACH * Math.cos(limb.bend / 2)
      if (span > length) {
        limb.dx *= length / span
        limb.dz *= length / span
      }
      limb.drop = Math.sqrt(Math.max(0, length * length - span * span))
      ground = Math.max(ground, limb.drop + limb.lift)
    }
    this.pelvis.position.set(0, SOLE + ground, sit ? -SEGMENT : 0)
    for (const limb of this.sides) {
      const { dx, dz, drop, bend, ankle, hip, knee, shadow } = limb
      const pitch = Math.atan2(dz, Math.hypot(drop, dx))
      hip.rotation.set(-pitch - bend / 2, 0, Math.atan2(dx, drop), 'ZXY')
      knee.rotation.x = bend
      ankle.quaternion.multiplyQuaternions(hip.quaternion, knee.quaternion).invert()
      ankle.rotateY(limb.side * 0.065)
      shadow.position.set(hip.position.x + dx, 0.002, this.pelvis.position.z + dz + 0.053)
      shadow.visible = Math.abs(this.root.position.y) < 0.01 && ground - drop < 0.045
    }
  }

  dispose() {
    this.root.removeFromParent()
    this.paint.dispose()
  }
}
