import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import type { Cut, Prop } from './scene-types'

export function part(
  parent: THREE.Object3D,
  shape: THREE.BufferGeometry,
  material: THREE.Material,
  x: number,
  y: number,
  z: number,
  w = 1,
  h = 1,
  d = 1
) {
  const mesh = new THREE.Mesh(shape, material)
  mesh.position.set(x, y, z)
  mesh.scale.set(w, h, d)
  mesh.castShadow = mesh.receiveShadow = true
  parent.add(mesh)
  return mesh
}

export function finish(color: THREE.ColorRepresentation, roughness = 0.64, metalness = 0) {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness })
}

// 세트와 인형에서 같은 형상을 공유한다. 색이 바뀌는 외피만 개체별로 소유한다.
export class StageKit {
  readonly box = new THREE.BoxGeometry()
  readonly bevel = new RoundedBoxGeometry(1, 1, 1, 2, 0.045)
  readonly pad = new RoundedBoxGeometry(1, 1, 1, 3, 0.23)
  readonly ball = new THREE.SphereGeometry(0.5, 24, 16)
  readonly rod = new THREE.CylinderGeometry(0.5, 0.5, 1, 20)
  readonly planter = new THREE.CylinderGeometry(0.5, 0.37, 1, 28)
  readonly plane = new THREE.PlaneGeometry()
  readonly enamel = finish(0xfff6df, 0.32, 0.09)
  readonly graphite = finish(0x424953, 0.44, 0.23)
  readonly nickel = finish(0xa6adb1, 0.35, 0.36)
  readonly trim = finish(0xd7d8d5, 0.48)
  readonly hinge = finish(0x736455, 0.41, 0.2)
  readonly contact = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexShader: `
      varying vec2 vPoint;
      void main() {
        vPoint = uv * 2.0 - 1.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec2 vPoint;
      void main() {
        float falloff = max(0.0, 1.0 - dot(vPoint, vPoint));
        gl_FragColor = vec4(0.045, 0.055, 0.075, 0.38 * falloff * falloff);
      }`,
  })

  shadow(parent: THREE.Object3D, width: number, depth: number) {
    const shadow = part(parent, this.plane, this.contact, 0, 0.003, 0, width, depth, 1)
    shadow.rotation.x = -Math.PI / 2
    shadow.castShadow = shadow.receiveShadow = false
    shadow.layers.set(1) // 컬러 패스 전용. 깊이 및 피킹에서 제외한다.
    return shadow
  }

  dispose() {
    for (const resource of Object.values(this)) {
      if (resource instanceof THREE.BufferGeometry || resource instanceof THREE.Material) resource.dispose()
    }
  }
}

