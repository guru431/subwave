"""Capture the web player on the local Next.js server. See station/docs/screenshots."""

import argparse
import base64
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[2]
WEB = "http://127.0.0.1:7793"
NOW = datetime(2026, 6, 19, 19, 42, tzinfo=timezone.utc)
TRACK = dict(subsonic_id="ferry", title="Night Ferry", artist="North Quay", album="Tide",
             year=2025, duration=264, genre="Downtempo", bpm=102, musicalKey="F♯m",
             moods=["evening", "reflective"], energy="medium")
SHOW = {"name": "Закат", "persona": {"name": "Зои"}}
CHAT = [
    ("Ника", "Кто ещё слушает с балкона? У нас над рекой розовое небо."),
    ("Лев", "Я на последнем пароме. Этот трек прямо в точку!"),
    ("Мира", "Лев, а как же обратно?"),
    ("Лев", "Так я домой. На том берегу уже видно наши окна."),
    ("Ника", "Тогда следующая для тебя. Заказала «Огни на воде»."),
]
MATCHES = [
    dict(id="a", artist="Линия моря", title="Маяки", album="На глубине", year=2021),
    dict(id="b", artist="Линия моря", title="Маяки", album="Концерт в порту", year=2024),
    dict(id="c", artist="Линия моря", title="Маяки (акустика)", album="Тихий зал", year=2025),
]

# The album cover is a fixture served by /api/cover, like the track metadata.
COVER = """<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
<defs>
  <linearGradient id="sky" x2="0" y2="1">
    <stop stop-color="#292443"/><stop offset=".48" stop-color="#ea5641"/>
    <stop offset=".75" stop-color="#ff9957"/><stop offset="1" stop-color="#ffdda1"/>
  </linearGradient>
  <pattern id="water" width="8" height="18" patternUnits="userSpaceOnUse">
    <path d="M0 5H8" stroke="#181834" stroke-width="9"/>
  </pattern>
</defs>
<rect width="512" height="512" fill="#14152a"/>
<path fill="url(#sky)" d="M0 0h512v322H0z"/>
<circle cx="312" cy="248" r="118" fill="#ffe2a1"/>
<path fill="#55314a" d="M0 172L84 244 140 219 246 300 396 266 512 166V322H0Z"/>
<path fill="#14152a" d="M0 241L75 260 111 282 243 322 412 277 512 248V322H0Z"/>
<path fill="#eb6444" d="M177 322H408L358 424 325 416 299 468 262 382Z"/>
<rect y="322" width="512" height="190" fill="url(#water)"/>
<text x="30" y="58" fill="#ffebcb" font-family="sans-serif" font-size="24" letter-spacing="9">NORTH QUAY</text>
</svg>"""


def ago(seconds):
    return (NOW - timedelta(seconds=seconds)).isoformat()


def serve(route, skin, theme):
    url = urlsplit(route.request.url)
    if url.scheme != "http" or url.netloc != "127.0.0.1:7793":
        return route.abort()
    if url.path.startswith("/api/cover/"):
        return route.fulfill(content_type="image/svg+xml", body=COVER)
    if url.path == "/stream.mp3":
        return route.fulfill(content_type="audio/mpeg", path=ROOT / "sounds/bed.mp3")
    if url.path == "/api/now-playing":
        body = {"nowPlaying": TRACK, "streamOnline": True, "stream": {"bufferSeconds": 0},
                "dj": {"station": "AI радио", "name": SHOW["persona"]["name"]}, "activeShow": SHOW,
                "listeners": 9, "timezone": "UTC", "context": {
                    "time": {"show": "evening", "vibe": "wind down"},
                    "weather": {"condition": "clear", "temp": 21}}}
    elif url.path == "/api/state":
        body = {"current": {**TRACK, "startedAt": ago(108)}, "timezone": "UTC",
                "ui": {"skin": skin, "tuneInOverlay": False}, "djLog": [],
                "upcoming": [
                    dict(title="Огни на воде", artist="Медленный город", requestedBy="Ника"),
                    dict(title="Open Windows", artist="Halfway Home"),
                    dict(title="Вечерний рейс", artist="Северный сад")],
                "history": [dict(title=name, artist=artist, subsonic_id=f"past-{i}", t=ago(336 + i * 240))
                            for i, (name, artist) in enumerate([
                                ("Кварталы", "Тонкая линия"), ("Port Lights", "Juniper Bay"),
                                ("Волны", "Линия моря"), ("The Long Way", "Velvet Coast")])]}
    elif url.path == "/api/session":
        body = {"session": {"id": "evening"}, "messages": [
            {"t": ago(107), "role": "segment", "kind": "intro",
             "text": "За бортом гаснут огни причала. Для всех, кто ещё в пути, звучит Night Ferry."}]}
    elif url.path == "/api/themes":
        palettes = sorted((ROOT / "controller/src/themes/builtin").glob("*.json"))
        body = {"active": theme, "themes": [json.loads(p.read_text("utf-8")) for p in palettes]}
    elif url.path == "/room/messages":
        since = int(parse_qs(url.query).get("since", [0])[0])
        body = {"last": len(CHAT), "messages": [
            dict(id=i, at=ago(108 - 16 * i), name=name, text=text)
            for i, (name, text) in enumerate(CHAT, 1) if i > since]}
    elif url.path == "/room/resolve":
        body = {"exact": None, "alternatives": MATCHES, "nextOffset": None}
    elif url.path == "/room/library":
        body = {"total": 12480, "scanning": False}
    elif url.path == "/api/like":
        body = {"enabled": True, "count": 7, "liked": False, "songId": TRACK["subsonic_id"]}
    elif url.path.startswith(("/api/", "/room/")):
        body = {}
    else:
        return route.continue_()
    route.fulfill(json=body)


