"""Read three actual interchange formats and test relocation without path rewriting."""
import hashlib
import os
import json
import re
import sys
import shutil
import unicodedata
from pathlib import Path
from urllib.parse import unquote, urlsplit
from functools import lru_cache

import opentimelineio as otio

ROOT = Path('_검수').resolve()
STAGE = '22' if os.environ.get('STUDIO_BENCH_VARIANT') == '22' else '7'
OUT = ROOT / (STAGE + '단계') / '인계'
OUT.mkdir(exist_ok=True)
assert OUT.resolve() == OUT

@lru_cache(maxsize=64)
def digest(p):
    with p.open('rb') as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()

def read(path, root, adapter, relative):
    sheet = otio.adapters.read_from_file(str(path), adapter_name=adapter)
    assert sheet.duration().rate == 24 and len(sheet.tracks) == 2
    sections = {}
    for track in sheet.tracks:
        assert track.kind in ('Video','Audio') and track.kind not in sections
        clips = []
        for c in track:
            uri = urlsplit(c.media_reference.target_url)
            assert not uri.query and not uri.fragment and not uri.netloc
            assert uri.scheme == ('' if relative else 'file')
            assert uri.path.startswith('/') != relative
            source = (path.parent / unquote(uri.path,errors='strict')).resolve(strict=True)
            assert source.is_relative_to(root) and source.is_file()
            clips.append({
                'path': unicodedata.normalize('NFC', str(source.relative_to(root))),
                'start': c.source_range.start_time.rescaled_to(24).value,
                'at': c.range_in_parent().start_time.rescaled_to(24).value,
                'length': c.duration().rescaled_to(24).value,
                'digest': digest(source)
            })
        sections[track.kind] = clips
        assert track.duration().rescaled_to(24).value == sheet.duration().value
    return sections

def verify(name):
    assert re.fullmatch(r'(?:cut|talk|long)0[1-5]',name)
    kind = name[:-2]
    case, key = {'cut': ('reopen','mix'), 'talk':('talk','handoff'), 'long':('long','handoff')}[kind]
    base = ROOT / ('앱-P3-s'+STAGE+name)
    assert base.resolve() == base
    log = json.loads((base / ('editbench'+case+'.json')).read_text())
    assert log['ok'] and log['background']
    receipt = log[key]
    root = (base / '봄날 작업실/작품/01_파도_우체국/01화').resolve(strict=True)
    source = (root / receipt['file']).resolve(strict=True)
    assert root.is_relative_to(base) and source.is_relative_to(root/'04_편집')
    assert digest(source) == receipt['hash']
    mobile = source.with_name('이동용.otio')
    assert receipt['portable'] == mobile.name and 'file://' not in mobile.read_text()
    clips = read(source, root,'otio_json',False)
    assert clips == read(source.with_suffix('.fcpxml'),root,'fcpx_xml',False)
    assert clips == read(mobile,root,'otio_json',True)
    expected = {'cut':[(12,44),(0,72),(0,48)],'talk':[(0,23),(43,73)],'long':[(0,144)]*300}[kind]
    assert len(clips['Video']) == len(expected)
    offset = 0
    for c,(first,count) in zip(clips['Video'],expected):
        assert (c['start'],c['length'],c['at']) == (first,count,offset)
        offset += count
    sound, = clips['Audio']
    assert (sound['start'],sound['length'],sound['at']) == (0,offset,0)
    assert offset == receipt['frames']
    if name.endswith('01'):
        moved = OUT / ('다른 위치 '+name)
        moved.mkdir(exist_ok=True)
        assert moved.resolve() == moved
        for item in {c['path'] for part in clips.values() for c in part} | {str(mobile.relative_to(root))}:
            dst = moved / item
            dst.parent.mkdir(parents=True, exist_ok=True)
            assert dst.resolve().is_relative_to(moved)
            if not dst.exists():
                shutil.copyfile(root/item,dst)
            assert digest(dst) == digest(root/item)
        mobile2 = moved / mobile.relative_to(root)
        assert clips == read(mobile2,moved,'otio_json',True)
        (moved/'확인.json').write_text(json.dumps(clips,ensure_ascii=False))
    return dict(run=name,frames=offset,video=len(expected),audio=1,inputs=len({c['digest'] for c in clips['Video']}),
                readers=['otio_json','fcpx_xml','relative'],relocated=name.endswith('01'))

if __name__ == '__main__':
    print(json.dumps([verify(r) for r in sys.argv[1:]],ensure_ascii=False,indent=2))
