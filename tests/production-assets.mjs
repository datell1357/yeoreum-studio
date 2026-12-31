// Only use scratch projects made by the native verification app.
import * as THREE from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import {
  writeFileSync,
  readFileSync,
  mkdirSync,
  existsSync,
  realpathSync,
  copyFileSync,
  constants,
} from 'node:fs'
import { join, resolve } from 'node:path'
const [run, task] = process.argv.slice(2)
if (!/^P[23]-[A-Za-z0-9_-]{1,32}$/.test(run)) throw Error('검증 폴더 필요')
const base = resolve('_검수', '앱-' + run)
if (!existsSync(join(base, 'create.json')) || realpathSync(base).normalize('NFC') !== base.normalize('NFC'))
  throw Error('검증 작업실 없음')
const create = (path, data) => writeFileSync(path, data, { flag: 'wx' })
if (task === 'models') {
  // Export two simple Three.js meshes without a browser or texture drawing.
  const dest = join(base, 'fixtures')
  mkdirSync(dest)
  globalThis.FileReader = class {
    async readAsArrayBuffer(blob) {
      this.result = await blob.arrayBuffer()
      this.onloadend?.()
    }
    async readAsDataURL(blob) {
      this.result =
        'data:application/octet-stream;base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64')
      this.onloadend?.()
    }
  }
  const stool = new THREE.Group()
  const material = new THREE.MeshStandardMaterial({ color: 0xa86542, roughness: 0.6 })
  function piece(geometry, x, y, z) {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.set(x, y, z)
    stool.add(mesh)
  }
  piece(new THREE.CylinderGeometry(0.28, 0.27, 0.065, 40), 0, 0.45, 0)
  for (const x of [-1, 1])
    for (const z of [-1, 1])
      piece(new THREE.CylinderGeometry(0.026, 0.018, 0.42, 10), x * 0.154, 0.21, z * 0.154)
  const exporter = new GLTFExporter()
  create(join(dest, '의자.glb'), new Uint8Array(await exporter.parseAsync(stool, { binary: true })))
  const model = new THREE.Mesh(
    new THREE.CylinderGeometry(0.4, 0.56, 0.56, 10),
    new THREE.MeshStandardMaterial({ color: 0x94adc8 })
  )
  const doc = await exporter.parseAsync(model, { binary: false })
  create(join(dest, '받침대.bin'), Buffer.from(doc.buffers[0].uri.split(',')[1], 'base64'))
  doc.buffers[0].uri = '받침대.bin'
  create(join(dest, '받침대.gltf'), JSON.stringify(doc))
  doc.buffers[0].uri = '../다른_폴더/받침대.bin'
  create(join(dest, '외부경로.gltf'), JSON.stringify(doc))
  console.log('Three.js GLB · glTF · 경로 거절용 파일 준비')
} else if (task === 'sheets' || task === 'final') {
  const trace = JSON.parse(readFileSync(join(base, 'stage.json')))
  const file = trace.render?.file
  if (!file || !/^03_테이크\/프리비즈_[\w-]+\/preview\.mp4$/.test(file)) throw Error('촬영 결과 확인 필요')
  const root = join(base, '봄날 작업실')
  const clip = join(root, '작품', '01_파도_우체국', '01화', file)
  if (task === 'final') {
    copyFileSync(
      clip,
      join(root, '작품', '01_파도_우체국', '01화', '06_최종', '검증용_회차_영상.mp4'),
      constants.COPYFILE_EXCL
    )
    console.log('06_최종 노드 표시에만 쓰는 검증용 회차 영상')
    process.exit(0)
  }
  for (const [role, n, label] of [
    ['공간', 0, '세트 정면'],
    ['캐릭터', trace.render.keys[4], '동선 확인'],
    ['의상', trace.render.keys[1], '색상 기준'],
  ]) {
    const dir = join(root, '에셋', '단편', '파도 우체국', role)
    mkdirSync(dir, { recursive: true })
    copyFileSync(
      clip.replace('preview.mp4', 'key_' + String(n).padStart(6, '0') + '.png'),
      join(dir, label + '.png'),
      constants.COPYFILE_EXCL
    )
  }
  console.log('검증 전용 에셋 3개 연결')
} else throw Error('검증 작업 필요')
