"""14단계 인계 자료를 저장된 편집 원문, 발행 이력, 두 외부 어댑터와 대조한다."""
import hashlib
import json
import os
import re
import shutil
import sqlite3
import stat
import sys
import unicodedata
from contextlib import closing, redirect_stdout
from copy import deepcopy
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from urllib.parse import unquote, urlsplit
from xml.etree import ElementTree

QA = Path(__file__).resolve().parents[1] / "_검수"
LANGS = ("ko", "en", "ja")
MOVE = {"P3-s14mix01", "P3-s14long01"}
LIST, CHECK, MIX = "파일목록.json", "인계점검.json", "편집음성.wav"
BASIC = ("편집.otio", "편집.fcpxml", "이동용.otio")
SCREEN = ("발행화면.otio", "발행화면.fcpxml")


class Mismatch(Exception):
    pass


def check(ok, message):
    if not ok:
        raise Mismatch(message)


def nfc(value):
    return unicodedata.normalize("NFC", str(value))


def folder(path):
    check(stat.S_ISDIR(path.lstat().st_mode) and nfc(path.resolve(strict=True)) == nfc(path),
          "폴더 경계 또는 링크 오류")
    return path


def regular(path):
    folder(path.parent)
    info = path.lstat()
    check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, "일반 파일이 아니거나 링크된 자료")
    return info


def opened(path):
    before = regular(path)
    stream = open(path, "rb", opener=lambda name, flags: os.open(name, flags | os.O_NOFOLLOW | os.O_NONBLOCK))
    after = os.fstat(stream.fileno())
    if not os.path.samestat(before, after) or after.st_nlink != 1 or after.st_size <= 0:
        stream.close()
        raise Mismatch("빈 파일 또는 판독 중 자료 교체")
    return stream


def read(path):
    with opened(path) as stream:
        data = stream.read((32 << 20) + 1)
        check(len(data) <= 32 << 20, "문서 크기 오류")
        return data


def digest(path):
    with opened(path) as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def parse(data):
    def unique(pairs):
        obj = dict(pairs)
        check(len(obj) == len(pairs), "문서에 중복된 항목")
        return obj

    return json.loads(data, object_pairs_hook=unique)


def encode(obj, *, sort=False):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), sort_keys=sort, allow_nan=False).encode()


def same(a, b):
    # JSON 숫자와 참·거짓을 구분하고 배열 순서를 그대로 비교한다.
    return encode(a, sort=True) == encode(b, sort=True)


def trace(base):
    matches = []
    for path in sorted(base.glob("editgive*.json")):
        data = parse(read(path))
        if data.get("ok") is True and data.get("exchange") and data.get("inspection"):
            check(data.get("background", True) is True and not data.get("errors") and
                  data.get("scenario", path.stem) == path.stem, "앱 시험 결과 오류")
            matches.append((data["exchange"], data["inspection"]))
    check(len(matches) == 1, "점검과 인계에 성공한 시험이 한 건이어야 함")
    return matches[0]


def database(base):
    file = base / "studio.sqlite"
    regular(file)
    wal = False
    for suffix in ("-wal", "-shm", "-journal"):
        side = base / (file.name + suffix)
        if side.is_symlink() or side.exists():
            info = regular(side)
            if suffix == "-wal":
                wal = info.st_size > 0
    # WAL에 남은 발행 기록도 읽되 사본에 새 데이터베이스를 만들지 않는다.
    mode = "readonly_shm=1" if wal else "immutable=1"
    return sqlite3.connect(file.as_uri() + "?mode=ro&" + mode, uri=True)


