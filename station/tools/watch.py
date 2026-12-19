#!/usr/bin/env python3
"""Сторож эфира: оповещение владельцу, когда ведущая молчит или эфир сломан.

    python station/tools/watch.py
    python station/tools/watch.py --audio  # короткий замер публичного MP3 через FFmpeg

О молчащем голосе, аварийной петле или упавшей комнате владелец узнавал на слух,
от слушателей или из баннера в плеере. Данные для проверки станция уже отдаёт по
HTTP — сторож опрашивает их из задачи планировщика раз в 5 минут:

| Проверка | Адрес | Сбой |
|---|---|---|
| мостик TTS | `TTS_BRIDGE_URL/health` | не `200 {"ok": true}` дольше 15 минут подряд — ведущая молчит |
| эфир | `WATCH_STATION_URL/api/state` | `musicStarved: true` (аварийная петля) или нет ответа |
| поток | `WATCH_STATION_URL/api/now-playing` | `streamOnline` не true, нет трека или трек идёт дольше длины + 5 мин (без длины — 20 мин) — микшер стоит |
| комната | `WATCH_STATION_URL/room/health` | не `200 {"ok": true}` |
| контроллер | `WATCH_STATION_URL/api/health` | не `200 {"status": "on-air"}` |

Мостик получает 15 минут: F5 на хосте GPU поднимается не мгновенно, а без Docker до
логона там нет и мостика — короткий провал не повод будить владельца. Поток — со
второго запуска подряд (перезапуск контроллера). Остальное — сразу: аварийная петля
и упавший контроллер слышны слушателям уже сейчас.

Поток проверяется отдельно, потому что упавший микшер не виден ни в одной другой
проверке: `music-starved.json` перестаёт обновляться, через 60 с контроллер отвечает
«не голодает», `/api/health` — константа, комната жива.

Сообщение — одно на переходе в сбой и одно о восстановлении, без повторов каждые
5 минут; состояние между запусками — в `WATCH_STATE_FILE`. Недоставленное
сообщение повторяется в следующий запуск. Канал — `WATCH_NOTIFY_CMD` (текст на
stdin; у нас — `telegram-send.sh` бандла). Без него сообщения печатаются в
stdout, и при сбое код выхода 1.

Адреса — из окружения или `station/.env` (шаблон — `station/.env.example`).
Только стандартная библиотека: задача идёт в session 0 планировщика.
"""
import argparse
from array import array
import http.client
import json
import math
import os
import shlex
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENV_FILE = HERE.parent / ".env"
KEYS = ("TTS_BRIDGE_URL", "WATCH_STATION_URL", "WATCH_NOTIFY_CMD", "WATCH_STATE_FILE")
REQUIRED = ("TTS_BRIDGE_URL", "WATCH_STATION_URL")
# мостик сам ждёт /health F5 до 10 с — запас сверху
TIMEOUT = 15
# telegram-send.sh повторяет недоставленное с паузами 30 и 90 с
NOTIFY_TIMEOUT = 300
# сколько секунд сбой должен длиться, прежде чем о нём сообщить. Поток — со
# второго запуска подряд: после перезапуска контроллера статус Icecast до 15 с
# не опрошен, и streamOnline в это время false
GRACE = {"bridge": 15 * 60, "stream": 4 * 60}
LABELS = {"bridge": "мостик TTS (ведущая молчит)", "air": "эфир",
          "stream": "поток (эфир стоит)", "room": "комната (чат)", "api": "контроллер"}
# Трек «стоит», если с его начала прошло больше длины + запас: стык, джингл,
# пауза ведущей между песнями идут без нового now-playing. Без длины — порог
# по возрасту начала.
STALE_MARGIN = 5 * 60
STALE_NO_DURATION = 20 * 60
AUDIO_SECONDS = 10
AUDIO_TIMEOUT = 25
AUDIO_RATE = 48_000
AUDIO_CHANNELS = 2
SILENCE_DBFS = -50


def _unquote(value: str) -> str:
    # кавычки снимаются, только если ими обёрнуто всё значение: в команде
    # оповещения свои кавычки — "C:\Program Files\…\bash.exe" скрипт
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"" \
            and value[0] not in value[1:-1]:
        return value[1:-1]
    return value


def load_config(environ=os.environ, env_file: Path = ENV_FILE,
                required: tuple[str, ...] = REQUIRED) -> dict[str, str]:
    """Значения — из окружения, недостающие — из `station/.env`."""
    values = {}
    if env_file.is_file():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                values[key.strip()] = _unquote(value.strip())
    values.update({k: environ[k] for k in KEYS if environ.get(k)})
    missing = [k for k in required if not values.get(k)]
    if missing:
        raise SystemExit(f"не заданы {', '.join(missing)}: окружение или {env_file} "
                         f"(шаблон — station/.env.example)")
    cfg = {k: values.get(k, "") for k in KEYS}
    if not cfg["WATCH_STATE_FILE"]:
        base = environ.get("LOCALAPPDATA") or str(Path.home() / ".cache")
        cfg["WATCH_STATE_FILE"] = str(Path(base) / "subwave-watch.json")
    return cfg


