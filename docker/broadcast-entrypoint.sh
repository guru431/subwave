#!/usr/bin/env bash
# SUB/WAVE broadcast supervisor: resolves the icecast secrets, renders
# icecast.xml, launches icecast2 + liquidsoap, and exits as soon as either dies
# so the container's restart policy bounces the pair together.
#
# Bash (not /bin/sh) because we need `wait -n`; the base image's /bin/sh is
# dash, which lacks it.

set -eu

# Values are data, never sed expressions or command arguments. Read passwords
# from the exported environment, and escape them for XML text/attributes.
xml_escape() {
    printf '%s' "$1" | sed 's/\&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g; s/"/\&quot;/g; s/'"'"'/\&apos;/g'
}

render_icecast_template() {
    ICECAST_MAX_CLIENTS="$ICECAST_MAX_CLIENTS" ICECAST_BURST_SIZE="$ICECAST_BURST_SIZE" \
    ICECAST_QUEUE_SIZE="$ICECAST_QUEUE_SIZE" awk -v mounts="$2" -v proxies="$3" '
        function xml(value,    i,c,out) {
            out=""
            for (i=1; i<=length(value); i++) {
                c=substr(value,i,1)
                out=out (c=="&" ? "&amp;" : c=="<" ? "&lt;" : c==">" ? "&gt;" : c=="\"" ? "&quot;" : c)
            }
            return out
        }
        /<!--@STREAM_MOUNTS@-->/ { while ((getline block < mounts)>0) print block; close(mounts); next }
        /<!--@TRUSTED_PROXIES@-->/ { while ((getline block < proxies)>0) print block; close(proxies); next }
        {
            line=$0; out=""
            while (match(line,/\$\{ICECAST_[A-Z_]+\}/)) {
                key=substr(line,RSTART+2,RLENGTH-3)
                out=out substr(line,1,RSTART-1) xml(ENVIRON[key])
                line=substr(line,RSTART+RLENGTH)
            }
            print out line
        }
    ' "$1"
}

state_warn() { echo "broadcast: WARNING $*" >&2; }
state_log() { echo "broadcast: $*" >&2; }
state_lib=/usr/local/lib/subwave/broadcast-state.sh
if [ "${SUBWAVE_BROADCAST_LIB:-}" = 1 ]; then
    state_lib="$(dirname -- "${BASH_SOURCE[0]}")/broadcast-state.sh"
fi
# shellcheck source=docker/broadcast-state.sh
source "$state_lib" || exit 1

# Listener buffer depth comes only from the controller-written handoff. An env
# override would change Icecast's real burst without changing /now-playing or
# voice-event timing, putting every listener-facing clock on the wrong offset.
read_state_num() {
    # $1 = filename, $2 = fallback. Non-numeric or missing → fallback.
    _v=$(cat "$STATE_DIR/$1" 2>/dev/null || true)
    case "$_v" in
        ''|*[!0-9]*) echo "$2" ;;
        *) echo "$_v" ;;
    esac
}

# Bitrates must be positive decimal values; strip leading zeroes before shell
# arithmetic (which would otherwise interpret them as octal). A zero listener
# buffer is valid and deliberately does not use this helper.
stream_bitrate_or_default() {
    local value=$1
    case "$value" in ''|*[!0-9]*) echo "$2"; return ;; esac
    while [ "${value#0}" != "$value" ]; do value=${value#0}; done
    echo "${value:-$2}"
}

stream_buffer_seconds() {
    read_state_num liquidsoap_stream_buffer_seconds.txt 22
}

