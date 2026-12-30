import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join, relative, resolve, basename } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

export const root = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)))
export const evidence = join(root, '_검수/7단계/경쟁앱')
const mediaTools = '/Applications/Sume.app/Contents/Resources/tools/ffmpeg'
export const cli = {
  shoty: '/Applications/Shoty.app/Contents/MacOS/shoty',
  sume: mediaTools + '/bin/ffmpeg',
  probe: mediaTools + '/bin/ffprobe',
  ocr: '/Applications/CozyClay.app/Contents/Resources/ocr/cozyclay-ocr',
}
export function plain(path) {
  assert.equal(fs.realpathSync(path).normalize('NFC'), resolve(path).normalize('NFC'))
  return path
}
export function hash(path) {
  assert(fs.statSync(plain(path)).isFile())
  return createHash('sha256').update(fs.readFileSync(path)).digest('hex')
}
export function save(path, data) {
  fs.writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n',
    { flag: 'wx', mode: 0o600 })
}
export function take(set, name) {
  return plain(join(root, '_검수/앱-P3-' + set, '봄날 작업실/작품/01_파도_우체국/01화/03_테이크', name))
}
export function fresh(task, index) {
  assert(/^[A-Z]+$/.test(task) && /^[0-5]$/.test(index))
  plain(evidence)
  return fs.mkdtempSync(join(evidence, task + index + '-'))
}

// 기본 거부. 도구 본체 하나만 실행 가능하고 네트워크·앱·세션·개인 홈에 접근하지 않는다.
const profile = `(version 1)
(deny default)
(import "dyld-support.sb")
(allow mach-bootstrap syscall* sysctl-read)
(allow process-exec (literal (param "EXE")))
(allow file-read* file-test-existence file-map-executable
 (literal (param "EXE")) (subpath "/System/Library") (subpath "/usr/lib")
 (subpath "${mediaTools}"))
(allow file-read* file-test-existence (subpath (param "BASE"))
 (literal "/dev/random" "/dev/urandom" "/dev/null" "/dev/zero")
 (subpath "/private/var/db/timezone"))
(allow file-write* (subpath (param "BASE")) (literal "/dev/null"))`

// 동봉 OCR은 AVFoundation으로 영상 프레임을 읽는다. 별도 창과 앱 연결은 계속 거부한다.
const media = `(allow file-read-metadata file-test-existence (path-ancestors (param "EXE"))
  (literal "/Applications/CozyClay.app/Contents/MacOS" "/Applications/CozyClay.app/Contents/MacOS/CozyClay"))
(allow file-read* file-test-existence (subpath "/Applications/CozyClay.app/Contents/Resources/ocr")
  (literal "/Applications/CozyClay.app/Contents/Info.plist"))
(allow mach-lookup
  (global-name "com.apple.coremedia.videodecoder" "com.apple.coremedia.videocodecd.decompressionsession"
    "com.apple.coremedia.formatreader.xpc" "com.apple.appleneuralengine" "com.apple.cvmsServ")
  (xpc-service-name-prefix "com.apple.coremedia.")
  (xpc-service-name-prefix "com.apple.VTDecoder")
  (xpc-service-name-prefix "com.apple.Vision")
  (xpc-service-name-prefix "com.apple.MTLCompiler"))
(allow iokit-open-service (iokit-registry-entry-class "IOAccelerator" "IOSurfaceRoot"))
(allow iokit-open-user-client (iokit-connection "IOAccelerator")
  (iokit-user-client-class "IOAccelerationUserClient" "IOSurfaceAcceleratorClient"
    "IOSurfaceRootUserClient" "IOSurfaceSendRight" "AGXDeviceUserClient" "AGXSharedUserClient"))`

export function trial(dir, sources) {
  assert.equal(relative(evidence, plain(dir)).split('/').length, 1)
  const inputs = sources.map(file => ({ file: relative(root, file), sha256: hash(file) }))
  const steps = []
  const started = new Date().toISOString()
  function run(tool, action, args, input) {
    const exe = plain(cli[tool])
    const readOnly = sources.map((_, i) => '(literal (param "INPUT' + i + '"))').join(' ')
    const policy = profile + (tool === 'ocr' ? media : '') +
      (readOnly ? '(allow file-read* file-test-existence ' + readOnly + ')' : '')
    const cmd = ['-n', '12', '/usr/bin/sandbox-exec', '-D', 'BASE=' + dir, '-D', 'EXE=' + exe,
      ...sources.flatMap((file, i) => ['-D', 'INPUT' + i + '=' + file]), '-p', policy, exe, ...args]
    const tic = performance.now()
    const child = spawnSync('/usr/bin/nice', cmd, {
      cwd: dir, input, maxBuffer: 4 << 20, timeout: 90000, encoding: 'utf8',
      env: { HOME: dir, CFFIXED_USER_HOME: dir, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8',
        SHOTY_OUT_DIR: dir, TMPDIR: dir + '/', OMP_NUM_THREADS: '1', VECLIB_MAXIMUM_THREADS: '1' },
    })
    const step = { tool, action, args: args.map(a => sources.includes(a) ? relative(root, a) : a),
      ms: +(performance.now() - tic).toFixed(2), exit: child.status, signal: child.signal }
    steps.push(step)
    if (child.status !== 0) {
      const message = [child.error?.code, child.stderr, child.stdout].filter(Boolean).join(' ')
      step.error = message.replaceAll(root, '.').replaceAll(root.normalize('NFD'), '.').slice(0, 750)
      throw Error(action + ' ' + (step.error || step.signal || step.exit))
    }
    return child.stdout
  }
  function finish(details) {
    const record = { ...details, started, ended: new Date().toISOString(), inputs, steps,
      intact: inputs.every((f, i) => hash(sources[i]) === f.sha256),
      files: fs.readdirSync(dir).filter(f => /[.](mp4|srt|json|txt|vtt)$/.test(f))
        .map(f => ({ name: f, sha256: hash(join(dir, f)), bytes: fs.statSync(join(dir, f)).size })) }
    save(join(dir, 'receipt.json'), record)
    console.log(basename(dir), steps.map(s => s.action + '=' + s.ms + 'ms/' + s.exit).join(' '), 'intact=' + record.intact)
    assert(record.intact)
  }
  return { run, finish }
}
export const flags = ['-nostdin', '-v', 'error', '-n', '-cpucount', '1', '-filter_threads', '1', '-filter_complex_threads', '1']
export const readFile = path => ['-protocol_whitelist', 'file', '-threads', '1', '-i', path]
export const encode = ['-c:v', 'mpeg4', '-q:v', '2', '-threads:v', '1', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '160k', '-ar', '48000']
export function probe(run, file) {
  return JSON.parse(run('probe', 'decode-' + basename(file), ['-v', 'error', '-protocol_whitelist', 'file',
    '-threads', '1', '-count_frames', '-show_entries',
    'stream=codec_type,codec_name,nb_read_frames,start_time,duration,width,height,avg_frame_rate,sample_rate,channels', '-of', 'json', file])).streams
}