def fetch(url: str, timeout: float = TIMEOUT) -> tuple[int | None, object, str]:
    """(HTTP-код, тело JSON или None, ошибка соединения или "")."""
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            code, raw = r.status, r.read()
    except urllib.error.HTTPError as e:
        code = e.code
        try:
            raw = e.read()
        except (http.client.HTTPException, OSError):
            # тело 5xx оборвалось — код уже есть, сбой виден и без тела
            raw = b""
    except (urllib.error.URLError, http.client.HTTPException, OSError, TimeoutError) as e:
        return None, None, f"{type(e).__name__}: {e}"
    try:
        return code, json.loads(raw.decode("utf-8", "replace")), ""
    except ValueError:
        return code, None, ""


def _dbfs(amplitude: float) -> float:
    return 20 * math.log10(amplitude / 32768) if amplitude else -math.inf


def _audio_levels(pcm: bytes) -> tuple[float, float, float, list[tuple[float, float]]] | None:
    frame_bytes = 2 * AUDIO_CHANNELS
    samples = array("h")
    samples.frombytes(pcm[:len(pcm) - len(pcm) % frame_bytes])
    if not samples:
        return None
    if sys.byteorder != "little":
        samples.byteswap()
    rate = AUDIO_RATE * AUDIO_CHANNELS
    window = rate // 4
    cutoff = 32768 * 10 ** (SILENCE_DBFS / 20)
    peak = 0
    silent = []
    for start in range(0, len(samples), window):
        end = min(start + window, len(samples))
        window_peak = max(map(abs, samples[start:end]))
        peak = max(peak, window_peak)
        if window_peak <= cutoff:
            if silent and silent[-1][1] == start:
                silent[-1] = (silent[-1][0], end)
            else:
                silent.append((start, end))
    rms = math.sqrt(sum(sample * sample for sample in samples) / len(samples))
    return (len(samples) / rate, _dbfs(peak), _dbfs(rms),
            [(start / rate, end / rate) for start, end in silent])


def measure_audio(station: str, now, get) -> int:
    station = station.rstrip("/")
    code, state, error = get(station + "/api/state")
    idle = state.get("streamIdle") if code == 200 and not error and isinstance(state, dict) else None
    mode = "да" if idle is True else "нет" if idle is False else "неизвестно"
    measured_at = datetime.fromtimestamp(now(), timezone.utc).isoformat(timespec="seconds")
    print(f"Начало замера: {measured_at}. Штатное ожидание перед подключением: {mode}.")
    command = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
               "-rw_timeout", "8000000", "-f", "mp3", "-i", station + "/stream.mp3",
               "-map", "0:a:0", "-t", str(AUDIO_SECONDS), "-ac", str(AUDIO_CHANNELS),
               "-ar", str(AUDIO_RATE), "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1"]
    problem = ""
    try:
        result = subprocess.run(command, capture_output=True, timeout=AUDIO_TIMEOUT)
        pcm = result.stdout
        if result.returncode:
            problem = f"код FFmpeg {result.returncode}"
    except subprocess.TimeoutExpired as exc:
        pcm, problem = exc.stdout or b"", "истекло время замера"
    except OSError:
        pcm, problem = b"", "не удалось запустить FFmpeg"

    levels = _audio_levels(pcm)
    if levels is None:
        detail = f" ({problem})" if problem else ""
        print(f"Нет декодируемых аудиокадров{detail}. Длительность 0 с.")
        return 1
    duration, peak, rms, silent = levels
    signal = "Тишина" if peak <= SILENCE_DBFS else "Есть сигнал"
    intervals = ", ".join(f"{start:.2f}–{end:.2f} с" for start, end in silent) or "нет"
    print(f"{signal}. Длительность {duration:.2f} с. Пик {peak:.1f} dBFS, RMS {rms:.1f} dBFS.")
    print(f"Интервалы тишины (пик ≤ {SILENCE_DBFS} dBFS): {intervals}.")
    if problem:
        print(f"Замер прерван ({problem}).")
    return 0


def _http_problem(code, body) -> str:
    tail = f" {json.dumps(body, ensure_ascii=False)[:120]}" if body is not None else ""
    return f"HTTP {code}{tail}"


def _clock(epoch_ms) -> str:
    """« с ЧЧ:ММ» по времени контроллера в мс; непригодное — пустая строка."""
    if not isinstance(epoch_ms, (int, float)):
        return ""
    try:
        return f" с {datetime.fromtimestamp(epoch_ms / 1000):%H:%M}"
    except (OverflowError, OSError, ValueError):
        return ""


