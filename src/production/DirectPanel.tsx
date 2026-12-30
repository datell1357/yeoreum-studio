import { useState, useEffect } from 'react'
import { ArrowDown, ArrowUp, Box, Check, Copy, FileBox, FolderOpen, Plus, Trash2 } from 'lucide-react'
import type { Actor, Cut, Prop, V3 } from './scene-types'
import {
  actor,
  cutAt,
  following,
  id,
  moves,
  pad,
  poses,
  prop,
  props,
  secs,
  stageKey,
  stamp,
  timeline,
  total,
} from './production'
import { useFrame } from './clock'
import { useSession, type Panel } from './session'
import { IconButton } from '../ui'
import { useStudio } from '../workbench'
import { Group, Numeric, Pick, Position, Text } from './controls'

const panels: Panel[] = ['카메라', '배우', '소품', '조명', '컷', '출력']
const rails = ['고정', '전진', '후진', '횡이동', '상승'] as const
function CameraFields({ cut }: { cut: Cut }) {
  const { editCut } = useSession(),
    cam = cut.camera
  function set(key: keyof Cut['camera'], value: Cut['camera'][keyof Cut['camera']]) {
    editCut((c) => {
      Object.assign(c.camera, { [key]: value })
      if (key === 'from' || key === 'target') {
        if (c.camera.move === 'fixed') {
          c.camera.aim = [...c.camera.target]
          c.camera.to = [...c.camera.from]
        } else c.camera.move = 'custom'
      }
      if (key === 'to' || key === 'aim') c.camera.move = 'custom'
    }, 'camera/' + key)
  }
  function rail(name: (typeof rails)[number]) {
    editCut((c) => {
      const a = c.camera
      const delta = a.target.map((v, i) => v - a.from[i])
      const length = Math.hypot(...delta) || 1
      const amount = Math.min(1.6, length * 0.52) * (name === '후진' ? -1 : 1)
      a.to = [...a.from]
      a.aim = [...a.target]
      if (name === '고정') a.move = 'fixed'
      if (name === '전진' || name === '후진') {
        a.move = 'dolly'
        a.to = a.from.map((v, i) => Number((v + (amount * delta[i]) / length).toFixed(2))) as V3
      }
      if (name === '횡이동') {
        a.move = 'truck'
        a.to[0] += 1.5
        a.aim[0] += 1.5
      }
      if (name === '상승') {
        a.move = 'crane'
        a.to[1] += 1.4
      }
    })
  }
  return (
    <>
      <Group title="화각과 구도" extra={<span>{cam.lens} mm</span>}>
        <div className="p-presets">
          {[18, 24, 35, 50, 85].map((v) => (
            <button
              key={v}
              aria-label={v + 'mm 렌즈'}
              aria-pressed={cam.lens === v}
              onClick={() => set('lens', v)}
            >
              {v}
            </button>
          ))}
        </div>
        <Numeric
          label="초점 거리"
          min={8}
          max={300}
          unit="mm"
          slider
          value={cam.lens}
          change={(v) => set('lens', v)}
        />
        <Numeric
          label="롤"
          min={-180}
          max={180}
          unit="°"
          slider
          value={cam.roll}
          change={(v) => set('roll', v)}
        />
        <Text
          label="구도"
          value={cut.composition}
          change={(v) =>
            editCut((c) => {
              c.composition = v
            }, 'composition')
          }
        />
      </Group>
      <Group title="카메라 레일" extra={<span>{moves[cam.move]}</span>}>
        <div className="p-presets">
          {rails.map((v) => (
            <button key={v} onClick={() => rail(v)}>
              {v}
            </button>
          ))}
        </div>
        {(['from', 'to', 'target', 'aim'] as const).map((key, i) => (
          <Position
            key={key}
            label={['시작 위치', '끝 위치', '시작 주시점', '끝 주시점'][i]}
            value={cam[key]}
            change={(v) => set(key, v)}
          />
        ))}
      </Group>
    </>
  )
}
const jointNames = {
  head: '고개',
  lean: '상체',
  leftArm: '왼팔',
  rightArm: '오른팔',
  leftElbow: '왼 팔꿈치',
  rightElbow: '오른 팔꿈치',
  leftKnee: '왼 무릎',
  rightKnee: '오른 무릎',
}
function ActorFields({ cut }: { cut: Cut }) {
  const { editCut, setSelected, selected } = useSession()
  const a = cut.actors.find((a) => a.id === selected) ?? cut.actors[0]
  function set<K extends keyof Actor>(key: K, value: Actor[K]) {
    editCut((c) => {
      c.actors.find((x) => x.id === a.id)![key] = value
    }, a.id + key)
  }
  function add() {
    const item = actor(cut.actors.length)
    editCut((c) => {
      c.actors.push(item)
    })
    setSelected(item.id)
  }
  return (
    <>
      <Group
        title="배우"
        extra={
          <button onClick={add} disabled={cut.actors.length >= 12}>
            <Plus size={14} />
            배우 추가
          </button>
        }
      >
        {a ? (
          <>
            <div className="p-picker">
              {cut.actors.map((x) => (
                <button key={x.id} onClick={() => setSelected(x.id)} aria-pressed={x.id === a.id}>
                  <i style={{ background: x.color }} />
                  {x.name}
                </button>
              ))}
            </div>
            <div className="p-name">
              <input
                type="color"
                aria-label="배우 색상"
                value={a.color}
                onChange={(e) => set('color', e.target.value)}
              />
              <input
                aria-label="배우 이름"
                value={a.name}
                maxLength={48}
                onChange={(e) => set('name', e.target.value)}
              />
              <IconButton
                label="선택한 배우 제거"
                onClick={() =>
                  editCut((c) => {
                    c.actors = c.actors.filter((o) => o.id !== a.id)
                  })
                }
              >
                <Trash2 />
              </IconButton>
            </div>
            <Pick label="자세" value={a.pose} options={poses} change={(v) => set('pose', v)} />
            <Numeric
              label="키"
              slider
              unit="m"
              value={a.height}
              min={0.4}
              max={2.7}
              step={0.01}
              change={(v) => set('height', v)}
            />
            <Numeric
              label="방향"
              slider
              unit="°"
              value={a.yaw}
              min={-180}
              max={180}
              change={(v) => set('yaw', v)}
            />
          </>
        ) : (
          <p>빈 세트에 배우를 추가하세요.</p>
        )}
      </Group>
      {a && (
        <>
          <Group title="동선" extra={<button onClick={() => set('to', [...a.from])}>제자리</button>}>
            <Position label="출발" value={a.from} change={(v) => set('from', v)} />
            <Position label="도착" value={a.to} change={(v) => set('to', v)} />
          </Group>
          <Group title="관절">
            {(Object.keys(jointNames) as (keyof typeof jointNames)[]).map((k) => (
              <Numeric
                label={jointNames[k]}
                slider
                key={k}
                value={a[k]}
                unit="°"
                min={k === 'lean' ? -45 : k === 'head' ? -90 : k.includes('Arm') ? -120 : 0}
                max={k === 'lean' ? 60 : k === 'head' ? 90 : 150}
                change={(v) => set(k, v)}
              />
            ))}
          </Group>
        </>
      )}
    </>
  )
}
function PropFields({ cut }: { cut: Cut }) {
  const { editCut, setSelected, selected, job, query, edit, time } = useSession()
  const o = cut.props.find((x) => x.id === selected) ?? cut.props[0]
  function set<K extends keyof Prop>(key: K, value: Prop[K]) {
    editCut((c) => {
      c.props.find((x) => x.id === o.id)![key] = value
    }, o.id + key)
  }
  function add(item: Prop) {
    edit(
      (s) => {
        cutAt(s.cuts, time.current()).cut.props.push(item)
      },
      '',
      true
    )
    setSelected(item.id)
  }
  function choose() {
    void job('모델 읽는 중', async () => {
      const model = await query<{ name: string; hash: string } | null>({ op: 'import_model' })
      if (model) add({ ...prop('model', [0.35, 0, 0.75]), model: model.hash, name: model.name })
    })
  }
  return (
    <>
      <Group title="세트 크기" extra={<span>단위 m</span>}>
        <div className="p-dim">
          {(['width', 'depth', 'height'] as const).map((k, i) => (
            <Numeric
              label={['가로', '세로', '높이'][i]}
              key={k}
              min={1}
              max={60}
              step={0.1}
              value={cut.set[k]}
              change={(n) =>
                editCut((c) => {
                  c.set[k] = n
                }, 'size' + k)
              }
            />
          ))}
        </div>
      </Group>
      <Group title="소품 추가" extra={<span>{cut.props.length}개 배치</span>}>
        <div className="p-presets prop-set">
          {(Object.keys(props) as Prop['kind'][])
            .filter((k) => k !== 'model')
            .map((k) => (
              <button key={k} disabled={cut.props.length >= 64} onClick={() => add(prop(k, [0, 0, 0.7]))}>
                {props[k]}
              </button>
            ))}
        </div>
        <button className="btn" onClick={choose} disabled={cut.props.length >= 64}>
          <FileBox />
          GLB · glTF 가져오기
        </button>
      </Group>
      {o && (
        <Group title="선택한 소품" extra={<Box size={15} />}>
          <select aria-label="배치한 소품" value={o.id} onChange={(e) => setSelected(e.target.value)}>
            {cut.props.map((x, i) => (
              <option key={x.id} value={x.id}>
                {pad(i + 1)} · {x.name}
              </option>
            ))}
          </select>
          <div className="p-name">
            <input
              aria-label="소품 색상"
              disabled={!!o.model}
              type="color"
              value={o.color}
              onChange={(e) => set('color', e.target.value)}
            />
            <input
              aria-label="소품 이름"
              maxLength={96}
              value={o.name}
              onChange={(e) => set('name', e.target.value)}
            />
            <IconButton
              label="소품 제거"
              onClick={() =>
                editCut((c) => {
                  c.props = c.props.filter((x) => x.id !== o.id)
                })
              }
            >
              <Trash2 />
            </IconButton>
          </div>
          {o.model && <p className="mono">SHA-256 · {o.model.slice(0, 16)}</p>}
          <Position label="위치" value={o.position} change={(v) => set('position', v)} />
          <Position label="크기" value={o.size} positive change={(v) => set('size', v)} />
          <Numeric
            label="회전"
            min={-180}
            max={180}
            slider
            unit="°"
            value={o.yaw}
            change={(v) => set('yaw', v)}
          />
        </Group>
      )}
    </>
  )
}
function Lights({ cut }: { cut: Cut }) {
  const l = cut.light
  const { editCut } = useSession()
  function set(patch: Partial<Cut['light']>) {
    editCut((c) => Object.assign(c.light, patch), 'light' + Object.keys(patch)[0])
  }
  return (
    <Group title="주광">
      <label className="p-line">
        빛의 색<input type="color" value={l.color} onChange={(e) => set({ color: e.target.value })} />
      </label>
      <Numeric
        label="강도"
        min={0}
        max={12}
        step={0.1}
        slider
        value={l.intensity}
        change={(v) => set({ intensity: v })}
      />
      <Position label="조명 위치" value={l.position} change={(v) => set({ position: v })} />
      <Text label="빛의 방향과 분위기" lines={3} value={l.note} change={(v) => set({ note: v })} />
    </Group>
  )
}
function CutFields({ cut }: { cut: Cut }) {
  const { editCut } = useSession()
  return (
    <>
      <Group title="컷 설정">
        <Text
          label="컷 이름"
          value={cut.title}
          change={(v) =>
            editCut((c) => {
              c.title = v
            }, 'title')
          }
        />
        <Numeric
          label="프레임 수"
          min={1}
          max={1440}
          unit="f"
          value={cut.frames}
          change={(v) =>
            editCut((c) => {
              c.frames = v
            }, 'frames')
          }
        />
        <Text
          label="구도"
          value={cut.composition}
          change={(v) =>
            editCut((c) => {
              c.composition = v
            }, 'composition')
          }
        />
        <Text
          label="편집 전환"
          value={cut.edit}
          change={(v) =>
            editCut((c) => {
              c.edit = v
            }, 'edit')
          }
        />
      </Group>
      <Group title="연기와 소리">
        <Text
          label="행동과 감정"
          lines={3}
          max={4096}
          value={cut.action}
          change={(v) =>
            editCut((c) => {
              c.action = v
            }, 'action')
          }
        />
        <Text
          label="현장음"
          lines={2}
          max={2048}
          value={cut.sound}
          change={(v) =>
            editCut((c) => {
              c.sound = v
            }, 'sound')
          }
        />
        <Text
          label="대사"
          lines={2}
          max={4096}
          value={cut.dialogue}
          change={(v) =>
            editCut((c) => {
              c.dialogue = v
            }, 'dialogue')
          }
        />
      </Group>
    </>
  )
}
export function Still({ file, alt, frame = 0 }: { file: string; alt: string; frame?: number }) {
  const { query } = useSession()
  const [data, set] = useState('')
  useEffect(() => {
    let live = true
    set('')
    query<string>({ op: 'still', file, frame })
      .then((v) => {
        if (live) set(v)
      })
      .catch(() => {
        if (live) set('missing')
      })
    return () => {
      live = false
    }
  }, [file, frame, query])
  return data === 'missing' ? (
    <small>파일 확인 필요</small>
  ) : data ? (
    <img src={data} alt={alt} />
  ) : (
    <small>불러오는 중</small>
  )
}
function OutputFields() {
  const { output, reveal, shot, time } = useSession()
  const [chosen, choose] = useState(0)
  const frame = output?.keys.includes(chosen) ? chosen : 0
  const current = output?.basis === stageKey(shot)
  return (
    <Group
      title="프리비즈 출력"
      extra={
        output && (
          <span>
            <Check size={14} />
            저장됨
          </span>
        )
      }
    >
      {!output ? (
        <p>
          촬영 시점의 영상을 무음 24fps로 출력합니다. 컷의 처음, 중간, 끝을 스틸과 뎁스맵으로 함께 저장합니다.
        </p>
      ) : (
        <>
          {!current && <p className="p-warn">촬영값을 바꾸기 전의 출력입니다.</p>}
          <span className="p-output">
            {output.width} × {output.height} · {output.frames}프레임 · {secs(output.frames)}초
          </span>
          <label className="p-line">
            키프레임
            <select
              aria-label="출력 키프레임"
              value={frame}
              onChange={(e) => {
                const next = Number(e.target.value)
                choose(next)
                if (current) time.seek(next)
              }}
            >
              {output.keys.map((n) => (
                <option key={n} value={n}>
                  {stamp(n)} · {n}f
                </option>
              ))}
            </select>
          </label>
          <figure className="p-render">
            <Still file={output.still} alt="촬영 키프레임" frame={frame} />
            <figcaption>촬영 스틸 · {output.keys.length}장</figcaption>
          </figure>
          <figure className="p-render">
            <Still file={output.depth} alt="뎁스맵" frame={frame} />
            <figcaption>선형 뎁스 · 0.05~24 m</figcaption>
          </figure>
          <button className="btn" onClick={() => reveal(output.file)}>
            <FolderOpen />
            Finder에서 영상 보기
          </button>
        </>
      )}
    </Group>
  )
}
export function DirectPanel() {
  const { modal } = useStudio()
  const { time, shot, panel, setPanel, edit, busy } = useSession()
  const { frame } = useFrame(time)
  const { cut, i, at } = cutAt(shot.cuts, frame)
  const n = shot.cuts.length
  function insert(copy: boolean) {
    const next = copy ? { ...structuredClone(cut), id: id(), title: cut.title + ' 복사' } : following(cut)
    edit((s) => s.cuts.splice(i + 1, 0, next))
    time.seek(at + cut.frames)
    setPanel('컷')
  }
  function swap(j: number) {
    const rows = [...shot.cuts]
    ;[rows[i], rows[j]] = [rows[j], rows[i]]
    edit((s) => {
      s.cuts = rows
    })
    time.seek(total(rows.slice(0, j)))
  }
  function remove() {
    modal({
      kind: 'confirm',
      title: '이 컷을 삭제할까요?',
      note:
        '컷 ' + pad(i + 1) + ' · ' + cut.title + '의 연출 설정이 사라집니다. 실행 취소로 되돌릴 수 있습니다.',
      action: '컷 삭제',
      destructive: true,
      run: () => {
        edit((s) => s.cuts.splice(i, 1))
        time.seek(i === n - 1 ? at - shot.cuts[i - 1].frames : at)
      },
    })
  }
  return (
    <>
      <fieldset className="cut-tools" disabled={!!busy}>
        <select
          aria-label="현재 컷"
          value={i}
          onChange={(e) => time.seek(timeline(shot.cuts)[+e.target.value].at)}
        >
          {shot.cuts.map((c, j) => (
            <option key={c.id} value={j}>
              {pad(j + 1)} · {c.title} · {secs(c.frames)}초
            </option>
          ))}
        </select>
        <div className="row">
          <button className="btn" disabled={n >= 120} onClick={() => insert(false)}>
            <Plus size={15} />컷 추가
          </button>
          <IconButton label="컷 복제" disabled={n >= 120} onClick={() => insert(true)}>
            <Copy size={15} />
          </IconButton>
          <IconButton label="컷 앞으로" disabled={i === 0} onClick={() => swap(i - 1)}>
            <ArrowUp size={15} />
          </IconButton>
          <IconButton label="컷 뒤로" disabled={i === n - 1} onClick={() => swap(i + 1)}>
            <ArrowDown size={15} />
          </IconButton>
          <IconButton label="컷 삭제" disabled={n === 1} onClick={remove}>
            <Trash2 size={15} />
          </IconButton>
        </div>
      </fieldset>
      <div className="panel-select">
        {panels.map((p) => (
          <button key={p} aria-pressed={panel === p} onClick={() => setPanel(p)}>
            {p}
          </button>
        ))}
      </div>
      <div className="p-scroll" key={panel}>
        <fieldset disabled={!!busy}>
          {panel === '카메라' ? (
            <CameraFields cut={cut} />
          ) : panel === '배우' ? (
            <ActorFields cut={cut} />
          ) : panel === '소품' ? (
            <PropFields cut={cut} />
          ) : panel === '컷' ? (
            <CutFields cut={cut} />
          ) : panel === '조명' ? (
            <Lights cut={cut} />
          ) : (
            <OutputFields />
          )}
        </fieldset>
      </div>
    </>
  )
}
