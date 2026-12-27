#!/usr/bin/env bash
# State shared by both broadcast supervisors. Boot continues on a degraded
# cache or playlist (#1300). Credential publication must succeed before launch.

# Replace the directory entry, never open an old destination for writing.
# mktemp starts private even when the previous generation was readable.
publish_file() {
    local dest=$1 mode=$2 owner=$3 tmp
    shift 3
    tmp=$(mktemp -- "$dest.XXXXXXXX") || return 1
    if "$@" > "$tmp" && chmod "$mode" "$tmp" &&
        { [ -z "$owner" ] || chown -h "$owner" "$tmp"; } &&
        mv -fT -- "$tmp" "$dest"; then
        return 0
    fi
    rm -f -- "$tmp"
    return 1
}

write_icecast_config() {
    publish_file "$RENDERED" 600 icecast2 render_icecast_template "$TEMPLATE" "$MOUNTS_XML" "$TRUSTED_XML"
}

write_trusted_proxy_marker() {
    [ -n "${STATE_DIR:-}" ] || return 0
    local marker=$STATE_DIR/trusted-proxies.json
    if ! publish_file "$marker" 644 '' printf '{"count":%s,"source":"%s","proxies":%s,"dropped":%s,"at":%s}\n' \
            "$1" "$2" "$3" "$4" "$(date +%s)" 2>/dev/null; then
        state_warn "could not write $marker — the station is unaffected, but the admin Listeners table cannot explain a missing trusted proxy"
    fi
    return 0
}

state_owned_file() {
    [ ! -L "$1" ] && [ -f "$1" ] && [ "$(stat -c '%u:%h' -- "$1" 2>/dev/null)" = "$EUID:1" ]
}

state_prepare_dir() {
    local p=$1 mode=$2 owner=$3
    local -a run_as=()
    if [ -L "$p" ] || ! mkdir -p -- "$p" 2>/dev/null; then
        state_warn "state dir $p unavailable or symlinked — skipping permission changes"
        return 0
    fi
    # In the images the supervisor is root. Local, unprivileged runs own
    # their scratch directories and cannot change uid/gid.
    if [ "$EUID" -eq 0 ] && ! chown -h "$owner" "$p" 2>/dev/null; then
        state_warn "cannot set owner $owner on $p — check mount permissions"
        return 0
    fi
    # The mixer can rename its own scratch directory even under sticky.
    # Never run a privileged chmod through that mutable name.
    if [ "$owner" = liquidsoap:liquidsoap ]; then run_as=(as_mixer); fi
    if [ -L "$p" ] || [ ! -d "$p" ] || ! "${run_as[@]}" chmod "$mode" "$p" 2>/dev/null; then
        state_warn "cannot set mode $mode on $p — check mount permissions"
    fi
    return 0
}

state_prepare_file() {
    local p=$1 tmp
    # No touch or redirection through an existing name. Keep the old playlist
    # intact, including a concurrent refresh by the controller.
    if [ ! -e "$p" ] && [ ! -L "$p" ] && tmp=$(mktemp -- "$p.XXXXXXXX" 2>/dev/null); then
        mv -nT -- "$tmp" "$p" 2>/dev/null || true
        rm -f -- "$tmp" 2>/dev/null || true
    fi
    if ! state_owned_file "$p" || ! chmod 644 "$p" 2>/dev/null; then
        state_warn "state file $p unavailable, linked or owned by another user — check the mount"
    fi
    return 0
}

bootstrap_state_dirs() {
    local root=$1 dir=$2 sub file
    # The mixer can publish markers, but cannot unlink root's passwords.
    # voice-io.ts assigns the five disposable handoffs to the mixer uid.
    state_prepare_dir "$root" 1775 root:liquidsoap
    if [ "$dir" != "$root" ]; then
        state_prepare_dir "$dir" 1775 root:liquidsoap
    fi
    [ -d "$dir" ] && [ ! -L "$dir" ] || return 0
    for sub in voices sessions sfx; do
        state_prepare_dir "$dir/$sub" 755 root:root
    done
    state_prepare_dir "$dir/liquidsoap-tmp" 755 liquidsoap:liquidsoap
    state_prepare_dir "$dir/archive" 1775 root:liquidsoap
    state_prepare_dir "$dir/logs" 775 root:liquidsoap
    # Both sidecars run as 10001:10001. Heavy TTS writes speech and jingles,
    # the analyzer writes stems and transitions, including a relocated cache.
    for sub in voice jingles stems transitions; do
        state_prepare_dir "$dir/$sub" 775 root:10001
    done
    if [ -n "${SUBWAVE_STEMS_DIR:-}" ] && [ "$SUBWAVE_STEMS_DIR" != "$dir/stems" ]; then
        state_prepare_dir "$SUBWAVE_STEMS_DIR" 775 root:10001
    fi
    state_prepare_file "$dir/auto.m3u"
    state_prepare_file "$dir/jingles.m3u"
    if [ -d "$dir/archive" ] && [ ! -L "$dir/archive" ]; then
        state_prepare_file "$dir/archive/.ndignore"
    fi
    # Upgrade pending commands and markers left by older root-run images.
    # Never follow links or transfer ownership of a second hard link.
    if [ "$EUID" -eq 0 ]; then
        for file in next.txt jingle-now.txt intro.txt say.txt sfx.txt next-read.json now-playing.json \
                jingle-playing.json bed-playing.json voice-playing.json music-starved.json \
                pause-talk-playing.json pause-talk-voice-accepted.json pause-talk-voice-started.json; do
            if state_owned_file "$dir/$file"; then
                chown -h liquidsoap:liquidsoap "$dir/$file" || state_warn "cannot transfer $file to the mixer"
            fi
        done
    fi
    return 0
}

