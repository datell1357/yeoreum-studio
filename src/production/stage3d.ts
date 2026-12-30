import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { clone } from 'three/addons/utils/SkeletonUtils.js'
import { BodyForms, Mannequin } from './mannequin'
import { finish, makeProp, StageKit, StudioSet } from './set-props'
import type { Aspect, Cut, Prop, RenderParams, V3 } from './scene-types'

const NEAR = 0.05,
  FAR = 24
const DEG = Math.PI / 180
const OUTPUT: Record<Aspect, [number, number]> = {
  '16:9': [768, 432],
  '9:16': [432, 768],
  '1:1': [512, 512],
}
const { clamp, lerp } = THREE.MathUtils

function interpolate(out: THREE.Vector3, from: V3, to: V3, t: number) {
  return out.set(lerp(from[0], to[0], t), lerp(from[1], to[1], t), lerp(from[2], to[2], t))
}

function disposeInstance(obj: THREE.Object3D) {
  if (obj instanceof THREE.SkinnedMesh) obj.skeleton.dispose()
  if (obj instanceof THREE.InstancedMesh) obj.dispose()
}

function releaseModel(scenes: THREE.Group[]) {
  const resources = new Set<THREE.BufferGeometry | THREE.Material | THREE.Texture>()
  const images = new Set<ImageBitmap>()
  for (const scene of scenes)
    scene.traverse((obj) => {
      disposeInstance(obj)
      if (!(obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.Points)) return
      resources.add(obj.geometry)
      for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) {
        if (resources.has(material)) continue
        resources.add(material)
        for (const value of Object.values(material)) {
          if (!(value instanceof THREE.Texture)) continue
          resources.add(value)
          if (typeof ImageBitmap !== 'undefined' && value.image instanceof ImageBitmap)
            images.add(value.image)
        }
      }
    })
  for (const resource of resources) resource.dispose()
  for (const image of images) image.close()
}

type Model = { root: THREE.Group; scenes: GLTF['scenes'] }

async function parseModel(data: ArrayBuffer): Promise<Model> {
  const manager = new THREE.LoadingManager()
  let failed = false
  manager.onError = () => {
    failed = true
  }
  manager.setURLModifier((url) => {
    if (/^(data|blob):/i.test(url)) return url
    failed = true
    throw new Error('외부 리소스는 사용할 수 없습니다.')
  })
  const loader = new GLTFLoader(manager)
  loader.register((parser) => {
    // JSON과 GLB 모두 첫 리소스를 읽기 전에 검사한다. blob은 로더가 만든 내부 이미지에만 허용한다.
    const { buffers = [], images = [] } = parser.json as {
      buffers?: { uri?: unknown }[]
      images?: { uri?: unknown }[]
    }
    for (const asset of [...buffers, ...images]) {
      if (asset.uri !== undefined && (typeof asset.uri !== 'string' || !/^data:/i.test(asset.uri))) {
        throw new Error('내장 리소스가 필요합니다.')
      }
    }
    return {
      name: 'LocalResources',
      // 기본 로더는 일부 이미지 디코딩 실패를 빈 텍스처로 처리한다.
      async loadTexture(index) {
        const texture = await parser.loadTexture(index)
        if (!texture) failed = true
        return texture
      },
    }
  })
  const result = await loader.parseAsync(data, '')
  try {
    if (failed || !result.scene) throw new Error('모델 리소스를 읽을 수 없습니다.')
    result.scene.traverse((obj) => {
      if (obj instanceof THREE.Light) obj.visible = false
      if (obj instanceof THREE.Mesh) obj.castShadow = obj.receiveShadow = true
    })
    const box = new THREE.Box3().setFromObject(result.scene, true)
    const size = box.getSize(new THREE.Vector3())
    if (box.isEmpty() || !Number.isFinite(size.lengthSq()) || size.lengthSq() === 0) {
      throw new Error('모델의 크기를 판별할 수 없습니다.')
    }
    const center = box.getCenter(new THREE.Vector3())
    const root = new THREE.Group()
    root.add(result.scene)
    root.scale.set(1 / (size.x || 1), 1 / (size.y || 1), 1 / (size.z || 1))
    root.position.set(-center.x, -box.min.y, -center.z).multiply(root.scale)
    return { root, scenes: result.scenes }
  } catch (error) {
    releaseModel(result.scenes)
    throw error
  }
}