# Concurrent-listener ceiling (Icecast <limits><clients>). Two sources and the
# ENV one WINS: ICECAST_MAX_CLIENTS is wired into all three compose files, so
# demoting it would silently change a configured station on upgrade; the setting
# (stream.maxListeners -> liquidsoap_icecast_max_clients.txt) is what reaches
# AIO/Unraid, which has no .env. Echoes "<value> <source>" so the caller can log
# which won. Non-numeric or zero falls back to 100 rather than failing icecast.
# docker/aio/supervisor.sh carries the same function; scripts/max-listeners.test.ts
# drives both from one table.
resolve_max_clients() {
    _src=ICECAST_MAX_CLIENTS
    _v="${ICECAST_MAX_CLIENTS:-}"
    if [ -z "$_v" ]; then
        _src=settings
        _v=$(read_state_num liquidsoap_icecast_max_clients.txt 100)
    fi
    case "$_v" in
        *[!0-9]*|''|0) echo "100 fallback:$_v@$_src" ;;
        *) echo "$_v $_src" ;;
    esac
}

# Trusted reverse proxies — real listener IPs in admin -> Listeners instead of
# the edge's container address. icecast-KH matches an EXACT IP: a CIDR is
# accepted and then silently never matches, so a malformed entry is DROPPED and
# named rather than interpolated (invalid XML here would stop the station
# booting).
#
#   render_trusted_proxies $1=XML fragment path, $2=source label,
#   $3..=candidate addresses (may be empty — a DNS lookup resolving nothing is
#   the documented first-cold-boot case).
#
# It also writes $STATE_DIR/trusted-proxies.json (count, addresses, source,
# dropped) so admin can explain what icecast trusted (#1613). Rewritten on EVERY
# render so it can never describe a config icecast is not running; failing to
# write it is never fatal, same rule as the state bootstrap above.
#
# docker/aio/supervisor.sh carries the same function and the same messages;
# scripts/trusted-proxies.test.ts drives both from one table.

# A dropped entry is operator input on its way into JSON, so reduce it to a safe
# token first: address / CIDR / hostname characters only, length capped. A quote
# or backslash would produce a marker the controller cannot parse.
trusted_proxy_token() {
    printf '%s' "$1" | tr -cd '0-9A-Za-z.:/_-' | cut -c1-48
}

# True when $1 has the SHAPE of an address icecast can match. A bare character
# class (`''|*[!0-9a-fA-F.:]*`) is NOT enough: it accepts every hex-only word,
# so `cafe`, `beef`, `ff` and a bare `a` pass while `caddy` is dropped, and the
# operator-facing count then claims proxies that can never match.
#
# Shape only, deliberately: whether the address is the RIGHT one is the
# operator's to know, and this must keep dropping rather than repairing.
trusted_proxy_valid() {
    local addr=$1 rest octet n=0
    # Anything with a colon is IPv6 (dots allowed for the ::ffff:1.2.3.4 form).
    # Not a full parser; icecast's own exact match is the real arbiter.
    case "$addr" in
        *:*)
            case "$addr" in *[!0-9a-fA-F:.]*) return 1 ;; esac
            case "$addr" in *[0-9a-fA-F]*) return 0 ;; *) return 1 ;; esac
            ;;
    esac
    # IPv4: exactly four dot-separated decimal octets, each 0-255.
    case "$addr" in *.) return 1 ;; esac
    rest=$addr
    while [ "$n" -lt 4 ]; do
        case "$rest" in
            *.*) octet=${rest%%.*}; rest=${rest#*.} ;;
            *)   octet=$rest; rest='' ;;
        esac
        n=$(( n + 1 ))
        case "$octet" in ''|*[!0-9]*) return 1 ;; esac
        # Length first: `[ 99999999999999999999 -le 255 ]` is an arithmetic
        # error, not a false.
        [ "${#octet}" -le 3 ] || return 1
        [ "$octet" -le 255 ] || return 1
        [ "$n" -eq 4 ] || [ -n "$rest" ] || return 1
    done
    [ -z "$rest" ] || return 1
    return 0
}

