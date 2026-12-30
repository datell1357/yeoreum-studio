// One app-qa process at a time. Only cloned test fixtures can be opened.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { join, relative, resolve } from 'node:path'
import {
  appendFileSync, closeSync, cpSync, existsSync, openSync,
  readFileSync, readdirSync, realpathSync, renameSync, symlinkSync, constants,
} from 'node:fs'

const [task, name] = process.argv.slice(2)
const packing = task?.startsWith('pack-')
const giving = task?.startsWith('give-')
const notes = task?.startsWith('note-')
const restoring = task?.startsWith('restore-')
const records = task?.startsWith('record-')
const alignment = task?.startsWith('align-')
const changes = task?.startsWith('change-')
const group = packing || giving || notes ? task.slice(5) : restoring ? task.slice(8) : records ? task.slice(7) : alignment ? task.slice(6) : changes ? task.slice(7) : task
const from = name?.match(/0[1-5]$/)?.[0] ?? '01'
const fixtures = {
  mix:'s10mix'+from, equal:'s10equal01', none:'s10none01', voice:'s9new01',
  legacy:'s7cut04', same:'s10delivery04', effects:'s7cut01', extended:'s10stretch01',
  badprior:'s10mix01', badcurrent:'s10mix01', badlink:'s10mix01', unlock:'s10mix01',
  cancel:'s10stretch01', race:'s10stretch01', delivery:'s7cut04', fixed:'s7cut04',
}
const recovery = {
  ...fixtures, all: 's10mix'+from, picture:'s11effects01', sound:'s11effects01', captions:'s11effects01',
  race:'s10mix01', guard:'s10mix01', dirty:'s10mix01', different:'s11effects01', switch:'s12picture01',
}
const noteFixtures = { ...recovery, effects:'s11effects01', languages:'s11effects01', release:'s10mix01' }
const giveFixtures = { ...noteFixtures, mix:'s13mix'+from, base:'s13race01', talk:'s7talk01',
  during:'s10stretch01', sheet:'s13mix01', guard:'s13mix01', unlock:'s13mix01', race:'s13mix01', dirty:'s13mix01', badcurrent:'s13mix01',
  badlink:'s13mix01', replace:'s13mix01', cross:'s13mix01', original:'s13mix01' }
const packFixtures = { mix: 's14check'+from, cross: 's14cross03', legacy: 's7cut04', base: 's13race01',
  compat: 's13mix01', chat: 's7cut04', oldcut: 's6cut01',
  extended: 's10stretch01', during: 's10stretch01', cancel: 's10stretch01' }
