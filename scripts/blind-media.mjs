// 제품에 포함된 오프라인 도구만 사용한다. 경로나 자식 프로세스 출력은 오류에 넣지 않는다.
import { spawnSync } from 'node:child_process'
import { closeSync, constants, fsyncSync, openSync, readSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { check } from './blind-score.mjs'

function media(tool, args) {
  const binary = join(import.meta.dirname, '..', 'src-tauri', 'media', tool)
  const result = spawnSync(binary, ['-v', 'error', '-cpucount', '1', '-max_alloc', '67108864',
    '-threads', '1', '-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0', ...args], {
    env: { LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
    timeout: 180000, maxBuffer: 16 * 1024 * 1024,
  })
  check(result.status === 0 && !result.stderr, '내장 ' + tool + ' 검사에 실패했습니다. 정상적인 H.264 MP4와 내장 도구를 확인하세요.')
  return result.stdout
}

function probe(path, clean) {
  const { streams, format, chapters } = JSON.parse(media('ffprobe', [
    '-count_packets', '-show_streams', '-show_format', '-show_chapters', '-of', 'json', path,
  ]))
  const video = streams.filter(s => s.codec_type === 'video' && !s.disposition.attached_pic)
  const audio = streams.filter(s => s.codec_type === 'audio')
  const [v] = video, [a] = audio
  check(video.length === 1 && v.codec_name === 'h264' && v.width > 0 && v.height > 0 &&
    Number(v.nb_read_packets) > 0 && Number(v.duration) > 0 &&
    audio.length <= 1 && (!a || (a.codec_name === 'aac' && Number(a.nb_read_packets) > 0)) &&
    !streams.some(s => s.codec_type === 'subtitle'),
  'H.264 영상 하나와 선택 AAC 음성 하나만 지원합니다. 별도 자막은 화면에 포함한 판을 사용하세요.')
  if (clean) {
    // 태그 이름뿐 아니라 값도 검사한다. 원본의 임의 태그, 챕터, 표지, 보조 트랙을 내보내지 않는다.
    const tags = { major_brand: 'isom', minor_version: '512', compatible_brands: 'isomiso2avc1mp41',
      language: 'und', vendor_id: '[0][0][0][0]' }
    const ok = (obj, allowed) => Object.entries(obj.tags ?? {}).every(([k, val]) => Object.hasOwn(allowed, k) && allowed[k] === val)
    check(!chapters.length && streams.length === 1 + audio.length &&
      ok(format, tags) && ok(v, { ...tags, handler_name: 'VideoHandler' }) &&
      (!a || ok(a, { ...tags, handler_name: 'SoundHandler' })), '식별 가능한 부가 정보가 남아 시청본 발행을 중지했습니다.')
  }
  return { width: v.width, height: v.height, frames: Number(v.nb_read_packets), duration: Number(v.duration),
    audioPackets: Number(a?.nb_read_packets ?? 0), channels: a?.channels, sampleRate: a?.sample_rate,
    lengthSize: Number(v.nal_length_size) }
}

// SEI는 한 NAL 안에 여러 메시지를 실을 수 있다. 길이는 emulation prevention byte를 제외하고 센다.
function hasUserData(bytes) {
  const data = Buffer.allocUnsafe(bytes.length)
  let n = 0
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 3 && bytes[i - 1] === 0 && bytes[i - 2] === 0) continue
    data[n++] = bytes[i]
  }
  let pos = 0
  function field() {
    let v = 0
    while (pos < n && data[pos] === 255) {
      v += 255
      pos++
    }
    check(pos < n, 'AVC 부가 정보가 잘렸습니다.')
    return v + data[pos++]
  }
  while (pos + 1 < n) {
    const type = field()
    if (type === 4 || type === 5) return true
    const size = field()
    pos += size
  }
  check(pos === n - 1 && data[pos] === 128, 'AVC 부가 정보의 길이를 확인하세요.')
  return false
}

