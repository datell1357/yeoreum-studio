"""0.16.0 화면 밖 수신 시험의 DB, 전달물, 실제 트랙을 독립 대조한다."""
import hashlib
import json
import math
import re
import sqlite3
import statistics
import subprocess
import sys
import unicodedata
import zipfile
from array import array
from contextlib import closing
from functools import lru_cache
from pathlib import Path

import opentimelineio as otio

ROOT = Path(__file__).resolve().parents[1] / "_검수"
QA = ROOT / "16단계"
RUNS = "mix01 mix02 mix03 mix04 mix05 none01 ko01 en01 ja01 koen01 enja01 all01 cross01 legacy01 oldcut01 render01 long01 cancel01 compat01 fresh01 guards02 blocked02 dirty02 empty02 bad02 link02 replace02 race02".split()
REJECT = {"blocked", "dirty", "empty", "link", "bad", "replace", "guards", "cancel"}
STEPS = {"render": "make render done", "long": "long back", "fresh": "new make back",
         "compat": "make back", "link": "bad"}
if not __debug__:
    raise RuntimeError("검증용 assert가 필요합니다.")


def digest(stream):
    h = hashlib.sha256()
    while part := stream.read(1024 * 1024):
        h.update(part)
    return h.hexdigest()


def sha(file):
    assert not file.is_symlink() and file.is_file(), file
    with file.open("rb") as stream:
        return digest(stream)


def decode(movie, frames):
    info = json.loads(subprocess.check_output([
        "ffprobe", "-v", "error", "-of", "json", "-show_streams", movie]))
    v, a = info["streams"]
    assert v["codec_name"] == "h264" and v["avg_frame_rate"] == "24/1"
    assert (a["codec_name"], a["sample_rate"], a["channels"]) == ("aac", "48000", 2)
    assert int(v["nb_frames"]) == frames and abs(float(a["duration"]) - frames/24) < 0.023
    result = subprocess.run([
        "ffmpeg", "-v", "error", "-nostdin", "-xerror", "-threads", "1", "-i", movie,
        "-map", "0:v:0", "-map", "0:a:0", "-progress", "pipe:1", "-nostats", "-f", "null", "-"
    ], capture_output=True, check=True, text=True)
    count = int(re.findall(r"^frame=(\d+)$", result.stdout, re.M)[-1])
    assert not result.stderr and count == frames and "progress=end" in result.stdout
    return dict(decoded=count, width=v["width"], height=v["height"], audioSec=float(a["duration"]))


def compare_render(movie, master, frames):
    report = decode(master, frames)
    match = subprocess.run([
        "ffmpeg", "-nostdin", "-xerror", "-threads", "1", "-i", movie,
        "-threads", "1", "-i", master, "-filter_complex_threads", "1",
        "-filter_complex", "[0:v][1:v]ssim", "-an", "-f", "null", "-"
    ], check=True, capture_output=True, text=True)
    report["ssim"] = float(re.findall(r"All:([\d.]+)", match.stderr)[-1])

    def samples(path):
        return array("h", subprocess.check_output([
            "ffmpeg", "-v", "error", "-nostdin", "-xerror", "-threads", "1", "-i", path,
            "-map", "0:a", "-f", "s16le", "-"
        ]))[:frames*4000]

    x, y = samples(movie), samples(master)
    assert len(x) == len(y) == frames*4000
    energy = lambda seq: sum(n*n for n in seq)
    report["audioSimilarity"] = sum(i*j for i, j in zip(x, y)) / math.sqrt(energy(x)*energy(y))
    report["audioGainDb"] = 10*math.log10(energy(y)/energy(x))
    assert report["ssim"] > .95 and report["audioSimilarity"] > .95, report
    return report


def at_frame(stamp):
    h, m, s, ms = map(int, re.split("[:,]", stamp))
    return round((((h*60+m)*60+s)*1000+ms)*24/1000)