prepare_mixer_log() {
    local dir=$1
    [ ! -L "$dir" ] || return 0
    state_prepare_dir "$dir" 775 root:liquidsoap
    if [ "$EUID" -eq 0 ] && state_owned_file "$dir/radio.log"; then
        chown -h liquidsoap:liquidsoap "$dir/radio.log" || state_warn "cannot transfer radio.log to the mixer"
    fi
}

# On an operator-linked log volume, even the probe and rotation must have
# only the mixer's permissions. Both images start as root and include sudo.
as_mixer() {
    if [ "$EUID" -eq 0 ]; then
        sudo -n -u liquidsoap -- "$@"
    else
        "$@"
    fi
}

rotate_mixer_log() {
    local file=$1/radio.log
    if [ ! -L "$file" ] && [ -f "$file" ] && [ "$(stat -c %s "$file" 2>/dev/null || echo 0)" -gt 52428800 ]; then
        as_mixer mv -fT -- "$file" "$file.old" || state_warn "cannot rotate $file"
    fi
}

# Env overrides win over the raw KEY=value file. Never source it as shell code.
init_secrets() {
    local ENV_SRC="${ICECAST_SOURCE_PASSWORD:-}"
    local ENV_ADM="${ICECAST_ADMIN_PASSWORD:-}"
    local ENV_REL="${ICECAST_RELAY_PASSWORD:-}"

    local parent=${SECRETS%/*} key value
    if [ -L "$parent" ] || [ ! -O "$parent" ] || [ ! -k "$parent" ]; then
        state_warn "unsafe parent for $SECRETS — check directory owner and sticky bit"
        return 1
    fi
    if [ -e "$SECRETS" ] || [ -L "$SECRETS" ]; then
        if ! state_owned_file "$SECRETS" || [ "$(stat -c %a -- "$SECRETS")" != 600 ]; then
            state_warn "refusing unsafe $SECRETS — expected a private regular file owned by the supervisor"
            return 1
        fi
        while IFS='=' read -r key value; do
            case "$key" in
                ICECAST_SOURCE_PASSWORD) ICECAST_SOURCE_PASSWORD=$value ;;
                ICECAST_ADMIN_PASSWORD) ICECAST_ADMIN_PASSWORD=$value ;;
                ICECAST_RELAY_PASSWORD) ICECAST_RELAY_PASSWORD=$value ;;
            esac
        done < "$SECRETS" || return 1
    fi

    [ -n "$ENV_SRC" ] && ICECAST_SOURCE_PASSWORD="$ENV_SRC"
    [ -n "$ENV_ADM" ] && ICECAST_ADMIN_PASSWORD="$ENV_ADM"
    [ -n "$ENV_REL" ] && ICECAST_RELAY_PASSWORD="$ENV_REL"

    [ -z "${ICECAST_SOURCE_PASSWORD:-}" ] && ICECAST_SOURCE_PASSWORD="$(openssl rand -hex 16)"
    [ -z "${ICECAST_ADMIN_PASSWORD:-}"  ] && ICECAST_ADMIN_PASSWORD="$(openssl rand -hex 16)"
    [ -z "${ICECAST_RELAY_PASSWORD:-}"  ] && ICECAST_RELAY_PASSWORD="$(openssl rand -hex 16)"

    local password
    for password in "$ICECAST_SOURCE_PASSWORD" "$ICECAST_ADMIN_PASSWORD" "$ICECAST_RELAY_PASSWORD"; do
        case "$password" in
            '') state_warn 'Could not generate an Icecast password'; return 1 ;;
            *$'\n'*|*$'\r'*) state_warn 'Icecast passwords cannot contain CR/LF'; return 1 ;;
        esac
    done
    publish_file "$SECRETS" 600 '' printf 'ICECAST_SOURCE_PASSWORD=%s\nICECAST_ADMIN_PASSWORD=%s\nICECAST_RELAY_PASSWORD=%s\n' \
        "$ICECAST_SOURCE_PASSWORD" "$ICECAST_ADMIN_PASSWORD" "$ICECAST_RELAY_PASSWORD" || return 1

    export ICECAST_SOURCE_PASSWORD ICECAST_ADMIN_PASSWORD ICECAST_RELAY_PASSWORD
    # Liquidsoap connects over loopback; radio.liq reads ICECAST_HOST.
    export ICECAST_HOST=localhost
}
