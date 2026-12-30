import { useEffect, useState, type ReactNode } from 'react'
import type { V3 } from './scene-types'

export function Segments<T extends string>({
  options,
  value,
  choose,
  label,
}: {
  options: readonly T[]
  value: T
  choose: (v: T) => void
  label: string
}) {
  return (
    <div className="p-tabs" role="group" aria-label={label}>
      {options.map((k) => (
        <button key={k} onClick={() => choose(k)} aria-pressed={value === k}>
          {k}
        </button>
      ))}
    </div>
  )
}
export function Group({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section className="p-group">
      <h3>
        {title}
        {extra}
      </h3>
      {children}
    </section>
  )
}
export function Numeric({
  label,
  value,
  change,
  min,
  max,
  step = 1,
  unit = '',
  slider = false,
}: {
  label: string
  value: number
  change: (v: number) => void
  min: number
  max: number
  step?: number
  unit?: string
  slider?: boolean
}) {
  const [text, setText] = useState(String(value))
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    if (!editing) setText(String(value))
  }, [editing, value])
  function update(s: string) {
    setText(s)
    const n = Number(s)
    if (s.trim() && Number.isFinite(n) && n >= min && n <= max) {
      change(step === 1 ? Math.round(n) : Number(n.toFixed(3)))
    }
  }
  return (
    <div className={'p-num' + (slider ? ' slider' : '')}>
      <span>{label}</span>
      {slider && (
        <input
          aria-label={label + ' 슬라이더'}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => change(Number(e.target.value))}
        />
      )}
      <div>
        <input
          aria-label={label}
          type="number"
          step={step}
          min={min}
          max={max}
          value={editing ? text : value}
          onFocus={(e) => {
            setText(String(value))
            setEditing(true)
            e.target.select()
          }}
          onChange={(e) => update(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
          onBlur={() => setEditing(false)}
        />
        {unit && <small>{unit}</small>}
      </div>
    </div>
  )
}
export function Position({
  label,
  value,
  change,
  positive = false,
}: {
  label: string
  value: V3
  change: (v: V3) => void
  positive?: boolean
}) {
  return (
    <div className="p-vector">
      <p>
        {label}
        <small>m</small>
      </p>
      <div>
        {value.map((v, i) => (
          <Numeric
            key={i}
            value={v}
            label={['X', 'Y', 'Z'][i]}
            min={positive ? 0.01 : -100}
            max={positive ? 60 : 100}
            step={0.05}
            change={(n) => {
              const next: V3 = [...value]
              next[i] = n
              change(next)
            }}
          />
        ))}
      </div>
    </div>
  )
}
export function Pick<T extends string>({
  label,
  value,
  options,
  change,
}: {
  label: string
  value: T
  options: Record<T, string>
  change: (v: T) => void
}) {
  return (
    <label className="p-line">
      <span>{label}</span>
      <select aria-label={label} value={value} onChange={(e) => change(e.target.value as T)}>
        {(Object.keys(options) as T[]).map((k) => (
          <option key={k} value={k}>
            {options[k]}
          </option>
        ))}
      </select>
    </label>
  )
}
export function Text({
  label,
  value,
  change,
  lines = 0,
  max = 512,
  hint,
}: {
  label: string
  value: string
  change: (v: string) => void
  lines?: number
  max?: number
  hint?: string
}) {
  return (
    <label className="p-text">
      {label}
      {lines ? (
        <textarea
          aria-label={label}
          rows={lines}
          value={value}
          maxLength={max}
          placeholder={hint}
          onChange={(e) => change(e.target.value)}
        />
      ) : (
        <input
          aria-label={label}
          value={value}
          maxLength={max}
          placeholder={hint}
          onChange={(e) => change(e.target.value)}
        />
      )}
    </label>
  )
}
