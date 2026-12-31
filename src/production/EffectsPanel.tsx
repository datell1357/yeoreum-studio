import { memo, useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronLeft, ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react'
import { basename, errorText } from '../model'
import { IconButton } from '../ui'
import { Group, Numeric } from './controls'
import {
  fadeLimit,
  keyframeShortcut,
  loadWaveform,
  maxKeys,
  maxOverlays,
  motionAt,
  motionFields,
  newOverlay,
  overlayEnd,
  placement,
  planOverlay,
  putMotion,
} from './effects.ts'
import { pad, stamp } from './production'
import { useSession } from './session'
import {
  playable,
  type Assembly,
  type Catalog,
  type Clip,
  type Motion,
  type Overlay,
  type Source,
  type Span,
} from './timeline'
import './effects.css'

type Props = {
  assembly: Assembly
  hit: Span & { source: number }
  catalog: Catalog
  change: (builder: (v: Assembly) => void, group?: string) => void
  seek: (n: number) => void
  frame: number
}
type Patch = (values: Partial<Clip>, group?: string) => void

const Waveform = memo(function Waveform({ take, start, end }: Pick<Clip, 'take' | 'start' | 'end'>) {
  const { query } = useSession()
  const [peaks, show] = useState<number[]>()
  const [error, fail] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let current = true
    const timer = setTimeout(() => {
      loadWaveform(query, { take, start, end })
        .then((result) => {
          if (current) show(result)
        })
        .catch((e) => {
          if (current) fail(errorText(e) || '원본 소리를 읽지 못했습니다.')
        })
    }, 120)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [query, take, start, end, attempt])
  if (error)
    return (
      <div className="fx-unavailable" role="status">
        <span>파형 표시 불가</span>
        <button
          className="link-btn"
          title={error}
          onClick={() => {
            fail('')
            retry(attempt + 1)
          }}
        >
          다시 시도
        </button>
      </div>
    )
  if (!peaks?.length) return <span role="status">{peaks ? '원본 무음' : '파형 읽는 중'}</span>
  return (
    <div className="fx-peaks" role="img" aria-label="원본 파형">
      {peaks.map((peak, i) => (
        <i key={i} style={{ height: peak * 100 + '%' }} />
      ))}
    </div>
  )
})

