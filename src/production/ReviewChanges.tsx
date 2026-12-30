import { useEffect, useMemo, useState, type RefObject } from 'react'
import { Group } from './controls'
import { loadPairs, samples, type Pair, type Proof } from './frames'
import { stamp } from './production'
import type { Controller } from './ReviewPlayer'
import { useSession } from './session'

const categories = { face: '얼굴', costume: '의상', background: '배경', prop: '소품', motion: '동작 시점' }
const marks = { problem: '문제', allow: '허용', false_alarm: '오경보' }
const sources = { human: '사람이 표시한 정답', controlled: '통제한 변형' }
type Category = keyof typeof categories
type Mark = keyof typeof marks
type Region = [number, number, number, number]
export type Selection = { region: Region; change: (region: Region) => void }
type Labels = { source: keyof typeof sources; ranges: number[][] }
type Settings = {
  category: Category
  full?: boolean
  region: Region
  start: number
  end: number
  threshold: number
  reference: number | null
  expected: number | null
  tolerance: number | null
  labels: Labels | null
}
type Observation = { frame: number; reference: number; start: number; end: number; score: number }
type Report = {
  run: string
  settings: Settings
  samples: number
  events: Observation[]
  peak: Observation
  reason: string
  delta: number | null
  marks: Record<number, Mark>
  metrics: { source: Labels['source']; hits: number; misses: number; false_alarms: number } | null
}
type State = { active: Category; rev: number; reports: Partial<Record<Category, Report>> }
type Player = { meta: Proof; control: RefObject<Controller | null> }

function initial(category: Category, end: number): Settings {
  const motion = category === 'motion'
  return {
    category,
    start: 0,
    end,
    full: end <= 24 * 60,
    threshold: motion ? 6 : 15,
    region: [0, 0, 100, 100],
    reference: motion ? null : 0,
    expected: motion ? Math.floor(end / 2) : null,
    tolerance: motion ? Math.min(2, end - 1) : null,
    labels: null,
  }
}

function Evidence({
  meta,
  control,
  report,
  event,
  mark,
}: Player & {
  report: Report
  event: Observation
  mark: (decision: Mark | 'clear') => void
}) {
  const { query } = useSession()
  const [pair, show] = useState<Pair[]>([])
  const [error, fail] = useState('')
  const { frame, reference, score } = event
  const decision = report.marks[frame]
  const motion = report.settings.category === 'motion'
  const { delta, metrics } = report
  useEffect(() => {
    let live = true
    loadPairs(query, meta, [reference, frame], true)
      .then((images) => {
        if (live) show(images)
      })
      .catch((e) => {
        if (live) fail(String(e))
      })
    return () => {
      live = false
    }
  }, [query, meta, reference, frame])
  if (error)
    return (
      <p role="alert" className="p-warn">
        {error}
      </p>
    )
  if (!pair.length) return <p role="status">근거 표본 확인 중</p>
  return (
    <div className="change-evidence" data-frame={frame} data-run={report.run} data-mark={decision ?? ''}>
      <div className="change-row">
        {pair.map((image, i) => (
          <button
            type="button"
            key={i}
            data-change={i ? 'seek' : 'basis'}
            data-frame={image.index}
            onClick={() => control.current?.seek(image.index)}
            title={stamp(image.index) + ' 이동'}
          >
            {i ? '관측' : motion ? '직전' : '기준'} {image.index}번 이동
            <img alt={image.index + '번 검수 표본'} src={image.right} />
          </button>
        ))}
      </div>
      <p>
        <strong>
          {stamp(frame)} · 평균 RGB 차이 {score.toFixed(2)}%
        </strong>
        <br />
        {report.reason}
        {motion && (
          <button
            type="button"
            className="change-expected"
            data-change="expected-seek"
            onClick={() => control.current?.seek(report.settings.expected!)}
          >
            예상 {report.settings.expected}번 이동
            {delta !== null &&
              ' · ' + Math.abs(delta) + '프레임' + (delta < 0 ? ' 빠름' : delta > 0 ? ' 늦음' : ' 차이')}
          </button>
        )}
      </p>
      <div className="change-row" role="group" aria-label="변화 표시">
        {(Object.keys(marks) as Mark[]).map((value) => (
          <button
            key={value}
            type="button"
            data-mark={value}
            aria-pressed={value === decision}
            title={value === decision ? '표시 해제' : value === 'allow' ? '의도한 변화로 허용' : marks[value]}
            onClick={() => mark(value === decision ? 'clear' : value)}
          >
            {marks[value]}
          </button>
        ))}
      </div>
      <p role="status">
        {decision
          ? marks[decision] + ' 표시 저장됨 · 다시 누르면 해제'
          : '표시는 채택과 잠금에 영향을 주지 않습니다.'}
      </p>
      <p data-change="metrics">
        {metrics
          ? sources[metrics.source] +
            ' · 적중 ' +
            metrics.hits +
            ' · 누락 ' +
            metrics.misses +
            ' · 오경보 ' +
            metrics.false_alarms
          : '미라벨 · 정확도 집계 제외'}
      </p>
    </div>
  )
}