def _stream_problem(code, body, err, now: float, clock: dict | None = None) -> str | None:
    """Эфир по самому потоку, а не по флагам микшера.

    Упавший broadcast не виден ни в одной другой проверке: music-starved.json
    перестаёт обновляться, и через 60 с контроллер отвечает «не голодает»,
    /api/health — константа, комната жива. Видно две вещи: Icecast без
    источника (`streamOnline`) и трек, который «играет» дольше своей длины —
    `nowPlaying.timestamp` пишет radio.liq в начале каждого трека.
    """
    if err:
        return f"/api/now-playing не отвечает ({err})"
    if code != 200 or not isinstance(body, dict):
        return "/api/now-playing: " + _http_problem(code, body)
    if body.get("streamOnline") is not True:
        return "Icecast без источника — микшер не вещает"
    track = body.get("nowPlaying")
    started = track.get("timestamp") if isinstance(track, dict) else None
    if not isinstance(started, (int, float)):
        return "нет текущего трека — микшер не пишет now-playing"
    if clock is None:
        clock = {}
    if body.get("streamIdle") is True:
        clock.update(since=now, alerted=False, idle=True)
        clock.pop("resumedAt", None)
        return None
    if clock.get("idle") is True:
        clock.update(idle=False, resumedAt=now)
    resumed = clock.get("resumedAt")
    if isinstance(resumed, (int, float)) and 0 <= now - resumed < STALE_MARGIN:
        return None
    duration = track.get("duration")
    known = isinstance(duration, (int, float)) and duration > 0
    age = now - started
    if age <= (duration + STALE_MARGIN if known else STALE_NO_DURATION):
        return None
    name = " — ".join(str(track[k]) for k in ("artist", "title") if track.get(k))
    return (f"трек «{name}» начался {round(age / 60)} мин назад"
            + (f" при длине {round(duration / 60)} мин" if known else "")
            + " — микшер стоит")


def check(cfg: dict[str, str], now: float, get=fetch,
          stream_clock: dict | None = None) -> dict[str, str | None]:
    """Имя проверки → None (в порядке) или текст сбоя."""
    station = cfg["WATCH_STATION_URL"].rstrip("/")
    out = {}

    code, body, err = get(cfg["TTS_BRIDGE_URL"].rstrip("/") + "/health")
    out["bridge"] = (f"нет ответа ({err})" if err
                     else None if code == 200 and isinstance(body, dict) and body.get("ok") is True
                     else _http_problem(code, body))

    code, body, err = get(station + "/api/state")
    idle = body.get("streamIdle") if code == 200 and not err and isinstance(body, dict) else None
    if err:
        out["air"] = f"/api/state не отвечает ({err})"
    elif code != 200 or not isinstance(body, dict):
        out["air"] = "/api/state: " + _http_problem(code, body)
    elif body.get("musicStarved") is True:
        out["air"] = "музыка на аварийной петле" + _clock(body.get("musicStarvedSince"))
    else:
        out["air"] = None

    code, body, err = get(station + "/api/now-playing")
    if isinstance(body, dict):
        if not isinstance(idle, bool):
            idle = body.get("streamIdle", (stream_clock or {}).get("idle"))
        body = {**body, "streamIdle": idle}
    out["stream"] = _stream_problem(code, body, err, now, stream_clock)

    for name, path, key, expected in (
        ("room", "/room/health", "ok", True),
        ("api", "/api/health", "status", "on-air"),
    ):
        code, body, err = get(station + path)
        if err:
            out[name] = f"нет ответа ({err})"
        elif code != 200:
            out[name] = _http_problem(code, body)
        elif not isinstance(body, dict):
            out[name] = "HTTP 200: ожидался объект JSON (проверьте ответ прокси)"
        elif (body.get(key) is not True if expected is True else body.get(key) != expected):
            out[name] = f"HTTP 200: ожидалось {key}={json.dumps(expected)}"
        else:
            out[name] = None
    return out


def step(results: dict, state: dict, now: float):
    """Переход состояния за один запуск.

    `state` — имя → {"since", "alerted", "problem"}; нет записи — в порядке.
    Возвращает (новое состояние, алерты, восстановления). В новом состоянии
    алерты ещё не помечены отправленными — это делает `settle` после доставки.
    """
    new, alerts, recovered = {}, [], []
    for name, problem in results.items():
        prev = state.get(name)
        if problem is None:
            if prev and prev.get("alerted"):
                recovered.append((name, now - prev["since"]))
            continue
        since = prev["since"] if prev else now
        alerted = bool(prev and prev.get("alerted"))
        new[name] = {"since": since, "alerted": alerted, "problem": problem}
        if not alerted and now - since >= GRACE.get(name, 0):
            alerts.append((name, problem, now - since))
    return new, alerts, recovered