// 창호와 벽체 부재는 벽 한 면당 한 묶음으로 그린다. 로컬 +Z가 실내 방향이다.
function studioWall(kit: StageKit, wall: THREE.Material, glass: THREE.Material, side: boolean) {
  const group = new THREE.Group()
  const panels: [number, number, number, number, number, number, number][] = []
  const add = (color: number, x: number, y: number, z: number, w: number, h: number, d: number) =>
    panels.push([color, x, y, z, w, h, d])
  const edge = 0xb6babd,
    inset = 0x505861,
    facing = 0x858d94
  add(side ? 0x737c85 : 0x92999f, 0, 0.5, -0.012, 1, 1, 0.024)
  add(inset, 0, 0.027, 0.003, 1, 0.054, 0.008)
  add(facing, 0, 0.023, 0.008, 1, 0.036, 0.006)
  add(edge, 0, 0.052, 0.01, 1, 0.006, 0.008)
  add(inset, 0, 0.95, 0.006, 1, 0.044, 0.015)
  add(edge, 0, 0.972, 0.012, 1, 0.028, 0.022)
  add(facing, 0, 0.925, 0.01, 1, 0.018, 0.017)
  const cx = side ? 0.025 : -0.255
  const w = side ? 0.59 : 0.325
  const sill = side ? 0.2 : 0.306,
    top = 0.844
  const h = top - sill,
    cy = (sill + top) / 2
  const columns = side ? 5 : 4
  for (let i = 0; i <= 10; i++) {
    const x = (i - 5) * 0.098
    const full = Math.abs(x - cx) > w / 2 + 0.025
    const height = (full ? 0.915 : sill - 0.036) - 0.056
    add(0x656e78, x, 0.056 + height / 2, 0.001, 0.005, height, 0.004)
    add(0xa6acb0, x + 0.003, 0.056 + height / 2, 0.004, 0.003, height, 0.008)
  }
  // 뒷벽에는 세로 리브와 고창이 달린 문을 둔다.
  if (!side) {
    for (let i = 0; i < 13; i++) {
      add(i % 3 ? 0x777f88 : 0x646c76, 0.296 + i * 0.015, 0.489, 0.009, 0.006, 0.862, 0.018)
    }
    add(inset, 0.126, 0.387, 0.008, 0.196, 0.774, 0.016)
    add(0x717b85, 0.126, 0.33, 0.018, 0.172, 0.655, 0.01)
    for (const y of [0.169, 0.487]) {
      add(0x606a74, 0.126, y, 0.024, 0.138, 0.254, 0.006)
      add(0x7a848e, 0.126, y, 0.028, 0.128, 0.232, 0.005)
    }
    for (const x of [0.031, 0.221]) add(edge, x, 0.392, 0.02, 0.01, 0.784, 0.024)
    add(edge, 0.126, 0.78, 0.02, 0.2, 0.02, 0.024)
    add(0xb6c4cc, 0.126, 0.713, 0.018, 0.17, 0.08, 0.008)
    add(inset, 0.18, 0.301, 0.034, 0.022, 0.011, 0.016)
  }
  add(inset, cx, cy, 0.006, w + 0.035, h + 0.058, 0.012)
  const light = part(group, kit.plane, glass, cx, cy, 0.013, w, h, 1)
  light.castShadow = light.receiveShadow = false
  for (let i = 0; i <= columns; i++) {
    const x = cx + w * (i / columns - 0.5)
    const frame = i === 0 || i === columns
    add(frame ? edge : 0x59616a, x, cy, 0.019, frame ? 0.012 : 0.0055, h + 0.026, 0.016)
    if (!frame) add(0xa1a8ab, x, cy, 0.028, 0.0025, h, 0.003)
  }
  for (const y of [sill, sill + h * 0.4, top - h * 0.21, top]) {
    add(y === top || y === sill ? edge : inset, cx, y, 0.02, w + 0.014, 0.014, 0.018)
  }
  add(0x636a72, cx, sill - 0.032, 0.015, w + 0.027, 0.022, 0.027)
  add(0xc7cacf, cx, sill - 0.012, 0.024, w + 0.05, 0.022, 0.052)
  const pieces = new THREE.InstancedMesh(kit.box, wall, panels.length)
  const matrix = new THREE.Matrix4()
  const tint = new THREE.Color()
  panels.forEach(([color, x, y, z, width, height, depth], index) => {
    pieces.setMatrixAt(index, matrix.makeScale(width, height, depth).setPosition(x, y, z))
    pieces.setColorAt(index, tint.setHex(color))
  })
  pieces.receiveShadow = true
  group.add(pieces)
  return group
}

export class StudioSet {
  readonly root = new THREE.Group()
  private readonly wall = finish(0xffffff, 0.82)
  private readonly floor = finish(0x858b91, 0.79)
  private readonly glass = new THREE.ShaderMaterial({
    vertexShader: `
      varying vec2 vPane;
      void main() {
        vPane = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec2 vPane;
      void main() {
        float t = smoothstep(0.0, 0.9, vPane.y);
        vec3 sky = mix(vec3(0.56, 0.65, 0.7), vec3(0.97, 0.965, 0.89), t);
        gl_FragColor = vec4(sky, 1.0);
      }`,
  })
  private readonly grid = { value: 0 }
  private readonly span = { value: new THREE.Vector2() }
  private readonly back: THREE.Group
  private readonly left: THREE.Group

