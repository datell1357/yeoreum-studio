"""15단계 한 파일 인계 판독. 앱과 독립적으로 발행 기록과 실제 OTIOZ를 대조한다."""
import hashlib
import json
import os
import re
import shutil
import sqlite3
import stat
import struct
import sys
import unicodedata
import zipfile
from contextlib import closing, redirect_stdout
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory

QA = Path(__file__).resolve().parents[1] / "_검수"
LANGS = ("ko", "en", "ja")
LIST, MOVIE, PACKAGE = "파일목록.json", "최종.mp4", "발행본.otioz"
VERSION, CONTENT, MEDIA = "version.txt", "content.otio", "media/final.mp4"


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
    for path in sorted(base.glob("editpack*.json")):
        data = parse(read(path))
        if (data.get("ok") is True and isinstance(data.get("portable"), dict) and
                isinstance(data.get("inspection"), dict) and isinstance(data.get("selected"), list)):
            check(data.get("background", True) is True and not data.get("errors") and
                  data.get("scenario", path.stem) == path.stem, "앱 시험 결과 오류")
            matches.append((data["portable"], data["inspection"], data["selected"]))
    check(len(matches) == 1, "점검과 한 파일 인계에 성공한 시험이 한 건이어야 함")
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


@dataclass
class Plan:
    rev: int
    edit: dict
    stamp: str
    cuts: list
    frames: int
    width: int
    height: int
    captions: dict


def plan(production, rev):
    edit = production["timeline"]
    size, aspect = edit["size"], edit["aspect"]
    check(aspect in ("16:9", "9:16", "1:1") and size in (480, 720, 1080) and type(edit["burn"]) is bool,
          "편집 규격 오류")
    long = (size * 8 + 4) // 9 * 2
    width, height = (long if aspect == "16:9" else size), (long if aspect == "9:16" else size)
    cuts, frames = [], 0
    for c in edit["clips"]:
        check(type(c["start"]) is type(c["end"]) is int and 0 <= c["start"] < c["end"] <= 14400,
              "원문 트림 범위 오류")
        length = c["end"] - c["start"]
        cuts.append((frames, length))
        frames += length
    check(0 < len(cuts) <= 512 and frames <= 86400, "원문 컷 수 또는 전체 길이 오류")
    captions = {lang: srt(lines, frames) for lang, lines in subtitles(edit).items()}
    return Plan(rev, edit, sha(encode(edit)), cuts, frames, width, height, captions)


def publication(db, project, p, kind, before=None):
    # 같은 지문의 재납품도 따로 식별한다. 묶음 발행 뒤에 생긴 최종본은 대상에서 제외한다.
    row = db.execute("""SELECT id,target_id,artifact_sha256,payload_json FROM audit_events
        WHERE project_id=? AND step_no=6 AND actor='human' AND event_type='timeline_exported'
        AND json_extract(payload_json,'$.kind')=? AND (? IS NULL OR id<?) ORDER BY id DESC LIMIT 1""",
                     (project, kind, before, before)).fetchone()
    check(row, "발행 이력 누락")
    number, path, file_hash, raw = row
    data = parse(raw)
    rev = data["rev"]
    check(type(rev) is int and rev > 0 and path == data["file"] and re.fullmatch("[a-f0-9]{64}", file_hash),
          "발행 번호·경로·지문 오류")
    slot, name = ("06_최종/최종", MOVIE) if kind == "final" else ("04_편집/이동인계", PACKAGE)
    check(re.fullmatch(rf"{slot}_v{rev:03}_[0-9a-f]{{8}}-[0-9a-f]/{re.escape(name)}", path), "발행 경로 오류")
    edit = p.edit
    # 6단계 발행 기록에는 겹침과 독립 자막 집계가 없다. 두 기능이 없는 편집 원문만 해당한다.
    legacy = (kind == "final" and "timeline" not in data and "overlayCount" not in data and
              "independentCues" not in data and not edit.get("overlays") and edit.get("cues") is None)
    check(data["stamp"] == p.stamp and data["frames"] == p.frames and
          same(data["takes"], [[c["take"], c["start"], c["end"]] for c in edit["clips"]]) and
          (legacy or (data["overlayCount"] == len(edit.get("overlays", [])) and
                      data["independentCues"] == (None if edit.get("cues") is None else len(edit["cues"])))),
          "발행 당시 편집 지문·컷·자막 불일치")
    if data.get("timeline") is not None:
        check(same(data["timeline"], edit), "최종 발행 당시 편집 원문 불일치")
    data.update(id=number, hash=file_hash)
    return data


