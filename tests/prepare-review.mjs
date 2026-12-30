import { paths, media } from './review-assets.mjs'
import { join } from 'node:path'
import { copyFileSync, constants, writeFileSync } from 'node:fs'
const p = paths(process.argv[2])
const { video, short } = media(p)
const dir = join(p.work, '03_테이크')
for (const [from, to] of [
  [short, '차이확인.mp4'],
  [video, '다른새판.mp4'],
])
  copyFileSync(from, join(dir, to), constants.COPYFILE_EXCL)
writeFileSync(join(dir, '잘못된영상.mp4'), '일반 문서 파일은 거절해야 합니다.'.repeat(5), { flag: 'wx' })
