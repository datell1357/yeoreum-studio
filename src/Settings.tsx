import { useEffect, useState, type FormEvent } from 'react'
import {
  Blocks,
  Check,
  CircleHelp,
  Copy,
  Cpu,
  FolderCog,
  FolderOpen,
  KeyRound,
  LockKeyhole,
  RefreshCw,
  RotateCcw,
} from 'lucide-react'
import {
  basename,
  count,
  errorText,
  isAPI,
  PROVIDERS,
  type Addon,
  type SettingsTab,
  type Studio,
} from './model'
import { useStudio } from './workbench'
import { Busy, IconButton, Modal } from './ui'
const tabs = { '작업 공간': FolderCog, 'AI 연결': Cpu, '런타임 및 애드온': Blocks }
const labels: Record<string, string> = {
  ...PROVIDERS,
  whisper: 'Whisper 음성 인식',
  upscale: '이미지 확대',
  interpolation: 'EL fix 프레임 보간',
  comfy: 'ComfyUI',
  ffmpeg: '외부 FFmpeg',
  ffprobe: '외부 FFprobe',
  newtake: 'Newtake MCP',
  dreamina: 'Dreamina Canvas CLI',
}
const status: Record<string, string> = {
  installed: '설치됨',
  missing: '미설치',
  broken: '경로 확인',
  unverified: '버전 확인 필요',
  configured: '설정 파일 발견',
  online: '연결됨',
  offline: '응답 없음',
}
const guides: Record<string, [string, string?]> = {
  claude: ['공식 Claude Code 설치 후 터미널에서 로그인하세요.', 'brew install --cask claude-code'],
  codex: ['Codex CLI 설치 후 터미널에서 로그인하세요.', 'npm install -g @openai/codex'],
  gemini: ['Gemini CLI 설치 후 터미널에서 로그인하세요.', 'npm install -g @google/gemini-cli'],
  agy: ['Antigravity CLI를 설치한 뒤 실행 파일 agy를 선택하세요.'],
  whisper: ['whisper.cpp의 whisper-cli를 지정하고 다국어 모델 파일(ggml-small.bin 등)을 연결하세요.'],
  upscale: ['Real-ESRGAN 로컬 도구를 설치하고 실행 파일을 지정하세요.'],
  interpolation: ['EL fix 또는 RIFE 설치 후 프레임 보간 실행 파일을 선택하세요.'],
  ffmpeg: ['Mac에 설치된 FFmpeg를 찾습니다.', 'brew install ffmpeg'],
  ffprobe: ['FFmpeg 패키지에 포함된 ffprobe를 선택하세요.', 'brew install ffmpeg'],
  newtake: [
    '공식 MCP 플러그인을 설치하거나 newtake-mcp를 지정하세요. 설정 파일만으로 로그인 여부는 확인할 수 없습니다.',
  ],
  dreamina: ['공식 Dreamina Canvas CLI 설치 후 dreamina-canvas를 지정하세요.'],
  comfy: ['ComfyUI를 이 Mac의 127.0.0.1 포트 8188에서 시작한 뒤 다시 확인하세요.'],
}
function WorkspaceSettings() {
  const { state, modal } = useStudio(),
    p = state.profile
  return (
    <>
      <div className="row profile-name">
        <img src="/studio.png" alt="" width="56" height="56" />
        <div className="grow">
          <h3>{p.name}</h3>
          <p className="muted note">
            작품 {count(state.projects.length)}개 · 위키 {count(state.wikiCount)}개 · 에셋{' '}
            {count(state.assetCount)}개
          </p>
        </div>
      </div>
      <dl className="path-list">
        {[
          ['작품', p.works_root],
          ['위키', p.wiki_root],
          ['에셋', p.assets_root],
        ].map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="muted note">
        이 Mac에서 폴더 변경을 감지합니다. 위키는{' '}
        {p.wiki_mode === 'managed_starter'
          ? '기본 문서로 시작한 작업 공간입니다.'
          : '기존 마크다운 폴더와 연결되어 있습니다.'}
      </p>
      {state.linkedFiles > 0 && (
        <p className="muted note">
          같은 파일을 가리키는 하드 링크 {count(state.linkedFiles)}개는 에셋 목록과 표지에서 제외했습니다.
        </p>
      )}
      {p.asset_server_url && <p className="muted note">로컬 뷰어 주소 {p.asset_server_url}</p>}
      <div className="row">
        <button className="btn" onClick={() => modal({ kind: 'profiles' })}>
          작업 공간 전환
        </button>
        <button className="btn" onClick={() => modal({ kind: 'connect' })}>
          <FolderOpen size={15} />
          추가 연결
        </button>
      </div>
      <div className="settings-security">
        <h3 className="row">
          <LockKeyhole size={16} />
          수동 실행
        </h3>
        <p>원고 전송과 교정은 직접 확인한 뒤 시작합니다. 자동 실행과 무승인 실행은 꺼져 있습니다.</p>
      </div>
    </>
  )
}
function Brain() {
  const { send, state, update } = useStudio()
  const [provider, setProvider] = useState(state.profile.prefs.provider || 'claude'),
    [model, setModel] = useState(state.profile.prefs.model ?? '')
  const [note, setNote] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const direct = isAPI(provider)
  async function save(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setNote('')
    setError('')
    try {
      const next = await send<Studio>({ type: 'provider', provider, model: model.trim() })
      update(next)
      setNote('선택을 저장했습니다. 다음 메시지부터 적용됩니다.')
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  async function edit(remove: boolean) {
    setBusy(true)
    setNote('')
    setError('')
    try {
      if (await send<boolean>({ type: 'key', provider, remove }))
        setNote(remove ? '키체인에서 제거했습니다.' : '이 작업 공간의 키를 저장했습니다.')
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form onSubmit={save} className="brain-form">
      <fieldset disabled={busy}>
        <h3>기획과 교정에 쓸 AI</h3>
        <label className="field">
          제공사
          <select
            id="provider"
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value)
              setModel(
                e.target.value === state.profile.prefs.provider ? (state.profile.prefs.model ?? '') : ''
              )
              setNote('')
              setError('')
            }}
          >
            <optgroup label="로컬 구독 CLI">
              {Object.entries(PROVIDERS)
                .filter(([id]) => !isAPI(id))
                .map(([id, title]) => (
                  <option key={id} value={id}>
                    {title}
                  </option>
                ))}
            </optgroup>
            <optgroup label="직접 API">
              {Object.entries(PROVIDERS)
                .filter(([id]) => isAPI(id))
                .map(([id, title]) => (
                  <option key={id} value={id}>
                    {title}
                  </option>
                ))}
            </optgroup>
          </select>
        </label>
        <label className="field">
          모델 ID{!direct && ' (선택)'}
          <input
            id="model"
            value={model}
            autoComplete="off"
            spellCheck={false}
            required={direct}
            placeholder={direct ? '사용 권한이 있는 모델 ID' : '비워 두면 CLI 기본 모델 사용'}
            onChange={(e) => setModel(e.target.value)}
          />
        </label>
        {direct && (
          <div className="row">
            <button type="button" className="btn" onClick={() => edit(false)}>
              <KeyRound size={16} />
              키체인에 키 저장
            </button>
            <button type="button" className="link-btn" onClick={() => edit(true)}>
              키 제거
            </button>
          </div>
        )}
        <p className="muted note">
          {direct
            ? '키는 macOS 보안 입력창에서만 받습니다. 요청에 따라 제공사의 API 요금이 발생합니다.'
            : 'Mac에서 해당 CLI에 먼저 로그인하세요. 런타임 및 애드온에서 설치 위치와 버전을 확인할 수 있습니다.'}
        </p>
        <p className="muted note">
          메시지를 보내면 선택한 제공사에 관련 위키 발췌문, 현재 작품의 요약과 대화가 전달됩니다. 이미지
          첨부는 전송 전에 별도로 확인합니다.
        </p>
        <button type="submit" className="btn primary btn--primary large" id="save-provider">
          선택 저장
        </button>
        {note && (
          <p className="good note" role="status">
            {note}
          </p>
        )}
        {error && (
          <p className="error note" role="alert">
            {error}
          </p>
        )}
      </fieldset>
    </form>
  )
}
function Addons() {
  const { send, update, state } = useStudio()
  const model = state.profile.prefs.whisper_model
  async function chooseModel(reset = false) {
    setError('')
    try {
      const value = await send<Studio | null>({ type: 'voice_model', reset })
      if (value) update(value)
    } catch (e) {
      setError(errorText(e))
    }
  }
  const [list, setList] = useState<Addon[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [guide, setGuide] = useState(''),
    [copied, setCopied] = useState('')
  async function probe() {
    setBusy(true)
    setError('')
    try {
      setList(await send<Addon[]>({ type: 'probe' }))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void probe()
  }, [])
  async function path(id: string, reset = false) {
    try {
      const r = await send<Studio | null>({ type: 'executable', id, reset })
      if (r) {
        update(r)
        void probe()
      }
    } catch (e) {
      setError(errorText(e))
    }
  }
  return (
    <>
      <div className="row between">
        <h3>이 Mac에서 찾은 도구</h3>
        <button className="btn" disabled={busy} onClick={probe}>
          <RefreshCw size={14} />
          다시 확인
        </button>
      </div>
      <p className="muted note">계정 로그인과 실제 연결은 캔버스의 제작 도구에서 확인할 수 있습니다.</p>
      <details className="muted note">
        <summary>프리비즈와 편집 내장 도구 · FFmpeg와 FFprobe 9.0.3</summary>
        <p>촬영 영상 출력에는 앱에 포함된 도구를 사용합니다. 외부 도구를 따로 설치할 필요가 없습니다.</p>
        <p>
          FFmpeg 개발진 · LGPL 2.1 이상. 라이선스와 원본 소스 안내는 앱 패키지 안의
          Contents/Resources/media/NOTICE.md에 있습니다.
        </p>
      </details>
      {busy && <Busy>설치 상태 확인 중</Busy>}
      {error && (
        <p role="alert" className="error note">
          {error}
        </p>
      )}
      <ul className="addon-list">
        {list.map((a) => (
          <li key={a.id} data-addon={a.id} data-status={a.status}>
            <div className="row">
              <div className="grow">
                <b>{labels[a.id]}</b>
                <p className="truncate" title={a.path ?? ''}>
                  {a.version ??
                    a.path ??
                    (a.id === 'comfy' ? '127.0.0.1:8188' : a.custom ? '지정한 경로 확인' : '자동 감지')}
                </p>
              </div>
              <span className={['installed', 'online'].includes(a.status) ? 'good' : 'muted'}>
                {status[a.status]}
              </span>
              {a.id !== 'comfy' && (
                <IconButton label={labels[a.id] + ' 경로 지정'} onClick={() => path(a.id)}>
                  <FolderOpen size={16} />
                </IconButton>
              )}
              {a.custom && (
                <IconButton label="자동 탐색으로 되돌리기" onClick={() => path(a.id, true)}>
                  <RotateCcw size={15} />
                </IconButton>
              )}
              <IconButton
                label={labels[a.id] + ' 설치 안내'}
                onClick={() => setGuide((s) => (s === a.id ? '' : a.id))}
              >
                <CircleHelp size={16} />
              </IconButton>
            </div>
            {a.id === 'whisper' && (
              <div className="row">
                <span className="grow truncate muted" title={model || ''}>
                  {model ? basename(model) : '다국어 GGML 모델 미연결'}
                </span>
                <button className="btn" onClick={() => chooseModel()}>
                  인식 모델 선택
                </button>
                {model && (
                  <IconButton label="인식 모델 연결 해제" onClick={() => chooseModel(true)}>
                    <RotateCcw size={15} />
                  </IconButton>
                )}
              </div>
            )}
            {guide === a.id && (
              <div className="guide">
                <p>{guides[a.id][0]}</p>
                {guides[a.id][1] && (
                  <button
                    className="btn"
                    onClick={() =>
                      navigator.clipboard
                        .writeText(guides[a.id][1]!)
                        .then(() => setCopied(a.id))
                        .catch(() => setError('설치 안내의 명령을 직접 선택해 복사하세요.'))
                    }
                  >
                    {copied === a.id ? <Check size={14} /> : <Copy size={14} />}
                    {copied === a.id ? '복사됨' : '설치 명령 복사'}
                  </button>
                )}
                <span className="mono">{guides[a.id][1]}</span>
              </div>
            )}
          </li>
        ))}
      </ul>
    </>
  )
}
export default function Settings({ initial }: { initial: SettingsTab }) {
  const { modal } = useStudio()
  const [tab, setTab] = useState(initial)
  return (
    <Modal title="설정" close={() => modal(null)} wide>
      <div className="settings">
        <nav aria-label="설정 구분">
          {(Object.keys(tabs) as SettingsTab[]).map((t) => {
            const Icon = tabs[t]
            return (
              <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
                <Icon size={17} />
                {t}
              </button>
            )
          })}
        </nav>
        <div className="settings-body">
          {tab === '작업 공간' ? <WorkspaceSettings /> : tab === 'AI 연결' ? <Brain /> : <Addons />}
        </div>
      </div>
    </Modal>
  )
}