def reference(event):
    return {key: event[key] for key in ("id", "rev", "hash")}


def receipt_matches(receipt, event):
    check(all(same(receipt[k], event[k]) for k in ("file", "rev", "hash", "frames", "stamp", "manifest")),
          "발행 영수증과 감사 기록 불일치")


def manifest(root, event, captions):
    path = root / event["file"]
    directory = folder(path.parent)
    raw = read(directory / LIST)
    table = parse(raw)
    check(same(event["manifest"], dict(hash=sha(raw), count=len(table))) and
          set(table) == {path.name, *captions} and table[path.name]["sha256"] == event["hash"] and
          sorted(nfc(p.name) for p in directory.iterdir()) == sorted([*table, LIST]), "발행 파일목록 불일치")
    for name in sorted(table):
        item = directory / name
        check(same(table[name], dict(bytes=regular(item).st_size, sha256=digest(item))),
              "발행 실파일 크기 또는 지문 불일치")
        if name in captions:
            check(read(item) == captions[name], "발행 자막 원문 또는 시각 불일치")
    return path, table[path.name]["bytes"]


def selection(lang_list, available):
    check(type(lang_list) is list and lang_list == [k for k in available if k in lang_list],
          "선택 언어 누락·중복 또는 순서 오류")
    return tuple(lang_list)


def check_inspection(p, inspection, final, selected, estimate, base_bytes):
    check(same({k: v for k, v in inspection.items() if k != "options"},
               dict(rev=p.rev, frames=p.frames, clips=len(p.cuts), width=p.width, height=p.height,
                    burned=p.edit["burn"] and bool(p.captions), final=reference(final), unavailable=None)),
          "점검 응답의 발행본·규격·자막 상태 불일치")
    options = inspection["options"]
    languages = list(p.captions)
    check(type(options) is list and len(options) == 2 ** len(languages) and options[0]["languages"] == [],
          "점검 조합 수 또는 기본 선택 오류")
    choices, tokens = {}, set()
    for option in options:
        group = selection(option["languages"], languages)
        size = base_bytes + sum(entry_size(f"captions/{k}.srt", len(p.captions[k])) for k in group)
        token = option["token"]
        check(group not in choices and token not in tokens and re.fullmatch("[a-f0-9]{64}", token) and
              same(option, dict(languages=list(group), bytes=size, token=token)), "자막 조합·예상 크기·확인 지문 오류")
        choices[group] = size
        tokens.add(token)
    check(choices[tuple(selected)] == estimate, "선택한 조합과 묶음 크기 불일치")


def inspect(db, base, result):
    receipt, inspection, selected = trace(base)
    (project, work), = db.execute("SELECT id,work_dir FROM projects")
    check(nfc(work).startswith(nfc(base) + "/") and ".." not in Path(work).parts, "격리 사본 밖의 회차")
    root = folder(Path(work))
    docs = {k: (parse(raw), rev) for k, raw, rev in db.execute(
        "SELECT k,v,rev FROM docs WHERE project_id=? AND k IN ('production','delivery')", (project,))}
    p = plan(*docs["production"])
    selection(selected, p.captions)
    result.update(frames=p.frames, clips=len(p.cuts), selected=selected)
    exported = publication(db, project, p, "portable")
    final = publication(db, project, p, "final", before=exported["id"])
    receipt_matches(receipt, exported)
    check(exported["rev"] == p.rev and receipt["count"] == len(p.cuts) and receipt["captions"] == selected,
          "묶음 영수증의 편집판·컷 수·선택 언어 오류")
    delivery, _ = docs["delivery"]
    subtitles_by_name = {f"자막.{k}.srt": v for k, v in p.captions.items()}
    issued = delivery["final"]
    check(issued["count"] == len(p.cuts) and issued["fps"] == 24 and
          (issued["width"], issued["height"]) == (p.width, p.height) and
          issued["burn"] is p.edit["burn"] and sorted(issued["captions"]) == sorted(subtitles_by_name),
          "최종 영수증의 규격 또는 자막 목록 오류")
    if "portable" in delivery:
        check(delivery["portable"] == receipt, "저장된 인계 영수증 불일치")
        receipt_matches(issued, final)
    else:
        # 인계 후 재납품으로 현재 표시가 해제된 경우에도 이전 발행 번호를 바꾸지 않는다.
        newer = publication(db, project, p, "final")
        receipt_matches(issued, newer)
        check(newer["id"] > exported["id"] and newer["hash"] == final["hash"] and
              same(newer["origin"], reference(final)) and same(newer["manifest"], final["manifest"]),
              "현재 인계 기록 누락 또는 재납품 원판 오류")
    _, movie_bytes = manifest(root, final, subtitles_by_name)
    archive, total = manifest(root, exported, {})
    result["bytes"] = total
    bundle = dict(version=1, final=reference(final), languages=selected, bytes=total)
    check(same(receipt["bundle"], bundle) and same(exported["bundle"], bundle), "묶음 출처·언어·크기 불일치")
    content, entries, overhead = validate_zip(archive, p, final["hash"], movie_bytes, selected)
    base_bytes = 22 + sum(entry_size(name, entries[name][0]) for name in (VERSION, CONTENT, MEDIA))
    check_inspection(p, inspection, final, selected, total - overhead, base_bytes)
    return p, archive, exported["hash"], content, entries


