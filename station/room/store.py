"""Лента комнаты в SQLite.

База лежит на локальном диске хоста, не на шаре: SQLite на CIFS повреждается —
правило проекта. Таблица одна: и лента, и источник ответа на вопрос «сколько
этот слушатель написал за последнюю минуту». Второе хранилище ради счётчиков
дало бы два места, где живёт одна и та же правда.

Время передаётся параметром `now`, а не берётся изнутри: тест, зависящий от
календаря, зелёный через раз — тоже правило проекта.
"""
import sqlite3
import json
import threading
from datetime import datetime, timedelta, timezone

SCHEMA = """
CREATE TABLE IF NOT EXISTS request_push (
  request_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  listener_id TEXT NOT NULL,
  subscription TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (request_id, endpoint)
);
CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT NOT NULL,
  listener_id TEXT NOT NULL,
  name        TEXT NOT NULL,
  text        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_at ON messages (at);
CREATE INDEX IF NOT EXISTS messages_listener ON messages (listener_id, at);

-- подписки Web Push: адрес push-сервиса браузера и ключи шифрования.
-- `name` — имя слушателя на момент подписки, по нему ловится упоминание;
-- `last_success_at` — последний 2xx push-сервиса (NULL — успеха ещё не было)
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint        TEXT PRIMARY KEY,
  p256dh          TEXT NOT NULL,
  auth            TEXT NOT NULL,
  listener_id     TEXT NOT NULL,
  name            TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  failures        INTEGER NOT NULL DEFAULT 0,
  last_success_at TEXT
);

-- дизлайки слушателей: одна отметка слушателя на цель. target — song_id у
-- track, norm(artist) у artist; artist_key есть у всех строк: по нему дизлайки
-- песен складываются в предложение исполнителя
CREATE TABLE IF NOT EXISTS dislikes (
  listener_id TEXT NOT NULL,
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL,
  target      TEXT NOT NULL,
  artist_key  TEXT NOT NULL,
  song_id     TEXT NOT NULL,
  title       TEXT NOT NULL,
  artist      TEXT NOT NULL,
  album       TEXT NOT NULL,
  at          TEXT NOT NULL,
  PRIMARY KEY (listener_id, kind, target)
);
CREATE INDEX IF NOT EXISTS dislikes_artist ON dislikes (artist_key);

-- решение владельца по предложению (keep | blocked) и его время
CREATE TABLE IF NOT EXISTS dislike_decisions (
  kind       TEXT NOT NULL,
  target     TEXT NOT NULL,
  action     TEXT NOT NULL,
  decided_at TEXT NOT NULL,
  PRIMARY KEY (kind, target)
);
"""

# Подписка забывается по отказам, только если их подряд не меньше
# PUSH_FAILURES_MAX И успеха не было дольше PUSH_STALE_DAYS: так выглядит
# браузер, который удалили, не отписавшись. Одного счётчика мало — пачка 5xx
# за вечер означает беду push-сервиса, а не смерть подписки.
PUSH_FAILURES_MAX = 5
PUSH_STALE_DAYS = 30
PUSH_GONE = (404, 410)
# Сколько дней хранится лента. Она открыта всем, кто знает адрес станции,
# поэтому короткая память — часть защиты; неделя — то, что нужно от чата
# ведущему и слушателям.
RETENTION_DAYS = 7
# Как часто чистить ленту на пути чтения (`prune_on_read`)
PRUNE_READ_EVERY = timedelta(minutes=10)


def _iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).isoformat(timespec="seconds")


def _iso_ms(moment: datetime) -> str:
    """Время дизлайков и решений — с миллисекундами: решение владельца и
    дизлайк в одну секунду иначе были бы неразличимы, и новый дизлайк не
    вернул бы строку, скрытую решением."""
    return moment.astimezone(timezone.utc).isoformat(timespec="milliseconds")


