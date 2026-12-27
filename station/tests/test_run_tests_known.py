"""Списки известных падений run-tests.sh: KNOWN (образ) и KNOWN_SRC (--src).

«файл :: *» засчитывал известным любое падение файла — и регрессию тех его
тестов, что гоняют код форка. Сопоставление проверяется самой функцией
is_known из скрипта, через bash; имена тестов — по исходникам controller/scripts.
"""
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest

STATION = Path(__file__).resolve().parent.parent
REPO = STATION.parent
SCRIPT = STATION / "run-tests.sh"
TESTS = REPO / "controller" / "scripts"


def _bash():
    if os.name == "nt":
        git_bash = Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "Git/bin/bash.exe"
        if git_bash.is_file():
            return str(git_bash)
    bash = shutil.which("bash")
    # System32\bash.exe — запуск WSL, а не оболочка этой машины.
    if not bash or "system32" in bash.lower():
        pytest.skip("нет bash")
    return bash


def _known_block() -> str:
    text = SCRIPT.read_text(encoding="utf-8")
    start = re.search(r"^KNOWN(_SRC)?=\(", text, re.M).start()
    end = re.search(r"^SKIP_FILES=", text, re.M).start()
    func = re.search(r"^is_known\(\) \{.*?^\}", text, re.M | re.S).group(0)
    return text[start:end] + "\n" + func + "\n"


@pytest.mark.parametrize("args", [["--src"], ["--image"], ["--src", "--patch"], ["--image", ""]])
def test_missing_option_value_has_a_readable_error(tmp_path, args):
    source = SCRIPT.read_text(encoding="utf-8")
    start = source.index("IMAGE=subwave-controller:")
    end = source.index("\n# Падение —")
    parser = tmp_path / "args.sh"
    parser.write_bytes(("set -u\n" + source[start:end]).encode("utf-8"))
    result = subprocess.run([_bash(), str(parser), *args], capture_output=True, timeout=5)
    assert result.returncode == 2
    assert "требует аргумент" in result.stdout.decode("utf-8")
    assert "unbound variable" not in result.stderr.decode("utf-8")


def _known(tmp_path, src: str, keys: list[str]) -> dict[str, bool]:
    script = tmp_path / "known.sh"
    script.write_bytes(("set -u\nSRC=$1\n" + _known_block() + """
while IFS= read -r k; do
  if is_known "$k"; then echo 1; else echo 0; fi
done
""").encode("utf-8"))
    out = subprocess.run([_bash(), str(script), src], input="\n".join(keys).encode("utf-8") + b"\n",
                         capture_output=True, check=True, timeout=20).stdout.decode().split()
    return dict(zip(keys, (v == "1" for v in out)))


# Ключи в формате, в каком их собирает failures(): «файл» или «файл :: тест».
READS_ABSENT = "show-boundary-drain.test.ts :: a boundary cut is a plain crossfade — every gesture stands down"
SW_PUSH = "sw-push-player.test.ts :: visible admin never suppresses chat push; visible player does, on Chromium and WebKit"
NEIGHBOURS = [
    "show-boundary-drain.test.ts :: a re-drain takes a stale flag back off again",
    "transition-effects.test.ts :: the drain strips only the switched-off gesture, never its partner",
    "settings-talk-placement-route.test.ts :: GET /settings returns saved DJ behaviour for authoritative form hydration",
    "gemini-tts.test.ts :: gemini still reads the standard key, never the pool",
    "gemini-tts-settings.test.ts :: the real choices round-trip",
    "sw-push-player.test.ts :: a new push regression",
]


def test_image_run_knows_only_the_tests_that_read_absent_dirs(tmp_path):
    got = _known(tmp_path, "-", [READS_ABSENT, SW_PUSH, "jingle-play.test.ts", "gen-schemas.test.ts", "cli-operator.test.ts", *NEIGHBOURS])
    assert got[READS_ABSENT] and got["jingle-play.test.ts"] and got["gen-schemas.test.ts"]
    assert got[SW_PUSH]
    assert got["cli-operator.test.ts"]
    assert [k for k in NEIGHBOURS if got[k]] == []


