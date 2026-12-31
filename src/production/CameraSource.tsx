import { useEffect, useRef, useState } from 'react'
import { Video, X } from 'lucide-react'
import { IconButton } from '../ui'
import { errorText } from '../model'
import { useSession } from './session'
import { runTimeline, type Catalog, type Source } from './timeline'

type Footage = { name: string; hash: string; frames: number; width: number; height: number }
type Props = { disabled: boolean; add: (catalog: Catalog, s: Source) => void }
export function CameraSource({ disabled, add }: Props) {
  const { query } = useSession()
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, show] = useState(false)
  const [files, list] = useState<string[]>()
  const [name, choose] = useState('')
  const [source, load] = useState<Footage>()
  const [start, first] = useState(0),
    [end, last] = useState(0),
    [index, seek] = useState(0)
  const [image, preview] = useState(''),
    [approved, approve] = useState(false)
  const [error, problem] = useState(''),
    [saving, save] = useState(false)
  useEffect(() => {
    if (!open) return
    let active = true
    dialog.current?.showModal()
    runTimeline<string[]>(query, 'footage_list')
      .then((data) => {
        if (active) {
          list(data)
          choose(data[0] ?? '')
        }
      })
      .catch((e) => {
        if (active) problem(errorText(e))
      })
    return () => {
      active = false
    }
  }, [open, query])
  useEffect(() => {
    load(undefined)
    preview('')
    approve(false)
    if (!open || !name) return
    let active = true
    problem('')
    runTimeline<Footage>(query, 'footage_info', { name })
      .then((data) => {
        if (active) {
          first(0)
          last(data.frames)
          seek(0)
          load(data)
        }
      })
      .catch((e) => {
        if (active) problem(errorText(e))
      })
    return () => {
      active = false
    }
  }, [open, name, query])
  useEffect(() => {
    if (!source || !open) return
    let active = true
    const timer = setTimeout(
      () =>
        runTimeline<string>(query, 'footage_frame', { name: source.name, hash: source.hash, index })
          .then((data) => {
            if (active) {
              preview(data)
              problem('')
            }
          })
          .catch((e) => {
            if (active) {
              problem(errorText(e))
              preview('')
            }
          }),
      75
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [source, open, index, query])
  const valid =
    !!source &&
    name === source.name &&
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    start < end &&
    end <= source.frames
  async function register() {
    if (!source || !valid || !approved || saving) return
    save(true)
    try {
      const { id } = await runTimeline<{ id: string }>(query, 'register_footage', {
        name,
        hash: source.hash,
        start,
        end,
        approved,
      })
      const catalog = await runTimeline<Catalog>(query, 'catalog')
      const registered = catalog.list.find((s) => s.id === id)
      if (!registered) throw Error('촬영 원본을 다시 확인하세요.')
      add(catalog, registered)
      dialog.current?.close()
    } catch (e) {
      problem(errorText(e))
    } finally {
      save(false)
    }
  }
  return (
    <>
      <button
        className="btn"
        disabled={disabled}
        title="작품의 03_테이크 폴더에서 촬영한 영상 불러오기"
        onClick={() => {
          problem('')
          list(undefined)
          choose('')
          show(true)
        }}
      >
        <Video size={15} />
        촬영 원본
      </button>
      {open && (
        <dialog
          ref={dialog}
          className="camera-source"
          aria-label="촬영 원본 불러오기"
          onClose={() => show(false)}
          onCancel={(e) => {
            if (saving) e.preventDefault()
          }}
        >
          <section>
            <header>
              <strong>촬영 원본 불러오기</strong>
              <IconButton label="닫기" disabled={saving} onClick={() => dialog.current?.close()}>
                <X />
              </IconButton>
            </header>
            <p>
              이 작품의 03_테이크 폴더에서 직접 촬영한 MP4를 선택하세요. 생성한 영상은 05 검수에서 등록하세요.
            </p>
            {files?.length === 0 ? (
              <p>등록할 파일이 없습니다. 폴더에 원본을 넣고 다시 열어 주세요.</p>
            ) : (
              files && (
                <select
                  aria-label="촬영 파일"
                  value={name}
                  disabled={saving}
                  onChange={(e) => choose(e.target.value)}
                >
                  {files.map((file) => (
                    <option key={file}>{file}</option>
                  ))}
                </select>
              )
            )}
            {source && (
              <>
                <div className="camera-picture">
                  {image ? <img alt="촬영 구간 확인" src={image} /> : <span>원본 확인 중</span>}
                </div>
                <div className="row between mono">
                  <span>
                    {source.width} × {source.height} · 24fps 기준
                  </span>
                  <span>
                    {index} / {source.frames - 1} f
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={source.frames - 1}
                  aria-label="촬영 프레임"
                  value={index}
                  onChange={(e) => seek(e.target.valueAsNumber)}
                />
                <footer>
                  <label>
                    시작 프레임
                    <input
                      aria-label="촬영 시작"
                      type="number"
                      min={0}
                      max={source.frames - 1}
                      value={Number.isFinite(start) ? start : ''}
                      onChange={(e) => {
                        const n = e.target.valueAsNumber
                        approve(false)
                        first(n)
                        if (n >= 0 && n < source.frames) seek(n)
                      }}
                    />
                  </label>
                  <label>
                    끝 프레임 · 제외
                    <input
                      aria-label="촬영 끝"
                      type="number"
                      min={1}
                      max={source.frames}
                      value={Number.isFinite(end) ? end : ''}
                      onChange={(e) => {
                        const n = e.target.valueAsNumber
                        approve(false)
                        last(n)
                        if (n > 0 && n <= source.frames) seek(n - 1)
                      }}
                    />
                  </label>
                </footer>
                <label className="row">
                  <input
                    type="checkbox"
                    disabled={!valid || !image || saving}
                    checked={approved}
                    onChange={(e) => approve(e.target.checked)}
                  />
                  촬영한 영상과 {valid ? end - start : 0}프레임의 사용 구간을 확인했습니다.
                </label>
                <button
                  className="btn primary"
                  disabled={!valid || !image || !approved || saving}
                  onClick={register}
                >
                  {saving ? '확인 중' : '확인한 구간 추가'}
                </button>
              </>
            )}
            {!!name && !source && !error && <p>영상 형식과 원본 확인 중</p>}
            {!!error && <p role="alert">{error}</p>}
          </section>
        </dialog>
      )}
    </>
  )
}