class PlacedProp {
  readonly root = new THREE.Group()
  readonly kind: Prop['kind']
  readonly model?: Model
  private readonly paint?: THREE.MeshStandardMaterial
  private readonly contacts = new THREE.Group()
  private color = ''

  constructor(kit: StageKit, prop: Prop, model?: Model) {
    this.kind = prop.kind
    this.model = model
    if (prop.kind === 'model') {
      if (!model) throw new Error('모델을 먼저 준비해 주세요.')
      this.root.add(clone(model.root))
    } else {
      this.paint = finish(prop.color)
      this.root.add(makeProp(kit, prop.kind, this.paint))
    }
    this.root.add(this.contacts)
    if (prop.kind === 'chair' || prop.kind === 'table') {
      const table = prop.kind === 'table'
      for (const x of [-1, 1])
        for (const z of [-1, 1]) {
          const foot = kit.shadow(this.contacts, table ? 0.18 : 0.4, 0.38)
          foot.position.x = x * (table ? 0.43 : 0.405)
          foot.position.z = z * (table ? 0.385 : 0.375)
        }
    } else if (prop.kind !== 'window') {
      const width = prop.kind === 'plant' ? 0.85 : 1.57
      kit.shadow(this.contacts, width, width)
    }
  }

  update(prop: Prop) {
    this.root.position.fromArray(prop.position)
    this.root.scale.fromArray(prop.size)
    this.root.rotation.y = prop.yaw * DEG
    this.contacts.visible = Math.abs(prop.position[1]) < 0.01
    if (this.paint && this.color !== prop.color) {
      this.color = prop.color
      this.paint.color.set(prop.color)
    }
  }

  dispose() {
    this.root.removeFromParent()
    this.paint?.dispose()
    if (this.model) this.root.traverse(disposeInstance)
  }
}

// 원근 투영의 클립 W는 카메라 앞쪽 거리(m)다. 출력 감마나 톤 매핑을 거치지 않는다.
function linearDepth() {
  return new THREE.ShaderMaterial({
    vertexShader: THREE.ShaderLib.depth.vertexShader,
    fragmentShader: `
      uniform float nearPlane;
      uniform float farPlane;
      void main() {
        float meters = 1.0 / gl_FragCoord.w;
        float value = clamp((farPlane - meters) / (farPlane - nearPlane), 0.0, 1.0);
        gl_FragColor = vec4(vec3(value), 1.0);
      }`,
    uniforms: { nearPlane: { value: NEAR }, farPlane: { value: FAR } },
    side: THREE.DoubleSide,
    toneMapped: false,
  })
}

function lines(coords: number[], color: number, opacity: number) {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3))
  const material = new THREE.LineBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
    toneMapped: false,
  })
  return new THREE.LineSegments(geometry, material)
}