const cases = packing ? {
  compat: ['editgivemake','editgiveback'], chat: ['editgivelegacy'], oldcut: ['editpacklegacy'],
  mix: ['editpackmake', 'editpackback'],
  extended: ['editpacklong', 'editpackback'],
  cross: ['editpackcross'],
  legacy: ['editpacklegacy'],
  both: ['editpackboth', 'editpackback'],
  base: ['editpackmissing'],
  guard: ['editpackguard'],
  unlock: ['editpackunlock'],
  dirty: ['editpackdirty'],
  during: ['editpackduring'],
  race: ['editpackrace'],
  cancel: ['editpackstop'],
  replace: ['editpackmake', 'editpackreplace'],
  badcurrent: ['editpackmake', 'editpackbad'],
  badlink: ['editpackmake', 'editpackbad'],
  badsrt: ['editpackmake', 'editpackbad'],
  corrupt: ['editpackmake', 'editpackcorrupt'],
  arclink: ['editpackmake', 'editpackcorrupt'],
  ko: ['editpackko'],
  en: ['editpacken'],
  ja: ['editpackja'],
  koen: ['editpackkoen'],
  enja: ['editpackenja'],
  all: ['editpackall'],
  none: ['editpacknone'],
} : giving ? {
  mix: ['editgivemake','editgiveback'], extended: ['editgivemake','editgiveback'],
  effects: ['editgivemake'], talk: ['editgivemake'], legacy: ['editgivelegacy'],
  base: ['editgiveoriginal'], original: ['editgiveoriginal'], cross: ['editgiveprepare','editgivemake'],
  guard: ['editgiveguard'], unlock: ['editgiveunlock'], dirty: ['editgivedirty'],
  during: ['editgiveduring'], sheet: ['editgivemake','editgivesheet'],
  race: ['editgiverace'], cancel: ['editgivestop'], replace: ['editgivemake','editgivereplace'],
  badcurrent: ['editgivemake','editgivebad'], badlink: ['editgivemake','editgivebad'],
} : notes ? {
  mix: ['editnotemake', 'editnoteback'],
  extended: ['editnotelong'],
  equal: ['editnotemap'],
  none: ['editnotemap'],
  effects: ['editnotemap'],
  languages: ['editnotelangs'],
  legacy: ['editnotelegacy'],
  same: ['editnotelegacy'],
  release: ['editnoterelease', 'editnotepersist'],
  guard: ['editnoteguard'],
  race: ['editnoterace', 'editnoteinactive'],
  unlock: ['editnoteunlock'],
  badprior: ['editnoteseed', 'editnotebad'],
  badlink: ['editnoteseed', 'editnotebad'],
  dirty: ['editnotedirty'],
} : restoring ? {
  all: ['editrestoreall', 'editrestoreback'],
  extended: ['editrestoreall', 'editrestoreback'],
  picture: ['editrestorepicture', 'editrestoreverify'],
  sound: ['editrestoresound', 'editrestoreverify'],
  captions: ['editrestorecaptions', 'editrestoreverify'],
  badprior: ['editrestorebad'],
  badlink: ['editrestorebad'],
  unlock: ['editrestoreunlock'],
  race: ['editrestorerace'],
  guard: ['editrestoreguard'],
  equal: ['editrestoreequal'],
  legacy: ['editrestoreempty'],
  same: ['editrestoreempty'],
  dirty: ['editrestoredirty'],
  different: ['editrestoredifferent'],
  switch: ['editrestoreswitch'],
} : records ? {
  mix:['editrecord'], equal:['editrecord'], none:['editrecord'], voice:['editrecord'],
  legacy:['editrecord'], same:['editrecord'], effects:['editrecordprep','editrecord'],
  extended:['editrecord'], badprior:['editrecordbad'], badcurrent:['editrecordbad'],
  badlink:['editrecordbad'], unlock:['editrecordunlock'], cancel:['editrecordstop'],
  race:['editrecordrace'], delivery:['editeditions','editreceipt'], fixed:['editchanges'],
} : alignment ? {
  mix: ['editalignmix','editalign'],
  short: ['editalignshort','editalign'],
  ends: ['editalignends','editalign'],
  equal: ['editalignequal','editalign'],
  none: ['editalignnone','editalign'],
  damaged: ['editalignmix','editalignbad'],
  changed: ['editalignmix','editalignbad'],
  link: ['editalignmix','editalignbad'],
  unlock: ['editalignmix','editalignunlock'],
  legacy: ['editchanges'],
  delivery: ['editeditions','editreceipt','editchanges'],
  large: ['editalignlong','editalignstop','editalignrace'],
  stretch: ['editaligninsert','editalignstretch'],
} : changes ? {
  old: ['editchanges'],
  fresh: ['editchangeprep','editchanges'],
  damage: ['editchangebad'],
  missing: ['editchangebad'],
  link: ['editchangebad'],
  meta: ['editchangebad'],
  altered: ['editchangebad'],
  unlock: ['editchangeunlock'],
  extended: ['editchangelong','editchanges'],
  cancel: ['editchangelong','editchangestop','editchangerace'],
  reload: ['editeditions','editreceipt','editchanges'],
} : {
  old: ['editload'],
  next: ['editload'],
  prior: ['editseek'],
  seek: ['editseek'],
  match: ['editeditions', 'editreceipt'],
  damage: ['editdamaged'],
  unlock: ['editunlock'],
  missing: ['editdamaged'],
  link: ['editdamaged'],
  meta: ['editdamaged'],
  altered: ['editinvalid'],
  cancel: ['editcancel'],
  race: ['editrace', 'editempty'],
  oldedit: ['editbenchpair'],
}
assert(Object.hasOwn(cases, group) && /^[a-z][a-z0-9]{1,18}$/.test(name) && /^0[1-5]$/.test(from))
const binaries = { old: '_작업/8단계/qa-070', prior: '_작업/8단계/qa-070-seek' }
const app = resolve((!packing && !giving && !notes && !restoring && !records && !changes && !alignment ? binaries[group] : undefined) ?? 'src-tauri/target/debug/yeoreum-studio')
assert.equal(realpathSync(app).normalize('NFC'), app.normalize('NFC'))
const symbols = execFileSync('/usr/bin/nm', [app], { encoding: 'utf8', maxBuffer: 100 * 1024 ** 2 })
assert.match(symbols, / T _ys_qa_background$/m)
const qa = realpathSync('_검수')
const evidence = join(qa, packing ? '15단계' : giving ? '14단계' : notes ? '13단계' : restoring ? '12단계' : records ? '11단계' : alignment ? '10단계' : changes ? '9단계' : '8단계')
const run = (packing ? 'P3-s15' : giving ? 'P3-s14' : notes ? 'P3-s13' : restoring ? 'P3-s12' : records ? 'P3-s11' : alignment ? 'P3-s10' : changes ? 'P3-s9' : 'P3-s8') + name
const root = join(qa, '앱-' + run)
const long = alignment ? ['large', 'stretch'].includes(group) : changes ? ['cancel', 'extended'].includes(group) : ['old', 'prior', 'next', 'seek', 'cancel', 'race'].includes(group)
const source = group === 'oldedit' ? 'pair' : long ? 'long' : 'cut'
const fixture = packing ? packFixtures[group] ?? 's13mix01' : giving ? giveFixtures[group] : notes ? noteFixtures[group] : restoring ? recovery[group] : records ? fixtures[group] : alignment && long ? 's9complete01' : 's7' + source + from
const prior = join(qa, '앱-P3-' + fixture)
const check = (p) => assert.equal(realpathSync(p).normalize('NFC'), p.normalize('NFC'))
check(prior)
check(evidence)
assert(!existsSync(root))
for (const file of ['studio.sqlite', 'studio.sqlite-wal', 'studio.sqlite-shm', '봄날 작업실']) {
  if (!existsSync(join(prior, file))) continue
  cpSync(join(prior, file), join(root, file), {
    recursive: true, mode: constants.COPYFILE_FICLONE, force: false, errorOnExist: true, verbatimSymlinks: true,
  })
}
check(root)
const db = new DatabaseSync(join(root, 'studio.sqlite'))
const one = (sql) => db.prepare(sql).get()
assert.equal(one('pragma integrity_check').integrity_check, 'ok')
assert.equal(one('select count(*) n from profiles').n, 1)
assert.equal(one('select count(*) n from projects').n, 1)
const profile = one('select id, config_json from profiles where is_active=1')
const project = one('select id, work_dir from projects')
const p = JSON.parse(profile.config_json)
assert.equal(p.prefs.project, project.id)
function remap(file) {
  const rel = relative(prior.normalize('NFC'), file.normalize('NFC'))
  assert(!rel.startsWith('..') && rel)
  const local = join(root, rel)
  check(local)
  return realpathSync(local)
}
for (const k of ['works_root', 'wiki_root', 'assets_root']) p[k] = remap(p[k])
p.backup_dir = null
const local = remap(project.work_dir)
db.exec('BEGIN IMMEDIATE')
db.prepare('update profiles set config_json=? where id=?').run(JSON.stringify(p), profile.id)
db.prepare('update projects set work_dir=? where id=?').run(local, project.id)
db.exec('COMMIT')