def document(p):
    # 허용된 구조 전체를 편집 원문에서 구성한다. 어댑터가 버리는 추가 필드·대본·경로도 허용하지 않는다.
    def time(n):
        return dict(OTIO_SCHEMA="RationalTime.1", rate=24.0, value=n)

    def interval(at, length):
        return dict(OTIO_SCHEMA="TimeRange.1", start_time=time(at), duration=time(length))

    def item(schema, name, source_range=None, **fields):
        return dict(OTIO_SCHEMA=schema, name=name, metadata={}, markers=[], effects=[], enabled=True,
                    source_range=source_range, **fields)

    def clip(name, at, length):
        ref = dict(OTIO_SCHEMA="ExternalReference.1", name=name, target_url=MEDIA, metadata={},
                   available_range=interval(0, p.frames), available_image_bounds=None)
        return item("Clip.2", name, interval(at, length), media_references={"DEFAULT_MEDIA": ref},
                    active_media_reference_key="DEFAULT_MEDIA")

    video = [clip(f"Cut {i}", at, length) for i, (at, length) in enumerate(p.cuts, 1)]
    tracks = [item("Track.1", "Video", kind="Video", children=video),
              item("Track.1", "Audio", kind="Audio", children=[clip("Sound", 0, p.frames)])]
    return dict(OTIO_SCHEMA="Timeline.1", name="Delivery", global_start_time=time(0),
                metadata={"studio": dict(width=p.width, height=p.height)},
                tracks=item("Stack.1", "tracks", children=tracks))


def entry_size(name, size):
    # 저장 방식 ZIP의 로컬 헤더와 중앙 디렉터리에는 각각 이름이 한 번씩 들어간다.
    return 30 + 46 + 2 * len(name.encode("ascii")) + size


def directory_size(stream, names):
    # 중앙 디렉터리의 실제 범위를 검증한 후에만 ZIP 판독기에 넘긴다.
    end = stream.seek(-22, os.SEEK_END)
    magic, disks, count, all_count, size, offset, comment = struct.unpack("<4sIHHIIH", stream.read())
    minimum = sum(46 + len(name) for name in names)
    check(magic == b"PK\x05\x06" and disks == comment == 0 and count == all_count == len(names)
          and minimum <= size <= minimum + 28 * count, "묶음 끝·항목 수·추가 정보 오류")
    stream.seek(end - 20)
    locator = stream.read(20)
    overhead = 0
    if locator[:4] == b"PK\x06\x07":
        overhead = 76
        end -= overhead
        check(locator == struct.pack("<4sIQI", b"PK\x06\x07", 0, end, 1), "ZIP64 위치 오류")
        stream.seek(end)
        header = struct.unpack("<4sQ4x5Q", stream.read(56))
        check(header == (b"PK\x06\x06", 44, 0, count, count, size, end - size), "ZIP64 끝 기록 오류")
    check(offset == min(0xffffffff, end - size), "중앙 디렉터리 위치 오류")
    return end - size, size, overhead


def zip64_extra(values):
    data = b"".join(struct.pack("<Q", n) for n in values if n >= 0xffffffff)
    return struct.pack("<HH", 1, len(data)) + data if data else b""