render_trusted_proxies() {
    local xml=$1
    local source=$2
    shift 2
    local ip names="" kept="" dropped="" count=0
    : > "$xml" 2>/dev/null || true
    # Candidates arrive already word-split, so prose is dropped word by word.
    # Left alone: the list has always been space-separated (the DNS path returns
    # several addresses for one name).
    for ip in "$@"; do
        if ! trusted_proxy_valid "$ip"; then
            state_warn "ignoring malformed trusted proxy '$ip' — icecast matches an exact IP, so a CIDR, a hostname or anything else that is not an address never matches"
            dropped="$dropped,\"$(trusted_proxy_token "$ip")\""
            continue
        fi
        echo "        <x-forwarded-for>$ip</x-forwarded-for>" >> "$xml"
        names="$names $ip"
        kept="$kept,\"$ip\""
        count=$(( count + 1 ))
    done
    if [ "$count" -gt 0 ]; then
        state_log "trusting X-Forwarded-For from$names (from $source)"
    else
        state_log "no trusted proxy resolved from $source — listener IPs will show the connecting peer (docs/reverse-proxy.md)"
    fi
    write_trusted_proxy_marker "$count" "$source" "[${kept#,}]" "[${dropped#,}]"
    return 0
}

# Sourcing with SUBWAVE_BROADCAST_LIB=1 defines the helpers above WITHOUT
# booting a station, so scripts/state-bootstrap.test.ts can drive them.
if [ "${SUBWAVE_BROADCAST_LIB:-}" = "1" ]; then
    if [ "${BASH_SOURCE[0]}" = "$0" ]; then exit 0; fi
    return 0
fi

# Multi-station pointer: state/stations/active.json ({"activeId":"<slug>"}) picks
# the station dir this boot serves; install-level files (icecast secrets) stay at
# $STATE_ROOT. No jq in this image — the sed matches the controller's canonical
# output and the slug charset [a-z0-9-]; a hand-mangled file falls back to root.
STATE_ROOT=/var/sub-wave
STATE_DIR="$STATE_ROOT"
ACTIVE_FILE="$STATE_ROOT/stations/active.json"
if [ ! -L "$STATE_ROOT/stations" ] && [ ! -L "$ACTIVE_FILE" ] && [ -f "$ACTIVE_FILE" ]; then
    ACTIVE_ID=$(sed -n 's/.*"activeId"[[:space:]]*:[[:space:]]*"\([a-z0-9][a-z0-9-]\{0,40\}\)".*/\1/p' "$ACTIVE_FILE" | head -n1)
    if [ -n "$ACTIVE_ID" ] && [ ! -L "$STATE_ROOT/stations/$ACTIVE_ID" ] && [ -d "$STATE_ROOT/stations/$ACTIVE_ID" ]; then
        STATE_DIR="$STATE_ROOT/stations/$ACTIVE_ID"
        echo "broadcast: active station '$ACTIVE_ID' → $STATE_DIR" >&2
    else
        echo "broadcast: WARNING stations/active.json unresolvable (id='$ACTIVE_ID') — using root" >&2
    fi
fi
export SUBWAVE_STATE_DIR="$STATE_DIR"

SECRETS=$STATE_ROOT/icecast-secrets.env
TEMPLATE=/etc/icecast2/icecast.xml.template
RENDERED=/etc/icecast2/icecast.xml

bootstrap_state_dirs "$STATE_ROOT" "$STATE_DIR"

prepare_mixer_log /var/log/liquidsoap
rotate_mixer_log /var/log/liquidsoap
init_secrets

# Render icecast.xml without exposing passwords in process arguments.
MAX_CLIENTS_LINE="$(resolve_max_clients)"
ICECAST_MAX_CLIENTS="${MAX_CLIENTS_LINE%% *}"
echo "broadcast: max listeners $ICECAST_MAX_CLIENTS (from ${MAX_CLIENTS_LINE#* })" >&2

# Listener buffer depth (<burst-size>, #993/#1114). Sized in SECONDS and
# converted per bitrate here, because burst-size is a BYTE count: a fixed one
# means wildly different depths per mount (512 KB is ~22s at 192k, ~66s at 64k).
# Read from controller-written state so real and advertised depths stay
# identical; a settings change applies on the next container bounce.
STREAM_BITRATE="${ICECAST_STREAM_BITRATE:-$(read_state_num liquidsoap_stream_bitrate.txt 192)}"
BUFFER_SECONDS="$(stream_buffer_seconds)"
STREAM_BITRATE="$(stream_bitrate_or_default "$STREAM_BITRATE" 192)"
case "$BUFFER_SECONDS" in *[!0-9]*|'') BUFFER_SECONDS=22 ;; esac
[ "$BUFFER_SECONDS" -gt 60 ] && BUFFER_SECONDS=60