function Keyframes({ hit, frame, seek, patch }: Pick<Props, 'hit' | 'frame' | 'seek'> & { patch: Patch }) {
  const { clip, length, start } = hit
  const at = frame - start
  const keys = clip.motion ?? []
  const current = keys.find((k) => k.at === at)
  const before = keys.findLast((k) => k.at < at)
  const after = keys.find((k) => k.at > at)
  const value = motionAt(keys, at)
  const full = keys.length >= maxKeys && !current
  const slider = useRef<HTMLInputElement>(null)
  const [drag, setDrag] = useState<{ key: Motion; x: number; to: number }>()
  const [warning, warn] = useState('')
  const left = (n: number) => (100 * n) / Math.max(1, length - 1) + '%'

  function jump(n: number) {
    warn('')
    seek(start + n)
  }
  function save(next: Motion, field?: string) {
    const motion = putMotion(clip, next, current?.at)
    if (motion) patch({ motion }, field && 'motion/' + at + '/' + field)
    warn('')
  }
  function remove() {
    if (current) patch({ motion: keys.filter((k) => k.at !== at) })
    warn('')
  }
  function move(key: Motion, to: number) {
    if (key.at === to || to < 0 || to >= length) return
    const motion = putMotion(clip, { ...key, at: to }, key.at)
    if (!motion) return warn('이 위치에는 이미 키프레임이 있습니다.')
    patch({ motion })
    jump(to)
  }
  function shortcut(e: KeyboardEvent) {
    if (drag && e.key === 'Escape') {
      e.preventDefault()
      setDrag(undefined)
      return
    }
    const command = keyframeShortcut(e.nativeEvent, at, length)
    if (!command) return
    e.preventDefault()
    if (command === 'add') {
      if (!current && !full) save(value)
    } else if (command === 'remove') remove()
    else if (!command.move) jump(command.to)
    else if (current) move(current, command.to)
  }
  return (
    <Group
      title="키프레임"
      extra={
        <span className="mono">
          {keys.length} / {maxKeys}
        </span>
      }
    >
      <div className="row between fx-position">
        <span>원본 파형</span>
        <Numeric label="컷 프레임" value={at} min={0} max={length - 1} unit="f" change={jump} />
      </div>
      <div className="fx-track" onKeyDown={shortcut}>
        <div className="fx-wave">
          <Waveform take={clip.take} start={clip.start} end={clip.end} />
          <input
            ref={slider}
            aria-label="파형 탐색"
            aria-valuetext={'컷 ' + at + '프레임' + (current ? ', 키프레임' : '')}
            aria-keyshortcuts="K Delete Backspace Alt+ArrowLeft Alt+ArrowRight"
            type="range"
            min={0}
            max={length - 1}
            value={at}
            onPointerDown={(e) => e.currentTarget.focus({ preventScroll: true })}
            onChange={(e) => jump(Number(e.target.value))}
          />
        </div>
        <div className="fx-points">
          <span className="fx-head" style={{ left: left(at) }} />
          {keys.map((key) => (
            <button
              key={key.at}
              tabIndex={-1}
              className="fx-point"
              style={{ left: left(drag?.key === key ? drag.to : key.at) }}
              aria-pressed={key === current}
              aria-label={key.at + '프레임 키프레임'}
              title={key.at + ' f · 드래그로 이동'}
              onClick={(e) => {
                if (!e.detail) jump(key.at)
              }}
              onPointerDown={(e) => {
                if (e.button !== 0) return
                e.preventDefault()
                e.currentTarget.setPointerCapture(e.pointerId)
                slider.current?.focus({ preventScroll: true })
                jump(key.at)
                setDrag({ key, x: e.clientX, to: key.at })
              }}
              onPointerMove={(e) => {
                if (drag?.key !== key) return
                const width = e.currentTarget.parentElement?.clientWidth
                if (!width) return
                const dx = e.clientX - drag.x
                const to = key.at + (Math.abs(dx) < 2 ? 0 : Math.round((dx * (length - 1)) / width))
                setDrag({ ...drag, to: Math.max(0, Math.min(length - 1, to)) })
              }}
              onPointerUp={() => {
                if (drag?.key === key) move(key, drag.to)
                setDrag(undefined)
              }}
              onPointerCancel={() => setDrag(undefined)}
              onLostPointerCapture={() => setDrag(undefined)}
            />
          ))}
        </div>
        <div className="row fx-navigation" onClick={() => slider.current?.focus({ preventScroll: true })}>
          <IconButton label="이전 키프레임" disabled={!before} onClick={() => before && jump(before.at)}>
            <ChevronLeft />
          </IconButton>
          <button className="btn grow" disabled={!!current || full} onClick={() => save(value)}>
            <Plus size={15} />
            키프레임 추가
          </button>
          <IconButton label="다음 키프레임" disabled={!after} onClick={() => after && jump(after.at)}>
            <ChevronRight />
          </IconButton>
          <IconButton label="키프레임 삭제" disabled={!current} onClick={remove}>
            <Trash2 />
          </IconButton>
        </div>
      </div>
      <div className="fx-readout">
        <span>
          {drag ? drag.to + ' f로 이동' : current ? '키프레임 선택' : keys.length ? '보간값' : '기본값'}
        </span>
        <span className="mono">
          {at} / {length - 1} f
        </span>
      </div>
      {warning && (
        <p role="alert" className="p-warn">
          {warning}
        </p>
      )}
      {full && <p className="p-warn">키프레임 32개를 모두 사용했습니다. 기존 키프레임을 선택하세요.</p>}
      <fieldset disabled={full} className="fx-values">
        {motionFields.map(({ key, label, min, max }) => (
          <Numeric
            key={key}
            label={label}
            slider
            min={min}
            max={max}
            unit={key === 'rotation' ? '°' : '%'}
            value={value[key]}
            change={(n) => save({ ...value, [key]: n }, key)}
          />
        ))}
      </fieldset>
      <p>
        값을 바꾸면 현재 위치에 키프레임이 생깁니다. 두 키의 상대 속도를 다르게 주면 컷 길이와 소리는 그대로
        두고 영상 속도만 바꿉니다.
      </p>
      <details>
        <summary>키프레임 조작과 단축키</summary>
        <p>
          마름모를 끌어 옮기세요. 파형에서 ← →로 한 프레임씩, Shift와 함께 0.1초씩 탐색합니다. Home과 End는 컷
          양끝으로 이동합니다.
        </p>
        <p>K로 추가하고 ⌥와 ← →로 한 프레임씩 옮깁니다. Delete로 삭제하고 ⌘Z로 되돌립니다.</p>
        <p>
          위치는 화면 중심이 0입니다. 오른쪽이 X의 양수 방향, 아래쪽이 Y의 양수 방향입니다. 효과는 가편집
          렌더에서 확인하세요.
        </p>
      </details>
    </Group>
  )
}