def source(db, project, root, take):
    def audit(kind, target):
        return db.execute("""SELECT artifact_sha256 FROM audit_events
            WHERE project_id=? AND event_type=? AND target_id=? AND actor='human'
            ORDER BY id DESC LIMIT 1""", (project, kind, target)).fetchone()

    camera = db.execute("""SELECT json_extract(v,'$.data'),json_extract(v,'$.proof')
        FROM docs WHERE project_id=? AND k=?""", (project, "camera/" + take)).fetchone()
    if camera:
        raw, proof = camera
        data = parse(raw)
        check(sha(raw.encode()) == proof and audit("timeline_edited", take) == (proof,) and
              data["id"] == take and data["project"] == project and
              0 <= data["start"] < data["end"] <= data["frames"], "촬영 원본 확인 기록 불일치")
        name = data["name"]
        key = "camera-link/" + take
        link = db.execute("SELECT v,rev FROM docs WHERE project_id=? AND k=?", (project, key)).fetchone()
        approval = audit("timeline_edited", key)
        if link or approval:
            check(link and approval == (sha(link[0].encode()),), "촬영 원본 재연결 지문 오류")
            entry = parse(link[0])
            check(entry["proof"] == proof and entry["linkRev"] == link[1], "촬영 원본 재연결 판 오류")
            name = entry["name"]
        rel, route, original = "03_테이크/" + name, "camera", data["hash"]
        first, end = data["start"], data["end"]
        size = data["width"], data["height"]
    else:
        row = db.execute("""SELECT t.file_rel_path,t.adapter_kind,t.file_sha256,t.width,t.height,
                d.v,t.qa_scores_json,v.target_model
            FROM takes t JOIN scenes s ON t.scene_id=s.id JOIN blocks b ON s.block_id=b.id
            JOIN prompt_versions v ON v.id=t.prompt_version_id AND v.scene_id=s.id
            JOIN docs d ON d.project_id=b.project_id AND d.k='proof/'||t.id
            WHERE b.project_id=? AND t.id=? AND t.is_locked=1 AND t.locked_at IS NOT NULL
            AND t.file_sha256=t.locked_sha256 AND t.media_kind='video' AND t.qa_status='passed'""",
                         (project, take)).fetchone()
        check(row, "테이크 채택 또는 잠금 기록 누락")
        rel, route, original, w, h, meta, scores, model = row
        meta, scores, size = parse(meta), parse(scores), (w, h)
        proof = meta["proof"]
        check(meta["id"] == take and meta["hash"] == original and scores["proof"] == proof and
              audit("take_locked", take) == (original,), "테이크 검수 지문 오류")
        end = meta["right"] if (scores.get("range") or {}).get("choice") == "include" else meta["count"]
        first = 12 if re.search(r"(?i)(?:^|[^a-z0-9])(?:kling|클링)(?:[\s_-]*(?:ai|video|v))*[\s_-]*4[._-]5(?!\d)", model) else 0
    check(re.fullmatch(r"03_테이크/[^/\\]+\.mp4", nfc(rel), re.I) and digest(root / rel) == original,
          "테이크 경로 또는 원본 지문 오류")
    return dict(take=take, file=rel, route=route, sha256=original, proof=proof, first=first, end=end), size


def subtitles(edit):
    tracks = {lang: [] for lang in LANGS}
    if edit.get("cues") is None:
        start = 0
        for clip in edit["clips"]:
            stop = start + clip["end"] - clip["start"]
            for lang, text in zip(LANGS, clip["captions"], strict=True):
                if text.strip():
                    tracks[lang].append((start, stop, text.strip()))
            start = stop
    else:
        for cue in sorted(edit["cues"], key=lambda c: c["start"]):
            tracks[cue["lang"]].append((cue["start"], cue["end"], cue["text"]))
    return {lang: lines for lang, lines in tracks.items() if lines}


def srt(lines, frames):
    def clock(frame):
        ms = (frame * 1000 + 12) // 24
        return f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}"

    blocks, previous = [], 0
    for i, (start, end, text) in enumerate(lines, 1):
        check(previous <= start < end <= frames and text.strip(), "자막 범위 또는 문구 오류")
        blocks.append(f"{i}\n{clock(start)} --> {clock(end)}\n{text}\n\n")
        previous = end
    return "".join(blocks).replace("\n", "\r\n").encode()


