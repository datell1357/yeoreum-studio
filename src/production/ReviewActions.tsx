import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, FilePlus2 } from 'lucide-react'
import { Modal } from '../ui'
import { useStudio } from '../workbench'
import { useSession } from './session'
import { type Feedback, takeQuery } from './frames'
import { pad, targets, type Stored } from './production'
import './revision.css'

export function RevisionReview() {
  const { revisionOrigin: origin, takeId, shot, reviewDock, move, dirty, busy, save } = useSession()
  const selected = origin && origin.take === takeId && origin.scene === shot.id
  useLayoutEffect(() => {
    if (selected) reviewDock?.querySelector('.review-branches')?.scrollIntoView({ block: 'center' })
  }, [selected, reviewDock])
  if (!reviewDock || !selected || !origin) return null
  return createPortal(
    <div className="revision-review" data-take={takeId}>
      <div className="row between">
        <button className="link-btn" data-revision="return" disabled={!!busy} onClick={() => move(6)}>
          06 · {pad(origin.index + 1)}번 컷으로
        </button>
        {dirty ? (
          <button className="link-btn" data-revision="save" disabled={!!busy} onClick={save}>
            분기 전 저장
          </button>
        ) : (
          <button
            className="link-btn"
            data-revision="locate"
            onClick={() => reviewDock.querySelector('.review-branches')?.scrollIntoView({ block: 'center' })}
          >
            분기 위치로
          </button>
        )}
      </div>
      <p>새 판 초안은 0원 · 유료 생성 견적 미확정</p>
    </div>,
    reviewDock
  )
}

export function ImportTake({ files, close }: { files: string[]; close: () => void }) {
  const { versions, setVersions, selectTake, query } = useSession()
  const { notice } = useStudio()
  const [version, select] = useState(versions[0]?.id ?? ''),
    [file, pick] = useState(files[0] ?? '')
  const [busy, lock] = useState(false),
    [error, fail] = useState('')
  async function add() {
    lock(true)
    try {
      const item = await takeQuery<{ id: string }>(query, 'import', { version, file, approved: true })
      setVersions((await query<Stored>({ op: 'load' })).versions)
      selectTake(item.id)
      notice('발행판에 테이크를 연결했습니다.')
      close()
    } catch (e) {
      fail(String(e))
    } finally {
      lock(false)
    }
  }
  return (
    <Modal title="테이크 등록" close={close} lock={busy}>
      <div className="dialog-main">
        <p className="note muted">
          작품의 03_테이크 폴더에서 아직 등록하지 않은 MP4를 선택하세요. 발행할 때 사용한 시트와 프리비즈를
          연결합니다.
        </p>
        <label className="field">
          발행판
          <select value={version} onChange={(e) => select(e.target.value)}>
            {versions.map((v) => (
              <option key={v.id} value={v.id}>
                v{pad(v.number)} · {targets[v.platform]} · {v.model}
              </option>
            ))}
          </select>
        </label>
        {files.length ? (
          <label className="field">
            영상
            <select value={file} onChange={(e) => pick(e.target.value)}>
              {files.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
        ) : (
          <p>등록할 MP4가 없습니다. 파일을 넣은 뒤 다시 열어 주세요.</p>
        )}
        {error && <p className="error note">{error}</p>}
      </div>
      <div className="dialog-footer row">
        <button className="btn" disabled={busy} onClick={close}>
          닫기
        </button>
        <button className="btn primary btn--primary" disabled={busy || !file || !version} onClick={add}>
          <FilePlus2 />
          {busy ? '파일 확인 중' : '이 판에 등록'}
        </button>
      </div>
    </Modal>
  )
}
type Decision = { text: string; state: 'hold' | 'yes' | 'no' }
export function FeedbackDialog({
  list,
  change,
  close,
}: {
  list: Feedback[]
  change: (next: Feedback[]) => void
  close: () => void
}) {
  const { query } = useSession()
  const { notice, syncDocument, refresh } = useStudio()
  const [edits, edit] = useState<Record<string, Decision>>({}),
    [busy, lock] = useState(false),
    [error, fail] = useState('')
  const value = (r: Feedback): Decision => edits[r.id] ?? { text: r.text, state: 'hold' }
  function update(row: Feedback, patch: Partial<Decision>) {
    edit({ ...edits, [row.id]: { ...value(row), ...patch } })
  }
  const changes = list
    .filter((r) => value(r).state !== 'hold')
    .map((r) => ({ id: r.id, text: value(r).text, approve: value(r).state === 'yes' }))
  const count = changes.filter((r) => r.approve).length
  async function commit() {
    lock(true)
    fail('')
    try {
      const res = await takeQuery<{ pending: Feedback[]; files: string[] }>(query, 'decide', { changes })
      change(res.pending)
      edit((prev) => Object.fromEntries(res.pending.filter((r) => prev[r.id]).map((r) => [r.id, prev[r.id]])))
      if (res.files.length) {
        await syncDocument()
        await refresh()
      }
      notice(
        count ? '교정 ' + count + '건을 반영하고 검색 색인을 갱신했습니다.' : '선택한 교정을 제외했습니다.'
      )
      if (!res.pending.length) close()
    } catch (e) {
      fail(String(e))
    } finally {
      lock(false)
    }
  }
  return (
    <Modal title={'교정 승인 · ' + list.length + '건'} close={close} lock={busy} wide>
      <div className="dialog-main corrections">
        <p className="note muted">
          승인한 문구만 표시된 문서에 기록합니다. 보류한 항목은 목록에 남습니다. 승격 후보를 승인해도 공용
          규칙은 바뀌지 않습니다.
        </p>
        {list.map((row) => (
          <section key={row.id} data-kind={row.kind} className="correction">
            <header className="row">
              <b>{row.label}</b>
              <span className="mono">{row.code}</span>
              <div className="p-end" />
              <select
                aria-label={row.label + ' 처리'}
                value={value(row).state}
                disabled={busy}
                onChange={(e) => update(row, { state: e.target.value as Decision['state'] })}
              >
                <option value="hold">보류</option>
                <option value="yes">승인</option>
                <option value="no">제외</option>
              </select>
            </header>
            <textarea
              rows={2}
              aria-label={row.label}
              maxLength={600}
              disabled={busy || value(row).state === 'no'}
              value={value(row).text}
              onChange={(e) => update(row, { text: e.target.value })}
            />
            <small>{row.targets.join('  ·  ')}</small>
          </section>
        ))}
      </div>
      {error && (
        <p role="alert" className="error feedback-error">
          {error}
        </p>
      )}
      <div className="dialog-footer row">
        <button className="btn" onClick={close} disabled={busy}>
          닫기
        </button>
        <button className="btn primary btn--primary" onClick={commit} disabled={busy || !changes.length}>
          <Check />
          {busy ? '기록 중' : '승인 ' + count + '건 · 제외 ' + (changes.length - count) + '건 반영'}
        </button>
      </div>
    </Modal>
  )
}
