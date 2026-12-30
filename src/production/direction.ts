import { checkBoard, makeBoard } from './board.ts'
import {
  addScene,
  compile,
  current,
  cutAt,
  fields,
  headings,
  moves,
  pad,
  poses,
  prop,
  props,
  rawKey,
  roles,
  sheetPrompt,
  total,
  type Field,
  type Production,
  type Shot,
  type Version,
} from './production.ts'
import type { Cut, V3 } from './scene-types.ts'
import type { Panel } from './session.ts'

export const observations = ['scene_inspect', 'board_inspect', 'prompt_diff_read', 'take_list']
export const instructions = [
  'scene_3d_stage',
  'scene_3d_pose',
  'scene_3d_camera',
  'directing_panel_set',
  'prompt_block_edit',
  'prompt_compile_raw',
  'sheet_prompt_build',
  'canvas_add_node',
  'scene_3d_export_previs',
]
export type Direction = {
  tool: string
  title: string
  scene: string
  cut: string
  phase: 2 | 3 | 4
  panel?: Panel
  field?: Field
  select?: string
  change?: (shot: Shot, body: Production) => void
}
export const quickReads: Record<string, string> = {
  '/현재': 'scene_inspect',
  '/배치': 'board_inspect',
  '/변경': 'prompt_diff_read',
  '/테이크': 'take_list',
}
export function observeScene(tool: string, p: Production, frame: number, allVersions: Version[]) {
  const { code, shot } = current(p)
  const { cut, i, local } = cutAt(shot.cuts, frame)
  const versions = allVersions.filter((v) => v.scene === shot.id)
  switch (tool) {
    case 'scene_inspect':
      return [
        code + ' · ' + shot.title + ' · ' + shot.aspect + ' · ' + total(shot.cuts) + '프레임',
        '컷 ' + pad(i + 1) + ' · ' + cut.title + ' · ' + (local + 1) + ' / ' + cut.frames + 'f',
        cut.camera.lens +
          'mm · ' +
          moves[cut.camera.move] +
          ' · ' +
          cut.composition +
          ' · 조명 ' +
          cut.light.intensity,
        '카메라 ' + cut.camera.from.join(', ') + ' → ' + cut.camera.to.join(', '),
        ...cut.actors.map(
          (a, n) =>
            n +
            1 +
            '. ' +
            a.name +
            ' · ' +
            poses[a.pose] +
            ' · ' +
            a.from.join(', ') +
            ' → ' +
            a.to.join(', ')
        ),
        '소품 ' + cut.props.length + '개 · 참조 ' + shot.refs.length + '개',
        ...shot.refs.map((r) => roles[r.role] + ' · ' + r.name + (r.approved ? ' 승인' : ' 확인 전')),
        cut.action,
        cut.sound,
        cut.dialogue,
      ]
        .filter(Boolean)
        .join('\n')
        .slice(0, 3200)
    case 'board_inspect': {
      const board = makeBoard(p),
        r = checkBoard(board)
      return (
        '노드 ' +
        board.nodes.length +
        '개 · 연결 ' +
        board.edges.length +
        '개\n겹침 ' +
        r.overlap +
        ' · 역방향 ' +
        r.reverse +
        ' · 고립 ' +
        r.orphan +
        ' · 간격 위반 ' +
        r.spacing +
        ' · 누락 ' +
        r.incomplete
      )
    }
    case 'prompt_diff_read': {
      const v = versions[0]
      if (!v) return '이 씬에 발행한 원문이 없습니다.'
      return (
        'v' +
        pad(v.number) +
        ' · ' +
        v.summary +
        '\n' +
        v.delta
          .filter(([k]) => k !== '=')
          .map(([k, t]) => k + ' ' + t)
          .join('\n')
      ).slice(0, 2600)
    }
    case 'take_list':
      return (
        versions
          .flatMap((v) =>
            v.results.map((t) => t.code + ' · v' + pad(v.number) + (t.locked ? ' 확정' : ' 검수 전'))
          )
          .join('\n')
          .slice(0, 2400) || '이 씬에 연결한 테이크가 없습니다.'
      )
    default:
      throw Error('지원하지 않는 조회입니다.')
  }
}
function num(raw: string, min: number, max: number, integer = false) {
  const n = Number(raw)
  if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(raw) || n < min || n > max || (integer && !Number.isInteger(n)))
    throw Error(min + '~' + max + ' 범위의 ' + (integer ? '정수를' : '숫자를') + ' 입력하세요.')
  return n
}
function position(parts: string[]): V3 {
  if (parts.length !== 3) throw Error('X, Y, Z 순서로 좌표 세 개를 입력하세요.')
  return parts.map((v) => num(v, -100, 100)) as V3
}
function option<K extends string>(list: Record<K, string>, value: string): K {
  const key = (Object.keys(list) as K[]).find((k) => list[k] === value)
  if (!key) throw Error('다음 중 하나를 입력하세요. ' + Object.values(list).join(', '))
  return key
}
export function direction(text: string, p: Production, frame: number): Direction {
  const { shot } = current(p)
  const { cut } = cutAt(shot.cuts, frame)
  const target = { scene: shot.id, cut: cut.id }
  const m = /^\/([가-힣]+)(?:\s+([\s\S]+))?$/.exec(text.trim())
  if (!m || text.length > 2800) throw Error('제작 명령의 형식과 길이를 확인하세요.')
  const [, cmd, value = ''] = m
  const parts = value.split(/\s+/)
  function update(
    tool: string,
    panel: Panel,
    title: string,
    apply: (c: Cut) => void,
    select?: string
  ): Direction {
    return {
      ...target,
      tool,
      panel,
      phase: 3,
      title,
      select,
      change(s) {
        apply(s.cuts.find((c) => c.id === target.cut)!)
      },
    }
  }
  const camera = 'scene_3d_camera',
    setting = 'directing_panel_set'
  switch (cmd) {
    case '렌즈': {
      const n = num(value.replace(/\s*(mm|밀리미터|밀리)$/i, ''), 8, 300, true)
      return update(camera, '카메라', '렌즈 ' + cut.camera.lens + 'mm → ' + n + 'mm', (c) => {
        c.camera.lens = n
      })
    }
    case '카메라':
    case '주시점': {
      const coords = position(parts)
      return update(camera, '카메라', cmd + ' 고정 · ' + coords.join(', ') + ' m', (c) => {
        const a = c.camera
        if (cmd === '카메라') {
          a.from = coords
          a.to = [...coords]
        } else {
          a.target = coords
          a.aim = [...coords]
        }
        a.move =
          a.from.every((v, i) => a.to[i] === v) && a.target.every((v, i) => a.aim[i] === v)
            ? 'fixed'
            : 'custom'
      })
    }
    case '배우':
    case '동선': {
      const index = num(parts[0], 1, cut.actors.length, true) - 1
      const a = cut.actors[index]
      if (cmd === '배우') {
        const pose = option(poses, parts.slice(1).join(' '))
        return update(
          'scene_3d_pose',
          '배우',
          a.name + ' · ' + poses[a.pose] + ' → ' + poses[pose],
          (c) => {
            c.actors[index].pose = pose
          },
          a.id
        )
      }
      const to = position(parts.slice(1))
      return update(
        'scene_3d_pose',
        '배우',
        a.name + ' 도착 지점 · ' + to.join(', ') + ' m',
        (c) => {
          c.actors[index].to = to
        },
        a.id
      )
    }
    case '소품': {
      if (cut.props.length >= 64) throw Error('한 컷에는 소품을 64개까지 놓을 수 있습니다.')
      const kind = option(props, parts[0])
      if (kind === 'model') throw Error('3D 파일은 연출 패널에서 직접 선택하세요.')
      const item = prop(kind, parts.length > 1 ? position(parts.slice(1)) : undefined)
      return update(
        'scene_3d_stage',
        '소품',
        item.name + ' 추가 · ' + item.position.join(', ') + ' m',
        (c) => c.props.push(item),
        item.id
      )
    }
    case '조명': {
      const n = num(value, 0, 12)
      return update(setting, '조명', '조명 강도 ' + cut.light.intensity + ' → ' + n, (c) => {
        c.light.intensity = n
      })
    }
    case '컷': {
      const n = num(value.replace(/\s*(프레임|f)$/i, ''), 1, 1440, true)
      if (total(shot.cuts) + n - cut.frames > 14400) throw Error('한 씬은 10분까지 지원합니다.')
      return update(setting, '컷', '길이 ' + cut.frames + ' → ' + n + '프레임', (c) => {
        c.frames = n
      })
    }
    case '구도':
    case '행동':
    case '소리':
    case '대사':
    case '전환': {
      if (!value) throw Error('바꿀 내용을 입력하세요.')
      const k = (
        { 구도: 'composition', 행동: 'action', 소리: 'sound', 대사: 'dialogue', 전환: 'edit' } as const
      )[cmd]
      return update(setting, cmd === '구도' ? '카메라' : '컷', cmd + ' · ' + value, (c) => {
        c[k] = value
      })
    }
    case '블록': {
      const field = fields[num(parts[0], 1, 9, true) - 1]
      const content = value.slice(parts[0].length).trim()
      if (!content) throw Error('블록 번호 뒤에 내용을 입력하세요.')
      return {
        ...target,
        phase: 4,
        tool: 'prompt_block_edit',
        field,
        title: headings[field][0] + ' 블록 교체\n' + content,
        change(s) {
          s.fields[field] = content
          s.mode = 'blocks'
        },
      }
    }
    case '조립':
      if (value) break
      return {
        ...target,
        phase: 4,
        tool: 'prompt_compile_raw',
        title: shot.model + '의 원문을 아홉 블록으로 교체',
        change(s) {
          s.originals[rawKey(s)] = compile(s.fields)
          s.mode = 'raw'
        },
      }
    case '멀티컷':
    case '광각':
    case '보정':
    case '시트': {
      const task = ({ 멀티컷: 'multi', 광각: 'wide', 보정: 'retouch', 시트: 'create' } as const)[cmd]
      const request = sheetPrompt(
        task,
        shot,
        task === 'create' ? value : '',
        task === 'multi' || task === 'wide' ? value : '',
        task === 'retouch' ? value : ''
      )
      return {
        ...target,
        phase: 2,
        tool: 'sheet_prompt_build',
        title: '시트 지시문 교체\n' + request,
        change(s) {
          s.request = request
        },
      }
    }
    case '씬':
      if (value !== '추가') break
      return {
        ...target,
        phase: 4,
        tool: 'canvas_add_node',
        title: '현재 블록에 새 씬을 추가하고 캔버스 정렬',
        change(_, body) {
          addScene(body, false, false)
        },
      }
    case '출력':
      if (value) break
      return {
        ...target,
        phase: 3,
        tool: 'scene_3d_export_previs',
        title: '초안을 저장하고 ' + total(shot.cuts) + '프레임을 로컬 영상과 키프레임, 뎁스맵으로 출력',
      }
  }
  throw Error('제작 명령을 확인하세요. /도움말로 예시를 볼 수 있습니다.')
}
export const directionsHelp = [
  '조회 · /현재  /배치  /변경  /테이크',
  '카메라 · /렌즈 50  /카메라 2 1.5 4  /주시점 0 1 0',
  '연기 · /배우 1 걷기  /동선 1 0.4 0 1',
  '세트 · /소품 의자 1 0 0  /조명 2.5',
  '연출 · /컷 48  /구도 전신  /행동 뒤돌아본다  /소리 발소리  /대사 안녕  /전환 페이드',
  '시트 · /시트 주연  /광각  /멀티컷  /보정 소매 길이',
  '캔버스 · /블록 04 늦여름 숲  /조립  /씬 추가',
  '연출안에서 /출력으로 프리비즈를 저장합니다.',
  '타임라인 · /씬조립  /트림 1 12 48  /발음교체 1 12 48 같이 | 가치',
  '편집 · /분할 60  /구간자막 ko 60 80 한 구절만',
  '출력 · /가편집  /최종영상  /전사대조  /외부편집  /소명자료',
  '일정 · /일정 2027-02-01 18:00 채널 | 제목',
].join('\n')