def settle(new: dict, old: dict, alerts, recovered, delivered: bool) -> dict:
    """Состояние после попытки доставки: недоставленное повторится."""
    if delivered:
        for name, *_ in alerts:
            new[name]["alerted"] = True
    else:
        # о восстановлении не сообщено — запись остаётся «оповещённой», и
        # следующий запуск в порядке попробует сообщить снова
        for name, _ in recovered:
            new[name] = old[name]
    return new


def _minutes(seconds: float) -> int:
    return max(1, round(seconds / 60))


def render(alerts, recovered) -> str:
    lines = []
    for name, problem, lasted in alerts:
        lines.append(f"СБОЙ {LABELS[name]}: {problem}"
                     + (f" — уже {_minutes(lasted)} мин" if GRACE.get(name) else ""))
    for name, lasted in recovered:
        lines.append(f"В ПОРЯДКЕ {LABELS[name]} — сбой длился ~{_minutes(lasted)} мин")
    return "radio, сторож эфира:\n" + "\n".join(lines) if lines else ""


def notify(cmd: str, text: str) -> bool:
    """Отправить текст командой оповещения (на stdin). True — доставлено."""
    if not cmd:
        return True
    # Windows разбирает строку команды сам (CreateProcess): обратные слеши путей
    # там не экранирование, и shlex их съел бы
    argv = cmd if os.name == "nt" else shlex.split(cmd)
    try:
        p = subprocess.run(argv, input=text.encode("utf-8"), capture_output=True,
                           timeout=NOTIFY_TIMEOUT)
    except (OSError, subprocess.TimeoutExpired) as e:
        print(f"оповещение не отправлено: {type(e).__name__}: {e}", file=sys.stderr)
        return False
    if p.returncode != 0:
        err = p.stderr.decode("utf-8", "replace").strip()[-300:]
        print(f"оповещение не отправлено (код {p.returncode}): {err}", file=sys.stderr)
        return False
    return True


def _valid_entry(entry) -> bool:
    return (isinstance(entry, dict)
            and isinstance(entry.get("since"), (int, float))
            and not isinstance(entry.get("since"), bool)
            and isinstance(entry.get("alerted", False), bool))


def load_state(path: Path) -> dict:
    """Состояние прошлых запусков; непригодное — пустое.

    Испорченное состояние стоит в худшем случае повторного сообщения, а не
    молчащего сторожа: запись без `since` или не объект иначе роняла `step`.
    """
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as e:
        print(f"{path}: состояние не прочитано ({e}) — начинаю с чистого",
              file=sys.stderr)
        return {}
    if not isinstance(data, dict) or not all(_valid_entry(v) for v in data.values()):
        print(f"{path}: состояние другой формы — начинаю с чистого", file=sys.stderr)
        return {}
    return data


def save_state(path: Path, state: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, path)


def main(argv=None, now=time.time, get=fetch, environ=os.environ,
         env_file: Path = ENV_FILE) -> int:
    parser = argparse.ArgumentParser(description="сторож эфира станции")
    parser.add_argument("--audio", action="store_true",
                        help=f"замерить до {AUDIO_SECONDS} секунд публичного MP3-потока через FFmpeg")
    args = parser.parse_args(argv)
    try:
        # консоль задачи планировщика — не UTF-8: кириллица иначе роняет печать
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, OSError):
        pass
    if args.audio:
        cfg = load_config(environ, env_file, required=("WATCH_STATION_URL",))
        return measure_audio(cfg["WATCH_STATION_URL"], now, get)
    cfg = load_config(environ, env_file)
    state_path = Path(cfg["WATCH_STATE_FILE"])
    old = load_state(state_path)
    stream_clock = old.pop("_streamClock", {})
    t = now()
    results = check(cfg, t, get, stream_clock)
    new, alerts, recovered = step(results, old, t)
    text = render(alerts, recovered)
    delivered = True
    if text:
        print(text)
        delivered = notify(cfg["WATCH_NOTIFY_CMD"], text)
    saved = settle(new, old, alerts, recovered, delivered)
    save_state(state_path, {**saved, **({"_streamClock": stream_clock} if stream_clock else {})})

    for name, problem in results.items():
        entry = new.get(name)
        status = "ok" if problem is None else (
            f"{problem} (сбой {_minutes(t - entry['since'])} мин)")
        print(f"{name}: {status}")
    if not delivered:
        return 1
    if not cfg["WATCH_NOTIFY_CMD"]:
        # без канала код выхода — единственный сигнал: сбой, дошедший до порога
        if any(t - e["since"] >= GRACE.get(n, 0) for n, e in new.items()):
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
