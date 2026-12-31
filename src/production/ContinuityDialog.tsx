import { useMemo, useRef, useState, type PointerEvent } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { Busy, IconButton, Modal } from '../ui'
import { useSession } from './session'
import { moves, roles, stamp } from './production'
import {
  continuityRequest, cues, defaultPair, inspectPair, metadata, references, routeText, sameSettings,
  validSettings, videoOptions, type Action, type Both, type Cue, type Region, type Report, type Settings, type View,
} from './continuity'
import './continuity.css'

const labels = ['기준', '비교']
const choices = { allow: '의도한 변화', recheck: '재확인' }
const keys = Object.keys(cues) as Cue[]
const percent = (n: number) => n.toFixed(2) + '%'
const scoreText = (cue: Cue, value: number) => percent(value) + (cue === 'motion' ? 'p' : '')
const signed = (v: number) => (v > 0 ? '+' : '') + percent(v)

function NumberField({ label, value, min, max, change }: {
  label: string; value: number; min: number; max: number; change: (n: number) => void
}) {
  return <input type="number" aria-label={label} min={min} max={max} step={1}
    value={Number.isFinite(value) ? value : ''}
    aria-invalid={!Number.isInteger(value) || value < min || value > max}
    onChange={(e) => change(e.currentTarget.valueAsNumber)} />
}