def test_src_run_knows_only_what_the_image_lacks(tmp_path):
    keys = ["gen-schemas.test.ts", "analyzer-python.test.ts", "jingle-play.test.ts", "cli-operator.test.ts", READS_ABSENT, SW_PUSH]
    got = _known(tmp_path, "/home/u/radio", keys)
    assert got == {"gen-schemas.test.ts": True, "analyzer-python.test.ts": True,
                   "jingle-play.test.ts": False, "cli-operator.test.ts": False, READS_ABSENT: False, SW_PUSH: False}


def test_remote_watchdog_polls_proc_not_kill_0():
    """$pid удалённой части — процесс `sudo docker run`, он принадлежит root.
    `kill -0` ему отвечает «нет прав», цикл сторожа кончался с первой проверки —
    ни сторожа памяти, ни потолка времени. Проверка на хосте — руками:
    `sudo sleep 30 & kill -0 $!; echo $?` даёт 1."""
    text = SCRIPT.read_text(encoding="utf-8")
    remote = re.search(r"<<'EOF'\n(.*?)^EOF$", text, re.M | re.S).group(1)
    code = [ln for ln in remote.splitlines() if not ln.lstrip().startswith("#")]
    assert not [ln for ln in code if "kill -0" in ln]
    assert 'while [ -e "/proc/$pid" ]; do' in remote


def test_every_entry_names_an_existing_test():
    entries = re.findall(r'^\s*"([^"$]+)"\s*$', _known_block(), re.M)
    assert entries
    for entry in entries:
        file, _, name = entry.partition(" :: ")
        source = TESTS / file
        assert source.is_file(), entry
        if name and name != "*":
            assert name in source.read_text(encoding="utf-8"), entry


def test_patch_keeps_fast_contracts_and_full_runs_integration_scenarios():
    source = SCRIPT.read_text(encoding="utf-8")
    levels = source[source.index('SKIP_FILES="'):source.index("# Удалённая часть")]
    select = source[source.index("    skip=$1; shift"):source.index('    [ -n "$files" ]')]
    # Run the container's actual file selection against controller/scripts.
    # Both levels see the same candidates so only the level can exclude one.
    contracts = {"llm-pure.test.ts", "agent-timeout.test.ts", "library-coverage.test.ts",
                 "analyzer-backend-cache.test.ts", "analyzer-concurrency-config.test.ts",
                 "analyzer-url-default.test.ts", "pause-talk-recovery.test.ts", "aio-log-link.test.ts"}
    integration = {"generation-agent.test.ts", "library-coverage-e2e.test.ts", "analyzer-python.test.ts",
                   "id-rotation-maintenance.test.ts", "id-rotation-write-order.test.ts",
                   "startup-readiness.test.ts", "state-bootstrap.test.ts"}
    code = f'''set -eu
select_files() {{
{select}
  echo "$files"
}}
for FAST in 1 0; do
{levels}
  select_files "$SKIP_FILES" "$@"
done
'''
    result = subprocess.run([_bash(), "-c", code, "selection", *sorted(contracts | integration)],
                            cwd=TESTS.parent, capture_output=True, check=True, timeout=5)
    fast, full = [{Path(f).name for f in line.split()} for line in result.stdout.decode().splitlines()]
    assert fast == contracts
    assert full == contracts | integration


def test_fast_loader_keeps_source_urls_and_separates_restart_imports(tmp_path):
    node = shutil.which("node")
    modules = TESTS.parent / "node_modules"
    if not node or not (modules / "esbuild").is_dir():
        pytest.skip("нужны Node 22 и зависимости контроллера")

    cache = tmp_path / "test cache"
    cache.mkdir()
    loader = cache / "controller-fast.mjs"
    shutil.copyfile(STATION / "tools" / loader.name, loader)
    (tmp_path / "src").mkdir()
    (tmp_path / "scripts/fixtures").mkdir(parents=True)
    (tmp_path / "src/state.ts").write_text(
        "export const state: object = {}; export const url = import.meta.url;", encoding="utf-8")
    (tmp_path / "scripts/fixtures/root.ts").write_text(
        "export { state } from '../../src/state.js';", encoding="utf-8")
    entry = tmp_path / "scripts/session.test.ts"
    entry.write_text("""
import assert from 'node:assert/strict';
import { state, url } from '../src/state.js';
import { state as shared } from './fixtures/root.js';
assert.equal(url, new URL('../src/state.ts', import.meta.url).href);
assert.equal(shared, state);
const cold = await import('../src/state.js?boot=1');
assert.notEqual(cold.state, state);
assert.equal(cold, await import(new URL('../src/state.js?boot=1', import.meta.url)));
assert.notEqual(cold, await import(new URL('../src/state.js?boot=2', import.meta.url)));
""", encoding="utf-8")
    built = subprocess.run([node, str(loader), str(entry)], cwd=tmp_path, timeout=10,
                           env={**os.environ, "NODE_PATH": str(modules)}, capture_output=True, text=True)
    assert built.returncode == 0, built.stderr
    result = subprocess.run([node, "--import", built.stdout.strip(), "--test", str(entry)],
                            cwd=tmp_path, timeout=10, capture_output=True, text=True)
    assert result.returncode == 0, result.stdout + result.stderr
    assert not list((tmp_path / "src").glob("*.js"))


