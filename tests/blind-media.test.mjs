import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import {
  appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync,
  symlinkSync, writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { prepare, score, template } from '../scripts/blind.mjs'
import { cleanPacket, inspectSamples } from '../scripts/blind-media.mjs'

// 단위 시험 전용 MP4. 고정된 AVC/AAC 패킷에 가짜 식별자를 각각 다른 태그로 싣는다.
// 외부 영상이나 개인 자료를 읽지 않고 코덱의 화면·음성 합성도 하지 않는다.
const hex = s => Buffer.from(s, 'hex')
const marker = Buffer.from('PRIVATE-TEST-APP')
const nal = hex('0000000465b8493c')
const audio = hex('211004608c1c')
const ints = (...ns) => {
  const buf = Buffer.alloc(4 * ns.length)
  ns.forEach((n, i) => buf.writeUInt32BE(n, 4 * i))
  return buf
}
function box(type, ...content) {
  const data = Buffer.concat(content)
  return Buffer.concat([ints(data.length + 8), Buffer.from(type, 'latin1'), data])
}
function fixture(sound) {
  const ftyp = box('ftyp', Buffer.from('isom'), ints(512), Buffer.from('isomiso2avc1mp41'))
  const matrix = ints(65536, 0, 0, 0, 65536, 0, 0, 0, 1073741824)
  const mvhd = box('mvhd', ints(0, 0, 0, 24000, 1000, 65536, 0x1000000, 0, 0), matrix, Buffer.alloc(24), ints(3))
  const sei = Buffer.concat([hex('06051f'), Buffer.alloc(16, 17), marker.subarray(0, 15), hex('80')])
  const packet = Buffer.concat([ints(sei.length), sei, nal])
  const start = ftyp.length + 8
  function track(video) {
    const tkhd = box('tkhd', ints(3, 0, 0, video ? 1 : 2, 0, 1000, 0, 0, 0, video ? 0 : 0x1000000),
      matrix, ints(video ? 16 * 65536 : 0, video ? 16 * 65536 : 0))
    const mdhd = box('mdhd', ints(0, 0, 0, video ? 24000 : 44100, video ? 1000 : 1024, 0x55c40000))
    const hdlr = box('hdlr', ints(0, 0), Buffer.from(video ? 'vide' : 'soun'), ints(0, 0, 0), marker, hex('00'))
    const entry = video
      ? box('avc1', ints(0, 1, 0, 0, 0, 0, 0x00100010, 0x00480000, 0x00480000, 0), hex('000110'),
        marker, Buffer.alloc(15), hex('0018ffff'), box('avcC', hex('0142c00affe100066742c00ada7901000468ce3880')))
      : box('mp4a', ints(0, 1, 0, 0, 0x20010, 0, 44100 * 65536),
        box('esds', hex('00000000031900020004114015000000000000000000000005021210060102')))
    const stbl = box('stbl', box('stsd', ints(0, 1), entry), box('stts', ints(0, 1, 1, video ? 1000 : 1024)),
      box('stsc', ints(0, 1, 1, 1, 1)), box('stsz', ints(0, video ? packet.length : audio.length, 1)),
      box('stco', ints(0, 1, video ? start : start + packet.length)))
    return box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', stbl)))
  }
  return Buffer.concat([ftyp, box('mdat', packet, sound ? audio : Buffer.alloc(0)),
    box('moov', mvhd, track(true), ...(sound ? [track(false)] : []), box('udta', box('©nam', hex('00100000'), marker)))])
}

function sandbox(t) {
  mkdirSync('_검수', { recursive: true })
  const own = mkdtempDisposableSync('_검수/blind-unit-')
  t.after(() => own.remove())
  const plan = template()
  plan.products = plan.products.slice(0, 2)
  plan.rounds = []
  for (const [i, p] of plan.products.entries()) {
    p.screened = true
    p.files = [p.id + '-private.mp4']
    writeFileSync(join(own.path, p.files[0]), fixture(i === 0), { flag: 'wx' })
  }
  const path = join(own.path, 'plan.json')
  const start = () => {
    writeFileSync(path, JSON.stringify(plan))
    return prepare(path)
  }
  return { dir: own.path, plan, start }
}

test('AVC 부가 정보만 지우고 잘린 길이·부정확한 패킷을 차단한다', () => {
  const packet = Buffer.concat([hex('000000080605040102030480'), nal])
  assert.equal(cleanPacket(packet, 4), true)
  assert.equal(packet.subarray(-nal.length).equals(nal), true)
  assert(!packet.includes(hex('01020304')))
  assert.throws(() => cleanPacket(hex('0000000506'), 4), /길이/)
  assert.throws(() => cleanPacket(hex('0000'), 4), /경계/)
  const mixed = hex('0000000f060103000003010504010203048000')
  assert(cleanPacket(mixed, 4))
  assert(!mixed.includes(hex('01020304')))
  const timing = hex('000000050601010180')
  assert.equal(cleanPacket(timing, 4), false)
})

test('고정 길이와 방향, 필수 음성의 불일치를 구분한다', () => {
  const portrait = { frames: 360, duration: 15, width: 1080, height: 1920 }
  const landscape = { ...portrait, width: 1920, height: 1080 }
  const pair = [{ files: ['first', 'second'] }]
  assert.deepEqual(inspectSamples('B', pair, { first: portrait, second: landscape }), [])
  assert.equal(inspectSamples('B', pair, { first: landscape, second: portrait }).length, 2)
  const first = { ...portrait, width: 480, height: 854 }
  const second = { ...landscape, width: 854, height: 480 }
  assert.deepEqual(inspectSamples('B', pair, { first, second }), [])
  assert.equal(inspectSamples('B', pair, { first, second: { ...second, width: 858 } }).length, 1)
  const one = [{ files: ['first'] }]
  assert.deepEqual(inspectSamples('E', one, { first: { frames: 43200, duration: 1800 } }), [])
  assert.equal(inspectSamples('A', one, { first: { frames: 164, duration: 164 / 24 } }).length, 1)
  assert.equal(inspectSamples('A', one, { first: { frames: 176, duration: 164 / 24, audioPackets: 1 } }).length, 1)
})

test('내장 도구로 시험용 MP4를 분리하고 시청자 파일·정답표·응답을 실제로 대조한다', t => {
  const { dir, plan, start } = sandbox(t)
  const folder = start()
  const view = join(folder, 'viewer')
  const key = join(folder, 'private', 'key.json')
  assert.equal(lstatSync(key).mode & 0o777, 0o600)
  assert.equal(lstatSync(join(folder, 'private')).mode & 0o777, 0o700)
  const { key: { mapping }, files } = JSON.parse(readFileSync(key))
  assert.deepEqual(readdirSync(view).sort(), ['01-01.mp4', '02-01.mp4', 'ballot.json', 'guide.txt'])
  for (const name of readdirSync(view)) {
    const bytes = readFileSync(join(view, name))
    assert(!bytes.includes('PRIVATE'))
    assert(!bytes.includes('private.mp4'))
    assert(!bytes.includes('studio') && !bytes.includes('sume'))
    if (name.endsWith('.mp4')) {
      const sound = mapping[name.slice(0, 2)] === 'studio'
      assert.equal(files[name].frames, 1)
      assert.equal(files[name].audioPackets, Number(sound))
      assert(bytes.includes(nal))
      assert.equal(bytes.includes(audio), sound)
    }
  }
  assert(!readFileSync(key).includes('private.mp4'))
  for (const p of plan.products) assert(readFileSync(join(dir, p.files[0])).equals(fixture(p.id === 'studio')))
  assert.equal(score(folder).judges, 0)
  const ballot = JSON.parse(readFileSync(join(view, 'ballot.json')))
  ballot.human = true
  ballot.judge = 'J012'
  for (const answer of Object.values(ballot.answers)) answer.top = ['01']
  writeFileSync(join(folder, 'responses', 'a.json'), JSON.stringify(ballot))
  const result = score(folder)
  assert.equal(result.quality.audio.products[mapping['01']].preferred, 1)
  assert.equal(result.goal, '미검증')
  assert.equal(result.sampleIssues.length, 3)
  writeFileSync(join(folder, 'responses', 'b.json'), JSON.stringify(ballot))
  assert.throws(() => score(folder), /중복 심사자/)
  appendFileSync(join(view, '01-01.mp4'), 'x')
  assert.throws(() => score(folder), /시청본이 변경/)
  appendFileSync(key, ' ')
  assert.throws(() => score(folder), /정답표가 변경/)
})

test('개인 경로, 링크, 경로 이탈, 같은 입력과 잘못된 매체에 대해 시청 폴더를 만들지 않는다', t => {
  const { dir, plan, start } = sandbox(t)
  symlinkSync('studio-private.mp4', join(dir, 'link.mp4'))
  symlinkSync('.', join(dir, 'linked'))
  for (const path of ['link.mp4', 'linked/studio-private.mp4', 'sume-private.mp4', '../a.mp4', '/a.mp4', 'a:input.mp4']) {
    plan.products[0].files = [path]
    assert.throws(start)
  }
  plan.products[0].files = ['bad.mp4']
  writeFileSync(join(dir, 'bad.mp4'), 'bad')
  assert.throws(start)
  for (const name of readdirSync(dir)) assert(!existsSync(join(dir, name, 'viewer')))
})

test('명령으로 양식 생성·측정·준비·집계를 실행하고 덮어쓰기와 경로 노출을 막는다', t => {
  const { dir, plan } = sandbox(t)
  const run = (...args) => spawnSync(process.execPath, ['scripts/blind.mjs', ...args], { encoding: 'utf8' })
  const example = join(dir, 'example.json')
  assert.equal(run('template', example).status, 0)
  assert.deepEqual(JSON.parse(readFileSync(example)), template())
  assert.equal(run('template', example).status, 1)
  const input = join(dir, 'plan.json')
  writeFileSync(input, JSON.stringify(plan))
  assert.equal(JSON.parse(run('measure', input).stdout).goal, '미검증')
  const prepared = run('prepare', input)
  assert.equal(prepared.status, 0, prepared.stderr)
  const result = run('score', prepared.stdout.trim())
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).judges, 0)
  const failure = run('score', join(dir, 'PRIVATE-NAME'))
  assert.equal(failure.status, 1)
  assert(!failure.stderr.includes('PRIVATE-NAME'))
})
