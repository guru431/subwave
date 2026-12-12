"""Отдельное согласие на уведомление об одном заказе; квитанция — capability."""
import json
import sys
import threading
import time
import urllib.error
import urllib.request

TERMINAL = {"aired", "declined", "failed", "removed", "answered"}


def fetch_receipt(base: str, request_id: str) -> dict | None:
    try:
        with urllib.request.urlopen(base.rstrip("/") + "/request/" + request_id, timeout=10) as r:
            body = json.loads(r.read())
        if not isinstance(body, dict):
            raise ValueError("неверная квитанция")
        return body
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


class RequestWatch:
    def __init__(self, store, notifier, fetch, clock=time.monotonic):
        self.store, self.notifier, self.fetch = store, notifier, fetch
        self.clock = clock
        self.lock = threading.Lock()
        self.last_seconds = None
        self.totals = {"delivered": 0, "retries": 0, "expired": 0}

    def summary(self) -> dict:
        counts = self.store.request_push_summary()
        with self.lock:
            return {
                "pending": counts["pending"],
                "oldestSeconds": counts["oldestSeconds"],
                "lastPassSeconds": self.last_seconds,
                **self.totals,
                "expired": self.totals["expired"] + counts["ttlExpired"],
            }

    def tick(self) -> int:
        started = self.clock()
        outcomes = {"delivered": 0, "retries": 0, "expired": 0}
        sent = 0
        for row in self.store.pending_request_push():
            try:
                receipt = self.fetch(row["request_id"])
                if receipt is None:
                    if self.store.finish_request_push(row):
                        outcomes["expired"] += 1
                    continue
                phase = receipt.get("phase")
                if phase not in TERMINAL:
                    continue
                track = receipt.get("track") or {}
                body = (f"{track.get('artist') or ''} — {track.get('title') or ''}" if phase == "aired"
                        else receipt.get("message") or receipt.get("ack") or "Откройте квитанцию заказа.")
                # The listener may cancel while the controller status is in flight.
                if not self.store.request_push_current(row):
                    continue
                status = self.notifier.sender(json.loads(row["subscription"]), {
                    "title": "Ваш заказ в эфире" if phase == "aired" else "Результат заказа",
                    "body": body[:180], "tag": "subwave-request-" + row["request_id"],
                    "url": "/?request=1",
                }, self.notifier.vapid, self.notifier.subject)
                if 200 <= status < 300 or status in (404, 410):
                    self.store.finish_request_push(row)
                    sent += 1
                    outcomes["delivered" if 200 <= status < 300 else "expired"] += 1
                else:
                    outcomes["retries"] += 1
            except Exception as e:
                outcomes["retries"] += 1
                # Не журналировать capability и endpoint, включая текст сетевой ошибки.
                print(f"room: квитанция push: {type(e).__name__}", file=sys.stderr, flush=True)
        with self.lock:
            for name, count in outcomes.items():
                self.totals[name] += count
            self.last_seconds = round(self.clock() - started, 3)
        return sent

    def run(self) -> None:
        while True:
            try:
                self.tick()
            except Exception as e:
                print(f"room: квитанции: {type(e).__name__}", file=sys.stderr, flush=True)
            time.sleep(20)