class Guides {
  readonly root = new THREE.Group()
  private readonly ring = new THREE.Mesh(
    new THREE.RingGeometry(0.953, 1, 72).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xffca48, side: THREE.DoubleSide, toneMapped: false })
  )
  private readonly paths = lines([], 0xffdc82, 0.96)
  private readonly frame = lines(
    [
      0, 0, 0, -1, -1, -1, 0, 0, 0, 1, -1, -1, 0, 0, 0, -1, 1, -1, 0, 0, 0, 1, 1, -1, -1, -1, -1, 1, -1, -1,
      1, -1, -1, 1, 1, -1, 1, 1, -1, -1, 1, -1, -1, 1, -1, -1, -1, -1, -0.25, 1, -1, 0, 1.35, -1, 0, 1.35, -1,
      0.25, 1, -1,
    ],
    0x8cdeff,
    0.95
  )
  private readonly thirds = lines(
    [-1, -3, -1, -1, 3, -1, 1, -3, -1, 1, 3, -1, -3, -1, -1, 3, -1, -1, -3, 1, -1, 3, 1, -1],
    0xffffff,
    0.22
  )
  private readonly light = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.105),
    new THREE.MeshBasicMaterial({ color: 0xffe0a4, wireframe: true })
  )

  constructor() {
    this.root.add(this.paths, this.ring, this.frame, this.thirds, this.light)
    this.paths.frustumCulled = false
    this.thirds.renderOrder = 10
    this.thirds.material.depthTest = false
  }

  update(params: RenderParams, camera: THREE.PerspectiveCamera, aim: THREE.Vector3, selected?: THREE.Group) {
    const { cut, view, guides } = params
    this.ring.visible = !!selected
    if (selected) {
      const prop = cut.props.find((p) => p.id === params.selected)
      this.ring.position.copy(selected.position)
      this.ring.position.y += 0.011
      this.ring.rotation.y = selected.rotation.y
      if (prop) this.ring.scale.set(prop.size[0] * 0.705 + 0.05, 1, prop.size[2] * 0.705 + 0.05)
      else this.ring.scale.setScalar(0.39 * selected.scale.x)
    }
    this.paths.visible = guides
    this.thirds.visible = guides && view === 'camera'
    this.light.visible = this.frame.visible = guides && view !== 'camera'
    if (!guides) return
    this.light.position.fromArray(cut.light.position)
    const helper = view === 'camera' ? this.thirds : this.frame
    helper.quaternion.copy(camera.quaternion)
    helper.position.copy(camera.position)
    const distance = view === 'camera' ? 0.12 : 1.08
    const half = (distance * Math.tan((camera.fov * DEG) / 2)) / (view === 'camera' ? 3 : 1)
    helper.scale.set(half * camera.aspect, half, distance)
    const count = cut.actors.length * 6 + 4
    if (this.paths.geometry.attributes.position.count < count) {
      this.paths.geometry.dispose()
      const positions = new THREE.BufferAttribute(new Float32Array(count * 3), 3)
      this.paths.geometry.setAttribute('position', positions.setUsage(THREE.DynamicDrawUsage))
    }
    const positions = this.paths.geometry.attributes.position
    let index = 0
    for (const { from, to } of cut.actors) {
      const x = to[0] - from[0],
        z = to[2] - from[2]
      const length = Math.hypot(x, z)
      if (length < 0.001) continue
      const n = Math.min(0.145 / length, 0.32)
      positions.setXYZ(index++, from[0], from[1] + 0.016, from[2])
      positions.setXYZ(index++, to[0], to[1] + 0.016, to[2])
      for (const sign of [-0.43, 0.43]) {
        positions.setXYZ(index++, to[0] - (x + sign * z) * n, to[1] + 0.016, to[2] - (z - sign * x) * n)
        positions.setXYZ(index++, to[0], to[1] + 0.016, to[2])
      }
    }
    if (view !== 'camera') {
      positions.setXYZ(index++, ...cut.camera.from)
      positions.setXYZ(index++, ...cut.camera.to)
      positions.setXYZ(index++, camera.position.x, camera.position.y, camera.position.z)
      positions.setXYZ(index++, aim.x, aim.y, aim.z)
    }
    this.paths.geometry.setDrawRange(0, index)
    positions.needsUpdate = true
  }

  dispose() {
    for (const item of [this.frame, this.thirds, this.paths, this.ring, this.light]) {
      item.geometry.dispose()
      item.material.dispose()
    }
  }
}

export class Stage3D {
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene = new THREE.Scene()
  private readonly kit = new StageKit()
  private readonly forms = new BodyForms()
  private readonly room = new StudioSet(this.kit)
  private readonly guides = new Guides()
  private readonly actors = new Map<string, Mannequin>()
  private readonly props = new Map<string, PlacedProp>()
  private readonly models = new Map<string, Model>()
  private readonly objects = new THREE.Group()
  private readonly activeIds = new Set<string>()
  private readonly key = new THREE.DirectionalLight()
  private readonly depth = linearDepth()
  private readonly background = new THREE.Color(0x343a43)
  private readonly black = new THREE.Color(0)
  private readonly camera = new THREE.PerspectiveCamera(40, 1, NEAR, FAR)
  private readonly free = new THREE.PerspectiveCamera(42, 1, NEAR, 500)
  private readonly top = new THREE.OrthographicCamera(-1, 1, 1, -1, NEAR, 500)
  private readonly orbit: OrbitControls
  private readonly pan: OrbitControls
  private readonly aim = new THREE.Vector3()
  private readonly ray = new THREE.Raycaster()
  private readonly viewport = new THREE.Vector4()
  private readonly observer: ResizeObserver
  private readonly press = new THREE.Vector2()
  private pointer?: number
  private preview?: RenderParams
  private fittedFree = false
  private topSpan = 1
  private fittedTop = false
  private fitting = false
  private disposed = false
  private preparation = 0
  private preparing = Promise.resolve()

