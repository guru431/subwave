"""Operator shell contracts without containers, privilege changes or network."""
import os
import shutil
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
BASH = (r"C:\Program Files\Git\bin\bash.exe" if os.name == "nt" else shutil.which("bash"))


def shell(code, *args, env=None):
    paths = [str(arg).replace("\\", "/") if os.name == "nt" else str(arg) for arg in args]
    return subprocess.run([BASH, "-c", code, "ops-test", *paths],
                          capture_output=True, text=True, encoding="utf-8", timeout=5,
                          env={**os.environ, **(env or {})})


@pytest.mark.parametrize("relative", ["docker/broadcast-entrypoint.sh", "docker/aio/supervisor.sh"])
def test_mixer_runs_unprivileged_with_only_source_credentials(relative):
    script = (ROOT / relative).read_text(encoding="utf-8")
    launch, = (line.strip() for line in script.splitlines() if "liquidsoap /etc/liquidsoap/radio.liq" in line)
    assert "sudo -n -H -u liquidsoap " in launch
    assert " -E " not in launch
    kept = set(launch.split("--preserve-env=")[1].split()[0].split(","))
    assert {"SUBWAVE_STATE_DIR", "ICECAST_HOST", "ICECAST_SOURCE_PASSWORD", "TZ"} <= kept
    assert kept.isdisjoint({"ICECAST_ADMIN_PASSWORD", "ICECAST_RELAY_PASSWORD"})
    if "aio" in relative:
        assert "SUBWAVE_TELNET_BIND_ADDR=127.0.0.1" in launch
        assert "SUBWAVE_TELNET_BIND_ADDR" in kept
    assert "settings.init.allow_root := true" not in (ROOT / "liquidsoap/radio.liq").read_text(encoding="utf-8")


@pytest.mark.parametrize("relative,flag", [
    ("docker/broadcast-entrypoint.sh", "SUBWAVE_BROADCAST_LIB"),
    pytest.param(
        "docker/aio/supervisor.sh", "SUBWAVE_SUPERVISOR_LIB",
        marks=pytest.mark.integration,  # This case takes >1s on Windows.
    ),
])
def test_icecast_renderer_preserves_password_and_auth_url_data(tmp_path, relative, flag):
    password = ' "&|\\$()`<secret>\' '
    auth_url = 'http://controller/listener-auth?a=1&b="<ok>"'
    mounts, proxies = tmp_path / "mounts.xml", tmp_path / "proxies.xml"
    proxies.write_text("<x-forwarded-for>127.0.0.1</x-forwarded-for>\n", encoding="utf-8")
    result = shell('''
set -eu
source "$1"
printf '<mount><authentication><option name="listener_add" value="%s"/></authentication></mount>\n' "$(xml_escape "$LISTENER_AUTH_URL")" > "$3"
render_icecast_template "$2" "$3" "$4"
''', ROOT / relative, ROOT / "docker/icecast.xml.template", mounts, proxies, env={
        flag: "1", "ICECAST_SOURCE_PASSWORD": password, "ICECAST_ADMIN_PASSWORD": password,
        "ICECAST_RELAY_PASSWORD": password, "ICECAST_MAX_CLIENTS": "100",
        "ICECAST_QUEUE_SIZE": "2097152", "ICECAST_BURST_SIZE": "1024", "LISTENER_AUTH_URL": auth_url,
    })
    assert result.returncode == 0, result.stderr
    xml = ET.fromstring(result.stdout)
    for name in ("source-password", "admin-password", "relay-password"):
        assert xml.findtext(f"authentication/{name}") == password
    assert xml.find("mount/authentication/option").attrib["value"] == auth_url
    assert xml.findtext("limits/clients") == "100"
    assert xml.findtext("paths/x-forwarded-for") == "127.0.0.1"