# FLAC is VBR with no bitrate setting — ~900 kbps is a typical average for
# 44.1/16 stereo, close enough for a buffer depth.
OPUS_BITRATE="${ICECAST_OPUS_BITRATE:-$(read_state_num liquidsoap_opus_bitrate.txt 96)}"
AAC_BITRATE="${ICECAST_AAC_BITRATE:-$(read_state_num liquidsoap_aac_bitrate.txt 192)}"
OPUS_BITRATE="$(stream_bitrate_or_default "$OPUS_BITRATE" 96)"
AAC_BITRATE="$(stream_bitrate_or_default "$AAC_BITRATE" 192)"
FLAC_BITRATE_EST=900

# kbps → bytes/sec is bitrate * 1000 / 8 = bitrate * 125.
ICECAST_BURST_SIZE=$(( BUFFER_SECONDS * STREAM_BITRATE * 125 ))

# queue-size is the per-client backlog before Icecast drops a lagging listener.
# It must comfortably exceed burst-size or a client is evicted the moment it
# falls behind its own primed buffer; 4x, floored at 2 MB (#993).
ICECAST_QUEUE_SIZE=$(( ICECAST_BURST_SIZE * 4 ))
[ "$ICECAST_QUEUE_SIZE" -lt 2097152 ] && ICECAST_QUEUE_SIZE=2097152

echo "broadcast: listener buffer ${BUFFER_SECONDS}s @ mp3 ${STREAM_BITRATE}kbps" \
     "/ opus ${OPUS_BITRATE}kbps / aac ${AAC_BITRATE}kbps / flac ~${FLAC_BITRATE_EST}kbps" >&2

# Listener auth (#478): only a literal 'true' in the controller-written flag
# enables it (missing/garbled -> public). Each stream mount then gets an
# <authentication type="url"> block and icecast POSTs listener connects to the
# controller. The password lives ONLY in settings.json and applies live; this
# render matters only when the toggle flips.
LISTENER_AUTH_FLAG=$STATE_DIR/icecast_listener_auth.txt
LISTENER_AUTH_URL="${LISTENER_AUTH_URL:-http://controller:7701/listener-auth}"
LISTENER_AUTH=false
if [ "$(tr -d '[:space:]' 2>/dev/null < "$LISTENER_AUTH_FLAG")" = "true" ]; then
    LISTENER_AUTH=true
    echo "broadcast: listener auth ON — mounts require credentials via $LISTENER_AUTH_URL" >&2
fi

# One <mount> block per stream mount, ALWAYS rendered (not just under auth):
# burst-size is a byte count, so the global <limits> value sized for MP3 lands
# wrong elsewhere (22s of mp3-192k is ~43s of opus-96k, ~6s of FLAC).
MOUNTS_XML=/etc/icecast2/stream-mounts.xml
: > "$MOUNTS_XML"
emit_mount() {
    # $1 = mount path, $2 = kbps used to size this mount's burst
    _burst=$(( BUFFER_SECONDS * $2 * 125 ))
    _queue=$(( _burst * 4 ))
    [ "$_queue" -lt 2097152 ] && _queue=2097152
    echo "broadcast:   $1 @ ${2}kbps → burst-size ${_burst}B, queue-size ${_queue}B" >&2
    {
        echo '    <mount type="normal">'
        echo "        <mount-name>$1</mount-name>"
        echo "        <burst-size>$_burst</burst-size>"
        echo "        <queue-size>$_queue</queue-size>"
        if [ "$LISTENER_AUTH" = true ]; then
            echo '        <authentication type="url">'
            echo "            <option name=\"listener_add\" value=\"$(xml_escape "$LISTENER_AUTH_URL")\"/>"
            echo '            <option name="auth_header" value="icecast-auth-user: 1"/>'
            echo '        </authentication>'
        fi
        echo '    </mount>'
    } >> "$MOUNTS_XML"
}
emit_mount /stream.mp3  "$STREAM_BITRATE"
emit_mount /stream.opus "$OPUS_BITRATE"
emit_mount /stream.flac "$FLAC_BITRATE_EST"
emit_mount /stream.aac  "$AAC_BITRATE"