const fades = [
  ['fadeIn', '영상 페이드 인'],
  ['fadeOut', '영상 페이드 아웃'],
  ['audioIn', '음향 페이드 인'],
  ['audioOut', '음향 페이드 아웃'],
] as const

function SoundAndFades({ clip, patch }: { clip: Clip; patch: Patch }) {
  return (
    <Group title="페이드와 음량" extra={<span>컷 길이 {clip.end - clip.start} f</span>}>
      <div className="fx-pairs">
        {fades.map(([field, label]) => (
          <Numeric
            key={field}
            label={label}
            value={clip[field] ?? 0}
            min={0}
            max={fadeLimit(clip, field)}
            unit="f"
            change={(n) => patch({ [field]: n }, field)}
          />
        ))}
      </div>
      <p>시작과 끝 페이드의 합은 컷 길이까지입니다. 음향 페이드는 혼합한 소리에 적용됩니다.</p>
      <Numeric
        label="원음 음량"
        value={clip.volume}
        slider
        min={0}
        max={150}
        unit="%"
        change={(volume) => patch({ volume }, 'volume')}
      />
      {clip.sound ? (
        <>
          <Numeric
            label="추가 음량"
            value={clip.level}
            slider
            min={0}
            max={150}
            unit="%"
            change={(level) => patch({ level }, 'level')}
          />
          <span className="truncate p-sub" title={clip.sound.rel}>
            {basename(clip.sound.rel)}
          </span>
        </>
      ) : (
        <p>추가 음향은 편집 탭에서 연결하세요.</p>
      )}
    </Group>
  )
}

const overlayLabel = (s: Source) =>
  s.label + ' · ' + (s.camera ? s.model : s.code + ' · v' + pad(s.version))