def report(edit, sizes, tracks):
    size, aspect, burn = edit["size"], edit["aspect"], edit["burn"]
    check(aspect in ("16:9", "9:16", "1:1") and size in (480, 720, 1080) and type(burn) is bool,
          "편집 규격 오류")
    long = (size * 8 + 4) // 9 * 2
    width, height = (long if aspect == "16:9" else size), (long if aspect == "9:16" else size)
    layers = [(o["at"], o["at"] + o["end"] - o["start"]) for o in edit.get("overlays", [])]
    rows, start = [], 0
    for i, clip in enumerate(edit["clips"], 1):
        length = clip["end"] - clip["start"]
        stop = start + length
        languages = [lang for lang, lines in tracks.items()
                     if any(a < stop and start < b for a, b, _ in lines)]
        keys = clip.get("motion", [])
        picture = {
            "position": any(k["x"] or k["y"] for k in keys),
            "scale": any(k["scale"] != 100 for k in keys),
            "rotation": any(k["rotation"] for k in keys),
            "opacity": any(k["opacity"] != 100 for k in keys),
            "speed": length > 2 and len({k["speed"] for k in keys}) > 1,
            "fade": clip.get("fadeIn") or clip.get("fadeOut"),
            "overlay": any(a < stop and start < b for a, b in layers),
            "burn": burn and languages,
        }
        sound = {
            "mute": clip["volume"] == 0,
            "volume": clip["volume"] not in (0, 100),
            "added": clip.get("sound") is not None,
            "patch": clip["patches"],
            "fade": clip.get("audioIn") or clip.get("audioOut"),
        }
        rows.append(dict(cut=i, start=start, end=stop - 1, languages=languages,
                         fit=sizes[clip["take"]] != (width, height),
                         picture=[k for k in picture if picture[k]], sound=[k for k in sound if sound[k]]))
        start = stop
    check(0 < len(rows) <= 512 and 0 < start <= 86400 and all(0 <= a < b <= start for a, b in layers),
          "컷 또는 겹침 범위 오류")
    return dict(frames=start, clips=len(rows), sources=len(sizes), width=width, height=height,
                burn=burn, languages=list(tracks), rows=rows, picture=sum(bool(r["picture"]) for r in rows),
                sound=sum(bool(r["sound"]) for r in rows), captions=sum(bool(r["languages"]) for r in rows),
                fit=sum(r["fit"] for r in rows))


def publication(db, project, receipt, kind, edit, stamp, frames, before=None, ref=None):
    # 같은 영상을 다시 납품해도 인계 직전 발행 번호와 경로가 달라진다.
    number = ref["id"] if ref else None
    row = db.execute("""SELECT * FROM (
        SELECT id,target_id,artifact_sha256,payload_json FROM audit_events
        WHERE project_id=? AND event_type='timeline_exported' AND step_no=6 AND actor='human'
        AND json_extract(payload_json,'$.kind')=? AND (? IS NULL OR id<?) ORDER BY id DESC LIMIT 1
        ) WHERE ? IS NULL OR id=?""", (project, kind, before, before, number, number)).fetchone()
    check(row, "발행 이력 누락")
    number, path, file_hash, raw = row
    data = parse(raw)
    rev = data["rev"]
    prefix, main = ("04_편집/외부편집", BASIC[0]) if kind == "exchange" else ("06_최종/최종", "최종.mp4")
    check(type(rev) is int and rev > 0 and re.fullmatch(
        rf"{prefix}_v{rev:03}_[0-9a-f]{{8}}-[0-9a-f]/{re.escape(main)}", path), "발행 경로 오류")
    check(path == data["file"] and data["stamp"] == stamp and data["frames"] == frames,
          "발행 이력과 저장 원문 불일치")
    data["hash"] = file_hash
    if receipt is not None:
        check(all(same(data[key], receipt[key]) for key in ("file", "hash", "stamp", "rev", "frames", "manifest")),
              "발행 이력과 영수증 불일치")
    check(data["takes"] == [[c["take"], c["start"], c["end"]] for c in edit["clips"]] and
          data["overlayCount"] == len(edit.get("overlays", [])) and
          data["independentCues"] == (None if edit.get("cues") is None else len(edit["cues"])),
          "발행 당시 컷·겹침·자막 불일치")
    if kind == "exchange":
        check(same(data["handoff"], receipt["handoff"]), "점검표 영수증과 감사 기록 불일치")
    elif data.get("timeline") is not None:
        check(same(data["timeline"], edit), "발행 화면 편집 원문 불일치")
    return dict(id=number, rev=rev, hash=file_hash), data