# ICECAST_TRUSTED_PROXY_IPS (explicit) wins over DNS for
# ICECAST_TRUSTED_PROXY_HOSTS (default 'caddy', the bundled edge).
#
# The DNS path is best-effort and misses the first cold boot (caddy depends_on
# this container being healthy, so the name cannot resolve yet) and misses
# forever on docker-compose.byo.yml, where there is no caddy service at all —
# which is why the marker records the source tried, not just the count (#1613).
# A miss degrades to the connecting peer's address, never to a wrong IP. Pin the
# edge with ICECAST_TRUSTED_PROXY_IPS (docs/reverse-proxy.md).
TRUSTED_XML=/etc/icecast2/trusted-proxies.xml
TRUSTED_LIST=""
TRUSTED_SOURCE=ICECAST_TRUSTED_PROXY_IPS
if [ -n "${ICECAST_TRUSTED_PROXY_IPS:-}" ]; then
    TRUSTED_LIST=$(echo "$ICECAST_TRUSTED_PROXY_IPS" | tr ',' ' ')
else
    TRUSTED_SOURCE=ICECAST_TRUSTED_PROXY_HOSTS
    for _host in $(echo "${ICECAST_TRUSTED_PROXY_HOSTS:-caddy}" | tr ',' ' '); do
        # ahosts, not hosts: `getent hosts` returns ONE address family, so on a
        # dual-stack network it can return only the IPv6 while Caddy dials over
        # IPv4, and the exact-IP match never fires.
        _found=$(getent ahosts "$_host" 2>/dev/null | awk '{print $1}' | sort -u || true)
        [ -n "$_found" ] && TRUSTED_LIST="$TRUSTED_LIST $_found"
    done
fi
# Unquoted on purpose — the list is space-separated candidates.
# shellcheck disable=SC2086
render_trusted_proxies "$TRUSTED_XML" "$TRUSTED_SOURCE" $TRUSTED_LIST

# Splice the generated blocks (empty file = nothing) at their markers.
write_icecast_config

# Launch the pair, then wait for either to die.
echo "broadcast: starting icecast2" >&2
sudo -E -u icecast2 icecast2 -n -c "$RENDERED" &
ICECAST_PID=$!

# Wait up to ~10s for icecast to accept HTTP, or liquidsoap can beat it and
# bail with "Cannot connect to remote host" on its first source connect.
for i in 1 2 3 4 5 6 7 8 9 10; do
    if curl -fsS http://localhost:7702/ > /dev/null 2>&1; then
        echo "broadcast: icecast accepting connections after ${i}s" >&2
        break
    fi
    sleep 1
done

echo "broadcast: starting liquidsoap" >&2
# Keep Icecast admin and relay credentials out of the mixer.
sudo -n -H -u liquidsoap --preserve-env=SUBWAVE_STATE_DIR,SUBWAVE_TELNET_BIND_ADDR,ICECAST_HOST,ICECAST_SOURCE_PASSWORD,TZ,SSL_CERT_FILE,SSL_CERT_DIR,CURL_CA_BUNDLE -- liquidsoap /etc/liquidsoap/radio.liq &
LIQ_PID=$!

trap 'kill -TERM "$ICECAST_PID" "$LIQ_PID" 2>/dev/null || true' INT TERM

wait -n "$ICECAST_PID" "$LIQ_PID"
EXIT=$?

echo "broadcast: child exited ($EXIT) — taking the other down" >&2
kill -TERM "$ICECAST_PID" "$LIQ_PID" 2>/dev/null || true
wait 2>/dev/null || true

exit "$EXIT"