class Store:
    def __init__(self, path: str, retention_days: int = RETENTION_DAYS,
                 now: datetime | None = None):
        # check_same_thread=False: сервер — ThreadingHTTPServer, соединение одно
        # на процесс. Блокировка — потому что рассылка push идёт фоновым
        # потоком: пара «запрос + commit» из двух потоков иначе может сойтись
        # на одном соединении и зафиксировать чужую половину.
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)
        self._migrate(now or datetime.now(timezone.utc))
        self.db.commit()
        self.retention_days = retention_days
        self.lock = threading.Lock()
        self._read_pruned_at: datetime | None = None
        self._expired_request_push = 0

    def _migrate(self, now: datetime) -> None:
        """Довести базу прежней схемы. `CREATE TABLE IF NOT EXISTS` заводит
        новые таблицы сам, а новую колонку в старой таблице — нет.

        `last_success_at` у подписок, заведённых до неё, ставится временем
        этого старта: о прошлых успехах ничего не известно, и отсчёт от даты
        подписки стёр бы давние подписки первым же отказом.
        """
        columns = {r["name"] for r in self.db.execute(
            "PRAGMA table_info(push_subscriptions)")}
        if "last_success_at" not in columns:
            # Колонка и её заполнение — одной транзакцией: упади процесс между
            # ними, следующий старт увидел бы колонку и не заполнил её вовсе
            self.db.execute("BEGIN")
            self.db.execute("ALTER TABLE push_subscriptions ADD COLUMN last_success_at TEXT")
            self.db.execute("UPDATE push_subscriptions SET last_success_at = ?", (_iso(now),))

    def close(self) -> None:
        self.db.close()

    def add(self, listener_id: str, name: str, text: str,
            now: datetime | None = None,
            rate: tuple[int, int] | None = None,
            room_rate: tuple[int, int] | None = None) -> dict | str:
        """Добавить сообщение. `rate` — (секунд, сообщений): лимит слушателя;
        `room_rate` — такой же, но на всю комнату. Исчерпан — строка-причина
        (`"listener"` или `"room"`), и ничего не добавлено.

        Общий потолок нужен потому, что `listener_id` выбирает сам клиент: новый
        id на каждое сообщение снимал бы личный лимит целиком. Личный
        проверяется первым — исчерпавшему свой честнее сказать про него.

        Подсчёт и вставка — под одной блокировкой, как у set_dislike: иначе два
        запроса разом прошли бы проверку оба.
        """
        now = now or datetime.now(timezone.utc)
        # Дробная часть нужна и в записи, и на границе скользящего окна.
        now = now.astimezone(timezone.utc)
        moment = now.isoformat()
        with self.lock:
            if rate is not None:
                seconds, cap = rate
                (count,) = self.db.execute(
                    "SELECT COUNT(*) FROM messages WHERE listener_id = ? AND at > ?",
                    (listener_id, (now - timedelta(seconds=seconds)).isoformat())).fetchone()
                if count >= cap:
                    return "listener"
            if room_rate is not None:
                seconds, cap = room_rate
                (count,) = self.db.execute(
                    "SELECT COUNT(*) FROM messages WHERE at > ?",
                    ((now - timedelta(seconds=seconds)).isoformat(),)).fetchone()
                if count >= cap:
                    return "room"
            cur = self.db.execute(
                "INSERT INTO messages (at, listener_id, name, text) VALUES (?, ?, ?, ?)",
                (moment, listener_id, name, text))
            self.db.commit()
        return {"id": cur.lastrowid, "at": moment, "name": name, "text": text}

    def since(self, after_id: int, limit: int,
              now: datetime | None = None) -> list[dict]:
        """Сообщения после `after_id`, не больше `limit` — самые свежие.

        Лимит режет хвост, а не голову: если за время отсутствия написали
        сотню сообщений, читать надо последние, а не первые.

        `now` — отсечь сообщения старше срока хранения на этот момент. Сервер
        передаёт его всегда: чистка на чтении идёт раз в PRUNE_READ_EVERY, а
        отдавать устаревшее нельзя ни минуты. Без него — лента как в базе.
        """
        edge = "" if now is None else _iso(now - timedelta(days=self.retention_days))
        with self.lock:
            rows = self.db.execute(
                "SELECT id, at, name, text FROM messages WHERE id > ? AND at > ? "
                "ORDER BY id DESC LIMIT ?", (after_id, edge, limit)).fetchall()
        return [dict(r) for r in reversed(rows)]

    def prune(self, now: datetime | None = None) -> int:
        """Удалить сообщения старше срока хранения. Возвращает число удалённых.

        `AUTOINCREMENT` в схеме стоит ради этого: без него SQLite переиспользует
        освободившиеся id, и курсор навыка («прочитано до N») начал бы
        пропускать новые сообщения с уже виденными номерами.
        """
        edge = _iso((now or datetime.now(timezone.utc))
                    - timedelta(days=self.retention_days))
        with self.lock:
            cur = self.db.execute("DELETE FROM messages WHERE at <= ?", (edge,))
            self.db.commit()
        return cur.rowcount

    def prune_on_read(self, now: datetime | None = None) -> int:
        """`prune()` для пути чтения — не чаще раза в PRUNE_READ_EVERY.

        Чистка шла только при записи, и тихий чат хранил старое сколь угодно
        долго: ведущий получал сообщения давностью больше срока хранения.
        Путь чтения открыт наружу, поэтому DELETE с commit на каждый запрос —
        лишняя работа, а при сроке в неделю десять минут ничего не решают.
        """
        now = now or datetime.now(timezone.utc)
        with self.lock:
            if (self._read_pruned_at is not None
                    and now - self._read_pruned_at < PRUNE_READ_EVERY):
                return 0
            self._read_pruned_at = now
        return self.prune(now)

    def subscribe(self, sub: dict, listener_id: str, name: str,
                  now: datetime | None = None, cap: int | None = None,
                  per_listener: int | None = None) -> bool:
        """Завести или обновить подписку. Повторная подписка того же браузера —
        обычное дело (плеер переподписывается при каждом открытии, чтобы имя
        для упоминаний не отставало), поэтому это upsert, а не отказ.

        Счётчик отказов upsert не трогает: переподписаться может кто угодно
        снаружи, и обнуление держало бы мёртвый адрес в рассылке вечно.

        `cap` — потолок подписок: новую сверх него не заводим (False), прежнюю
        обновляем всегда. `per_listener` — потолок на один `listener_id`: новая
        подписка сверх него вытесняет самую старую того же слушателя. Один id —
        один браузер, и лишние адреса у него — брошенные прежние подписки;
        отказ оставил бы настоящего слушателя без уведомлений из-за них.
        Проверка и вставка — под одной блокировкой.
        """
        with self.lock:
            known = self.db.execute(
                "SELECT 1 FROM push_subscriptions WHERE endpoint = ?",
                (sub["endpoint"],)).fetchone()
            if not known and per_listener is not None:
                self.db.execute(
                    "DELETE FROM push_subscriptions WHERE endpoint IN ("
                    " SELECT endpoint FROM push_subscriptions WHERE listener_id = ?"
                    " ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?)",
                    (listener_id, max(per_listener - 1, 0)))
            if cap is not None and not known:
                (count,) = self.db.execute(
                    "SELECT COUNT(*) FROM push_subscriptions").fetchone()
                if count >= cap:
                    self.db.rollback()
                    return False
            self.db.execute(
                "INSERT INTO push_subscriptions "
                "(endpoint, p256dh, auth, listener_id, name, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET "
                "p256dh = excluded.p256dh, auth = excluded.auth, "
                "listener_id = excluded.listener_id, name = excluded.name",
                (sub["endpoint"], sub["p256dh"], sub["auth"], listener_id, name,
                 _iso(now or datetime.now(timezone.utc))))
            self.db.commit()
        return True

    def unsubscribe(self, endpoint: str) -> bool:
        with self.lock:
            cur = self.db.execute("DELETE FROM push_subscriptions WHERE endpoint = ?",
                                  (endpoint,))
            self.db.commit()
        return cur.rowcount > 0

    def subscriptions(self) -> list[dict]:
        with self.lock:
            rows = self.db.execute(
                "SELECT endpoint, p256dh, auth, listener_id, name "
                "FROM push_subscriptions").fetchall()
        return [dict(r) for r in rows]

    def push_result(self, endpoint: str, status: int,
                    now: datetime | None = None) -> None:
        """Учесть ответ push-сервиса.

        404/410 — подписки больше нет, она забывается сразу. Успех обнуляет
        счётчик отказов и помечает время. 0 — сбой на стороне комнаты (сеть,
        DNS, таймаут; см. push.send): подписка тут ни при чём, и он не
        считается вовсе — иначе пять сообщений в чате во время обрыва стёрли
        бы все подписки разом. Прочий отказ (429, 5xx, …) растит счётчик, а
        подписку забывает, только если отказов подряд не меньше
        PUSH_FAILURES_MAX и успеха (или, пока его не было, подписки) нет
        дольше PUSH_STALE_DAYS.
        """
        if status == 0:
            return
        moment = now or datetime.now(timezone.utc)
        with self.lock:
            if status in PUSH_GONE:
                self.db.execute("DELETE FROM push_subscriptions WHERE endpoint = ?",
                                (endpoint,))
            elif 200 <= status < 300:
                self.db.execute("UPDATE push_subscriptions SET failures = 0, "
                                "last_success_at = ? WHERE endpoint = ?",
                                (_iso(moment), endpoint))
            else:
                self.db.execute("UPDATE push_subscriptions SET failures = failures + 1 "
                                "WHERE endpoint = ?", (endpoint,))
                self.db.execute(
                    "DELETE FROM push_subscriptions WHERE endpoint = ? AND failures >= ? "
                    "AND COALESCE(last_success_at, created_at) <= ?",
                    (endpoint, PUSH_FAILURES_MAX,
                     _iso(moment - timedelta(days=PUSH_STALE_DAYS))))
            self.db.commit()

    def set_dislike(self, row: dict, cap: int, now: datetime | None = None) -> str:
        """Поставить отметку: 'added', 'exists' (уже стояла — время не
        трогаем) или 'full' (в таблице уже `cap` записей).

        Проверка потолка и вставка — под одной блокировкой: иначе два запроса
        разом прошли бы проверку оба.
        """
        moment = _iso_ms(now or datetime.now(timezone.utc))
        with self.lock:
            if self.db.execute(
                    "SELECT 1 FROM dislikes WHERE listener_id = ? AND kind = ? "
                    "AND target = ?",
                    (row["listener_id"], row["kind"], row["target"])).fetchone():
                return "exists"
            (count,) = self.db.execute("SELECT COUNT(*) FROM dislikes").fetchone()
            if count >= cap:
                return "full"
            self.db.execute(
                "INSERT INTO dislikes (listener_id, name, kind, target, artist_key, "
                "song_id, title, artist, album, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (row["listener_id"], row["name"], row["kind"], row["target"],
                 row["artist_key"], row["song_id"], row["title"], row["artist"],
                 row["album"], moment))
            self.db.commit()
        return "added"

    def unset_dislike(self, listener_id: str, kind: str, target: str) -> bool:
        with self.lock:
            cur = self.db.execute(
                "DELETE FROM dislikes WHERE listener_id = ? AND kind = ? AND target = ?",
                (listener_id, kind, target))
            self.db.commit()
        return cur.rowcount > 0

    def rename_listener(self, listener_id: str, name: str) -> None:
        """Имя слушателя — во все его записи: назвался позже — владелец увидит
        имя и у прежних отметок."""
        with self.lock:
            self.db.execute("UPDATE dislikes SET name = ? WHERE listener_id = ?",
                            (name, listener_id))
            self.db.commit()

    def listener_dislikes(self, listener_id: str) -> list[dict]:
        with self.lock:
            rows = self.db.execute(
                "SELECT kind, target FROM dislikes WHERE listener_id = ?",
                (listener_id,)).fetchall()
        return [dict(r) for r in rows]

    def remap_song_ids(self, mapping: dict[str, str]) -> None:
        """Подтверждённая ротация id; последний голос/решение побеждает при слиянии."""
        if not mapping:
            return
        resolved = {}
        for old in mapping:
            target, seen = old, set()
            while target in mapping and mapping[target] != target:
                if target in seen:
                    raise ValueError("цикл в карте ротации")
                seen.add(target)
                target = mapping[target]
            resolved[old] = target
        with self.lock, self.db:
            for row in self.db.execute("SELECT * FROM dislikes").fetchall():
                target = resolved.get(row["target"], row["target"]) if row["kind"] == "track" else row["target"]
                song = resolved.get(row["song_id"], row["song_id"])
                if target == row["target"] and song == row["song_id"]:
                    continue
                self.db.execute(
                    "INSERT INTO dislikes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
                    "ON CONFLICT(listener_id, kind, target) DO UPDATE SET "
                    "name=excluded.name, artist_key=excluded.artist_key, song_id=excluded.song_id, "
                    "title=excluded.title, artist=excluded.artist, album=excluded.album, at=excluded.at "
                    "WHERE excluded.at >= dislikes.at",
                    (row["listener_id"], row["name"], row["kind"], target, row["artist_key"],
                     song, row["title"], row["artist"], row["album"], row["at"]))
                if target != row["target"]:
                    self.db.execute("DELETE FROM dislikes WHERE listener_id=? AND kind=? AND target=?",
                                    (row["listener_id"], row["kind"], row["target"]))
            for row in self.db.execute("SELECT * FROM dislike_decisions WHERE kind='track'").fetchall():
                target = resolved.get(row["target"], row["target"])
                if target == row["target"]:
                    continue
                self.db.execute(
                    "INSERT INTO dislike_decisions VALUES ('track', ?, ?, ?) "
                    "ON CONFLICT(kind, target) DO UPDATE SET action=excluded.action, decided_at=excluded.decided_at "
                    "WHERE excluded.decided_at > dislike_decisions.decided_at OR "
                    "(excluded.decided_at = dislike_decisions.decided_at AND excluded.action='keep')",
                    (target, row["action"], row["decided_at"]))
                self.db.execute("DELETE FROM dislike_decisions WHERE kind='track' AND target=?", (row["target"],))

    def watch_request(self, request_id: str, sub: dict, listener: str, cap: int,
                      per_listener: int, now: datetime | None = None) -> bool:
        moment = now or datetime.now(timezone.utc)
        with self.lock, self.db:
            self._prune_request_push(moment)
            if self.db.execute("SELECT 1 FROM request_push WHERE request_id=? AND endpoint=?",
                               (request_id, sub["endpoint"])).fetchone():
                return True
            total, own = self.db.execute(
                "SELECT COUNT(*), COALESCE(SUM(listener_id=?), 0) FROM request_push", (listener,)).fetchone()
            if total >= cap or own >= per_listener:
                return False
            self.db.execute("INSERT INTO request_push VALUES (?, ?, ?, ?, ?)",
                            (request_id, sub["endpoint"], listener, json.dumps(sub),
                             moment.astimezone(timezone.utc).isoformat(timespec="microseconds")))
        return True

    def request_push_status(self, request_ids: list[str], endpoint: str, listener: str) -> list[str]:
        if not request_ids:
            return []
        placeholders = ",".join("?" for _ in request_ids)
        with self.lock:
            rows = self.db.execute(
                f"SELECT request_id FROM request_push WHERE request_id IN ({placeholders}) "
                "AND endpoint=? AND listener_id=?", (*request_ids, endpoint, listener)).fetchall()
        return [row["request_id"] for row in rows]

    def unwatch_request(self, request_id: str, endpoint: str, listener: str) -> None:
        with self.lock, self.db:
            self.db.execute(
                "DELETE FROM request_push WHERE request_id=? AND endpoint=? AND listener_id=?",
                (request_id, endpoint, listener))

    def pending_request_push(self, now: datetime | None = None) -> list[dict]:
        moment = now or datetime.now(timezone.utc)
        with self.lock, self.db:
            self._prune_request_push(moment)
            return [dict(r) for r in self.db.execute("SELECT * FROM request_push")]

    def _prune_request_push(self, moment: datetime) -> None:
        self._expired_request_push += self.db.execute(
            "DELETE FROM request_push WHERE created_at < ?", (_iso(moment - timedelta(days=7)),)
        ).rowcount

    def request_push_summary(self, now: datetime | None = None) -> dict:
        moment = now or datetime.now(timezone.utc)
        with self.lock:
            count, oldest = self.db.execute(
                "SELECT count(*), min(created_at) FROM request_push WHERE created_at >= ?",
                (_iso(moment - timedelta(days=7)),),
            ).fetchone()
            return {
                "pending": count,
                "oldestSeconds": max(0, int((moment - datetime.fromisoformat(oldest)).total_seconds())) if oldest else None,
                "ttlExpired": self._expired_request_push,
            }

    def request_push_current(self, row: dict) -> bool:
        with self.lock:
            return self.db.execute(
                "SELECT 1 FROM request_push WHERE request_id=? AND endpoint=? AND created_at=?",
                (row["request_id"], row["endpoint"], row["created_at"])).fetchone() is not None

    def finish_request_push(self, row: dict) -> bool:
        with self.lock, self.db:
            return self.db.execute(
                "DELETE FROM request_push WHERE request_id=? AND endpoint=? AND created_at=?",
                (row["request_id"], row["endpoint"], row["created_at"])).rowcount > 0

    def all_dislikes(self) -> list[dict]:
        with self.lock:
            rows = self.db.execute(
                "SELECT listener_id, name, kind, target, artist_key, song_id, "
                "title, artist, album, at FROM dislikes").fetchall()
        return [dict(r) for r in rows]

    def has_dislikes(self, kind: str, target: str) -> bool:
        """Есть ли у цели хоть один вклад. У исполнителя вклад — и явный
        дизлайк, и дизлайк любой его песни: предложение исполнителя бывает и
        без явного дизлайка."""
        if kind == "artist":
            sql = ("SELECT 1 FROM dislikes WHERE (kind = 'artist' AND target = ?) "
                   "OR (kind = 'track' AND artist_key = ?) LIMIT 1")
            args: tuple = (target, target)
        else:
            sql = "SELECT 1 FROM dislikes WHERE kind = 'track' AND target = ? LIMIT 1"
            args = (target,)
        with self.lock:
            return self.db.execute(sql, args).fetchone() is not None

    def decide(self, kind: str, target: str, action: str,
               now: datetime | None = None) -> None:
        """Записать решение владельца; новое решение заменяет прежнее."""
        moment = _iso_ms(now or datetime.now(timezone.utc))
        with self.lock:
            self.db.execute(
                "INSERT INTO dislike_decisions (kind, target, action, decided_at) "
                "VALUES (?, ?, ?, ?) ON CONFLICT(kind, target) DO UPDATE SET "
                "action = excluded.action, decided_at = excluded.decided_at",
                (kind, target, action, moment))
            self.db.commit()

    def decisions(self) -> dict[tuple[str, str], str]:
        with self.lock:
            rows = self.db.execute(
                "SELECT kind, target, decided_at FROM dislike_decisions").fetchall()
        return {(r["kind"], r["target"]): r["decided_at"] for r in rows}