def manifest(root, file, receipt, names, captions):
    directory = folder(root / file.parent)
    raw = read(directory / LIST)
    table = parse(raw)
    check(same(receipt["manifest"], dict(hash=sha(raw), count=len(table))) and
          set(table) == names | captions.keys() and table[file.name]["sha256"] == receipt["hash"] and
          sorted(nfc(p.name) for p in directory.iterdir()) == sorted([*table, LIST]), "발행 파일목록 불일치")
    for name in sorted(table):
        path = directory / name
        check(same(table[name], dict(bytes=regular(path).st_size, sha256=digest(path))),
              "발행 파일 크기 또는 지문 불일치")
        if name in captions:
            check(read(path) == captions[name], "자막 원문 또는 시각 불일치")
    return table


def detail(edit):
    # 상세편집 문서는 저장 원문에서 비어 있는 배열과 기본 페이드 값을 생략한다.
    copy = deepcopy(edit)
    if copy.get("cues") is None:
        copy.pop("cues", None)
    if not copy.get("overlays"):
        copy.pop("overlays", None)
    active = "cues" in copy or "overlays" in copy
    for clip in copy["clips"]:
        for key in ("motion", "fadeIn", "fadeOut", "audioIn", "audioOut"):
            if clip.get(key):
                active = True
            else:
                clip.pop(key, None)
        for item in [clip, *clip["patches"]]:
            item.setdefault("sound", None)
    return copy if active else None


