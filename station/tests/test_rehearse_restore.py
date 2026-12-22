import io
import json
import sqlite3
import tarfile
import zipfile
from pathlib import Path

import pytest

from tools import rehearse_restore


def fixture_db(path: Path):
    with sqlite3.connect(path) as db:
        db.execute("CREATE TABLE tracks (id TEXT, artist TEXT, title TEXT, path TEXT)")
        db.execute("INSERT INTO tracks VALUES ('one', 'Artist', 'Title', '/music/one.mp3')")


def test_offline_zip_inventory_compares_schedule_and_identifies_missing_media(tmp_path, capsys):
    current = tmp_path / "current"
    current.mkdir()
    media = tmp_path / "music"
    media.mkdir()
    (current / "settings.json").write_text('{"shows":[{"id":"old"}],"schedule":{"1":["old"]}}')
    db = tmp_path / "library.db"
    fixture_db(db)
    archive = tmp_path / "station.zip"
    with zipfile.ZipFile(archive, "w") as backup:
        backup.writestr("manifest.json", '{"format":"subwave-backup","version":1}')
        backup.writestr("settings.json", '{"station":"Station","shows":[{"id":"new"}],"schedule":{"1":["new"]}}')
        backup.writestr("jingles.json", '{"items":{"voice.wav":{}}}')
        backup.writestr("sfx.json", '{"items":{"airhorn":{"file":"airhorn.mp3"}}}')
        backup.writestr("sfx/airhorn.mp3", b"sample")
        backup.write(db, "library.db")

    original = (current / "settings.json").read_bytes()
    assert rehearse_restore.main([str(archive), "--current-state", str(current),
                                  "--music-root", str(media), "--music-prefix", "/music"]) == 0
    result = json.loads(capsys.readouterr().out)
    profile = result["restored"]["profiles"]["default"]
    assert profile["missing_assets"] == ["jingles/voice.wav"]
    assert profile["missing_songs"] == ["one"]
    diff = result["differences"]["differences_by_profile"]["default"]
    assert diff["hours"]["changed"] == ["1/00:00"]
    assert diff["songs"]["added"] == ["one"]
    assert (current / "settings.json").read_bytes() == original


@pytest.mark.parametrize("nightly", [False, True])
def test_tar_profiles_follow_the_restored_active_pointer(tmp_path, capsys, nightly):
    archive = tmp_path / "station.tar.gz"
    with tarfile.open(archive, "w:gz") as backup:
        if nightly:
            root = tarfile.TarInfo(".")
            root.type = tarfile.DIRTYPE
            backup.addfile(root)
        for name, body in [
            ("./state/stations/active.json", b'{"activeId":"night"}'),
            ("./state/stations/night/station.json", b'{"name":"Night station"}'),
        ]:
            member = tarfile.TarInfo(name)
            member.size = len(body)
            backup.addfile(member, io.BytesIO(body))
        env = tarfile.TarInfo("./.env")
        if nightly:
            env.type = tarfile.SYMTYPE
            env.linkname = "/etc/subwave/subwave.env"
            backup.addfile(env)
        else:
            body = b"secret=placeholder"
            env.size = len(body)
            backup.addfile(env, io.BytesIO(body))
    assert rehearse_restore.main([str(archive)]) == 0
    output = capsys.readouterr().out
    result = json.loads(output)["restored"]
    assert result["active"] == "night"
    assert result["profiles"]["night"]["name"] == "Night station"
    assert "secret" not in output