def check_headers(stream, items, start, size):
    # 중앙 목록과 각 로컬 헤더 사이의 차이도 검사한다. ZIP64 길이·위치 외의 부가 필드는 금지한다.
    offset = central = overhead = 0
    for entry in sorted(items, key=lambda i: i.header_offset):
        name, length = entry.filename.encode("ascii"), entry.file_size
        check(entry.orig_filename == entry.filename and not entry.comment and entry.volume == 0 and
              stat.S_ISREG(entry.external_attr >> 16) and not entry.external_attr & 16 and
              not entry.flag_bits & ~0x0806 and entry.compress_type == zipfile.ZIP_STORED and
              entry.header_offset == offset and entry.compress_size == length and
              entry.extra == zip64_extra((length, length, offset)), "링크·추가 정보 또는 잘못된 묶음 항목")
        stream.seek(offset)
        head = struct.unpack("<4s2xHH4xIIIHH", stream.read(30))
        extra = zip64_extra((length, length))
        short = min(length, 0xffffffff)
        check(head == (b"PK\x03\x04", entry.flag_bits, 0, entry.CRC, short, short, len(name), len(extra)) and
              stream.read(len(name) + len(extra)) == name + extra, "내부 이름·크기·검사값 불일치")
        offset += 30 + len(name) + len(extra) + length
        central += 46 + len(name) + len(entry.extra)
        overhead += len(extra) + len(entry.extra)
    check(offset == start and central == size, "묶음에 숨은 항목 또는 빈 구간")
    return overhead


def validate_zip(path, p, movie_hash, movie_bytes, selected):
    fixed = {VERSION: b"1.0.0", **{f"captions/{lang}.srt": p.captions[lang] for lang in selected}}
    names = [VERSION, CONTENT, MEDIA, *(f"captions/{k}.srt" for k in selected)]
    with opened(path) as stream:
        start, size, overhead = directory_size(stream, names)
        with zipfile.ZipFile(stream) as z:
            items = z.infolist()
            check([i.orig_filename for i in items] == names and items == sorted(items, key=lambda i: i.header_offset),
                  "묶음 내부 항목 누락·중복 또는 이름·순서 오류")
            overhead += check_headers(stream, items, start, size)
            expected = document(p)
            check(z.getinfo(MEDIA).file_size == movie_bytes and z.getinfo(CONTENT).file_size == len(encode(expected)),
                  "묶음 영상 또는 편집 문서 크기 오류")
            for name, data in fixed.items():
                check(z.getinfo(name).file_size == len(data) and z.read(name) == data, "버전 또는 선택 자막 불일치")
            content = z.read(CONTENT)
            check(same(parse(content.decode("utf-8")), expected), "편집 문서의 이름·메타데이터·구조·시각 오류")
            with z.open(MEDIA) as movie:
                check(hashlib.file_digest(movie, "sha256").hexdigest() == movie_hash, "묶음 영상 지문 불일치")
    entries = {name: (len(data), sha(data)) for name, data in {**fixed, CONTENT: content}.items()}
    entries[MEDIA] = movie_bytes, movie_hash
    return content, entries, overhead


def check_timeline(otio, sheet, p):
    def frames(t):
        check(t.rate == 24, "24fps 외의 시각")
        return t.value

    check(isinstance(sheet, otio.schema.Timeline) and sheet.name == "Delivery" and
          frames(sheet.global_start_time) == 0 and frames(sheet.duration()) == p.frames and
          sheet.metadata["studio"]["width"] == p.width and sheet.metadata["studio"]["height"] == p.height and
          len(sheet.tracks) == 2 and sheet.tracks.enabled and sheet.tracks.source_range is None,
          "어댑터의 타임라인·규격·전체 길이 불일치")
    for track, kind, cuts in zip(sheet.tracks, ("Video", "Audio"), (p.cuts, [(0, p.frames)]), strict=True):
        check(track.name == track.kind == kind and track.enabled and track.source_range is None and
              len(track) == len(cuts) and frames(track.duration()) == p.frames, "영상·소리 트랙 구성 불일치")
        for i, (clip, (at, length)) in enumerate(zip(track, cuts, strict=True), 1):
            name = f"Cut {i}" if kind == "Video" else "Sound"
            check(isinstance(clip, otio.schema.Clip) and clip.enabled and not clip.effects and
                  isinstance(clip.media_reference, otio.schema.ExternalReference), "클립 또는 외부 참조 오류")
            ref, parent = clip.media_reference, clip.range_in_parent()
            check(clip.name == ref.name == name and ref.target_url == MEDIA and
                  frames(ref.available_range.start_time) == 0 and frames(ref.available_range.duration) == p.frames,
                  "어댑터의 원본 이름·상대 위치·사용 가능 범위 불일치")
            check(frames(clip.source_range.start_time) == frames(parent.start_time) == at and
                  frames(clip.source_range.duration) == frames(parent.duration) == frames(clip.duration()) == length,
                  f"영상 {i}번 컷 배치·길이 오류" if kind == "Video" else "소리 배치·길이 오류")


