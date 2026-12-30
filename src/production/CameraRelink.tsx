import { useEffect, useRef, useState } from 'react'
import { Link2, RefreshCw, X } from 'lucide-react'
import { errorText } from '../model'
import { IconButton } from '../ui'
import { useSession } from './session'
import { runTimeline, type MissingFootage } from './timeline'

type Props = {
  missing: MissingFootage[]
  current?: string
  pause: () => void
  linked: () => Promise<void>
}

export function CameraRelink({ missing, current, pause, linked }: Props) {
  const { query, rev, busy, job } = useSession()
  const dialog = useRef<HTMLDialogElement>(null)
  const [id, select] = useState('')
  const [name, choose] = useState('')
  const [files, list] = useState<string[]>()
  const [error, problem] = useState('')
  const [attempt, refresh] = useState(0)
  const source = missing.find((s) => s.id === id)
  const first = missing.find((s) => s.id === current) ?? missing[0]

  useEffect(() => {
    if (!id) return
    let live = true
    if (!dialog.current?.open) dialog.current?.showModal()
    list(undefined)
    choose('')
    problem('')
    runTimeline<string[]>(query, 'footage_list')
      .then((names) => {
        if (live) list(names)
      })
      .catch((e) => {
        if (live) problem(errorText(e))
      })
    return () => {
      live = false
    }
  }, [query, id, source?.proof, source?.linkRev, rev, attempt])

  function confirm() {
    if (busy || !source || !name || !files?.includes(name)) return
    void job('촬영 원본 대조 중', async () => {
      problem('')
      try {
        await runTimeline(query, 'relink_footage', {
          id: source.id,
          proof: source.proof,
          linkRev: source.linkRev,
          rev,
          name,
          approved: true,
        })
      } catch (e) {
        problem(errorText(e))
        return
      }
      dialog.current?.close()
      await linked()
    })
  }

  return (
    <>
      <div className="assembly-alert camera-missing" role="alert" data-missing={missing.length}>
        <span className="truncate" title={first.name}>
          촬영 원본 누락 · {first.name}
          {missing.length > 1 && ' 외 ' + (missing.length - 1) + '개'}
        </span>
        <button
          className="btn"
          data-relink="open"
          disabled={!!busy}
          onClick={() => {
            pause()
            select(first.id)
          }}
        >
          <Link2 size={15} />
          원본 다시 연결
        </button>
      </div>
      {id && (
        <dialog
          ref={dialog}
          className="camera-source camera-relink"
          aria-label="촬영 원본 다시 연결"
          onClose={() => select('')}
          onCancel={(e) => {
            if (busy) e.preventDefault()
          }}
        >
          <section>
            <header>
              <strong>촬영 원본 다시 연결</strong>
              <IconButton label="닫기" disabled={!!busy} onClick={() => dialog.current?.close()}>
                <X />
              </IconButton>
            </header>
            <label>
              누락된 촬영 원본
              <select
                aria-label="누락된 촬영 원본"
                value={source?.id ?? ''}
                disabled={!!busy}
                onChange={(e) => select(e.target.value)}
              >
                {!source && (
                  <option value="" disabled>
                    원본을 다시 선택하세요.
                  </option>
                )}
                {missing.map((s) => (
                  <option key={s.id} value={s.id} title={'SHA-256 ' + s.hash}>
                    {s.name} · {s.first}~{s.frames - 1}프레임
                  </option>
                ))}
              </select>
            </label>
            <label>
              다시 연결할 파일
              <select
                aria-label="다시 연결할 파일"
                value={name}
                disabled={!!busy || !files?.length}
                onChange={(e) => {
                  choose(e.target.value)
                  problem('')
                }}
              >
                <option value="" disabled>
                  {files?.length === 0 ? '폴더에 연결할 MP4가 없습니다.' : '03_테이크 폴더에서 MP4 선택'}
                </option>
                {files?.map((file) => (
                  <option key={file} value={file}>
                    {file}
                  </option>
                ))}
              </select>
            </label>
            <p>
              등록 당시와 SHA-256이 일치하는 파일만 연결합니다. 확인한 구간과 편집 내용은 그대로 유지됩니다.
            </p>
            {error && <p role="alert">{error}</p>}
            <footer>
              <button className="btn" disabled={!!busy} onClick={() => refresh((n) => n + 1)}>
                <RefreshCw size={15} />
                목록 새로고침
              </button>
              <button
                className="btn primary"
                data-relink="confirm"
                disabled={!!busy || !source || !name}
                onClick={confirm}
              >
                {busy ? '대조 중' : '확인 후 연결'}
              </button>
            </footer>
          </section>
        </dialog>
      )}
    </>
  )
}
