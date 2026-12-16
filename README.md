<p align="center">
  <img src="station/docs/screenshots/icon.png" alt="AI Radio" width="88" height="88">
</p>

<h1 align="center">AI Radio · SUB/WAVE</h1>

<p align="center">
  <strong>A self-hosted radio station with an AI DJ.</strong><br>
  Broadcast your Navidrome library, take requests and let the DJ answer listeners on air.
</p>

<p align="center">
  <a href="README.md"><strong>English</strong></a> · <a href="README.ru.md">Русский</a><br>
  <a href="#features">Features</a> · <a href="#screenshots">Screenshots</a> ·
  <a href="#getting-started">Getting started</a> · <a href="#architecture">Architecture</a> ·
  <a href="#documentation">Documentation</a>
</p>

<p align="center">
  <img alt="Self-hosted with Docker Compose" src="https://img.shields.io/badge/self--hosted-Docker_Compose-2463a5">
  <img alt="Music from Navidrome" src="https://img.shields.io/badge/library-Navidrome-117f77">
  <img alt="Liquidsoap and Icecast" src="https://img.shields.io/badge/broadcast-Liquidsoap_%2B_Icecast-c45128">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-555"></a>
</p>

[![AI Radio playing Night Ferry in Classic, with cover art, a DJ introduction and the live spectrum](station/docs/screenshots/player.webp)](station/docs/screenshots/player.webp)

Everyone tunes in to **one live broadcast**. Open the player halfway through a song and you’ll hear the same verse as everyone else. Ask for the live recording of a favourite track, follow its progress in the queue and hear it go out to the whole station.