def inspect(db, base, result):
    exchange, inspection = trace(base)
    (project, work), = db.execute("SELECT id,work_dir FROM projects")
    check(nfc(work).startswith(nfc(base) + "/") and ".." not in Path(work).parts, "사본 밖의 회차 경로")
    root = folder(Path(work))
    docs = {key: (parse(raw), rev) for key, raw, rev in db.execute(
        "SELECT k,v,rev FROM docs WHERE project_id=? AND k IN ('production','delivery')", (project,))}
    production, rev = docs["production"]
    delivery, _ = docs["delivery"]
    edit = production["timeline"]
    stamp = sha(encode(edit))
    check(exchange["rev"] == inspection["rev"] == rev, "시험 결과와 현재 편집판 불일치")
    sources, sizes = {}, {}
    for c in edit["clips"] + edit.get("overlays", []):
        take = c["take"]
        if take not in sources:
            sources[take], sizes[take] = source(db, project, root, take)
        check(sources[take]["first"] <= c["start"] < c["end"] <= sources[take]["end"], "승인 범위 밖의 트림")
    tracks = subtitles(edit)
    expected = report(edit, sizes, tracks)
    frames = expected["frames"]
    result.update(frames=frames, clips=expected["clips"])
    captions = {f"자막.{lang}.srt": srt(lines, frames) for lang, lines in tracks.items()}
    check(same(inspection["report"], expected), "점검 응답의 컷별 항목 또는 집계 불일치")
    check(exchange["count"] == len(edit["clips"]) and exchange["captions"] == list(captions) and
          exchange["width"] == expected["width"] and exchange["height"] == expected["height"] and
          exchange["fps"] == 24 and exchange["sound"] == MIX and exchange["xml"] == BASIC[1] and
          exchange["portable"] == BASIC[2], "인계 영수증 규격 불일치")
    exported, event = publication(db, project, exchange, "exchange", edit, stamp, frames)
    file = Path(event["file"])
    handoff = exchange["handoff"]
    screen = handoff["screen"]
    final, movie, unavailable = None, None, "missing"
    receipt = delivery.get("final")
    # 인계 뒤 같은 영상을 재납품하면 현재 인계 영수증이 해제된다. 이 경우만 당시 이력을 사용한다.
    replaced = "exchange" not in delivery and screen is not None
    if replaced:
        newer, current = publication(db, project, receipt, "final", edit, stamp, frames)
        check(receipt and newer["id"] > exported["id"] and newer["hash"] == screen["hash"] and
              same(current["origin"], screen) and same(receipt["origin"], screen), "재납품 원판 불일치")
    else:
        check(exchange == delivery["exchange"], "현재 인계 영수증 불일치")
    if replaced or (receipt and receipt["stamp"] == stamp):
        try:
            ref, issued = publication(db, project, None if replaced else receipt, "final", edit, stamp, frames,
                                      exported["id"], inspection["final"])
            path = Path(issued["file"])
            manifest(root, path, issued, {"최종.mp4"}, captions)
            final, movie, unavailable = ref, path, None
        except (Mismatch, OSError, ValueError, KeyError, TypeError):
            if inspection["unavailable"] != "damaged":
                raise
            unavailable = "damaged"
    token, screen_token = inspection["token"], inspection["screenToken"]
    check(re.fullmatch("[a-f0-9]{64}", token) and same(inspection["final"], final) and
          inspection["unavailable"] == unavailable and
          (screen_token is None if not final else screen_token != token and re.fullmatch("[a-f0-9]{64}", screen_token)),
          "점검 승인 또는 발행 화면 유효성 불일치")
    check(screen is None or same(screen, final), "인계 대상 발행 번호 또는 지문 불일치")
    formats = BASIC + (SCREEN if screen else ())
    names = {*formats, MIX, CHECK}
    extra = detail(edit)
    if extra:
        names.add("상세편집.json")
    table = manifest(root, file, exchange, names, captions)
    directory = root / file.parent
    # macOS에서 DB와 실제 폴더의 한글 정규화가 다를 수 있으므로 절대 URL의 원래 표기로 지문을 계산한다.
    audio, = parse(read(root / file))["tracks"]["children"][1]["children"]
    url = audio["media_references"]["DEFAULT_MEDIA"]["target_url"]
    actual_root = Path(unquote(urlsplit(url).path, errors="strict")).parents[2]
    paths = [[k, sources[k]["file"]] for k in sorted(sources)]
    check(nfc(actual_root) == nfc(root) and sha(encode([str(actual_root), paths])) == exchange["sourcePaths"],
          "회차 원본 위치 지문 불일치")
    check(same(handoff, dict(version=1, screen=screen, hash=table[CHECK]["sha256"])) and
          same(parse(read(directory / CHECK)), dict(version=1, rev=rev, report=expected, screen=screen)),
          "인계점검 문서 또는 지문 불일치")
    if extra:
        saved = parse(read(directory / "상세편집.json"))
        check(saved["fps"] == 24 and same(saved["edit"], extra) and
              same(saved["sources"], [sources[k] for k in sorted(sources)]), "상세편집 또는 원본 목록 불일치")
    output = expected["width"], expected["height"]
    mix = Segment(file.parent / MIX, table[MIX]["sha256"], 0, 0, frames, frames)
    originals, published = [], []
    for clip, row in zip(edit["clips"], expected["rows"], strict=True):
        take, at = clip["take"], row["start"]
        item = sources[take]
        length = clip["end"] - clip["start"]
        originals.append(Segment(Path(item["file"]), item["sha256"], clip["start"], at, length,
                                 item["end"], sizes[take], take))
        if screen:
            published.append(Segment(movie, final["hash"], at, at, length, frames, output))
    return root, file.parent, {name: published if name in SCREEN else originals for name in formats}, mix, output, table


@dataclass(frozen=True)
class Segment:
    file: Path
    hash: str
    start: int
    at: int
    length: int
    available: int
    size: tuple = ()
    take: str | None = None


