#!/usr/bin/env python3
"""Rehearse a station .tar.gz or controller .zip backup entirely offline."""
import argparse
import json
import shutil
import sqlite3
import stat
import sys
import tarfile
import tempfile
import zipfile
from contextlib import closing
from pathlib import Path, PurePosixPath


def target_for(root: Path, name: str) -> Path | None:
    parts = PurePosixPath(name.replace("\\", "/")).parts
    if not parts or any(part in ("/", "..") or ":" in part for part in parts):
        raise ValueError(f"Unsafe archive path: {name}")
    if any(part.endswith(".env") or part in {"vapid.pem", "setup-config.json"} for part in parts):
        return None
    return root.joinpath(*parts)


def extract(archive: Path, target: Path) -> Path:
    if zipfile.is_zipfile(archive):
        with zipfile.ZipFile(archive) as source:
            manifest = json.loads(source.read("manifest.json"))
            if (manifest.get("format"), manifest.get("version")) != ("subwave-backup", 1):
                raise ValueError("Unsupported SUB/WAVE ZIP manifest")
            for entry in source.infolist():
                path = target_for(target, entry.filename)
                if stat.S_ISLNK(entry.external_attr >> 16):
                    raise ValueError(f"Symbolic link in archive: {entry.filename}")
                if path is not None and not entry.is_dir():
                    path.parent.mkdir(parents=True, exist_ok=True)
                    with source.open(entry) as incoming, path.open("xb") as outgoing:
                        shutil.copyfileobj(incoming, outgoing)
        return target

    with tarfile.open(archive, "r:gz") as source:
        for entry in source:
            if entry.isdir() and entry.name in {".", "./"}:
                continue
            path = target_for(target, entry.name)
            # Nightly stack archives carry the protected environment as a symlink.
            if entry.isdir() or (entry.issym() and entry.name in {".env", "./.env"}):
                continue
            if not entry.isfile():
                raise ValueError(f"Unsupported archive entry: {entry.name}")
            if path is not None:
                path.parent.mkdir(parents=True, exist_ok=True)
                with source.extractfile(entry) as incoming, path.open("xb") as outgoing:
                    shutil.copyfileobj(incoming, outgoing)
    if not (target / "state").is_dir():
        raise ValueError("Station archive has no state directory")
    return target / "state"


def read_json(path: Path) -> dict:
    if not path.is_file():
        return {}
    value = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(value, dict):
        raise ValueError(f"Expected a JSON object in {path.name}")
    return value


def read_songs(database: Path) -> list[dict]:
    if not database.is_file():
        return []
    with closing(sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(tracks)")}
        if "id" not in columns:
            raise ValueError("library.db is missing the tracks table")
        # Older backups may not carry a file path or a full acoustic scan.
        fields = ["id", "artist", "title", "duration_sec", "path"]
        projection = ", ".join(field if field in columns else f"NULL AS {field}" for field in fields)
        return [dict(row) for row in conn.execute(f"SELECT {projection} FROM tracks ORDER BY id")]


def inventory(state: Path, media_root: Path | None, media_prefix: str | None) -> dict:
    station_dir = state / "stations"
    active = read_json(station_dir / "active.json").get("activeId")
    if station_dir.is_dir():
        dirs = {path.name: path for path in sorted(station_dir.iterdir()) if path.is_dir()}
    else:
        dirs = {"default": state}
        active = "default"
    profiles = {}
    for profile, directory in dirs.items():
        settings = read_json(directory / "settings.json")
        schedule_file = read_json(directory / "schedule.json")
        card = read_json(directory / "station.json")
        shows = schedule_file.get("shows", settings.get("shows", []))
        schedule = schedule_file.get("schedule", settings.get("schedule", {}))
        programmes = {show["id"]: show.get("name", show["id"]) for show in shows if show.get("id")}
        days = enumerate(schedule) if isinstance(schedule, list) else schedule.items()
        hours = {f"{day}/{hour:02d}:00": show_id
                 for day, slots in days for hour, show_id in enumerate(slots) if show_id}
        songs = read_songs(directory / "library.db")
        missing_assets = []
        for name in ("jingles", "sfx"):
            for key, entry in read_json(directory / f"{name}.json").get("items", {}).items():
                filename = entry.get("file", key) if name == "sfx" else key
                member = PurePosixPath(filename.replace("\\", "/"))
                if len(member.parts) != 1 or not (directory / name / filename).is_file():
                    missing_assets.append(f"{name}/{filename}")
        missing_songs = []
        unchecked_songs = 0
        for song in songs:
            original = song.pop("path")
            if not media_root or media_prefix is None or not original or not original.startswith(media_prefix + "/"):
                unchecked_songs += 1
                continue
            relative = PurePosixPath(original[len(media_prefix) + 1:])
            if relative.is_absolute() or ".." in relative.parts:
                unchecked_songs += 1
            elif not media_root.joinpath(*relative.parts).is_file():
                missing_songs.append(song["id"])
        profiles[profile] = {
            "name": card.get("name") or settings.get("station") or profile,
            "programmes": programmes,
            "scheduled_hours": hours,
            "songs": songs,
            "missing_assets": sorted(missing_assets),
            "missing_songs": missing_songs,
            "unchecked_song_count": unchecked_songs,
        }
    return {"active": active, "profiles": profiles}


def changes(current: dict, restored: dict) -> dict:
    def diff(old, new):
        return {
            "added": sorted(new.keys() - old.keys()),
            "removed": sorted(old.keys() - new.keys()),
            "changed": sorted(k for k in old.keys() & new.keys() if old[k] != new[k]),
        }

    old_profiles, new_profiles = current["profiles"], restored["profiles"]
    result = {"profiles": diff(old_profiles, new_profiles),
              "active_profile": {"current": current["active"], "restored": restored["active"]},
              "differences_by_profile": {}}
    for profile in sorted(old_profiles.keys() | new_profiles.keys()):
        before, after = old_profiles.get(profile, {}), new_profiles.get(profile, {})
        result["differences_by_profile"][profile] = {
            "programmes": diff(before.get("programmes", {}), after.get("programmes", {})),
            "hours": diff(before.get("scheduled_hours", {}), after.get("scheduled_hours", {})),
            "songs": diff(
                {song["id"]: song for song in before.get("songs", [])},
                {song["id"]: song for song in after.get("songs", [])},
            ),
        }
    return result


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--current-state", type=Path, help="Local state/ directory for comparison")
    parser.add_argument("--music-root", type=Path, help="Local copy of the music catalogue")
    parser.add_argument("--music-prefix", help="Path prefix used by Navidrome in the saved catalogue")
    args = parser.parse_args(argv)
    if bool(args.music_root) != bool(args.music_prefix):
        parser.error("--music-root and --music-prefix must be used together")
    if args.current_state and not args.current_state.is_dir():
        parser.error("--current-state must point to a readable state directory")
    prefix = args.music_prefix.rstrip("/") if args.music_prefix else None
    try:
        with tempfile.TemporaryDirectory(prefix="subwave-rehearsal-") as work:
            state = extract(args.archive, Path(work))
            restored = inventory(state, args.music_root, prefix)
            result = {"restored": restored}
            if args.current_state:
                current = inventory(args.current_state, args.music_root, prefix)
                result["differences"] = changes(current, restored)
    except (OSError, ValueError, sqlite3.Error, tarfile.TarError, zipfile.BadZipFile, KeyError) as error:
        print(f"Restore rehearsal failed: {error}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=True, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