def read_archive(path):
    with zipfile.ZipFile(path) as z:
        assert z.read("version.txt") == b"1.0.0"
        with z.open("media/final.mp4") as stream:
            video = digest(stream)
        t = otio.adapters.read_from_string(
            z.read("content.otio").decode(), adapter_name="otio_json",
            media_linker_name=otio.media_linker.MediaLinkingPolicy.DoNotLinkMedia)
        v, a = t.tracks

        def region(clip):
            assert clip.media_reference.target_url == "media/final.mp4"
            r = clip.source_range
            assert r.start_time.rate == r.duration.rate == 24
            return int(r.start_time.value), int(r.end_time_exclusive().value)

        edits = list(map(region, v))
        assert v.kind == "Video" and a.kind == "Audio" and len(a) == 1
        assert region(a[0]) == (0, edits[-1][1])
        subs = {Path(n).stem: z.read(n) for n in z.namelist() if n.endswith(".srt")}
        cues = []
        for lang, content in subs.items():
            for block in content.decode().replace("\r\n", "\n").strip("\n").split("\n\n"):
                _, times, line = block.split("\n", 2)
                start, end = map(at_frame, times.split(" --> "))
                cues.append((lang, start, end, line))
        return video, edits, cues, subs, dict(t.metadata["studio"])


def verify_edit(db, work, project, event, full):
    def doc(k):
        row = db.execute("select v from docs where project_id=? and k=?", (project, k)).fetchone()
        return json.loads(row[0]) if row else {}

    edit = doc("production")["timeline"]
    src = doc("camera/"+edit["clips"][0]["take"])["data"]
    movie = work / "03_테이크" / src["name"]
    archive = ROOT/"15단계"/"이동검사"/("P3-"+event["archive"])/"발행본.otioz"
    assert sha(archive) == src["received"]["sha256"] == event["sha256"]
    video, cuts, cues, subs, size = read_archive(archive)
    assert video == sha(movie) == src["hash"]
    assert src["project"] == project and src["start"] == 0
    assert src["frames"] == src["end"] == cuts[-1][1] and src["fps"] == 24
    assert [src[k] for k in ("width", "height")] == [size[k] for k in ("width", "height")]
    assert src["received"]["clips"] == len(cuts)
    assert src["received"]["languages"] == [
        dict(lang=lang, count=sum(c[0] == lang for c in cues)) for lang in subs]
    assert not edit["burn"] and not edit.get("overlays")
    assert all(c["take"] == src["id"] and c["volume"] == 100 and not c["sound"]
               and not c["patches"] and not any(c["captions"]) for c in edit["clips"])
    result = dict(cuts=len(cuts), cues=len(cues), frames=src["frames"], sha256=video, languages=list(subs))
    if full:
        result.update(decode(movie, src["frames"]))
    final = doc("delivery").get("final")
    if event["group"] == "render":
        assert final["count"] == 6 and not final["burn"]
        assert cuts[0] == (0, 44)
        cuts[:1] = [(0, 12), (12, 44)]
        cues = [(lang, s, e, "인계 후 수정" if text == "삽입 부분" else text) for lang, s, e, text in cues]
        master = work/final["file"]
        assert sha(master) == final["hash"] and final["frames"] == src["frames"]
        for lang, content in subs.items():
            expected = content.replace("삽입 부분".encode(), "인계 후 수정".encode())
            assert (master.parent/f"자막.{lang}.srt").read_bytes() == expected
        if full:
            result["render"] = compare_render(movie, master, src["frames"])
    else:
        assert not final
    assert cuts == [(c["start"], c["end"]) for c in edit["clips"]]
    assert sorted(cues) == sorted((c["lang"], c["start"], c["end"], c["text"]) for c in edit["cues"])
    return result


def connect(root):
    return closing(sqlite3.connect((root/"studio.sqlite").as_uri()+"?mode=ro", uri=True))


def nfc(t):
    return unicodedata.normalize("NFC", str(t))


