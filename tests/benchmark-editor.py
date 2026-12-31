"""Import verified track data from benchmark-exchange into a headless Blender VSE project."""
import json
import sys
from pathlib import Path

import bpy

assert bpy.app.background
case = sys.argv[sys.argv.index('--') + 1]
assert case in ('cut01', 'talk01', 'long01')
folder = Path('_검수/7단계/인계/다른 위치 ' + case).resolve(strict=True)
assert folder.is_relative_to(Path('_검수/7단계').resolve(strict=True))
tracks = json.loads((folder / '확인.json').read_text())
scene = bpy.context.scene
scene.render.fps = 24
scene.render.fps_base = 1
scene.render.resolution_x = 480
scene.render.resolution_y = 854
scene.render.resolution_percentage = 100
scene.frame_start = 1
scene.frame_end = total = int(sum(c['length'] for c in tracks['Video']))
editor = scene.sequence_editor_create()
expected = {}
for kind, clips in tracks.items():
    for index, c in enumerate(clips):
        path = (folder / c['path']).resolve(strict=True)
        assert path.is_file() and path.is_relative_to(folder)
        start, length, at = (int(c[k]) for k in ('start', 'length', 'at'))
        name = kind + str(index)
        args = dict(name=name, filepath=str(path), frame_start=at + 1 - start)
        if kind == 'Video':
            item = editor.strips.new_movie(channel=2, **args)
            assert item.fps == 24
        else:
            item = editor.strips.new_sound(channel=1, **args)
        assert item.content_duration >= start + length, (name, item.content_duration, start, length)
        item.left_handle = at + 1
        item.right_handle = at + 1 + length
        expected[name] = (path, at + 1, at + length + 1, start)
target = folder / '인계.blend'
assert not target.is_symlink()
bpy.ops.wm.save_as_mainfile(filepath=str(target), relative_remap=True)
bpy.ops.wm.open_mainfile(filepath=str(target), load_ui=False, use_scripts=False)
scene = bpy.context.scene
assert (scene.render.resolution_x, scene.render.resolution_y) == (480, 854)
assert (scene.frame_end, scene.render.fps, scene.render.fps_base) == (total, 24, 1)
actual = {}
for item in scene.sequence_editor.strips:
    uri = item.filepath if item.type == 'MOVIE' else item.sound.filepath
    assert uri.startswith('//')
    path = Path(bpy.path.abspath(uri)).resolve(strict=True)
    actual[item.name] = (path, item.left_handle, item.right_handle, item.left_handle_offset)
assert actual == expected, [(k, actual.get(k), v) for k, v in expected.items() if actual.get(k) != v][:2]
points = sorted({1, int(tracks['Video'][0]['length']), int(tracks['Video'][0]['length']) + 1, total})
for frame in points:
    scene.frame_set(frame)
    assert scene.frame_current == frame
    assert sum(1 for _, a, b, _ in actual.values() if a <= frame < b) == 2
report = dict(case=case, editor=bpy.app.version_string, background=True, source='OTIO track bridge',
              reopened=True, clips=len(actual)-1, audio=1, frames=total, checks=points, relative=True)
(folder / '편집기.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
print(json.dumps(report))