  constructor(
    private readonly host: HTMLDivElement,
    private readonly loadModel: (hash: string) => Promise<ArrayBuffer>,
    private readonly onPick: (id: string) => void,
    private readonly onError: (text: string) => void
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
    const renderer = this.renderer
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.06
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFShadowMap
    renderer.setClearColor(0x0e1013)
    const canvas = renderer.domElement
    Object.assign(canvas.style, {
      position: 'absolute',
      inset: '0',
      display: 'block',
      width: '100%',
      height: '100%',
    })
    host.appendChild(canvas)

    const sky = new THREE.HemisphereLight(0xe4efff, 0xd9c4ad, 1.55)
    const rim = new THREE.DirectionalLight(0xd6eaff, 1.54)
    rim.position.set(2, 3, -4)
    const bounce = new THREE.DirectionalLight(0xfff0dc, 0.49)
    bounce.position.set(3, 1, 4)
    this.key.castShadow = true
    this.key.shadow.mapSize.set(1024, 1024)
    this.key.shadow.normalBias = 0.011
    this.key.shadow.bias = -0.00022
    this.key.shadow.radius = 2.5
    this.scene.add(
      this.room.root,
      this.objects,
      this.guides.root,
      this.key,
      this.key.target,
      sky,
      rim,
      bounce
    )

    this.free.position.set(6, 5, 8)
    this.orbit = new OrbitControls(this.free, canvas)
    this.orbit.minDistance = 0.22
    this.orbit.maxDistance = 250
    this.orbit.maxPolarAngle = Math.PI * 0.499
    this.top.up.set(0, 0, -1)
    this.top.position.set(0, 100, 0)
    this.pan = new OrbitControls(this.top, canvas)
    this.pan.enableRotate = false
    this.pan.mouseButtons.LEFT = THREE.MOUSE.PAN
    this.pan.touches.ONE = THREE.TOUCH.PAN
    this.pan.minZoom = 0.1
    this.pan.maxZoom = 64
    for (const controls of [this.orbit, this.pan]) {
      controls.enabled = false
      controls.addEventListener('change', this.redraw)
    }
    canvas.addEventListener('pointerdown', this.pointerDown)
    canvas.addEventListener('pointermove', this.pointerMove)
    canvas.addEventListener('pointerup', this.pointerUp)
    canvas.addEventListener('pointercancel', this.cancelPick)
    canvas.addEventListener('webglcontextlost', this.contextLost)
    canvas.addEventListener('webglcontextrestored', this.redraw)
    this.observer = new ResizeObserver(this.redraw)
    this.observer.observe(host)
  }

  async prepare(cuts: Cut[]): Promise<void> {
    const task = this.preparing.then(() => this.prepareModels(cuts))
    this.preparing = task.catch(() => {})
    return task
  }

  private async prepareModels(cuts: Cut[]) {
    if (this.disposed) throw new Error('종료된 3D 스테이지입니다.')
    const ticket = ++this.preparation
    const requested = new Map<string, string>()
    for (const [i, cut] of cuts.entries()) {
      for (const [j, prop] of cut.props.entries()) {
        if (prop.kind !== 'model') continue
        const label = i + 1 + '번 컷 ' + (j + 1) + '번 소품'
        if (!prop.model?.trim()) throw new Error(label + '에 연결된 모델이 없습니다.')
        if (!requested.has(prop.model)) requested.set(prop.model, label)
      }
    }
    const loaded = new Map<string, Model>()
    for (const [hash, label] of requested) {
      if (this.models.has(hash)) continue
      try {
        const data = await this.loadModel(hash)
        if (this.disposed) throw new Error()
        loaded.set(hash, await parseModel(data))
        if (this.disposed) throw new Error()
      } catch {
        for (const model of loaded.values()) releaseModel(model.scenes)
        if (this.disposed) throw new Error('종료된 3D 스테이지입니다.')
        throw new Error(label + '의 모델을 열 수 없습니다. 파일과 내장 리소스를 확인해 주세요.')
      }
    }
    if (ticket !== this.preparation) {
      for (const model of loaded.values()) releaseModel(model.scenes)
      return
    }
    for (const [hash, model] of this.models) {
      if (requested.has(hash)) continue
      for (const [id, placed] of this.props) {
        if (placed.model !== model) continue
        placed.dispose()
        this.props.delete(id)
      }
      releaseModel(model.scenes)
      this.models.delete(hash)
    }
    for (const [hash, model] of loaded) this.models.set(hash, model)
  }