function Frame({ view, region, side, change, motion, failed }: {
  view: View; region: Region; side: string; change: (r: Region) => void; motion: boolean; failed: () => void
}) {
  const start = useRef<Both<number> | null>(null)
  const [adjacent, show] = useState(false)
  const picture = motion && adjacent && view.neighbor ? view.neighbor : view
  const [x, y, w, h] = region
  const inside = x >= 0 && y >= 0 && w >= 5 && h >= 5 && x + w <= 100 && y + h <= 100
  function point(e: PointerEvent<HTMLDivElement>): Both<number> {
    const box = e.currentTarget.getBoundingClientRect()
    const clamp = (v: number) => Math.min(100, Math.max(0, Math.round(100 * v)))
    return [clamp((e.clientX - box.left) / box.width), clamp((e.clientY - box.top) / box.height)]
  }
  function drag(e: PointerEvent<HTMLDivElement>) {
    if (!start.current || !e.isPrimary) return
    const [a, b] = start.current, [u, v] = point(e)
    if (Math.abs(a - u) >= 5 && Math.abs(b - v) >= 5)
      change([Math.min(a, u), Math.min(b, v), Math.abs(a - u), Math.abs(b - v)])
  }
  return <figure>
    <figcaption>
      <b>{side} · {picture.frame}번</b>
      <time className="mono">{stamp(picture.frame)}</time>
    </figcaption>
    <div className="continuity-matte">
      <div className="continuity-picture">
        <img alt={side + ' 영상 ' + picture.frame + '번 프레임'} src={picture.image}
          draggable={false} onError={failed} />
        <div className="change-picker" title="드래그해 검사 영역 지정"
          onPointerDown={(e) => {
            if (!e.isPrimary || e.button !== 0) return
            start.current = point(e)
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={drag}
          onPointerUp={(e) => { drag(e); start.current = null }}
          onLostPointerCapture={() => { start.current = null }}>
          {inside && <span style={{ left: x + '%', top: y + '%', width: w + '%', height: h + '%' }} />}
        </div>
      </div>
    </div>
    {motion && (view.neighbor && view.movement ? <>
      <div className="continuity-track">
        {[view, view.neighbor].sort((a, b) => a.frame - b.frame).map((p) =>
          <button key={p.frame} aria-pressed={p.frame === picture.frame}
            aria-label={side + ' 동작 ' + p.frame + '번 보기'} onClick={() => show(p.frame !== view.frame)}>
            <img src={p.image} alt="" onError={failed} />{p.frame}번
          </button>)}
      </div>
      <p>화면 변화 {percent(view.movement.energy)} · {view.movement.shift
        ? '가로 ' + signed(view.movement.shift[0]) + ' 세로 ' + signed(view.movement.shift[1])
        : '방향 확인 필요'}</p>
    </> : <p className="warning">동작 표본이 범위를 벗어났습니다.</p>)}
  </figure>
}

function Plan({ view, cue }: { view: View; cue: Cue }) {
  const refs = references(view, cue)
  const cut = view.direction
  const route = routeText(view)
  if (cue === 'motion') return <>
    {cut && <p>{cut.index + 1}번 컷 · {cut.local}번 · 카메라 {moves[cut.camera]}</p>}
    {route.length ? route.map((s, i) => <p key={i}>{s}</p>) : <p>배우 동선 없음</p>}
    {cut?.action && <p>{cut.action}</p>}
    {view.position && <p>{view.position}</p>}
  </>
  return <>
    {refs.length ? refs.map((r) => <p key={r.id} title={r.hash}>
      {roles[r.role]} · {r.name} · <span className="mono">{r.hash.slice(0, 12)}</span>
    </p>) : <p>참조 시트 없음</p>}
    {cue === 'costume' && view.costume && <p>{view.costume}</p>}
    {cue === 'space' && <>
      {view.place && <p>{view.place}</p>}
      {cut?.set && <p>세트 폭 {cut.set.width} · 깊이 {cut.set.depth} · 높이 {cut.set.height} m</p>}
    </>}
  </>
}

function Findings({ report, cue, pick, dirty, send }: {
  report: Report; cue: Cue; pick: (k: Cue) => void; dirty: boolean; send: (action: Action) => void
}) {
  const result = report.results[cue]
  const plan = metadata(report.sides, cue)
  const motion = cue === 'motion'
  const knownShift = report.sides.every((s) => s.movement?.shift)
  return <section className="continuity-findings" aria-label="항목별 연속성">
    <h3>검사 항목</h3>
    <div className="continuity-cues">
      {keys.map((key) => {
        const { score, alert } = report.results[key]
        const source = metadata(report.sides, key)
        const mark = report.marks[key]
        const check = source.missing || score === null || (key === 'motion' && !knownShift)
        return <button key={key} data-cue={key} aria-pressed={key === cue} onClick={() => pick(key)}>
          <b>{cues[key]}</b>
          <span className={alert && !dirty ? 'warning' : ''}>
            {dirty ? '재대조 대기' : score === null ? '표본 없음' : (alert ? '차이 ' : '') + scoreText(key, score)}
          </span>
          {!dirty && <small>{[
            source.changed && '연출·참조 차이', check && '확인 필요',
            !check && !source.changed && '기록 일치', mark && choices[mark],
          ].filter(Boolean).join(' · ')}</small>}
        </button>
      })}
    </div>
    {dirty ? <p role="status">영역과 프레임을 정한 뒤 다시 대조하세요.</p> : <>
      <h3>영상에서 관측한 변화</h3>
      <p>{result.score === null ? '두 시점이 필요합니다. 간격을 줄이거나 프레임을 옮기세요.' :
        (motion ? knownShift ? '변화량·이동 벡터 차이 중 큰 값 ' : '화면 변화량 차이 ' : '평균 RGB 차이 ') +
        scoreText(cue, result.score) + ' · 기준 ' + report.settings.threshold +
        (motion ? '%p ' : '% ') + (result.alert ? '이상' : '미만')}</p>
      {motion && <p>영역 크기에 비례한 이동입니다. 오른쪽과 아래쪽이 양수이며 카메라 이동도 포함됩니다.</p>}
      <h3>발행 당시 참조와 연출</h3>
      {plan.missing && <strong className="warning">확인 필요</strong>}
      {plan.reasons.map((text, i) => <p key={i}>{text}</p>)}
      <div className="continuity-decisions" role="group" aria-label={cues[cue] + ' 검수자 판단'}>
        {(['allow', 'recheck'] as const).map((decision) => {
          const active = report.marks[cue] === decision
          return <button key={decision} className="btn" aria-pressed={active} data-decision={decision}
            disabled={decision === 'allow' && result.score === null}
            title={active ? '판단 해제' : '이 비교 조건에 저장'}
            onClick={() => send({ kind: 'mark', rev: report.rev, run: report.run, cue, decision: active ? 'clear' : decision })}>
            {choices[decision]}
          </button>
        })}
      </div>
      <p role="status">{report.marks[cue] ? choices[report.marks[cue]] + ' 저장됨 · 다시 누르면 해제' : '이 쌍과 검사 조건에만 저장합니다.'}</p>
    </>}
  </section>
}

function ProofDetails({ report }: { report: Report }) {
  return <details className="continuity-proof">
    <summary>원본과 프레임 지문 · SHA-256</summary>
    {report.pair.map((p, i) => {
      const v = report.sides[i]
      return <div key={p.id}>
        <b>{labels[i]} · {p.scene} · {p.id}</b>
        <p>발행판 {p.version}</p>
        <p>원본 {p.hash}</p><p>검수 목록 {p.proof}</p>
        {[v, v.neighbor].map((f) => f && <div key={f.frame}>
          <p>{f.frame}번 화면 {f.hash}</p><p>{f.frame}번 표본 {f.sample}</p>
        </div>)}
      </div>
    })}
    <p>비교 조건 {report.run}</p>
  </details>
}

export function ContinuityDialog({ current, close }: { current: string; close: () => void }) {
  const { body, allVersions, query } = useSession()
  const options = useMemo(() => videoOptions(body, allVersions), [body, allVersions])
  const [ids, select] = useState(() => defaultPair(options, current))
  const [cue, pick] = useState<Cue>('person')
  const [report, display] = useState<Report | null>(null)
  const [draft, edit] = useState<Settings | null>(null)
  const [pending, wait] = useState('')
  const [error, fail] = useState('')
  const [left, right] = ids.map((id) => options.find((o) => o.take.id === id))
  const ready = left && right && left.scene !== right.scene
  const dirty = !!report && !!draft && !sameSettings(draft, report.settings)
  const valid = !!report && !!draft && validSettings(draft, report.sides)
  function reset(message = '') {
    display(null)
    edit(null)
    fail(message)
  }
  function choose(pair: Both<string>) {
    reset()
    select(pair)
  }
  async function send(action: Action) {
    if (!left || !right || !ready || pending) return
    wait(action.kind === 'mark' ? '원본 확인과 판단 저장 중' : '원본과 프레임 대조 중')
    fail('')
    try {
      const pair = report?.pair ?? await inspectPair(query, [left, right])
      const result = await continuityRequest(query, pair, action)
      display(result)
      edit(result.settings)
    } catch (e) {
      reset('확인 필요 · ' + String(e))
    } finally {
      wait('')
    }
  }
  function region(side: number, r: Region) {
    if (!draft || pending) return
    const updated: Both<Region> = [...draft.regions[cue]]
    updated[side] = r
    edit({ ...draft, regions: { ...draft.regions, [cue]: updated } })
  }
  return <Modal title="씬 사이 연속성 검수" wide close={close} lock={!!pending}>
    <div className="dialog-main continuity" data-run={dirty ? undefined : report?.run}>
      <fieldset disabled={!!pending} className="continuity-sources">
        {labels.map((label, i) => <label key={label}>{label} 씬·테이크
          <select value={ids[i]} data-autofocus={i === 0 || undefined} aria-label={label + ' 씬·테이크'}
            onChange={(e) => choose(i === 0 ? [e.target.value, ids[1]] : [ids[0], e.target.value])}>
            {!ids[i] && <option value="">선택 가능한 영상 없음</option>}
            {options.map((o) => <option key={o.take.id} value={o.take.id}
              disabled={o.scene === (i === 0 ? right : left)?.scene}>{o.label}</option>)}
          </select>
        </label>)}
        <IconButton label="기준과 비교 바꾸기" disabled={!ready} onClick={() => choose([ids[1], ids[0]])}>
          <ArrowLeftRight />
        </IconButton>
      </fieldset>
      {error && <p className="error" role="alert">{error}</p>}
      {!report && !error && <p className="note muted">{ready
        ? '마지막으로 대조한 조건을 엽니다. 처음에는 기준 영상의 끝과 비교 영상의 시작을 봅니다.'
        : '서로 다른 씬 두 곳에 영상 테이크를 등록하세요.'}</p>}
      {report && draft && <fieldset className="continuity-body" disabled={!!pending}>
        <div className="continuity-views">
          <div className="continuity-tools">
            <label>동작 구간
              <select value={draft.parallel ? 'parallel' : 'edge'}
                onChange={(e) => edit({ ...draft, parallel: e.target.value === 'parallel' })}>
                <option value="edge">기준 직전 · 비교 직후</option>
                <option value="parallel">양쪽 모두 직후</option>
              </select>
            </label>
            <label>간격 <NumberField label="동작 간격" min={1} max={24} value={draft.step}
              change={(step) => edit({ ...draft, step })} /> 프레임</label>
            <label>차이 기준 <NumberField label="차이 기준" min={1} max={100} value={draft.threshold}
              change={(threshold) => edit({ ...draft, threshold })} /> %</label>
          </div>
          <div className="continuity-pair">
            {report.sides.map((view, i) => {
              const area = draft.regions[cue][i]
              return <div key={report.pair[i].id}>
                <div className="continuity-index">
                  <label>{labels[i]} 프레임
                    <NumberField label={labels[i] + ' 프레임'} min={0} max={view.count - 1} value={draft.frames[i]}
                      change={(n) => edit({ ...draft, frames: i ? [draft.frames[0], n] : [n, draft.frames[1]] })} />
                    / {view.count - 1}
                  </label>
                  <span className="mono" title={report.pair[i].hash}>{report.pair[i].hash.slice(0, 10)}</span>
                </div>
                <Frame key={report.run + cue} view={view} side={labels[i]} region={area} motion={cue === 'motion' && !dirty}
                  change={(r) => region(i, r)} failed={() => reset('확인 필요 · 프레임을 표시할 수 없습니다.')} />
                <details>
                  <summary>{cues[cue]} 영역 · {area.map((n) => Number.isFinite(n) ? n : '?').join(', ')} %</summary>
                  <div className="continuity-area">
                    {['가로 위치', '세로 위치', '폭', '높이'].map((label, j) => <label key={j}>{label}
                      <NumberField label={labels[i] + ' ' + label} value={area[j]} min={j < 2 ? 0 : 5}
                        max={j < 2 ? 95 : 100 - (area[j - 2] || 0)} change={(n) => {
                          const next: Region = [...area]
                          next[j] = n
                          region(i, next)
                        }} />
                    </label>)}
                  </div>
                </details>
              </div>
            })}
          </div>
          <p className="muted">기본 영역은 고정돼 있습니다. 양쪽의 같은 대상을 드래그해 {cues[cue]} 영역을 맞추세요. 폭과 높이는 각각 5% 이상입니다.</p>
          {!dirty && <>
            <h3>발행판 대조 · {cues[cue]}</h3>
            <div className="continuity-pair">
              {report.sides.map((view, i) => <div key={i}><b>{labels[i]}</b><Plan view={view} cue={cue} /></div>)}
            </div>
            <ProofDetails report={report} />
          </>}
        </div>
        <Findings dirty={dirty} report={report} cue={cue} pick={pick} send={(a) => void send(a)} />
      </fieldset>}
    </div>
    <div className="dialog-footer row continuity-footer">
      <span role="status">{pending ? <Busy>{pending}</Busy> :
        dirty ? (valid ? '새 조건을 대조하면 수치와 판단을 다시 불러옵니다.' : '프레임 번호와 검사 범위를 확인하세요.') :
          '영역의 변화만 측정합니다. 인물 식별, 연기 평가, 채택과 잠금은 하지 않습니다.'}</span>
      {dirty && report && <button className="btn" disabled={!!pending} onClick={() => edit(report.settings)}>변경 취소</button>}
      <button className="btn primary" data-continuity="compare" disabled={!ready || !!pending || (!!report && !valid)}
        onClick={() => void send(report && draft ? { kind: 'scan', rev: report.rev, settings: draft } : { kind: 'open' })}>
        {report ? '다시 대조' : '프레임 대조'}
      </button>
    </div>
  </Modal>
}
