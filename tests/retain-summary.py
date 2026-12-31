"""검수 사본만 읽어 편집판, 발행 이력, 파일과 실제 프레임을 대조한다."""
import json
import math
import re
import statistics
import subprocess
import sys
from array import array
from copy import deepcopy
from pathlib import Path
from runpy import run_path

helpers = run_path(str(Path(__file__).with_name("receive-summary.py")))
ROOT, sha, decode, connect, nfc, inventory, read_archive = (
    helpers[k] for k in ("ROOT", "sha", "decode", "connect", "nfc", "inventory", "read_archive"))
QA = ROOT/"17단계"
RUNS = "split11 split12 split13 split14 split15 audio11 trim11 burn11 send11 guards11 bad11 race11 cancel11 long11 sound11 repeat11 simple11".split()
REJECT = {"cancel", "bad", "guards"}


def packets(path):
    data = subprocess.check_output([
        "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_packets", "-show_entries",
        "packet=pts_time,dts_time,duration_time,size,flags,data_hash", "-show_data_hash",
        "sha256", "-of", "compact", path])
    lines = data.splitlines()
    assert all(b"data_hash=SHA256:" in line and b"pts_time=" in line and b"dts_time=" in line for line in lines)
    return lines


def pcm(movie, start, end):
    data = subprocess.check_output([
        "ffmpeg", "-nostdin", "-v", "error", "-xerror", "-threads", "1", "-ss",
        f"{start/24:.9f}", "-i", movie, "-map", "0:a:0", "-t", f"{(end-start)/24:.9f}",
        "-f", "s16le", "-"])
    out = array("h", data)
    assert len(out) == (end-start)*4000, len(out)
    return out


def rms(x):
    return math.sqrt(sum(i*i for i in x)/len(x))


def compare_mix(src, movie, clip, frames):
    left, right = clip["start"], clip["end"]
    lines = packets(src)
    assert lines == packets(movie) and len(lines) == frames
    # 1.5 seconds on both sides, aligned to the same decoded sample positions.
    pad = 36
    x, y = [pcm(m, left-pad, right+pad) for m in (src, movie)]
    a, b = pad*4000, (pad+right-left)*4000
    detail = dict(packets=len(lines), muted=[left, right])
    for key, u, v in (("before", 4000, a-4000), ("inside", a+4000, b-4000), ("after", b+4000, len(x)-4000)):
        r, s = x[u:v], y[u:v]
        old, new = rms(r), rms(s)
        stats = dict(sourceRms=round(old, 3), outputRms=round(new, 3))
        if key == "inside":
            assert old > 100 and new < 3, stats
        elif old > 5:
            corr = sum(m*n for m, n in zip(r, s))/(len(r)*old*new)
            stats.update(correlation=round(corr, 6), db=round(20*math.log10(new/old), 4))
            assert corr > .95 and abs(stats["db"]) < 1, stats
        else:
            assert new < 5, stats
        detail[key] = stats
    for label, i in (("start", a), ("end", b)):
        detail[label] = [round(rms(y[j:j+4000]), 2) for j in (i-8000, i-4000, i, i+4000)]
        assert detail[label][3 if label == "start" else 0] < 3
    if frames > 43000:
        # Include active regions on both sides even if the preceding cut ends in silence.
        samples = []
        for at in (24, 10800, left-144, right, 32400, frames-60):
            x, y = [pcm(m, at, at+24) for m in (src, movie)]
            window = x[8000:-8000]
            if rms(window) <= 5:
                samples.append(dict(frame=at, quiet=True, outputRms=round(rms(y[8000:-8000]), 3)))
                assert samples[-1]["outputRms"] < 5
                continue
            def score(shift):
                sample = y[8000+shift:-8000+shift]
                return sum(a*b for a, b in zip(window, sample))/(len(window)*rms(window)*rms(sample))
            at_zero = score(0)
            assert at_zero > .95 and at_zero > max(score(-4000), score(4000)), (at, at_zero)
            samples.append(dict(frame=at, correlation=round(at_zero, 6), aligned=True))
        assert sum(s.get("aligned", False) for s in samples) >= 5
        detail["sync"] = samples
    return detail