  constructor(kit: StageKit) {
    this.back = studioWall(kit, this.wall, this.glass, false)
    this.left = studioWall(kit, this.wall, this.glass, true)
    this.back.position.z = -0.5
    this.left.position.x = -0.5
    this.left.rotation.y = Math.PI / 2
    this.root.add(this.back, this.left)
    const base = part(this.root, kit.bevel, kit.graphite, 0, -0.023, 0, 1.008, 0.043, 1.008)
    base.castShadow = false
    const floor = part(this.root, kit.plane, this.floor, 0, 0, 0)
    floor.rotation.x = -Math.PI / 2
    floor.castShadow = false

    // 측창 채광과 몰딩 아래 음영은 바닥 재질에 넣고 미터 격자만 편집 모드에서 켠다.
    this.floor.defines = { ...this.floor.defines, USE_UV: '' }
    this.floor.customProgramCacheKey = () => 'studio-floor'
    this.floor.onBeforeCompile = (shader) => {
      shader.uniforms.gridOpacity = this.grid
      shader.uniforms.floorSize = this.span
      shader.fragmentShader =
        'uniform float gridOpacity; uniform vec2 floorSize;\n' +
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          `
          #include <color_fragment>
          vec2 floorUV = vec2(vUv.x, 1.0 - vUv.y);
          vec2 edge = min(floorUV, 1.0 - floorUV) * floorSize;
          float border = min(edge.x, edge.y);
          diffuseColor.rgb *= mix(0.54, 1.0, smoothstep(0.0, 0.32, border));
          diffuseColor.rgb *= 0.98 + 0.02 * sin(floorUV.y * 14.0);
          vec2 windowUV = vec2((floorUV.x - 0.074) / 0.43,
                               (floorUV.y - 0.18 - 0.46 * floorUV.x) / 0.59);
          vec2 paneEdge = min(windowUV, 1.0 - windowUV);
          float wash = smoothstep(-0.035, 0.04, min(paneEdge.x, paneEdge.y));
          float jamb = abs(fract(windowUV.y * 5.0 + 0.5) - 0.5);
          wash *= 0.28 + 0.72 * smoothstep(0.01, 0.095, jamb);
          wash *= 0.3 + 0.7 * smoothstep(0.0, 0.034, min(abs(windowUV.x - 0.21), abs(windowUV.x - 0.6)));
          diffuseColor.rgb += vec3(0.23, 0.20, 0.15) * wash;
          vec2 coord = (floorUV - 0.5) * floorSize;
          vec2 fw = max(fwidth(coord), vec2(0.0001));
          vec2 gap = abs(fract(coord + 0.5) - 0.5) / fw;
          float line = 1.0 - smoothstep(0.25, 1.18, min(gap.x, gap.y));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.065, 0.08, 0.1), line * gridOpacity);
        `
        )
    }
  }

  update(size: Cut['set'], eye: THREE.Vector3, guides: boolean) {
    this.root.scale.set(size.width, size.height, size.depth)
    this.span.value.set(size.width, size.depth)
    this.grid.value = guides ? 0.42 : 0
    this.back.visible = eye.z > -size.depth * 0.44
    this.left.visible = eye.x > -size.width * 0.44
  }

  dispose() {
    this.root.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) obj.dispose()
    })
    this.floor.dispose()
    this.wall.dispose()
    this.glass.dispose()
  }
}