def check_tree(root, entries):
    # 예상한 디렉터리만 들어간다. 링크와 미선택 자막도 검사 대상이다.
    for part in ("", "media", "captions"):
        expected = [Path(name).name for name in entries if Path(name).parent == Path(part)]
        if not part:
            expected.extend(sorted({name.split("/")[0] for name in entries if "/" in name}))
        if expected:
            check(sorted(f.name for f in folder(root / part).iterdir()) == sorted(expected), "추출한 항목 목록 오류")
    for name, (size, file_hash) in entries.items():
        path = root / name
        check(regular(path).st_size == size and digest(path) == file_hash, "추출한 파일 크기 또는 지문 오류")


def relocate(archive, file_hash, run):
    dest = folder(QA)
    for name in ("15단계", "이동검사", run):
        dest = dest / name
        dest.mkdir(mode=0o700, exist_ok=True)
        folder(dest)
    moved = dest / PACKAGE
    if not moved.exists() and not moved.is_symlink():
        with opened(archive) as src, open(moved, "xb", opener=lambda n, f: os.open(n, f, 0o600)) as out:
            shutil.copyfileobj(src, out, 1 << 20)
    check(digest(moved) == file_hash, "이동한 묶음 지문 불일치")
    return moved


def adapters(p, archive, file_hash, content, entries, result):
    import opentimelineio as otio

    policy = otio.media_linker.MediaLinkingPolicy.DoNotLinkMedia

    def read_bundle(path, extract=None):
        sheet = otio.adapters.read_from_file(str(path), adapter_name="otioz", media_linker_name=policy,
                                             extract_to_directory=str(extract) if extract else None)
        check_timeline(otio, sheet, p)

    read_bundle(archive)
    check_timeline(otio, otio.adapters.read_from_string(content.decode("utf-8"), adapter_name="otio_json",
                                                        media_linker_name=policy), p)
    moved = relocate(archive, file_hash, result["run"])
    extracted = moved.parent / "추출"
    if extracted.exists() or extracted.is_symlink():
        check_tree(extracted, entries)
        read_bundle(moved)
    else:
        # 허용 목록과 전체 지문이 일치하는 단일 묶음만 새 빈 폴더에 풀고 검증한 뒤 보존한다.
        with TemporaryDirectory(dir=moved.parent) as temp:
            stage = Path(temp) / "추출"
            stage.mkdir(mode=0o700)
            read_bundle(moved, stage)
            check_tree(stage, entries)
            stage.rename(extracted)
    result["moved"] += 1
    sheet = otio.adapters.read_from_file(str(extracted / CONTENT), adapter_name="otio_json", media_linker_name=policy)
    check_timeline(otio, sheet, p)
    result["moved"] += 1


def verify(run, seen):
    valid = re.fullmatch(r"P3-s15[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}", run)
    result = dict(ok=False, run=run if valid else None, clips=0, frames=0, bytes=0, selected=[], moved=0, mismatches=[])
    try:
        check(valid and run not in seen, "사본 이름 오류 또는 중복")
        seen.add(run)
        base = folder(folder(QA) / ("앱-" + run))
        with closing(database(base)) as db:
            db.executescript("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN;")
            checked = inspect(db, base, result)
        adapters(*checked, result)
        result["ok"] = True
    except Exception as error:
        # 라이브러리 오류에는 개인 경로·문서 내용이 들어갈 수 있다.
        result["mismatches"].append(str(error) if isinstance(error, Mismatch) else "자료 누락 또는 판독 오류")
    return result


if __name__ == "__main__":
    seen = set()
    with redirect_stdout(None):
        results = [verify(name, seen) for name in sys.argv[1:]]
    passed = sum(r["ok"] for r in results)
    ok = bool(results) and passed == len(results)
    print(json.dumps(dict(ok=ok, total=len(results), passed=passed, results=results), ensure_ascii=False))
    sys.exit(0 if ok else 1)
