"""Verify external editorial interchange. Only parses the isolated timeline export."""
import hashlib
import json
import re
import sys
import unicodedata
from importlib.metadata import version
from pathlib import Path
from urllib.parse import unquote, urlsplit

import opentimelineio as otio


def nfc(text):
    return unicodedata.normalize("NFC", text)


def verify(run):
    assert re.fullmatch("P3-[a-z0-9_-]{1,32}", run)
    root = Path("_검수").resolve()
    base = (root / ("앱-" + run)).resolve(strict=True)
    assert base.parent == root
    receipt = json.loads((base / "editcheck.json").read_text())
    assert receipt["ok"] and receipt["background"]
    episode = base / "봄날 작업실/작품/01_파도_우체국/01화"
    target = (episode / receipt["delivery"]["exchange"]["file"]).resolve(strict=True)
    assert target.is_relative_to((episode / "04_편집").resolve(strict=True))
    sources = json.loads((base / "입력자료.json").read_text())["movies"]
    assert len(sources) == 3 and receipt["delivery"]["exchange"]["frames"] == 164
    table = [(12, 44, 0), (0, 72, 44), (0, 48, 116)]
    results = {}
    for kind, ext in [("otio_json", ".otio"), ("fcpx_xml", ".fcpxml")]:
        timeline = otio.adapters.read_from_file(str(target.with_suffix(ext)), adapter_name=kind)
        assert isinstance(timeline, otio.schema.Timeline)
        assert nfc(timeline.name) == "파도 우체국 01화"
        assert len(timeline.tracks) == 2
        assert timeline.duration().rate == 24 and timeline.duration().value == 164
        rows = {}
        for track in timeline.tracks:
            video = track.kind == otio.schema.TrackKind.Video
            assert video or track.kind == otio.schema.TrackKind.Audio
            assert len(track) == (3 if video else 1)
            assert track.duration().rescaled_to(24).value == 164
            assert track.kind not in rows
            checks = []
            for i, clip in enumerate(track):
                assert isinstance(clip, otio.schema.Clip)
                expected = (episode / "03_테이크" / sources[i]["name"] if video
                            else target.with_name("편집음성.wav"))
                uri = urlsplit(clip.media_reference.target_url)
                assert uri.scheme == "file" and not uri.netloc and not uri.query and not uri.fragment
                path = Path(unquote(uri.path, errors="strict")).resolve(strict=True)
                assert path == expected.resolve(strict=True) and path.is_file()
                digest = hashlib.sha256(path.read_bytes()).hexdigest()
                if video:
                    assert digest == sources[i]["hash"]
                actual = (clip.source_range.start_time, clip.duration(), clip.range_in_parent().start_time)
                expected_frames = table[i] if video else (0, 164, 0)
                assert all(v.rescaled_to(24).value == f for v, f in zip(actual, expected_frames))
                assert clip.source_range.duration.rate == 24
                checks.append(dict(source=nfc(path.name), sha256=digest, start=expected_frames[0],
                                   frames=expected_frames[1], offset=expected_frames[2]))
            rows[track.kind] = checks
        results[kind] = rows
    assert results["otio_json"] == results["fcpx_xml"]
    return dict(run=run, frames=164, fps=24, versions={
        lib: version(lib) for lib in ["opentimelineio", "otio-fcpx-xml-adapter"]
    }, readers=results)


if __name__ == "__main__":
    print(json.dumps(verify(sys.argv[1]), ensure_ascii=False, indent=2))