// 로컬 바닥 중앙이 원점인 단위 소품. 실제 크기와 회전은 배치할 때 한 번만 적용한다.
export function makeProp(kit: StageKit, kind: Exclude<Prop['kind'], 'model'>, paint: THREE.Material) {
  const group = new THREE.Group()
  const block = (mat: THREE.Material, x: number, y: number, z: number, w: number, h: number, d: number) =>
    part(group, kit.bevel, mat, x, y, z, w, h, d)
  const { graphite, nickel, trim } = kit
  switch (kind) {
    case 'box':
      block(paint, 0, 0.47, 0, 0.98, 0.94, 0.98)
      block(graphite, 0, 0.897, 0, 0.99, 0.022, 0.99)
      block(paint, 0, 0.954, 0, 1, 0.092, 1)
      for (const x of [-0.33, 0.33]) block(nickel, x, 0.87, 0.491, 0.09, 0.134, 0.018)
      block(graphite, 0, 0.712, 0.492, 0.264, 0.055, 0.016)
      break
    case 'chair':
      for (const x of [-0.405, 0.405]) {
        for (const z of [-0.375, 0.375]) block(graphite, x, 0.23, z, 0.088, 0.46, 0.09)
        block(nickel, x, 0.675, -0.401, 0.075, 0.52, 0.071)
        block(graphite, x, 0.295, 0, 0.052, 0.043, 0.72)
      }
      block(nickel, 0, 0.451, 0, 0.927, 0.048, 0.94)
      part(group, kit.pad, paint, 0, 0.502, 0.016, 1, 0.092, 0.968)
      part(group, kit.pad, paint, 0, 0.85, -0.42, 1, 0.3, 0.16)
      break
    case 'table':
      block(paint, 0, 0.957, 0, 1, 0.086, 1)
      block(nickel, 0, 0.903, 0, 0.97, 0.027, 0.977)
      for (const x of [-0.43, 0.43]) {
        block(graphite, x, 0.845, 0, 0.048, 0.11, 0.88)
        for (const z of [-0.385, 0.385]) {
          block(graphite, x, 0.446, z, 0.043, 0.892, 0.081)
          block(nickel, x, 0.024, z, 0.046, 0.048, 0.085)
        }
      }
      for (const z of [-0.385, 0.385]) block(graphite, 0, 0.845, z, 0.85, 0.1, 0.04)
      break
    case 'plant': {
      part(group, kit.planter, paint, 0, 0.134, 0, 0.53, 0.268, 0.53)
      part(group, kit.rod, trim, 0, 0.258, 0, 0.575, 0.048, 0.575)
      part(group, kit.rod, graphite, 0, 0.284, 0, 0.512, 0.012, 0.512)
      part(group, kit.rod, graphite, 0, 0.559, 0, 0.025, 0.564, 0.025)
      for (let i = 0; i < 13; i++) {
        const shoot = new THREE.Group()
        shoot.position.y = 0.318 + i * 0.035
        shoot.rotation.set(0, i * 2.4, -1.08 + i * 0.075, 'YXZ')
        const length = 0.515 - i * 0.021
        part(shoot, kit.ball, i % 3 ? paint : nickel, 0, length * 0.5, 0, 0.067, length, 0.22)
        group.add(shoot)
      }
      break
    }
    case 'wall':
      block(paint, 0, 0.5, 0, 1, 1, 0.8)
      for (const z of [-0.45, 0.45]) {
        block(nickel, 0, 0.034, z, 1, 0.068, 0.1)
        block(trim, 0, 0.986, z, 1, 0.028, 0.1)
        for (const x of [-0.25, 0, 0.25]) block(nickel, x, 0.52, z, 0.006, 0.903, 0.067)
      }
      break
    case 'door':
      block(graphite, 0, 0.471, -0.12, 0.928, 0.942, 0.34)
      block(paint, 0, 0.465, 0.05, 0.886, 0.93, 0.36)
      for (const x of [-0.474, 0.474]) block(trim, x, 0.5, 0, 0.052, 1, 1)
      block(trim, 0, 0.975, 0, 0.9, 0.05, 1)
      for (const y of [0.23, 0.692]) {
        block(nickel, 0, y, 0.234, 0.725, 0.364, 0.056)
        block(paint, 0, y, 0.26, 0.687, 0.344, 0.055)
      }
      block(graphite, 0.363, 0.462, 0.32, 0.059, 0.082, 0.28)
      block(nickel, 0.308, 0.473, 0.46, 0.157, 0.02, 0.08)
      break
    case 'window':
      for (const x of [-0.47, 0.47]) block(paint, x, 0.5, 0, 0.06, 1, 0.8)
      for (const y of [0.035, 0.965]) block(paint, 0, y, 0, 1, 0.07, 1)
      for (const x of [-0.147, 0.147]) block(nickel, x, 0.5, 0, 0.025, 0.86, 0.41)
      block(trim, 0, 0.623, 0, 0.88, 0.035, 0.52)
      break
  }
  return group
}