@pytest.mark.parametrize("relative,flag", [
    ("docker/broadcast-entrypoint.sh", "SUBWAVE_BROADCAST_LIB"),
    ("docker/aio/supervisor.sh", "SUBWAVE_SUPERVISOR_LIB"),
])
def test_icecast_config_is_private_before_publication_and_keeps_old_copy_on_failure(tmp_path, relative, flag):
    dest = tmp_path / "icecast.xml"
    dest.write_text("previous", encoding="utf-8")
    result = shell('''
set -eu
source "$1"
RENDERED=$2
TEMPLATE=unused
MOUNTS_XML=unused
TRUSTED_XML=unused
render_icecast_template() { printf 'new'; }
chmod() { printf 'mode %s\n' "$1" >&2; command chmod "$@"; }
chown() { printf 'owner %s\n' "$*" >&2; return "$failure"; }
failure=1
if write_icecast_config; then exit 10; fi
[[ $(< "$RENDERED") == previous ]]
failure=0
write_icecast_config
''', ROOT / relative, dest, env={flag: "1"})
    assert result.returncode == 0, result.stderr
    assert result.stderr.count("mode 600") == 2
    assert result.stderr.count("icecast2") == 2
    assert dest.read_text(encoding="utf-8") == "new"
    assert list(tmp_path.iterdir()) == [dest]
    if os.name == "posix":
        assert dest.stat().st_mode & 0o777 == 0o600


@pytest.mark.parametrize("relative,flag", [
    ("docker/broadcast-entrypoint.sh", "SUBWAVE_BROADCAST_LIB"),
    ("docker/aio/supervisor.sh", "SUBWAVE_SUPERVISOR_LIB"),
])
def test_state_writes_ignore_predictable_temporary_names_and_refuse_linked_secrets(tmp_path, relative, flag):
    target = tmp_path / "keep"
    target.write_text("unchanged", encoding="utf-8")
    for name in (".write-probe", "trusted-proxies.json.tmp", "icecast-secrets.env"):
        if os.name == "nt":
            (tmp_path / name).hardlink_to(target)
        else:
            (tmp_path / name).symlink_to(target)
    result = shell('''
set -eu
source "$1"
STATE_DIR=$2
SECRETS=$2/icecast-secrets.env
as_mixer() { "$@"; }
chmod 1775 "$STATE_DIR"
if state_owned_file "$SECRETS"; then exit 9; fi
if init_secrets; then exit 10; fi
if declare -F probe_log_dir >/dev/null; then LIQ_LOG_DIR=$2 probe_log_dir; fi
write_trusted_proxy_marker 0 TEST '[]' '[]'
''', ROOT / relative, tmp_path, env={flag: "1"})
    assert result.returncode == 0, result.stderr
    assert "icecast-secrets.env" in result.stderr
    assert target.read_text(encoding="utf-8") == "unchanged"
    assert (tmp_path / "icecast-secrets.env").samefile(target)
    assert (tmp_path / "trusted-proxies.json").is_file()


@pytest.mark.skipif(os.name != "posix", reason="requires POSIX sticky bit and file modes")
def test_icecast_secrets_survive_restart_with_private_permissions(tmp_path):
    dest = tmp_path / "icecast-secrets.env"
    tmp_path.chmod(0o1775)
    values = {f"ICECAST_{role}_PASSWORD": f"test {role} = & $ literal" for role in ("SOURCE", "ADMIN", "RELAY")}
    result = shell('''
set -eu
source "$1"
SECRETS=$2
init_secrets
unset ICECAST_SOURCE_PASSWORD ICECAST_ADMIN_PASSWORD ICECAST_RELAY_PASSWORD
init_secrets
''', ROOT / "docker/broadcast-state.sh", dest, env=values)
    assert result.returncode == 0, result.stderr
    assert dest.stat().st_mode & 0o777 == 0o600
    assert dict(line.split("=", 1) for line in dest.read_text(encoding="utf-8").splitlines()) == values


def test_setup_preserves_existing_state_permissions(tmp_path):
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    setup = scripts / "setup.sh"
    setup.write_bytes((ROOT / "scripts/setup.sh").read_bytes())
    (tmp_path / ".env").touch()
    (tmp_path / "web").mkdir()
    (tmp_path / "web/.env.local").touch()
    state = tmp_path / "state"
    state.mkdir()
    state.chmod(0o1775)
    result = shell('''
set -eu
chmod() { exit 11; }
export -f chmod
bash "$1"
''', setup, env={"STATE_DIR": str(state).replace("\\", "/")})
    assert result.returncode == 0, result.stderr
    if os.name == "posix":
        assert state.stat().st_mode & 0o7777 == 0o1775