function Overlays({ assembly, catalog, frame, seek, change }: Props) {
  const layers = assembly.overlays ?? []
  const sources = catalog.list.filter(playable)
  const frames = assembly.clips.reduce((total, c) => total + c.end - c.start, 0)
  const [draft, edit] = useState<{ value: Overlay; index: number; original?: Overlay }>()
  const heading = (
    <span className="mono">
      {layers.length} / {maxOverlays}
    </span>
  )
  if (!draft)
    return (
      <Group title="겹침 영상" extra={heading}>
        <button
          className="btn"
          disabled={!sources.length || layers.length >= maxOverlays}
          onClick={() => edit({ value: newOverlay(sources[0], frame, frames, layers), index: -1 })}
        >
          <Plus size={15} />
          겹침 영상 추가
        </button>
        <p>
          {!sources.length
            ? '사용할 원본을 먼저 확인하세요.'
            : layers.length >= maxOverlays
              ? '겹침 영상 32개를 모두 사용했습니다. 기존 영상을 수정하거나 삭제하세요.'
              : '재생 위치부터 소리 없이 겹칩니다. 한 시점에는 하나만 표시할 수 있습니다.'}
        </p>
        {layers.length > 0 && (
          <ol className="fx-layers">
            {layers.map((v, i) => {
              const source = sources.find((s) => s.id === v.take)
              const name = source ? overlayLabel(source) : '원본 확인 필요'
              const active = frame >= v.at && frame < overlayEnd(v)
              return (
                <li key={v.at} className="row" data-current={active}>
                  <button
                    className="fx-jump grow"
                    title={name}
                    aria-label={i + 1 + '번 겹침 영상으로 이동'}
                    onClick={() => seek(v.at)}
                  >
                    <span className="truncate">{name}</span>
                    <span className="mono">
                      {stamp(v.at)} · {v.end - v.start} f
                    </span>
                  </button>
                  <IconButton
                    label={i + 1 + '번 겹침 영상 수정'}
                    onClick={() => edit({ value: v, original: v, index: i })}
                  >
                    <Pencil />
                  </IconButton>
                  <IconButton
                    label={i + 1 + '번 겹침 영상 삭제'}
                    onClick={() => change((a) => a.overlays?.splice(i, 1))}
                  >
                    <Trash2 />
                  </IconButton>
                </li>
              )
            })}
          </ol>
        )}
      </Group>
    )
  const { value, index, original } = draft
  const source = sources.find((s) => s.id === value.take)
  const update = (changes: Partial<Overlay>) => edit({ ...draft, value: { ...value, ...changes } })
  const plan =
    original && JSON.stringify(layers[index]) !== JSON.stringify(original)
      ? '편집 중 겹침 영상이 바뀌었습니다. 취소한 뒤 다시 선택하세요.'
      : planOverlay(assembly, source, value, index)
  return (
    <Group title={index < 0 ? '겹침 영상 추가' : index + 1 + '번 겹침 영상 수정'} extra={heading}>
      <div
        className="fx-values fx-draft"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            edit(undefined)
          }
        }}
      >
        <label className="p-text">
          겹침 원본
          <select
            autoFocus
            aria-label="겹침 원본"
            value={value.take}
            onChange={(e) => {
              const next = sources.find((s) => s.id === e.target.value)
              if (next)
                update({
                  take: next.id,
                  start: next.first,
                  end: Math.min(next.frames, next.first + Math.max(1, value.end - value.start)),
                })
            }}
          >
            {!source && <option value={value.take}>원본 확인 필요</option>}
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {overlayLabel(s)}
              </option>
            ))}
          </select>
        </label>
        <div className="row between fx-position">
          <Numeric
            label="출력 시작"
            min={0}
            max={frames - 1}
            value={value.at}
            unit="f"
            change={(at) => update({ at })}
          />
          <button className="link-btn" onClick={() => update({ at: frame })}>
            현재 위치로
          </button>
        </div>
        {source && (
          <>
            <div className="fx-pairs">
              <Numeric
                label="원본 시작"
                unit="f"
                min={source.first}
                max={source.frames - 1}
                value={value.start}
                change={(start) => update({ start })}
              />
              <Numeric
                label="원본 끝"
                unit="f"
                min={source.first + 1}
                max={source.frames}
                value={value.end}
                change={(end) => update({ end })}
              />
            </div>
            <p>
              사용 가능 {source.first} ~ {source.frames} f · 끝 제외
            </p>
          </>
        )}
        {placement.map(({ key, label, min, max }) => (
          <Numeric
            key={key}
            label={'겹침 ' + label}
            min={min}
            max={max}
            slider
            unit="%"
            value={value[key]}
            change={(n) => update({ [key]: n })}
          />
        ))}
        {typeof plan === 'string' ? (
          <p className="p-warn" role="alert">
            {plan}
          </p>
        ) : (
          <>
            <div className="fx-readout">
              <span>출력 구간</span>
              <span className="mono">
                {stamp(value.at)} ~ {stamp(overlayEnd(value))}
              </span>
            </div>
            {plan.size !== assembly.size && (
              <p className="p-warn">적용하면 출력 크기가 480p 초안으로 바뀝니다.</p>
            )}
          </>
        )}
        <div className="row">
          <button className="btn" onClick={() => edit(undefined)}>
            취소
          </button>
          <button
            className="btn primary grow"
            disabled={typeof plan === 'string'}
            onClick={() => {
              if (typeof plan === 'string') return
              change((a) => Object.assign(a, plan))
              edit(undefined)
            }}
          >
            <Check size={15} />
            겹침 적용
          </button>
        </div>
      </div>
    </Group>
  )
}

export function EffectsPanel(props: Props) {
  const { historyMove } = useSession()
  const { hit, change, frame, seek } = props
  const { index, clip } = hit
  const patch: Patch = (values, group) =>
    change((a) => Object.assign(a.clips[index], values), group ? 'clip/' + index + '/' + group : '')
  const identity = [index, clip.take, clip.start, clip.end].join('/')
  return (
    <div
      className="fx-panel"
      onKeyDown={(e) => {
        if (e.altKey || e.ctrlKey || e.nativeEvent.isComposing || e.defaultPrevented) return
        if (e.code === 'Space' && e.target instanceof HTMLButtonElement) e.stopPropagation()
        // The studio leaves text editing to inputs. A committed range control has no native undo.
        if (
          e.metaKey &&
          e.code === 'KeyZ' &&
          e.target instanceof HTMLInputElement &&
          e.target.type === 'range' &&
          !e.target.closest('.fx-draft')
        ) {
          e.preventDefault()
          historyMove(e.shiftKey)
        }
      }}
    >
      <Keyframes key={identity} hit={hit} frame={frame} seek={seek} patch={patch} />
      <SoundAndFades key={'audio/' + identity} clip={clip} patch={patch} />
      <Overlays {...props} />
    </div>
  )
}