def image_check(src, movie, timeline, frames):
    trim = int(not timeline["burn"])
    data = subprocess.check_output([
        "ffmpeg", "-nostdin", "-v", "error", "-xerror", "-threads", "1", "-i", src,
        "-threads", "1", "-i", movie, "-filter_complex_threads", "1", "-filter_complex",
        f"[0:v]trim=start_frame={trim},setpts=PTS-STARTPTS[v];[v][1:v]ssim=stats_file=-",
        "-an", "-f", "null", "-"], text=True)
    scores = [float(n) for n in re.findall(r"All:([\d.]+)", data)]
    assert len(scores) == frames and statistics.mean(scores) > .9
    if trim:
        return dict(alignedSsim=statistics.mean(scores))
    marked = {i for c in timeline["cues"] for i in range(c["start"], c["end"])}
    on = statistics.mean(s for i, s in enumerate(scores) if i in marked)
    off = statistics.mean(s for i, s in enumerate(scores) if i not in marked)
    assert off > on, (on, off)
    return dict(marked=len(marked), captionSsim=on, otherSsim=off)


def srt(cues, lang):
    def clock(frame):
        seconds, ms = divmod((frame*1000+12)//24, 1000)
        return f"{seconds//3600:02}:{seconds//60%60:02}:{seconds%60:02},{ms:03}"
    lines = sorted((c["start"], c["end"], c["text"]) for c in cues if c["lang"] == lang)
    return "".join(f"{i}\r\n{clock(a)} --> {clock(b)}\r\n{s}\r\n\r\n"
                   for i, (a, b, s) in enumerate(lines, 1)).encode()


def expected(original, group):
    t = deepcopy(original)
    clips = t["clips"]
    if group in ("split", "send"):
        clips[:1] = [dict(clips[0], end=12), dict(clips[0], start=12)]
        next(c for c in t["cues"] if c["lang"] == "ko")["text"] = "인계 후 수정"
    if group == "long":
        t["cues"] = [dict(start=21600, end=21648, text="중간 점검", lang="ko")]
    if group in ("sound", "audio"):
        clips[150 if group == "sound" else 2]["volume"] = 0
    if group == "burn":
        t["burn"] = True
    if group == "trim":
        clips[0]["start"] = 1
    return t


def docs(db):
    return {k: (json.loads(v), r) for k, v, r in db.execute("select k,v,rev from docs")}


def inspect(root, run, trace):
    group = run["group"]
    prior = ROOT/("앱-P3-"+run["from"])
    with connect(root) as db, connect(prior) as old:
        assert db.execute("pragma integrity_check").fetchone() == ("ok",)
        assert not db.execute("pragma foreign_key_check").fetchall()
        (project, directory), = db.execute("select id,work_dir from projects")
        (prev, base), = old.execute("select id,work_dir from projects")
        work = Path(directory)
        assert project == prev and nfc(work.resolve()).startswith(nfc(root)+"/")
        for query in ("select * from takes order by id", "select * from prompt_versions order by id",
                      "select graph_json from canvas_boards"):
            assert list(old.execute(query)) == list(db.execute(query))
        assert db.execute("select count(*),sum(is_locked) from takes").fetchone() == (3, 3)
        audit = "select * from audit_events order by id"
        prior_log, after = list(old.execute(audit)), list(db.execute(audit))
        assert after[:len(prior_log)] == prior_log and len(prior_log) == run["baseAudit"]
        extra = after[len(prior_log):]
        base_docs, now = docs(old), docs(db)
    plan, rev = base_docs["production"]
    assert rev == run["baseRev"]
    edit = expected(plan["timeline"], group)
    changed = edit != plan["timeline"]
    rev += int(changed)
    before_delivery = base_docs["delivery"]
    base_docs["production"] = (dict(plan, timeline=edit), rev)
    delivery, number = now["delivery"]
    if group not in REJECT:
        assert number > before_delivery[1]
        base_docs["delivery"] = now["delivery"]
    assert now == base_docs, [k for k in set(now) | set(base_docs) if now.get(k) != base_docs.get(k)]
    src = now["camera/"+run["source"]][0]["data"]
    assert src["hash"] == run["sha256"] and src["received"]["sha256"] == run["archive"]
    source = work/"03_테이크"/src["name"]
    baseline = inventory(Path(base))
    before = {nfc(k): v for k, v in baseline.items()}
    if group == "bad":
        name = nfc(source.relative_to(work))
        assert before[name] != run["damagedSha256"]
        before[name] = run["damagedSha256"]
    after = {nfc(k): v for k, v in inventory(work).items()}
    assert before.items() <= after.items(), before.keys()-after.keys()
    assert not any(p.name.startswith((".edit-", ".receive-")) for p in work.rglob("*"))
    folders = {nfc(p.relative_to(work)) for p in work.rglob("*") if p.is_dir()}
    original = {nfc(p.relative_to(base)) for p in Path(base).rglob("*") if p.is_dir()}
    added = after.keys()-before.keys()
    report = dict(group=group, existing=len(before), added=len(added), locked=3,
                  priorEvents=len(prior_log), newEvents=len(extra))
    if group in REJECT:
        assert not extra and not added and folders == original
        return report

    assert sha(source) == src["hash"] and not any(delivery.get(k) for k in ("listen", "verify", "evidence"))
    assert bool(delivery.get("portable")) == (group == "send")
    if changed:
        saved = extra.pop(0)
        assert saved[4] == "timeline_edited" and json.loads(saved[7])["rev"] == rev
    actions = ["final"]
    if group in ("send", "repeat"):
        actions.append("portable")
    if group == "repeat":
        actions.append("final")
    assert [e[4] for e in extra] == ["timeline_exported"]*len(actions)
    assert [json.loads(e[7])["kind"] for e in extra] == actions
    mode = {"audio": "video", "sound": "video", "burn": "render", "trim": "render"}.get(group, "master")
    receipt = None if mode == "render" else dict(mode=mode, source=src["id"], sha256=src["hash"],
                                                  archive=src["received"]["sha256"])
    cuts, cues = edit["clips"], edit["cues"]
    frames = sum(c["end"]-c["start"] for c in cuts)
    sides = {lang: srt(cues, lang) for lang in ("ko", "en", "ja") if any(c["lang"] == lang for c in cues)}
    final = delivery["final"]
    assert final == trace["output"] and not final.get("origin") and final.get("retained") == receipt
    assert final["frames"] == frames and final["count"] == len(cuts) and final["rev"] == rev
    assert final["burn"] == edit["burn"] and final["captions"] == [f"자막.{k}.srt" for k in sides]
    assert (final["hash"] == src["hash"]) == (mode == "master")
    report.update(mode=mode, hash=final["hash"], clips=len(cuts), cues=len(cues), languages=list(sides),
                  outputs=actions.count("final"), frames=frames)
    expected_paths, dirs = set(), set()
    for i, event in enumerate(extra):
        target = work/event[5]
        value = json.loads(event[7])
        assert sha(target) == event[8] and value["file"] == event[5] and value["rev"] == rev
        if actions[i] == "portable":
            assert nfc(target.relative_to(work)).startswith("04_편집/이동인계_")
            assert target.suffix == ".otioz"
            video, regions, text, subtitles, size = read_archive(target)
            assert video == final["hash"] == value["bundle"]["final"]["hash"]
            assert regions == [(c["start"], c["end"]) for c in cuts]
            sent = sides if group == "send" else {}
            assert subtitles == sent
            assert sorted(text) == sorted((c["lang"], c["start"], c["end"], c["text"])
                                          for c in cues if c["lang"] in sent)
            assert value["bundle"]["final"]["id"] == extra[i-1][0]
            manifest = target.parent/"파일목록.json"
            assert value["manifest"] == dict(hash=sha(manifest), count=1)
            assert json.loads(manifest.read_text()) == {nfc(target.name): dict(bytes=target.stat().st_size, sha256=sha(target))}
            if group == "send":
                assert delivery["portable"]["file"] == event[5] and delivery["portable"]["hash"] == event[8]
            expected_paths.update(nfc(f.relative_to(work)) for f in (target, manifest))
            dirs.add(nfc(target.parent.relative_to(work)))
            report.update(portableBytes=target.stat().st_size, sentCues=len(text))
            continue
        assert nfc(target.relative_to(work)).startswith("06_최종/")
        record = trace["first"] if i == 0 and group == "repeat" else final
        assert event[5] == record["file"] and event[8] == record["hash"] == final["hash"]
        assert value["timeline"] == edit and value.get("retained") == receipt and not value.get("origin")
        assert value["stamp"] == record["stamp"] and value["frames"] == frames
        assert record.get("retained") == receipt
        folder = target.parent
        dirs.add(nfc(folder.relative_to(work)))
        for lang, content in sides.items():
            assert (folder/f"자막.{lang}.srt").read_bytes() == content
        path = folder/"파일목록.json"
        assert value["manifest"] == record["manifest"] == dict(hash=sha(path), count=len(sides)+1)
        files = [target]+[folder/k for k in final["captions"]]
        assert json.loads(path.read_text()) == {nfc(f.name): dict(bytes=f.stat().st_size, sha256=sha(f)) for f in files}
        expected_paths.update(nfc(f.relative_to(work)) for f in [path]+files)
        if mode == "video":
            report.update(compare_mix(source, target, next(c for c in cuts if not c["volume"]), frames))
        if mode == "render":
            report.update(image_check(source, target, edit, frames))
        actual = decode(target, frames)
        assert (actual["width"], actual["height"]) == (src["width"], src["height"])
        report["decoded"] = report.get("decoded", 0)+actual.pop("decoded")
        report.update(actual)
    assert added == expected_paths, added ^ expected_paths
    assert folders == original | dirs, folders ^ (original | dirs)
    return report


def collect(name, history):
    run = "P3-s17"+name
    events = [e for e in history if e["run"] == run]
    assert events, name
    group = events[0]["group"]
    root = ROOT/("앱-"+run)
    steps = [group] if group in REJECT or group == "race" else [group, "back"]
    if group == "send":
        steps = ["split", "send", "back"]
    assert [e["scenario"] for e in events] == ["editkeep"+s for s in steps], name
    first = None
    for e in events:
        kind = e["scenario"]
        trace = json.loads((root/(kind+".json")).read_text())
        assert e["ok"] and e["status"] == 0 and e["background"] and e["group"] == group
        assert trace["ok"] and trace["background"] and not trace["errors"] and e["checks"] == len(trace["checks"])
        assert "검증 격리 1 · {{-12000," in (QA/f"{run}-{kind}.log").read_text()
        for s in trace.get("screens", []):
            assert s["window"] == e["size"] and not s["overflow"] and s["outer"] == [0, 0], (name, s)
            assert (root/(s["label"]+".png")).stat().st_size > 1000
        if first is None:
            first = trace
        else:
            assert first["output"] == trace["output"]
        if kind == "editkeepback":
            assert abs(trace["endTime"]*24-trace["frames"]+1) < 1.1
    result = inspect(root, events[0], first)
    result.update(run=name, launches=len(events), screens=sum(len(e["screens"]) for e in events),
                  checks=sum(e["checks"] for e in events))
    for e in events:
        for k in ("renderMs", "seekMs", "sendMs"):
            if k in e:
                result[k] = e[k]
    if trace.get("endTime") is not None:
        result["lastSec"] = trace["endTime"]
    return result


def main():
    history = list(map(json.loads, (QA/"실행이력.jsonl").read_text().splitlines()))
    names = sys.argv[1:] or RUNS
    rows = []
    for name in names:
        assert re.fullmatch("[a-z0-9]+", name)
        print(name, file=sys.stderr, flush=True)
        rows.append(collect(name, history))
    totals = {k: sum(r.get(k, 0) for r in rows) for k in (
        "launches", "screens", "checks", "existing", "locked", "added", "priorEvents", "newEvents",
        "outputs", "decoded", "packets")}
    split = [r["renderMs"] for r in rows if r["group"] == "split"]
    timing = dict(n=len(split), low=min(split), median=statistics.median(split), high=max(split)) if split else {}
    other = [e for e in history if e["run"][6:] not in names]
    if not sys.argv[1:]:
        app = (QA/"시험앱.sha256").read_text().split()[0]
        assert all(e.get("appSha256") == app for e in history if e["run"][6:] in names)
        assert totals["launches"] == 31 and len(split) == 5 and totals["outputs"] == 15
    print(json.dumps(dict(runs=rows, totals=totals, splitMs=timing, launches=len(history),
                          other=other, failures=[e["run"] for e in history if not e["ok"]]),
                     ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