@pytest.mark.integration  # Three shell launches take >1s on Windows.
def test_update_compares_all_compose_files_in_order_before_any_mutation(tmp_path):
    (tmp_path / "scripts").mkdir()
    script = tmp_path / "scripts/update.sh"
    script.write_bytes((ROOT / "scripts/update.sh").read_bytes())
    base, override, other = (tmp_path / name for name in ("base.yml", "override.yml", "other.yml"))
    for path in (base, override, other):
        path.write_text("services: {}\n", encoding="utf-8")
    code = '''
set -eu
docker() {
    case "$*" in
        *" ps -q") printf 'container-id\n' ;;
        inspect*) printf '%s\n' "$ACTIVE_CONFIG" ;;
    esac
}
git() { printf '%s\n' "$*" >> "$MUTATIONS"; }
export -f docker git
bash "$1"
'''
    marker = tmp_path / "git-calls"
    # Ask Bash for its own absolute path spelling (MSYS uses /c/... labels).
    absolute = shell('cd "$1" && pwd', tmp_path)
    assert absolute.returncode == 0, absolute.stderr
    absolute = absolute.stdout.strip()
    env = {"COMPOSE_FILE": "base.yml:override.yml", "MUTATIONS": str(marker),
           "ACTIVE_CONFIG": f"{absolute}/base.yml,{absolute}/other.yml"}
    result = shell(code, script, env=env)
    assert result.returncode == 1 and "Running containers" in result.stderr
    assert not marker.exists()
    env["ACTIVE_CONFIG"] = f"{absolute}/override.yml,{absolute}/base.yml"
    result = shell(code, script, env=env)
    assert result.returncode == 1 and not marker.exists()
    env["ACTIVE_CONFIG"] = f"{absolute}/base.yml,{absolute}/override.yml"
    result = shell(code, script, env=env)
    assert result.returncode == 0, result.stderr
    assert "pull --ff-only" in marker.read_text(encoding="utf-8")


@pytest.mark.parametrize("relative,flag", [
    ("docker/broadcast-entrypoint.sh", "SUBWAVE_BROADCAST_LIB"),
    ("docker/aio/supervisor.sh", "SUBWAVE_SUPERVISOR_LIB"),
])
def test_icecast_bitrates_reject_zero_without_disabling_the_zero_buffer(tmp_path, relative, flag):
    (tmp_path / "liquidsoap_stream_buffer_seconds.txt").write_text("0", encoding="utf-8")
    result = shell('''
set -eu
source "$1"
for raw in 0 000 00096 bad -1; do stream_bitrate_or_default "$raw" 192; done
stream_buffer_seconds
''', ROOT / relative, env={flag: "1", "STATE_DIR": str(tmp_path).replace("\\", "/"),
                          "SUBWAVE_STATE_ROOT": str(tmp_path).replace("\\", "/")})
    assert result.returncode == 0, result.stderr
    assert result.stdout.splitlines() == ["192", "192", "96", "192", "192", "0"]


@pytest.mark.integration  # Running the update script takes >1s per case on Windows.
@pytest.mark.parametrize("contents", ["ADMIN_USER=fixture\n", "COMPOSE_FILE=\n"])
def test_update_uses_default_compose_when_env_key_is_absent_or_empty(tmp_path, contents):
    (tmp_path / "scripts").mkdir()
    script = tmp_path / "scripts/update.sh"
    script.write_bytes((ROOT / "scripts/update.sh").read_bytes())
    (tmp_path / ".env").write_text(contents, encoding="utf-8")
    (tmp_path / "docker-compose.yml").write_text("services: {}\n", encoding="utf-8")
    marker = tmp_path / "docker-calls"
    result = shell('''
set -eu
docker() { printf '%s\n' "$*" >> "$CALLS"; }
git() { :; }
export -f docker git
bash "$1"
''', script, env={"COMPOSE_FILE": "", "CALLS": str(marker)})
    assert result.returncode == 0, result.stderr
    commands = marker.read_text(encoding="utf-8").splitlines()
    compose = [command for command in commands if command.startswith("compose ")]
    assert len(compose) >= 4
    assert all(command.startswith("compose -f docker-compose.yml ") for command in compose)
