// Independent numerical check on the exported distance samples. No scene renderer.
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

export function groundDepth(manifest, index, path) {
  const { width, height } = manifest.result
  const rgb = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-nostdin',
      '-threads',
      '1',
      '-filter_threads',
      '1',
      '-i',
      path,
      '-frames:v',
      '1',
      '-pix_fmt',
      'rgb24',
      '-threads',
      '1',
      '-f',
      'rawvideo',
      '-',
    ],
    { maxBuffer: width * height * 4, timeout: 10000 }
  )
  assert.equal(rgb.length, width * height * 3)
  let frame = index,
    cut
  for (const entry of manifest.cuts) {
    if (frame < entry.frames) {
      cut = entry
      break
    }
    frame -= entry.frames
  }
  assert.ok(cut)
  const { camera, set } = cut
  assert.equal(camera.roll, 0, 'The test rig uses a level horizon.')
  const t = frame / Math.max(cut.frames - 1, 1)
  const lerp = (a, b) => a.map((v, i) => v * (1 - t) + b[i] * t)
  const eye = lerp(camera.from, camera.to)
  const aim = lerp(camera.target, camera.aim)
  const sub = aim.map((v, i) => v - eye[i])
  const f = sub.map((v) => v / Math.hypot(...sub))
  const horizontal = Math.hypot(f[0], f[2])
  const right = [-f[2] / horizontal, 0, f[0] / horizontal]
  const up = [(-f[0] * f[1]) / horizontal, horizontal, (-f[2] * f[1]) / horizontal]
  const mmPerPixel = 36 / width
  let rays = 0,
    visible = 0,
    behind = 0
  let min = Infinity,
    max = -Infinity
  // A pixel covering scene geometry can be closer than the floor, never behind it.
  for (let y = height - 5; y >= height / 2; y -= 7)
    for (let x = 4; x < width - 4; x += 7) {
      const sx = ((x + 0.5 - width / 2) * mmPerPixel) / camera.lens
      const sy = ((height / 2 - y - 0.5) * mmPerPixel) / camera.lens
      const d = f.map((v, i) => v + right[i] * sx + up[i] * sy)
      if (d[1] >= 0) continue
      const z = -eye[1] / d[1]
      const px = eye[0] + z * d[0],
        pz = eye[2] + z * d[2]
      if (z <= 0.05 || z >= 24 || Math.abs(px) > set.width / 2 - 0.15 || Math.abs(pz) > set.depth / 2 - 0.15)
        continue
      const offset = (y * width + x) * 3
      assert.equal(rgb[offset], rgb[offset + 1])
      assert.equal(rgb[offset], rgb[offset + 2])
      const measured = 24 - (rgb[offset] * (24 - 0.05)) / 255
      rays++
      if (measured - z > 0.1) behind++
      if (Math.abs(measured - z) <= 0.05) {
        visible++
        min = Math.min(min, z)
        max = Math.max(max, z)
      }
    }
  return { rays, visible, behind, spanM: +(max - min).toFixed(2) }
}
