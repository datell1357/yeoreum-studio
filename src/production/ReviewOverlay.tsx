import { useLayoutEffect, useRef } from 'react'
import * as THREE from 'three'
import { StageKit } from './set-props'
import { BodyForms, Mannequin } from './mannequin'
import type { Cut, V3 } from './scene-types'

// One transparent camera view of the very same rig used for previs. No video pixels are altered.
export default function ReviewOverlay({ cut, frame, ratio }: { cut: Cut; frame: number; ratio: number }) {
  const holder = useRef<HTMLDivElement>(null)
  const draw = useRef<(index: number) => void>(() => {})
  useLayoutEffect(() => {
    const host = holder.current!
    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true })
    const scene = new THREE.Scene(),
      camera = new THREE.PerspectiveCamera(
        (2 * Math.atan(18 / (cut.camera.lens * ratio)) * 180) / Math.PI,
        ratio,
        0.05,
        24
      )
    const paint = new THREE.MeshBasicMaterial({ color: 0x101116 })
    scene.overrideMaterial = paint
    const kit = new StageKit(),
      forms = new BodyForms()
    const rigs = cut.actors.map(() => new Mannequin(kit, forms))
    for (const rig of rigs) scene.add(rig.root)
    renderer.setClearColor(0, 0)
    renderer.setSize(Math.round(768 * Math.min(1, ratio)), Math.round(768 / Math.max(1, ratio)), false)
    host.appendChild(renderer.domElement)
    draw.current = (index) => {
      const t = index / Math.max(1, cut.frames - 1)
      const mix = (a: V3, b: V3) => new THREE.Vector3(...a).lerp(new THREE.Vector3(...b), t)
      const shot = cut.camera
      camera.position.copy(mix(shot.from, shot.to))
      camera.lookAt(mix(shot.target, shot.aim))
      camera.rotateZ((shot.roll * Math.PI) / 180)
      rigs.forEach((rig, i) => rig.update(cut.actors[i], t, index))
      renderer.render(scene, camera)
    }
    return () => {
      draw.current = () => {}
      renderer.domElement.remove()
      for (const rig of rigs) rig.dispose()
      paint.dispose()
      kit.dispose()
      forms.dispose()
      renderer.dispose()
    }
  }, [cut, ratio])
  useLayoutEffect(() => draw.current(frame), [frame, cut, ratio])
  return <div className="review-silhouette" ref={holder} aria-label="발행 당시 배우 실루엣" />
}