// 컨테이너 태그와 별개로 AVC 사용자 데이터에 도구 이름과 작성자가 들어갈 수 있다.
// 새 시청본에서 해당 NAL만 같은 길이의 filler로 바꿔 영상·음성 패킷과 시각을 보존한다.
export function cleanPacket(packet, width) {
  let changed = false
  for (let offset = 0; offset < packet.length;) {
    check([1, 2, 4].includes(width) && offset + width < packet.length, 'AVC 경계가 잘못됐습니다.')
    const size = packet.readUIntBE(offset, width)
    offset += width
    check(size > 0 && offset + size <= packet.length, 'AVC 패킷 길이가 잘못됐습니다.')
    const type = packet[offset] & 31
    if (type === 6 && hasUserData(packet.subarray(offset + 1, offset + size))) {
      packet[offset] = 12
      packet.fill(255, offset + 1, offset + size - 1)
      packet[offset + size - 1] = 128
      changed = true
    }
    offset += size
  }
  return changed
}

function scrubVideo(path, info) {
  const result = media('ffprobe', ['-select_streams', 'v:0', '-show_packets', '-show_entries',
    'packet=size,pos', '-of', 'json', path])
  const { packets } = JSON.parse(result)
  check(packets.length === info.frames, '영상 패킷 수가 일치하지 않습니다.')
  const fd = openSync(path, constants.O_RDWR | constants.O_NOFOLLOW)
  try {
    let data = Buffer.alloc(0)
    for (const packet of packets) {
      const size = Number(packet.size), pos = Number(packet.pos)
      check(Number.isSafeInteger(pos) && pos > 0 && Number.isSafeInteger(size) && size > 0 &&
        size <= 16 * 1024 * 1024, '영상 패킷 위치나 크기를 확인하세요.')
      if (data.length < size) data = Buffer.allocUnsafe(size)
      check(readSync(fd, data, 0, size, pos) === size, '시청본이 변경됐습니다.')
      if (cleanPacket(data.subarray(0, size), info.lengthSize)) {
        check(writeSync(fd, data, 0, size, pos) === size, '부가 정보 제거에 실패했습니다.')
      }
    }
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

export function remux(source, dest) {
  const before = probe(source, false)
  media('ffmpeg', ['-nostdin', '-xerror', '-n', '-i', source, '-map', '0:V:0', '-map', '0:a:0?',
    '-c', 'copy', '-map_metadata', '-1', '-map_metadata:s', '-1', '-map_chapters', '-1',
    '-fflags', '+bitexact', '-write_tmcd', '0', '-f', 'mp4', dest])
  scrubVideo(dest, before)
  const after = probe(dest, true)
  check(['width', 'height', 'frames', 'audioPackets', 'channels', 'sampleRate'].every(k => before[k] === after[k]) &&
    Math.abs(before.duration - after.duration) <= 0.001, '시청본과 입력의 재생 정보가 일치하지 않습니다.')
  return after
}

// 전체 디코딩 결과를 대체하지 않는다. 고정 길이 과제의 명백한 규격 차이만 걸러낸다.
export function inspectSamples(task, samples, files) {
  const issues = []
  const frames = { A: 164, B: 360, E: 43200 }[task]
  for (const sample of samples) for (const [i, name] of sample.files.entries()) {
    const v = files[name]
    if (frames && (v.frames !== frames || Math.abs(v.duration - frames / 24) > 0.001)) {
      issues.push(name + ' 영상 패킷 수 또는 24fps 기준 길이 불일치')
    }
    const [short, long] = i === 0 ? [v.width, v.height] : [v.height, v.width]
    // 480p H.264 uses the nearest even number of pixels on the long side.
    if (task === 'B' && short * 16 !== long * 9 && !(short === 480 && long === 854)) {
      issues.push(name + ' 규격과 방향 불일치')
    }
    if (['A', 'C'].includes(task) && !v.audioPackets) issues.push(name + ' 필수 음성 없음')
  }
  return issues
}
