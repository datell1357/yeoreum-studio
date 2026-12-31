// The composer supplies UTF-16 offsets and no asset directory. Treat each
// complete @name (including attached Korean text) or @{display name} as atomic.
const mention = /@\{[^{}\r\n]{1,256}\}|(?<![\p{L}\p{N}_])@[\p{L}\p{N}\p{M}_.-]*[\p{L}\p{N}\p{M}_-]/gu
const particle =
  /^(?:이|가|은|는|을|를|의|에|에서|에게|한테|로|으로|와|과|랑|이랑|도|만|처럼|부터|까지|하고)(?=$|[\s\p{P}])/u

function separator(left: string, right: string) {
  if (!left || !right || /\s$/u.test(left) || /^\s/u.test(right)) return ''
  if (/[\p{L}\p{N}_]@$/u.test(left)) return ''
  if (/[\p{Ps}\p{Pi}]$/u.test(left) || /^[\p{Pe}\p{Pf}.,!?;:%…。，、！？：；]/u.test(right)) return ''
  if (/(?:^|[\s\p{Ps}])["']$/u.test(left) || /^["'](?=$|[\s\p{Pe}.,!?])/u.test(right)) return ''
  return ' '
}

export function insertDictation(
  value: string,
  start: number,
  end: number,
  utterance: string
): { text: string; caret: number } {
  if (!/[^\s\p{Cf}]/u.test(utterance)) throw Error('음성 인식 결과가 비어 있습니다.')
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    end > value.length
  )
    throw RangeError('음성 입력 위치를 확인해 주세요.')
  for (const offset of [start, end]) {
    if ((value.codePointAt(offset - 1) ?? 0) > 0xffff) throw RangeError('문자 중간에는 입력할 수 없습니다.')
  }

  let afterMention = false
  for (const match of value.matchAll(mention)) {
    const from = match.index,
      to = from + match[0].length
    if ((from < start && start < to) || (from < end && end < to))
      throw Error('참조 이름 밖에 커서를 놓거나 참조 전체를 선택해 주세요.')
    if (to === start) afterMention = true
  }

  const left = value.slice(0, start)
  const right = value.slice(end)
  const before = afterMention && particle.test(utterance) ? '' : separator(left, utterance)
  const attached = /[\p{L}\p{N}}]/u.test(value.charAt(end - 1)) && particle.test(right)
  const after = attached ? '' : separator(utterance, right)
  // Keep the caret at the end of the transcript, ahead of any right-hand separator.
  const prefix = left + before + utterance
  const text = prefix + after + right
  if (text.length > 2800) throw RangeError('요청은 2,800자까지 입력할 수 있습니다.')
  return { text, caret: prefix.length }
}
