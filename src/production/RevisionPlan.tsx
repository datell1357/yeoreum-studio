import { useMemo } from 'react'
import { ChevronRight } from 'lucide-react'
import { pad, stamp } from './production'
import { revisionTarget, speechWindow, type RevisionHit } from './revision'
import { useSession } from './session'
import type { Source } from './timeline'
import './revision.css'

type Props = {
  hit: RevisionHit
  source: Source
  trim: () => void
  speech: (start: number) => void
}

export function RevisionPlan({ hit, source, trim, speech }: Props) {
  const { body, allVersions, reviewClip, dirty } = useSession()
  const target = useMemo(() => revisionTarget(body, allVersions, source), [body, allVersions, source])
  const { clip } = hit
  const frame = hit.start + hit.source - clip.start
  const voice = speechWindow(clip, hit.source)
  const outside = clip.start < source.first || clip.end > source.frames
  return (
    <section
      className="p-group revision-plan"
      aria-label="수정 범위와 비용"
      data-take={clip.take}
      data-at={hit.index}
      data-frame={frame}
      data-source={hit.source}
      data-scene={target?.version.scene}
      data-version={target?.version.id}
    >
      <h3>
        수정 범위와 비용
        <span className="mono">{stamp(frame)} · 원본 {hit.source} f</span>
      </h3>
      <button type="button" data-revision="trim" onClick={trim}>
        <strong>트림 · 영상 재사용</strong>
        <span>로컬 0원</span>
        <small>
          원본 {clip.start}~{clip.end - 1} f · 허용 {source.first}~{source.frames - 1} f
          {hit.index + 1 < (body.timeline?.clips.length ?? 0) && ' · 길이에 따라 뒤 컷 이동'}
        </small>
        <ChevronRight size={14} />
      </button>
      <button type="button" data-revision="speech" disabled={outside} onClick={() => speech(voice.start)}>
        <strong>발음 부분 교체</strong>
        <span>로컬 0원</span>
        <small>
          {outside
            ? '먼저 승인 구간에 맞게 트림하세요.'
            : !clip.script.trim()
              ? '먼저 대사를 입력하세요.'
              : `${voice.existing ? '교체한 구간' : '교체 후보'} ${voice.start}~${voice.end - 1} f · 영상과 자막 유지`}
        </small>
        <ChevronRight size={14} />
      </button>
      <button type="button" data-revision="branch" disabled={!target} onClick={() => reviewClip(hit, source)}>
        <strong>새 영상 생성 · 05 분기</strong>
        <span>{target ? '유료 견적 미확정' : '분기 불가'}</span>
        <small>
          {source.camera
            ? source.received ? '인계 영상에는 원본 생성 기록이 없습니다.' : '촬영 원본에는 발행판이 없습니다.'
            : target
              ? `${target.code} · v${pad(target.version.number)} 기준으로 이 씬만 새 판 작성`
              : '발행판과 확정 잠금을 다시 확인하세요.'}
        </small>
        <ChevronRight size={14} />
      </button>
      <p>
        {target ? '분기까지 생성 요청 0건 · 원본과 다른 씬의 잠금 유지' : '트림과 발음 교체는 영상 생성 요청 0건'}
        {target && dirty && ' · 분기 전 작업 저장 필요'}
      </p>
    </section>
  )
}