def capture(browser, output, skin="classic", theme="classic-dark", mobile=False):
    viewport = {"width": 390, "height": 844} if mobile else {"width": 1440, "height": 900}
    page = browser.new_page(viewport=viewport, is_mobile=mobile, has_touch=mobile,
                            color_scheme="dark", timezone_id="UTC", service_workers="block")
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.route("**/*", lambda route: serve(route, skin, theme))
    page.clock.set_fixed_time(NOW)
    page.goto(f"{WEB}/listen", wait_until="domcontentloaded", timeout=90000)
    page.set_default_timeout(20000)
    page.get_by_text(TRACK["title"], exact=True).first.wait_for(state="attached")
    power = "Включить" if skin == "classic" else "Tune in"
    page.get_by_role("button", name=power, exact=True).first.wait_for()
    page.evaluate("document.fonts.ready")
    page.keyboard.press("Space")
    page.wait_for_function("() => document.querySelector('audio')?.currentTime > 0")
    cdp = page.context.new_cdp_session(page)

    def save(name):
        page.wait_for_timeout(1300)  # Sheet entrance, DJ ticker and audio spectrum.
        if errors or page.evaluate("document.documentElement.scrollWidth > innerWidth"):
            raise RuntimeError(f"{name}: {errors or 'horizontal overflow'}")
        if not page.evaluate("Array.from(document.images).every(i => i.complete && i.naturalWidth)"):
            raise RuntimeError(f"{name}: missing artwork")
        filename = output / f"{name}.webp"
        shot = cdp.send("Page.captureScreenshot", {"format": "webp", "quality": 92})
        filename.write_bytes(base64.b64decode(shot["data"]))
        print(filename.name, flush=True)

    if skin != "classic":
        save(skin)
    elif mobile:
        save("player-mobile")
        page.keyboard.press("5")
        page.get_by_text(CHAT[-1][1]).wait_for()
        save("chat-mobile")
    else:
        save("player")
        page.keyboard.press("1")
        page.get_by_text("Дальше в эфире").wait_for()
        save("timeline")
        page.keyboard.press("Escape")
        page.get_by_text("Дальше в эфире").wait_for(state="hidden")
        page.keyboard.press("3")
        page.get_by_role("textbox", name="Название песни или исполнитель").fill("Маяки")
        page.get_by_role("button", name="Линия моря — Маяки · Концерт в порту (2024)").wait_for()
        save("request")
    page.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "station/docs/screenshots")
    parser.add_argument("--channel", choices=["msedge", "chrome"])
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel=args.channel)
        local = pw.request.new_context(base_url=WEB)
        local.post("/__nextjs_disable_dev_indicator")
        icon = local.get("/icons/192")
        if not icon.ok or not icon.body().startswith(b"\x89PNG"):
            raise RuntimeError("Could not load the station icon")
        (args.output / "icon.png").write_bytes(icon.body())
        capture(browser, args.output)
        capture(browser, args.output, mobile=True)
        capture(browser, args.output, "platter", "vinyl")
        capture(browser, args.output, "unit", "classic-dark")
        browser.close()