def verify_xml(text, video, mix, size):
    # 어댑터가 버리는 원음 연결과 겹쳐 놓은 컷의 시각은 XML 원문에서도 확인한다.
    check("<!" not in text.replace("<!DOCTYPE fcpxml>", ""), "허용되지 않은 XML 선언")
    doc = ElementTree.fromstring(text)
    sequence, = doc.findall("project/sequence")
    formats = {f.get("id"): f.attrib for f in doc.findall("resources/format")}
    assets = {a.get("id"): a for a in doc.findall("resources/asset")}

    def dimensions(key):
        fmt = formats[key]
        check(fmt["frameDuration"] == "1/24s", "FCPXML 프레임 속도 오류")
        return int(fmt["width"]), int(fmt["height"])

    def time(node, key):
        value = node.get(key, "")
        check(value.endswith("s"), "FCPXML 시각 단위 오류")
        return Fraction(value[:-1]) * 24

    check(dimensions(sequence.get("format")) == size and time(sequence, "duration") == mix.length and
          time(sequence, "tcStart") == 0 and sequence.get("audioRate") == "48k" and
          sequence.get("audioLayout") == "stereo", "FCPXML 시퀀스 규격 오류")
    spine = sequence.find("spine")
    for i, (node, item) in enumerate(zip(spine, video, strict=True)):
        asset = assets[node.get("ref")]
        check(node.tag == "asset-clip" and node.get("srcEnable") == "video" and
              asset.get("hasVideo") == "1" and asset.get("hasAudio", "0") == "0" and
              time(asset, "start") == 0 and time(asset, "duration") == item.available and
              dimensions(asset.get("format")) == item.size and time(node, "offset") == item.at and
              time(node, "start") == item.start and time(node, "duration") == item.length,
              f"FCPXML {i + 1}번 컷 연결 또는 시각 오류")
        check(len(node) == int(i == 0), "FCPXML 중복 음향 또는 추가 연결")
    audio, = spine[0]
    asset = assets[audio.get("ref")]
    check(audio.get("srcEnable") == "audio" and time(audio, "offset") == video[0].start and
          time(audio, "start") == 0 and time(audio, "duration") == mix.length and
          time(asset, "start") == 0 and time(asset, "duration") == mix.length and
          asset.get("hasVideo") == "0" and asset.get("hasAudio") == "1" and
          asset.get("audioSources") == "1" and asset.get("audioChannels") == "2" and
          asset.get("audioRate") == "48000", "FCPXML 혼합 음향 연결 오류")


def portable(name):
    return name in ("이동용.otio", "발행화면.otio")


def read_tracks(root, path, video, mix, size):
    import opentimelineio as otio

    relative = portable(path.name)
    xml = path.suffix == ".fcpxml"
    text = read(path).decode("utf-8")
    if xml:
        verify_xml(text, video, mix, size)
    else:
        data = parse(text)
        check(same(data["metadata"]["studio"], dict(width=size[0], height=size[1])) and
              data["global_start_time"]["value"] == 0 and data["global_start_time"]["rate"] == 24,
              "OTIO 규격 또는 시작 시각 오류")
        if relative:
            check("file:" not in text.lower() and nfc(root) not in nfc(unquote(text)), "이동 문서에 절대 위치 잔존")
        for track in data["tracks"]["children"]:
            for clip in track["children"]:
                check(list(clip["media_references"]) == ["DEFAULT_MEDIA"] and
                      clip["active_media_reference_key"] == "DEFAULT_MEDIA", "OTIO 중복 또는 비활성 연결")

    sheet = otio.adapters.read_from_string(
        text, adapter_name="fcpx_xml" if xml else "otio_json",
        media_linker_name=otio.media_linker.MediaLinkingPolicy.DoNotLinkMedia,
    )

    def frames(t):
        check(t.rate == 24, "24fps가 아닌 시각")
        return t.value

    check(isinstance(sheet, otio.schema.Timeline) and frames(sheet.duration()) == mix.length and
          len(sheet.tracks) == 2 and {t.kind for t in sheet.tracks} == {"Video", "Audio"} and
          sheet.tracks.enabled and not sheet.tracks.effects and sheet.tracks.source_range is None,
          "영상·소리 트랙 수 또는 전체 길이 오류")
    resolved = set()
    for track in sheet.tracks:
        expected = video if track.kind == "Video" else [mix]
        check(track.enabled and track.source_range is None and not track.effects and
              len(track) == len(expected) and frames(track.duration()) == mix.length, "트랙 구성 또는 길이 오류")
        for i, (clip, item) in enumerate(zip(track, expected, strict=True), 1):
            label = f"{i}번 컷" if item.size else "혼합 음향"
            check(isinstance(clip, otio.schema.Clip) and clip.enabled and not clip.effects and
                  isinstance(clip.media_reference, otio.schema.ExternalReference), label + " 연결 오류")
            ref = clip.media_reference
            uri = urlsplit(ref.target_url)
            # 지문을 확인한 위치와 일치하는 URL만 실제 파일에 대조한다.
            target = root / item.file
            wanted = os.path.relpath(target, path.parent) if relative else str(target)
            decoded = unquote(uri.path, errors="strict")
            check(uri.scheme == ("" if relative else "file") and not (uri.netloc or uri.query or uri.fragment)
                  and nfc(decoded) == nfc(wanted) and not re.search(r"%2f|%5c", uri.path, re.I),
                  label + " 원본 위치 불일치")
            if decoded not in resolved:
                check(os.path.samestat(regular(target), (path.parent / decoded).stat()), label + " 연결 대상 불일치")
                resolved.add(decoded)
            if not xml and item.take:
                meta = clip.metadata["studio"]
                check(meta["take"] == item.take and meta["sha256"] == item.hash, label + " 원본 지문 불일치")
            source_range, parent = clip.source_range, clip.range_in_parent()
            check(frames(source_range.start_time) == item.start and frames(parent.start_time) == item.at and
                  frames(clip.duration()) == frames(source_range.duration) == frames(parent.duration) == item.length and
                  frames(ref.available_range.start_time) == 0 and frames(ref.available_range.duration) == item.available,
                  label + " 트림·배치·길이 불일치")