  show(params: RenderParams): void {
    if (this.disposed) return
    if (this.preview?.view !== params.view) this.cancelPick()
    this.preview = params
    this.orbit.enabled = params.view === 'free'
    this.pan.enabled = params.view === 'top'
    this.redraw()
  }

  fit(): void {
    if (!this.preview || this.disposed) return
    if (this.preview.view === 'free') this.fittedFree = false
    if (this.preview.view === 'top') this.fittedTop = false
    this.redraw()
  }

  capture(cut: Cut, frame: number, aspect: Aspect, depth: boolean): string {
    if (this.disposed || this.renderer.getContext().isContextLost())
      throw new Error('3D 화면에 접근할 수 없습니다.')
    this.preview = undefined
    this.cancelPick()
    this.orbit.enabled = this.pan.enabled = false
    const [width, height] = OUTPUT[aspect]
    this.draw({ cut, frame, aspect, view: 'camera', guides: false }, width, height, depth)
    const png = this.renderer.domElement.toDataURL('image/png')
    const prefix = 'data:image/png;base64,'
    if (!png.startsWith(prefix) || png.length === prefix.length)
      throw new Error('프리비즈 PNG를 만들지 못했습니다.')
    return png.slice(prefix.length)
  }

  private readonly redraw = () => {
    if (!this.preview || this.fitting || this.disposed) return
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    const width = Math.round(this.host.clientWidth * ratio)
    const height = Math.round(this.host.clientHeight * ratio)
    if (width < 1 || height < 1) return
    try {
      this.draw(this.preview, width, height, false)
    } catch (error) {
      this.onError(error instanceof Error ? error.message : '3D 장면을 표시할 수 없습니다.')
    }
  }

  private draw(params: RenderParams, width: number, height: number, depth: boolean) {
    const { cut, view, aspect } = params
    const frame = clamp(Math.trunc(params.frame), 0, Math.max(0, cut.frames - 1))
    const t = cut.frames > 1 ? frame / (cut.frames - 1) : 0
    const [filmWidth, filmHeight] = OUTPUT[aspect]
    const ratio = filmWidth / filmHeight
    this.syncObjects(cut, t, frame)
    this.setLight(cut)
    const shot = cut.camera
    interpolate(this.camera.position, shot.from, shot.to, t)
    interpolate(this.aim, shot.target, shot.aim, t)
    // 세로 화면도 센서의 가로 폭을 36mm로 고정한다.
    this.camera.aspect = ratio
    this.camera.fov = (2 * Math.atan(18 / (shot.lens * ratio))) / DEG
    this.camera.lookAt(this.aim)
    this.camera.rotateZ(shot.roll * DEG)
    this.camera.updateProjectionMatrix()
    if (view !== 'camera') this.setObserver(params, width / height)
    const eye = this[view]
    this.room.update(cut.set, eye.position, params.guides)
    this.guides.root.visible = !!this.preview && (params.guides || !!params.selected)
    if (this.guides.root.visible) {
      const id = params.selected
      const selected = id ? (this.actors.get(id) ?? this.props.get(id)) : undefined
      this.guides.update(params, this.camera, this.aim, selected?.root)
    }

    const renderer = this.renderer
    if (renderer.domElement.width !== width || renderer.domElement.height !== height) {
      renderer.setSize(width, height, false)
    }
    const w = view === 'camera' ? Math.max(1, Math.min(width, Math.round(height * ratio))) : width
    const h = view === 'camera' ? Math.max(1, Math.min(height, Math.round(width / ratio))) : height
    const rect = this.viewport.set(Math.floor((width - w) / 2), Math.floor((height - h) / 2), w, h)
    const bars = w !== width || h !== height
    renderer.setScissorTest(false)
    if (bars) {
      renderer.setClearColor(0x0e1013)
      renderer.clear()
      renderer.setScissor(rect)
      renderer.setScissorTest(true)
    }
    renderer.setViewport(rect)
    this.scene.background = depth ? this.black : this.background
    this.scene.overrideMaterial = depth ? this.depth : null
    if (depth) eye.layers.disable(1)
    else eye.layers.enable(1)
    renderer.shadowMap.autoUpdate = !depth
    renderer.render(this.scene, eye)
  }