def _summary(tmp_path, log: str) -> subprocess.CompletedProcess:
    """Разбор итога из самого скрипта — от проверки TESTS_ENV до конца — над
    подставным выводом прогона (SRC=-, ssh не нужен)."""
    text = SCRIPT.read_text(encoding="utf-8")
    tail = text[re.search(r"^grep -qE '\^TESTS_", text, re.M).start():]
    script = tmp_path / "summary.sh"
    script.write_bytes(("set -u\nSRC=-\nout=$1\nrc=$2\n" + _known_block() + tail).encode("utf-8"))
    out = tmp_path / "out.log"
    out.write_bytes(log.encode("utf-8"))
    return subprocess.run([_bash(), script.as_posix(), out.as_posix(), "1"],
                          capture_output=True, encoding="utf-8", timeout=20)


MIRROR = "the mirror carries the skill schema to the browser"


def _log(fail: int, *entries: str, skipped: int = 0, todo: int = 0) -> str:
    failing = "".join(f"test at /app/scripts/skill-schema.test.ts:1:1\n✖ {e} (0.5ms)\n  Error: x\n\n"
                      for e in entries)
    return (f"ℹ tests 30\nℹ pass {30 - fail - skipped - todo}\nℹ fail {fail}\n"
            f"ℹ skipped {skipped}\nℹ todo {todo}\n\n"
            f"✖ failing tests:\n\n{failing}")


# Each end-to-end summary launches the real Bash parser and its subprocesses;
# on Windows this takes over one second, so these belong to the full level.
@pytest.mark.integration
def test_summary_with_only_known_failures_passes(tmp_path):
    # Windows replays of the image use backslashes in both kinds of key.
    log = _log(3, MIRROR, skipped=2, todo=3)
    log += "test at scripts\\jingle-play.test.ts:1:1\n✖ scripts\\jingle-play.test.ts (10ms)\n"
    log += "test at scripts\\analyzer-replicas-compose.test.ts:4:2\n✖ compose fixture (1ms)\n"
    r = _summary(tmp_path, log)
    assert r.returncode == 0, r.stdout + r.stderr
    assert "TESTS_RESULT pass=22 fail=0 skip=8" in r.stdout


@pytest.mark.integration
def test_a_failure_the_parser_missed_is_a_new_failure(tmp_path):
    # ℹ fail 2, а в списке одна строка: второе падение разбор не узнал.
    r = _summary(tmp_path, _log(2, MIRROR))
    assert r.returncode == 1, r.stdout + r.stderr
    assert "ℹ fail 2" in r.stdout and "TESTS_RESULT pass=28 fail=1" in r.stdout


@pytest.mark.integration
def test_two_failures_with_one_name_are_not_a_parser_miss(tmp_path):
    r = _summary(tmp_path, _log(2, MIRROR, MIRROR))
    assert r.returncode == 0, r.stdout + r.stderr


@pytest.mark.integration
def test_durations_use_seconds_and_do_not_repeat_failure_recap(tmp_path):
    r = _summary(tmp_path,
                 "✔ scripts/plain.test.ts (1234.5ms)\n"
                 "  ✔ быстрый тест (0.25ms)\n"
                 f"✖ {MIRROR} (2.5ms)\n" + _log(1, MIRROR))
    assert r.returncode == 0, r.stdout + r.stderr
    durations = [line for line in r.stdout.splitlines() if line.startswith("TESTS_DURATION ")]
    assert durations == [
        "TESTS_DURATION 1.234500s scripts/plain.test.ts",
        "TESTS_DURATION 0.000250s быстрый тест",
        f"TESTS_DURATION 0.002500s {MIRROR}",
    ]