export function ReviewChanges({
  meta,
  control,
  selectRegion,
}: Player & {
  selectRegion: (selection: Selection | null) => void
}) {
  const { query, busy } = useSession()
  const [state, store] = useState<State | null>(null)
  const [draft, set] = useState(() => initial('face', meta.right))
  const [ranges, type] = useState('')
  const [pending, wait] = useState('')
  const [error, fail] = useState('')
  const [index, pick] = useState(0)
  const grid = useMemo(() => samples(meta.right, false), [meta.right])
  const motion = draft.category === 'motion'
  const disabled = !!pending || !!busy
  const saved = state?.reports[draft.category]
  // Only the unedited server settings may expose marks or be used for a mark request.
  const report = saved?.settings === draft ? saved : null
  const event = report?.events[index] ?? report?.peak
  const { region } = draft
  useEffect(() => {
    if (!state || disabled) return
    selectRegion({ region, change: (next) => set((d) => ({ ...d, region: next })) })
    return () => selectRegion(null)
  }, [state, disabled, region, selectRegion])

  function select(data: State, category: Category, i = 0) {
    const settings = data.reports[category]?.settings ?? initial(category, meta.right)
    set(settings)
    type(settings.labels ? settings.labels.ranges.map((v) => v.join('-')).join(', ') || '없음' : '')
    pick(i)
    fail('')
  }
  async function send(kind: 'load' | 'scan' | 'mark', values: object = {}) {
    if (disabled) return
    if (kind !== 'mark') control.current?.pause()
    wait(kind)
    fail('')
    try {
      const next = await query<State>({
        op: 'changes',
        request: {
          kind,
          id: meta.id,
          proof: meta.proof,
          ...(kind === 'load' ? {} : { rev: state?.rev }),
          ...values,
        },
      })
      store(next)
      select(next, next.active, kind === 'mark' ? index : 0)
    } catch (e) {
      fail(String(e))
    } finally {
      wait('')
    }
  }
  function scan() {
    const labels = draft.labels
    if (labels && ranges.trim() !== '없음' && !/^\d+\s*-\s*\d+(\s*,\s*\d+\s*-\s*\d+)*$/.test(ranges.trim())) {
      fail('정답 구간을 5-10, 12-15 형식으로 입력하세요. 정상 구간만 있으면 없음으로 입력하세요.')
      return
    }
    const settings = { ...draft }
    if (labels)
      settings.labels = {
        ...labels,
        ranges: ranges.trim() === '없음' ? [] : ranges.split(',').map((part) => part.split('-').map(Number)),
      }
    if (!settings.full && settings.reference !== null && !grid.includes(settings.reference)) {
      fail('0.1초 표본을 기준으로 지정하세요. 현재 표본을 누르면 가까운 표본으로 맞춥니다.')
      return
    }
    void send('scan', { settings })
  }
  function number(
    name: string,
    label: string,
    value: number,
    change: (v: number) => void,
    min: number,
    max: number
  ) {
    return (
      <label className="p-text">
        {label}
        <input
          type="number"
          data-change={name}
          required
          min={min}
          max={max}
          step={1}
          value={Number.isFinite(value) ? value : ''}
          onChange={(e) => change(e.target.valueAsNumber)}
        />
      </label>
    )
  }
  return (
    <Group
      title="변화 검수"
      extra={
        <button
          type="button"
          data-change="toggle"
          aria-expanded={!!state}
          disabled={disabled}
          onClick={() => {
            if (state) {
              store(null)
              fail('')
            } else void send('load')
          }}
        >
          {state ? '접기' : pending ? '불러오는 중' : '영역 지정'}
        </button>
      }
    >
      {state && (
        <form
          className="review-changes"
          data-rev={state.rev}
          aria-busy={!!pending}
          onSubmit={(e) => {
            e.preventDefault()
            scan()
          }}
        >
          <fieldset disabled={disabled}>
            <div className="change-row">
              <label className="p-text">
                검사 대상
                <select
                  data-change="category"
                  value={draft.category}
                  onChange={(e) => select(state, e.target.value as Category)}
                >
                  {(Object.keys(categories) as Category[]).map((k) => (
                    <option key={k} value={k}>
                      {categories[k]}
                      {state.reports[k] ? ' · 저장됨' : ''}
                    </option>
                  ))}
                </select>
              </label>
              {number(
                'threshold',
                '차이 기준 (%)',
                draft.threshold,
                (threshold) => set({ ...draft, threshold }),
                1,
                100
              )}
            </div>
            <p>결과 화면을 드래그하거나 영역을 백분율로 입력하세요.</p>
            <div className="change-row">
              {['왼쪽', '위', '너비', '높이'].map((label, i) => (
                <label key={label} className="p-text">
                  {label}
                  <input
                    type="number"
                    data-change={['x', 'y', 'width', 'height'][i]}
                    required
                    step={1}
                    min={i < 2 ? 0 : 1}
                    max={i < 2 ? 99 : 100 - (region[i - 2] || 0)}
                    value={Number.isFinite(region[i]) ? region[i] : ''}
                    onChange={(e) => {
                      const next: Region = [...region]
                      next[i] = e.target.valueAsNumber
                      set({ ...draft, region: next })
                    }}
                  />
                </label>
              ))}
            </div>
            <div className="change-row">
              {number(
                'start',
                '시작 프레임',
                draft.start,
                (start) => set({ ...draft, start }),
                0,
                meta.right - 1
              )}
              {number('end', '끝 프레임 (제외)', draft.end, (end) => set({ ...draft, end }), 1, meta.right)}
            </div>
            <div className="change-row">
              {motion ? (
                <>
                  {number(
                    'expected',
                    '예상 프레임',
                    draft.expected!,
                    (expected) => set({ ...draft, expected }),
                    0,
                    meta.right - 1
                  )}
                  {number(
                    'tolerance',
                    '허용 ±프레임',
                    draft.tolerance!,
                    (tolerance) => set({ ...draft, tolerance }),
                    0,
                    meta.right - 1
                  )}
                </>
              ) : (
                <>
                  {number(
                    'reference',
                    '기준 프레임',
                    draft.reference!,
                    (reference) => set({ ...draft, reference }),
                    0,
                    meta.right - 1
                  )}
                  <button
                    type="button"
                    data-change="current"
                    onClick={() => {
                      const frame = control.current?.position() ?? 0
                      const reference = draft.full
                        ? frame
                        : grid[Math.min(grid.length - 1, Math.round((frame * 10) / 24))]
                      control.current?.seek(reference)
                      set({ ...draft, reference })
                    }}
                  >
                    {draft.full ? '현재 프레임 지정' : '현재 표본 지정'}
                  </button>
                </>
              )}
            </div>
            <label className="p-line">
              검사 간격
              <select
                data-change="sampling"
                value={draft.full ? 'full' : 'sample'}
                onChange={(e) => set({ ...draft, full: e.target.value === 'full' })}
              >
                <option value="full">전체 프레임 · 24fps</option>
                <option value="sample">빠른 검사 · 0.1초</option>
              </select>
            </label>
            <label className="p-line">
              사전 정답
              <select
                data-change="source"
                value={draft.labels?.source ?? ''}
                onChange={(e) => {
                  const source = e.target.value as Labels['source']
                  type('')
                  set({ ...draft, labels: source ? { source, ranges: [] } : null })
                }}
              >
                <option value="">미라벨</option>
                <option value="human">{sources.human}</option>
                <option value="controlled">{sources.controlled}</option>
              </select>
            </label>
            {draft.labels && (
              <label className="p-text">
                문제 구간 (끝 제외) · 정상이면 없음
                <input
                  data-change="ranges"
                  required
                  value={ranges}
                  placeholder="5-10, 12-15"
                  onChange={(e) => {
                    type(e.target.value)
                    set({ ...draft })
                  }}
                />
              </label>
            )}
            <p>
              {motion
                ? '연속 표본의 최대 변화를 동작 시점으로 봅니다.'
                : '고정 영역의 평균 RGB 차이를 비교합니다.'}
              {!draft.full && ' 표본 사이의 짧은 변화는 놓칠 수 있습니다.'} 조명이나 카메라 이동도 감지합니다.
              인물과 연기는 직접 확인하세요.
            </p>
            <div className="change-row">
              {saved && !report && (
                <button type="button" onClick={() => select(state, draft.category)}>
                  저장값 복원
                </button>
              )}
              <button type="submit" className="btn" data-change="scan">
                {pending === 'scan' ? '표본 검사 중' : '변화 검사'}
              </button>
            </div>
            {saved && !report && <p>조건을 바꿔 검사하면 이 대상의 이전 결과와 표시가 교체됩니다.</p>}
            {report && event && (
              <>
                <div className="p-line">
                  <span>
                    {report.samples}장 · 경고 {report.events.length}건
                  </span>
                  <span>직접 표시 {Object.keys(report.marks).length}건</span>
                </div>
                {!!report.events.length && (
                  <select
                    data-change="event"
                    aria-label="변화 구간"
                    value={index}
                    onChange={(e) => {
                      const i = Number(e.target.value)
                      pick(i)
                      control.current?.seek(report.events[i].frame)
                    }}
                  >
                    {report.events.map((item, i) => (
                      <option key={item.frame} value={i}>
                        {item.start}~{item.end - 1}번 · {item.score.toFixed(2)}% ·{' '}
                        {marks[report.marks[item.frame]] ?? '미확인'}
                      </option>
                    ))}
                  </select>
                )}
                <Evidence
                  key={report.run + '/' + event.frame}
                  meta={meta}
                  control={control}
                  report={report}
                  event={event}
                  mark={(decision) => void send('mark', { run: report.run, frame: event.frame, decision })}
                />
              </>
            )}
          </fieldset>
        </form>
      )}
      {error && (
        <p role="alert" className="p-warn">
          {error}
        </p>
      )}
    </Group>
  )
}