if (!packing && !giving && !notes && !restoring && !records && !alignment && ['damage', 'missing', 'link', 'meta'].includes(group)) {
  const { target_id } = one(
    "SELECT target_id FROM audit_events WHERE event_type='timeline_exported' AND " +
    "json_extract(payload_json,'$.rev')=29 AND json_extract(payload_json,'$.kind')='final'"
  )
  const target = join(local, target_id)
  assert(target.startsWith(local + '/06_최종/'))
  const file = group === 'damage' ? target : join(target, '..', group === 'meta' ? '파일목록.json' : '자막.ko.srt')
  check(file)
  if (group === 'link' || group === 'missing') {
    assert(!existsSync(file + '.saved'))
    renameSync(file, file + '.saved')
    if (group === 'link') symlinkSync(file + '.saved', file)
  } else appendFileSync(file, ' ')
}
if (group === 'altered') {
  const receipt = JSON.parse(one("select v from docs where k='delivery'").v)
  const target = join(local, receipt.final.file)
  assert(target.startsWith(local + '/06_최종/'))
  check(target)
  appendFileSync(target, ' ')
}
db.close()

// Only mutate files in the fresh clone. The app has checked the token and created a
// temporary working directory by the time this probe changes the selected movie.
async function whileExporting(args, opts) {
  const inspect = new DatabaseSync(join(root, 'studio.sqlite'), { readOnly:true })
  const movie=join(local,inspect.prepare("SELECT json_extract(v,'$.final.file') AS file FROM docs WHERE k='delivery'").get().file)
  inspect.close()
  assert(movie.startsWith(local+'/06_최종/'))
  check(movie)
  const edit=join(local,'04_편집')
  check(edit)
  const writing=()=>readdirSync(edit).some(n=>n.startsWith('.edit-') && existsSync(join(edit,n,'publish')))
  assert(!writing())
  const child=spawn('/usr/bin/time',args,opts)
  return new Promise((resolve,reject)=>{
    let changed=false
    const timer=setInterval(()=>{
      if (!changed && writing()) {
        check(movie)
        appendFileSync(movie,' ')
        changed=true
        clearInterval(timer)
      }
    },60)
    child.once('close',status=>{
      clearInterval(timer)
      resolve({status,changed})
    })
    child.once('error',e=>{clearInterval(timer);reject(e)})
  })
}
for (const scenario of cases[group]) {
  if(scenario==='editpackcorrupt') {
    const { portable } = JSON.parse(readFileSync(join(root,'editpackmake.json')))
    const file = join(local,portable.file)
    assert(file.startsWith(local+'/04_편집/'))
    check(file)
    if (group === 'arclink') {
      assert(!existsSync(file+'.saved'))
      renameSync(file,file+'.saved')
      symlinkSync(file+'.saved',file)
    } else appendFileSync(file,' ')
  }
  if(scenario==='editgivesheet') {
    const {exchange}=JSON.parse(readFileSync(join(root,'editgivemake.json')))
    const sheet=join(local,exchange.file,'..','인계점검.json')
    assert(sheet.startsWith(local+'/04_편집/'))
    check(sheet)
    appendFileSync(sheet,' ')
  }
  if (scenario==='editpackbad' || scenario==='editgivebad' || scenario==='editalignbad' || scenario==='editrecordbad' || scenario==='editrestorebad' || scenario==='editnotebad') {
    const inspect = new DatabaseSync(join(root, 'studio.sqlite'), { readOnly:true })
    const {target_id} = inspect.prepare("SELECT target_id FROM audit_events WHERE event_type='timeline_exported' AND " +
      "json_extract(payload_json,'$.kind')='final' AND json_extract(payload_json,'$.rev')=?").get(packing||giving||group==='changed'||group==='badcurrent'?33:32)
    inspect.close()
    const movie=join(local,target_id)
    assert(movie.startsWith(local+'/06_최종/'))
    check(movie)
    if (group==='link'||group==='badlink') {
      const srt=join(movie,'..','자막.ko.srt')
      check(srt)
      assert(!existsSync(srt+'.saved'))
      renameSync(srt,srt+'.saved')
      symlinkSync(srt+'.saved',srt)
    } else if(group==='badsrt') {
      const file=join(movie,'..','자막.en.srt')
      check(file)
      appendFileSync(file,' ')
    } else appendFileSync(movie, ' ')
  }
  const log = join(evidence, run + '-' + scenario + '.log')
  const fd = openSync(log, 'wx', 0o600)
  const time = Date.now()
  const args = ['-l', '/usr/bin/nice', '-n', '14', app]
  const opts = {
    env: { ...process.env, STUDIO_QA_RUN: run, STUDIO_QA_CASE: scenario },
    stdio: ['ignore', fd, fd],
  }
  const proc=scenario==='editpackduring' || scenario==='editgiveduring' ? await whileExporting(args,opts) : spawnSync('/usr/bin/time',args,opts)
  closeSync(fd)
  const path = join(root, scenario + '.json')
  const trace = existsSync(path) ? JSON.parse(readFileSync(path)) : {}
  const meta = {
    run, from: packing || giving || notes || restoring || records ? fixture : alignment && long ? 's9complete01' : source + from, group, scenario, time, elapsed: Date.now() - time, status: proc.status, changed: proc.changed,
    ok: proc.changed !== false && trace.ok === true && trace.background === true && proc.status === 0 && trace.errors?.length === 0,
    saveMs: trace.saveMs, undoMs: trace.undoMs, quickMs: trace.quickMs, quickUiMs: trace.quickUiMs, uiMs: trace.uiMs, scanMs: trace.scanMs, frames: trace.frames,
    checks: trace.checks?.length, openMs: trace.openMs, seekMs: trace.seekMs, deliverMs: trace.deliverMs,
  }
  appendFileSync(join(evidence, '실행이력.jsonl'), JSON.stringify(meta) + '\n')
  console.log(JSON.stringify(meta))
  assert(meta.ok, trace.failure || trace.errors?.join(' ') || proc.error?.message || '격리 실행 실패')
}