@lru_cache(maxsize=2)
def inventory(root):
    return {p.relative_to(root): sha(p) for p in root.rglob("*") if p.is_file()}


def verify_preserved(root, event, full):
    group = event["group"]
    receive = group not in REJECT and group != "compat"
    fresh = group == "fresh"
    prior = ROOT / ("앱-P3-"+event["from"])
    with connect(root) as db, connect(prior) as base:
        assert db.execute("pragma integrity_check").fetchone()[0] == "ok"
        assert not db.execute("pragma foreign_key_check").fetchall()
        old, old_path = base.execute("select id,work_dir from projects").fetchone()
        selected, = db.execute("select json_extract(config_json,'$.prefs.project') from profiles where is_active=1").fetchone()
        paths = {k: Path(v) for k, v in db.execute("select id,work_dir from projects")}
        assert len(paths) == 1+int(fresh) and (selected != old) == fresh
        assert all(nfc(p.resolve()).startswith(nfc(root)+"/") for p in paths.values())
        work = paths[selected]
        prior_files = inventory(Path(old_path))
        for rel, value in prior_files.items():
            assert sha(paths[old]/rel) == value, rel
        before = list(base.execute("select * from audit_events order by id"))
        after = list(db.execute("select * from audit_events order by id"))
        assert len(before) == event["baseAudit"] and after[:len(before)] == before
        extra = after[len(before):]
        for table in ("takes", "prompt_versions"):
            for row in base.execute(f"select * from {table}"):
                assert db.execute(f"select * from {table} where id=?", (row[0],)).fetchone() == row
        graph = "select graph_json from canvas_boards where project_id=?"
        assert db.execute(graph, (old,)).fetchall() == base.execute(graph, (old,)).fetchall()
        for k, v, rev in base.execute("select k,v,rev from docs where project_id=?", (old,)):
            current, now = db.execute("select v,rev from docs where project_id=? and k=?", (old, k)).fetchone()
            start, end = json.loads(v), json.loads(current)
            if k == "production" and not fresh and group not in ("blocked", "compat"):
                start.pop("timeline", None)
                if receive:
                    end.pop("timeline")
                    rev += 2 if group == "render" else 1
            if k == "delivery" and group == "compat":
                sent = end.pop("portable")
                assert sent["file"] == extra[0][5] and sent["hash"] == extra[0][8]
                assert sent["bundle"]["final"]["hash"] == start["final"]["hash"]
                rev += 1
            if k == "delivery" and receive and not fresh:
                assert now > rev and (group == "render" or end == {})
                continue
            assert (start, rev) == (end, now), (group, k)
        take_count, locked = db.execute("select count(*),sum(is_locked) from takes").fetchone()
        assert (take_count, locked) == (3, 3)
        received = list(db.execute("select k from docs where k like 'camera/%' and json_type(v,'$.data.received')='object'"))
        actual = list((work/"03_테이크").glob("인계영상_*.mp4"))
        assert len(received) == len(actual) == int(receive)
        assert not any(p.name.startswith((".edit-", ".receive-")) for p in work.rglob("*"))
        result = dict(group=group, oldFiles=len(prior_files), priorEvents=len(before), locks=locked,
                      newEvents=len(extra), registrations=len(received))
        if group == "compat":
            assert len(extra) == 1 and extra[0][4] == "timeline_exported"
            bundle = work / extra[0][5]
            assert sha(bundle) == extra[0][8]
            assert read_archive(bundle)[0] == json.loads(extra[0][7])["bundle"]["final"]["hash"]
            result["sentBytes"] = bundle.stat().st_size
            return result
        incoming = work/"03_테이크"/"받은파일.otioz"
        if group == "link":
            assert incoming.is_symlink() and sha(incoming.resolve()) == event["sha256"]
        elif group == "empty":
            assert not incoming.exists()
        elif receive and group != "race":
            assert not incoming.exists() and sha(root/"받은파일.otioz") == event["sha256"]
        else:
            assert sha(incoming) == event.get("replacementSha256", event["sha256"])
        if not receive:
            assert not extra
            assert list(db.execute("select k,rev from docs order by k")) == list(base.execute("select k,rev from docs order by k"))
            delta = {nfc(p.relative_to(work)) for p in work.rglob("*") if p.is_file() and p.relative_to(work) not in prior_files}
            want = set() if group == "empty" else {"03_테이크/받은파일.otioz"}
            if group == "guards":
                want.add("03_테이크/추가파일.otioz")
                assert sha(work/"03_테이크"/"추가파일.otioz") == sha(
                    ROOT/"15단계"/"이동검사"/"P3-s15all01"/"발행본.otioz")
            assert delta == want, (group, delta)
        else:
            assert len(extra) == 2+int(fresh)+2*int(group == "render")
            for row in extra[int(fresh):int(fresh)+2]:
                assert row[1] == selected and row[4] == "timeline_edited"
                assert "received" in json.loads(row[7]) and "/Users/" not in row[7] and '"text"' not in row[7]
            result.update(verify_edit(db, work, selected, event, full))
        return result