  private syncObjects(cut: Cut, t: number, frame: number) {
    this.activeIds.clear()
    for (const actor of cut.actors) this.activeIds.add(actor.id)
    for (const [id, rig] of this.actors) {
      if (this.activeIds.has(id)) continue
      rig.dispose()
      this.actors.delete(id)
    }
    this.activeIds.clear()
    for (const prop of cut.props) this.activeIds.add(prop.id)
    for (const [id, item] of this.props) {
      if (this.activeIds.has(id)) continue
      item.dispose()
      this.props.delete(id)
    }
    for (const actor of cut.actors) {
      let rig = this.actors.get(actor.id)
      if (!rig) {
        rig = new Mannequin(this.kit, this.forms)
        rig.root.name = actor.id
        this.actors.set(actor.id, rig)
        this.objects.add(rig.root)
      }
      rig.update(actor, t, frame)
    }
    for (const [index, prop] of cut.props.entries()) {
      const model = prop.kind === 'model' && prop.model ? this.models.get(prop.model) : undefined
      if (prop.kind === 'model' && !model) {
        throw new Error(index + 1 + '번 소품의 모델이 준비되지 않았습니다.')
      }
      let item = this.props.get(prop.id)
      if (!item || item.kind !== prop.kind || item.model !== model) {
        item?.dispose()
        item = new PlacedProp(this.kit, prop, model)
        item.root.name = prop.id
        this.props.set(prop.id, item)
        this.objects.add(item.root)
      }
      item.update(prop)
    }
  }

  private setLight({ light, set }: Cut) {
    this.key.color.set(light.color)
    this.key.intensity = light.intensity
    const extent = Math.hypot(set.width, set.height, set.depth) * 0.53
    const target = this.key.target.position.set(0, set.height * 0.5, 0)
    const direction = this.key.position.fromArray(light.position).sub(target)
    if (direction.lengthSq() < 1e-8) direction.set(0, 1, 0)
    direction.setLength(extent + 1).add(target)
    const shadow = this.key.shadow.camera
    if (shadow.right !== extent) {
      shadow.left = shadow.bottom = -extent
      shadow.right = shadow.top = extent
      shadow.far = 2 * extent + 2
      shadow.updateProjectionMatrix()
    }
  }

