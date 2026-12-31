// Make an offscreen-test copy with its own absolute paths. No user workspace is touched.
import { copyFileSync, cpSync, realpathSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
const run = process.argv[2]
assert(/^P3-s(?:[567]|22)[a-z0-9]+$/.test(run))
const upgrade = run.startsWith('P3-s22') || (run.startsWith('P3-s7') && !run.startsWith('P3-s7tail'))
const old = realpathSync(
  '_검수/앱-' + (upgrade ? 'P3-s6reg01' : /^P3-s[567]tail/.test(run) ? 'P3-s4tail30' : 'P3-s4cmp30')
)
const base = join(realpathSync('_검수'), '앱-' + run)
assert(!existsSync(base))
for (const file of ['studio.sqlite', 'studio.sqlite-wal', 'studio.sqlite-shm', '봄날 작업실'])
  if (existsSync(join(old, file)))
    cpSync(join(old, file), join(base, file), { recursive: true, mode: 2, force: false, errorOnExist: true })
const db = new DatabaseSync(join(base, 'studio.sqlite'))
const query = (s) => db.prepare(s).get()
assert.equal(query('select count(*) n from profiles').n, 1)
assert.equal(query('select count(*) n from projects').n, 1)
assert.equal(query('pragma integrity_check').integrity_check, 'ok')
const cfg = query('select id,config_json from profiles where is_active=1')
const p = JSON.parse(cfg.config_json)
const project = query('select id,work_dir from projects')
assert.equal(project.id, p.prefs.project)
const remap = (path) => {
  const rel = relative(old, path)
  assert(!rel.startsWith('..'))
  const real = realpathSync(join(base, rel))
  assert(real.startsWith(base + '/'))
  return real
}
for (const name of ['wiki_root', 'works_root', 'assets_root']) p[name] = remap(p[name])
p.backup_dir = null
db.exec('BEGIN IMMEDIATE')
db.prepare('update profiles set config_json=? where id=?').run(JSON.stringify(p), cfg.id)
db.prepare('update projects set work_dir=? where id=?').run(remap(project.work_dir), project.id)
db.exec('COMMIT')
console.log(query('select count(*) n from takes where is_locked=1'))
db.close()
const dir = join(remap(project.work_dir), '03_테이크')
if (upgrade) {
  const { execFileSync } = await import('node:child_process')
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-nostdin',
    '-n',
    '-threads',
    '1',
    '-i',
    join(dir, '다음 약속.mp4'),
    '-map',
    '0:v:0',
    '-c',
    'copy',
    '-metadata',
    'title=긴 대체본',
    join(dir, '긴 대체본.mp4'),
  ])
  const film = '_검수/7단계/광고입력/회전.mp4'
  if (existsSync(film)) copyFileSync(film, join(dir, '회전.mp4'), 1)
} else if (!/^P3-s[567]tail/.test(run)) {
  copyFileSync('_검수/비교평가_20261230/Shoty/같은컷.mp4', join(dir, '촬영 시험.mp4'), 1)
  copyFileSync(join(dir, '인사 & 손짓.mp4'), join(dir, '이름을 바꾼 테이크.mp4'), 1)
}