def collect(name, history, full):
    run = "P3-s16"+name
    root = ROOT / ("앱-"+run)
    events = [e for e in history if e["run"] == run]
    assert events, name
    group = events[0]["group"]
    steps = STEPS.get(group, group if group in REJECT or group == "race" else "make back")
    prefix = "editpack" if group == "compat" else "editget"
    assert [e["scenario"] for e in events] == [prefix+step for step in steps.split()], name
    for e in events:
        kind = e["scenario"]
        trace = json.loads((root/(kind+".json")).read_text())
        assert e["ok"] and e["status"] == 0 and e["group"] == group
        assert trace["background"] and trace["ok"] and not trace["errors"]
        assert e["checks"] == len(trace["checks"])
        assert "검증 격리 1 · {{-12000," in (QA/f"{run}-{kind}.log").read_text()
        for s in trace["screens"]:
            assert s["window"] == e["size"] and not s["overflow"] and s["outer"] == [0, 0], (name, s)
            assert (root/(s["label"]+".png")).stat().st_size > 1000
        if group == "fresh" and kind == "editgetmake":
            assert trace["fresh"]
    result = verify_preserved(root, events[0], full)
    if group == "render":
        timing = json.loads((root/"editgetrender.json").read_text())["timings"]
        assert len(timing) == 1 and timing[0]["frames"] == result["frames"]
        result["renderMs"] = timing[0]["ms"]
    result.update(name=name, launches=len(events), checks=sum(e["checks"] for e in events),
                  screens=sum(len(e["screens"]) for e in events))
    return result


def main():
    history = [json.loads(line) for line in (QA/"실행이력.jsonl").read_text().splitlines()]
    names = sys.argv[1:] or RUNS
    assert all(re.fullmatch("[a-z0-9]+", name) for name in names)
    results = [collect(name, history, not sys.argv[1:]) for name in names]
    selected = [e for e in history if e["run"][6:] in names]
    totals = {k: sum(r.get(k, 0) for r in results) for k in
              ("launches", "screens", "checks", "registrations", "cuts", "cues", "decoded", "oldFiles", "priorEvents", "locks")}
    combos = sorted({",".join(r["languages"]) for r in results if r.get("languages") is not None})
    if names == RUNS:
        assert len(combos) == 8 and totals["registrations"] == 19
    times = {}
    for field in ("inspectMs", "saveMs", "seekMs"):
        values = [e[field] for e in selected if e["group"] == "mix" and field in e]
        if values:
            times[field] = dict(n=len(values), low=min(values), median=statistics.median(values), high=max(values))
    print(json.dumps(dict(full=not sys.argv[1:], runs=results, totals=totals, languages=combos,
                          launches=len(history), failures=[e["run"] for e in history if not e["ok"]],
                          times=times, events=selected), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