  private setObserver(params: RenderParams, aspect: number) {
    const overhead = params.view === 'top'
    const { cut } = params
    if (overhead ? !this.fittedTop : !this.fittedFree) {
      const { width, depth, height } = cut.set
      const bounds = new THREE.Box3(
        new THREE.Vector3(-width / 2, 0, -depth / 2),
        new THREE.Vector3(width / 2, height, depth / 2)
      )
      bounds.expandByObject(this.objects)
      for (const actor of cut.actors) {
        for (const p of [actor.from, actor.to]) bounds.expandByPoint(new THREE.Vector3(...p))
      }
      if (params.guides) {
        for (const p of [cut.camera.from, cut.camera.to, cut.light.position]) {
          bounds.expandByPoint(new THREE.Vector3(...p))
        }
      }
      const center = bounds.getCenter(new THREE.Vector3())
      const span = bounds.getSize(new THREE.Vector3())
      this.fitting = true
      try {
        if (overhead) {
          this.topSpan = 1.12 * Math.max(span.z, span.x / aspect)
          this.pan.target.copy(center)
          this.top.position.copy(center)
          this.top.position.y += Math.max(30, span.y + 2)
          this.top.zoom = 1
          this.pan.update()
          this.fittedTop = true
        } else {
          this.orbit.target.copy(center)
          const direction = new THREE.Vector3(0.62, 0.64, 1).normalize()
          const right = new THREE.Vector3().crossVectors(this.free.up, direction).normalize()
          const up = new THREE.Vector3().crossVectors(direction, right)
          const slope = Math.tan((this.free.fov * DEG) / 2)
          const corner = new THREE.Vector3()
          let distance = 0
          for (let i = 0; i < 8; i++) {
            corner.set(i & 1 ? 0.5 : -0.5, i & 2 ? 0.5 : -0.5, i & 4 ? 0.5 : -0.5).multiply(span)
            const projected = Math.max(Math.abs(corner.dot(right)) / aspect, Math.abs(corner.dot(up)))
            distance = Math.max(distance, corner.dot(direction) + projected / slope)
          }
          this.free.position.copy(center).addScaledVector(direction, distance * 1.07)
          this.orbit.update()
          this.fittedFree = true
        }
      } finally {
        this.fitting = false
      }
    }
    if (overhead) {
      this.top.right = (this.topSpan * aspect) / 2
      this.top.left = -this.top.right
      this.top.top = this.topSpan / 2
      this.top.bottom = -this.top.top
      this.top.updateProjectionMatrix()
    } else {
      this.free.aspect = aspect
      this.free.updateProjectionMatrix()
    }
  }

  private readonly pointerDown = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0 || !this.preview) return this.cancelPick()
    this.pointer = event.pointerId
    this.press.set(event.clientX, event.clientY)
  }

  private readonly cancelPick = () => {
    this.pointer = undefined
  }

  private readonly pointerMove = (event: PointerEvent) => {
    if (event.pointerId !== this.pointer) return
    if (Math.hypot(event.clientX - this.press.x, event.clientY - this.press.y) > 4) this.cancelPick()
  }

  private readonly pointerUp = (event: PointerEvent) => {
    this.pointerMove(event)
    if (event.pointerId !== this.pointer || !this.preview) return
    this.cancelPick()
    const canvas = this.renderer.domElement
    const bounds = canvas.getBoundingClientRect()
    const rect = this.viewport
    const x = (((event.clientX - bounds.left) * canvas.width) / bounds.width - rect.x) / rect.z
    const y = (((bounds.bottom - event.clientY) * canvas.height) / bounds.height - rect.y) / rect.w
    if (x < 0 || x > 1 || y < 0 || y > 1) return
    const eye = this[this.preview.view]
    this.ray.near = eye.near
    this.ray.far = eye.far
    this.ray.setFromCamera(new THREE.Vector2(2 * x - 1, 2 * y - 1), eye)
    const hit = this.ray.intersectObjects(this.objects.children, true)[0]
    if (!hit) return
    let root = hit.object
    while (root.parent && root.parent !== this.objects) root = root.parent
    if (root.parent === this.objects) this.onPick(root.name)
  }

  private readonly contextLost = () => {
    if (!this.disposed) this.onError('3D 그래픽 연결이 끊겼습니다. 복구 후 다시 시도해 주세요.')
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.preview = undefined
    this.observer.disconnect()
    for (const controls of [this.orbit, this.pan]) {
      controls.removeEventListener('change', this.redraw)
      controls.dispose()
    }
    const canvas = this.renderer.domElement
    canvas.removeEventListener('pointerdown', this.pointerDown)
    canvas.removeEventListener('pointermove', this.pointerMove)
    canvas.removeEventListener('pointerup', this.pointerUp)
    canvas.removeEventListener('pointercancel', this.cancelPick)
    canvas.removeEventListener('webglcontextlost', this.contextLost)
    canvas.removeEventListener('webglcontextrestored', this.redraw)
    for (const rig of this.actors.values()) rig.dispose()
    for (const item of this.props.values()) item.dispose()
    for (const model of this.models.values()) releaseModel(model.scenes)
    this.actors.clear()
    this.props.clear()
    this.models.clear()
    this.activeIds.clear()
    this.room.dispose()
    this.guides.dispose()
    this.forms.dispose()
    this.kit.dispose()
    this.key.shadow.dispose()
    this.depth.dispose()
    this.scene.clear()
    this.renderer.dispose()
    canvas.remove()
  }
}
