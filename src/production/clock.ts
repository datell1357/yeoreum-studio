import { useSyncExternalStore } from 'react'

export class Timeline {
  private frame = 0
  private playing = false
  private timer = 0
  private observers = new Set<() => void>()
  private changed() {
    this.observers.forEach((fn) => fn())
  }
  subscribe = (fn: () => void) => {
    this.observers.add(fn)
    return () => {
      this.observers.delete(fn)
    }
  }
  current = () => this.frame
  state = () => this.playing
  seek = (frame: number) => {
    this.stop()
    this.frame = Math.max(0, Math.floor(frame))
    this.changed()
  }
  stop = () => {
    if (this.timer) window.clearTimeout(this.timer)
    this.timer = 0
    if (this.playing) {
      this.playing = false
      this.changed()
    }
  }
  toggle = (max: number) => {
    if (this.playing) return this.stop()
    const start = this.frame >= max - 1 ? 0 : this.frame
    const time = performance.now()
    this.frame = start
    this.playing = true
    this.changed()
    // Drive playback from the 24 fps timebase, independent of the monitor's
    // refresh rate. Skip late frames when necessary without accumulating drift.
    const tick = () => {
      if (!this.playing) return
      const t = performance.now()
      const frame = Math.min(max - 1, start + Math.max(0, Math.floor(((t - time) * 24) / 1000)))
      if (frame !== this.frame) {
        this.frame = frame
        this.changed()
      }
      if (!this.playing) return
      if (t - time >= ((max - start) * 1000) / 24) return this.stop()
      const next = time + ((frame - start + 1) * 1000) / 24
      this.timer = window.setTimeout(tick, Math.max(1, Math.ceil(next - performance.now())))
    }
    tick()
  }
}
export function useFrame(time: Timeline) {
  const frame = useSyncExternalStore(time.subscribe, time.current)
  const playing = useSyncExternalStore(time.subscribe, time.state)
  return { frame, playing }
}