def relocate(run, root, items):
    # 검증된 상대 문서와 실제 참조 대상만 복제한다. 이전 검증물은 같을 때만 재사용한다.
    destination = QA / "14단계" / "이동검사" / run
    for rel, expected in sorted(items.items()):
        dest = destination / rel
        parent = folder(QA)
        for part in dest.parent.relative_to(QA).parts:
            check(part not in (".", ".."), "이동 위치 오류")
            parent = parent / part
            parent.mkdir(exist_ok=True)
            folder(parent)
        if not dest.exists() and not dest.is_symlink():
            with opened(root / rel) as src, dest.open("xb") as out:
                shutil.copyfileobj(src, out, 1 << 20)
        check(digest(dest) == expected, "이동 사본 지문 불일치")
    return destination


def reason(error):
    return str(error) if isinstance(error, Mismatch) else "자료 누락 또는 판독 오류"


def verify(run, seen):
    valid = re.fullmatch(r"P3-s14[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}", run)
    result = dict(run=run if valid else None, ok=False, frames=0, clips=0, readers=0, moved=0, mismatches=[])
    errors = result["mismatches"]
    try:
        check(valid and run not in seen, "사본 이름 오류 또는 중복")
        seen.add(run)
        base = folder(folder(QA) / ("앱-" + run))
        with closing(database(base)) as db:
            db.executescript("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN;")
            root, directory, documents, mix, size, table = inspect(db, base, result)

        def reopen(where, name, counter):
            try:
                read_tracks(where, where / directory / name, documents[name], mix, size)
                result[counter] += 1
            except Exception as error:
                errors.append(("이동 후 " if counter == "moved" else "") + name + " " + reason(error))

        for name in documents:
            reopen(root, name, "readers")
        if run in MOVE and not errors:
            items = {mix.file: mix.hash}
            for name, segments in documents.items():
                if portable(name):
                    items[directory / name] = table[name]["sha256"]
                    items.update((s.file, s.hash) for s in segments)
            moved = relocate(run, root, items)
            for name in documents:
                if portable(name):
                    reopen(moved, name, "moved")
        result["ok"] = not errors
    except Exception as error:
        errors.append(reason(error))
    return result


if __name__ == "__main__":
    seen = set()
    with redirect_stdout(None):
        results = [verify(name, seen) for name in sys.argv[1:]]
    passed = sum(r["ok"] for r in results)
    ok = bool(results) and passed == len(results)
    print(json.dumps(dict(ok=ok, total=len(results), passed=passed, results=results), ensure_ascii=False))
    sys.exit(0 if ok else 1)