This fork of [SUB/WAVE](https://github.com/perminder-klair/subwave) adds a Russian-language player, a listener chat room, requests for specific recordings and tools for running a Russian-speaking DJ. The [station directory](station/README.md) contains the additional services and deployment files.

> The **Classic** player has Russian controls, chat and personal bookmarks. The admin console is in English. The station operator can also choose other player skins, such as Platter and Unit SW-9.

## Features

### Listening and requests

- Tune in at `/listen`, install the web player on a phone or open `/listen.m3u` or `/listen.pls` in a compatible player. The station serves MP3 and can also stream Opus, AAC and FLAC.
- In **Classic**, check the size of the library, search by title or artist and choose a recording by album and year. You can also ask the DJ for a mood, such as “something quiet for the drive home”.
- Listener requests go ahead of automatic picks still waiting for the mixer. Track your place in the queue, see the estimated wait and get confirmation when your song plays. You can withdraw a request before the mixer takes it.
- Read the chat while listening. With the **chat** skill enabled, the DJ can reply by voice between songs. Subscribe to chat messages or follow a single request with a separate Web Push notification.
- Browse recent songs and the upcoming queue. Save up to 500 bookmarks in this browser, export or import them as JSON and request a saved recording again. Bookmarks are separate from station likes.

### Shows and voices

- Build a weekly schedule with a host, guests, musical style and playlist for each show. Give each DJ a voice and a writing style.
- Have the DJ introduce songs, announce the time, read the weather or pick a story from an RSS feed. Edit the briefs or [write a skill](docs/custom-skills.md).
- Connect a local model through Ollama or choose a hosted or OpenAI-compatible provider. Set a daily token budget. Liquidsoap can keep playing the fallback playlist if the model is unavailable.
- Use Piper for local speech or connect a speech server through the [TTS bridge](station/tts-bridge/README.md). The optional [F5-TTS service](station/tts-f5/README.md) handles Russian word stress. Voice samples are supplied separately.

### Music and mixing

- Explore tagged tracks on the **Library Observatory** map. Inspect tempo, musical key, energy, mood and similar tracks.
- Set repeat limits, use folder rules and review listener dislikes before deciding what to block. In **Library**, check why a particular recording might be ineligible for a show.
- The analyzer measures tempo, loudness and track endings. Liquidsoap crossfades songs and lowers the music under speech. The optional [full-track loudness scan](station/loudness/README.md) stores its measurements in the station database and leaves the music files untouched.

### Running the station

- Watch the queue, listener count and DJ log from `/admin`. Queue a track or album, play a jingle and review model and speech usage.
- Keep separate station profiles with their own shows and settings, switch the active profile and optionally archive the broadcast by the hour.
- Control access to the web player and audio streams separately. Connect other clients through the [HTTP API](docs/api.md) or the [MCP server](mcp-subwave/README.md).

## Screenshots

Click any image for the full-size view. The [gallery](station/docs/screenshots/README.md) explains how to reproduce the player captures with fictional tracks and chat messages. The console and library examples come from the bundled SUB/WAVE screenshots.

| Request a specific recording | Queue and recently played songs |
| --- | --- |
| [![Search results for three versions of the same song](station/docs/screenshots/request.webp)](station/docs/screenshots/request.webp) | [![A listener request at the head of the queue, with recent songs below](station/docs/screenshots/timeline.webp)](station/docs/screenshots/timeline.webp) |
| Platter · vinyl turntable | Unit SW-9 · radio receiver |
| [![Platter with record deck, track details and recent airplay](station/docs/screenshots/platter.webp)](station/docs/screenshots/platter.webp) | [![Unit SW-9 with dot-matrix display and spectrum analyzer](station/docs/screenshots/unit.webp)](station/docs/screenshots/unit.webp) |
| Live dashboard | Weekly schedule |
| [![Dashboard with listener count, queue and DJ log](web/public/screenshots/admin-dash.webp)](web/public/screenshots/admin-dash.webp) | [![Shows arranged by day and hour](web/public/screenshots/admin-shows.webp)](web/public/screenshots/admin-shows.webp) |
| Music library | Library Observatory |
| [![Library tagging progress and tracks](web/public/screenshots/admin-library.webp)](web/public/screenshots/admin-library.webp) | [![Interactive map of tracks by genre and energy](web/public/screenshots/observatory.webp)](web/public/screenshots/observatory.webp) |

<p align="center">
  <a href="station/docs/screenshots/player-mobile.webp"><img src="station/docs/screenshots/player-mobile.webp" alt="Classic player on a phone" width="260"></a>
  &nbsp;
  <a href="station/docs/screenshots/chat-mobile.webp"><img src="station/docs/screenshots/chat-mobile.webp" alt="Listener chat and notification settings on a phone" width="260"></a>
</p>

## Getting started

| Component | What you need |
| --- | --- |
| Host | Linux with Docker Compose and local disk for station state and the chat database. The supplied override uses Debian-style certificate paths. |
| Music | A Navidrome server reachable from the containers and a read-only account with access to the music you want on air |
| DJ | A language model endpoint and a voice for spoken segments. The supplied configuration uses Russian Piper voice files. |
| Web | A station URL and a Web Push contact (`PUSH_SUBJECT`). Use HTTPS for installation on phones and push notifications. |

1. Check out the `main` branch of this fork. The [station deployment guide](station/docs/deploy.md#установка-и-восстановление-с-нуля) covers the full installation in Russian. The [base Compose guide](DEPLOY.md) describes the upstream layout without the chat service.
2. Build **controller, web, broadcast, analyzer and room** from the checkout. Use the exact local image tags in [docker-compose.override.yml](station/deploy/docker-compose.override.yml). All five services use `pull_policy: never`.
3. In a separate deployment directory, place [docker-compose.yml](docker-compose.yml), the override and [caddy/Caddyfile](station/deploy/caddy/Caddyfile). Populate `piper-voices/` and create a private `.env` from the [station template](station/deploy/.env.example). Set `ADMIN_USER`, `ADMIN_PASS`, `SITE_URL`, `PUSH_SUBJECT` and `NAVIDROME_*`. Keep `state/` and `room/` between upgrades.
4. Run `docker compose up -d` **in the deployment directory**. Open `/onboarding` on the station URL (default port `7700`), then configure the DJ and shows at `/admin`.
5. For spoken chat replies, copy [the chat skill](station/skills/chat) into `state/skills/chat/`, rescan skills and enable it in the console. Open `/listen`, start playback and check that the next song appears and plays.

### Development

The [station test guide](station/README.md#как-тестировать) covers the web and controller checks. To run the station’s fast Python suite, start in the repository root with pip 25.1 or later.

```bash
python -m pip install --group station/pyproject.toml:test
cd station
python -m pytest
```

For the isolated browser preview, see [Reproduce the screenshots](station/docs/screenshots/README.md#reproduce). It uses the web app, local audio and simulated station responses.

## Architecture

```mermaid
flowchart LR
    Client["Browser / PWA"] --> Edge["Caddy"]
    Edge --> Web["Next.js player and admin"]
    Edge --> Room["Chat and Web Push"]
    Edge --> DJ["Node.js controller"]
    Edge --> Radio["Icecast"]
    Room --> Library["Navidrome"]
    DJ --> Library
    DJ --> Voice["Language model and speech"]
    DJ <--> State[("Shared state")]
    State <--> Mixer["Liquidsoap"]
    Library -->|Audio| Mixer
    Mixer --> Radio
```

The controller plans several tracks ahead and hands one track at a time to Liquidsoap through files in `state/`. The mixer combines music, jingles and speech, then sends the result to Icecast. Playback markers tell the controller when a request actually reaches the air.

## Documentation

| Guide | What it covers |
| --- | --- |
| [Русское описание](README.ru.md) | The complete overview in Russian |
| [Station components](station/README.md) · [Deployment and recovery](station/docs/deploy.md) | Fork services, local images, configuration and backups (Russian) |
| [Player](station/docs/web-changes.md) · [Controller](station/docs/controller-changes.md) · [Chat room](station/room/README.md) | Changes to the upstream player, queue, requests and notifications (Russian) |
| [Gallery](station/docs/screenshots/README.md) | Desktop and mobile views, demo data and capture instructions |
| [Station concepts](docs/concepts.md) · [Multiple stations](docs/multi-station.md) | Music selection, personas, shows and profiles |
| [Custom speech](docs/custom-tts.md) · [Voices and analysis](docs/tts-heavy.md) | Speech engines and audio processing |
| [Private station](docs/private-station.md) · [Reverse proxy](docs/reverse-proxy.md) | Player and stream access, routing and HTTPS |
| [Navidrome libraries](docs/navidrome-libraries.md) · [Updates and rollback](docs/updating.md) | Library access and recovery options for the base stack |
| [Broadcast](docs/internals/broadcast.md) · [Music](docs/internals/music.md) · [Infrastructure](docs/internals/infrastructure.md) | Mixer timing, library indexing and state files |
| [CLI](cli/README.md) · [Mobile app](app/README.md) · [API](docs/api.md) · [MCP](mcp-subwave/README.md) | Clients and integrations |

## License

[MIT](LICENSE). Based on [SUB/WAVE](https://github.com/perminder-klair/subwave) by Parminder Klair. The software license covers the code. You supply the music and are responsible for permission to broadcast it.
