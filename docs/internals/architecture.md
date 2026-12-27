# SUB/WAVE architecture

Read this before changing a shared file, an access check or a fallback. The [station
diagram](../../README.md#architecture) shows the fork’s additional services. See [development and
images](../deployment.md#development) for compose commands.

| Component | Source and conventions |
| --- | --- |
| Controller | [Express entry point](../../controller/src/server.ts), [module guide](controller.md). TypeScript with ESM, run by tsx. |
| Broadcast | [Liquidsoap pipeline](liquidsoap.md) and Icecast share one container. The mixer sets the pace and fans out to parallel mounts. |
| Web | [Next.js routes, skins and admin state](web.md). The player core owns audio. |
| Mobile | [Expo and React Native](../../app/README.md#architecture) have their own dependencies and builds. |
| Station | [Fork services](../../station/README.md) include the room, TTS bridge and loudness tools. |

## File exchange

The controller and Liquidsoap pass tracks, speech and playback markers through the same `state/` directory.
Both containers must map the same host path to `/var/sub-wave`. The separate telnet control channel handles
commands such as restart, skip and resolution probes.

On the [sticky state directory](infrastructure.md), the controller assigns each disposable command
to the mixer before publication. This lets Liquidsoap remove a command after consuming it while
protecting the rest of the controller's files. Upgrade the controller before or with the broadcast image.

**Controller → Liquidsoap** (Liquidsoap polls; the controller only writes):

| File | Poll | Purpose |
| --- | --- | --- |
| `next.txt` | 1.0s | one annotated track URI, drained into `request.queue.push` |
| `jingle-now.txt` | 0.5s | one jingle URI, drained into a priority queue for the next safe boundary — an operator press, or the automatic rotate when the controller owns it (#1619) |
| `say.txt` | 0.5s | WAV path → `voice_queue`, **heavy-ducked** (`smooth_add p`, `ducking.voice`, default 0.22). Immediate idents, hourly time, weather, request intros over songs |
| `intro.txt` | 0.5s | links, bed speech and boundary-deferred segments → `intro_queue`, **light-ducked** (`ducking.intro`, default 0.30) so the song stays audible under the voice |
| `sfx.txt` | 0.5s | one sound effect handed to `sfx_queue` |
| `auto.m3u` | watch | fallback playlist refreshed for show changes and on the `AUTO_QUEUE_REFRESH_MINUTES` cadence (default 60) |
| `liquidsoap_*.txt` | startup | jingle_ratio, crossfade, per-codec enable/bitrate… written by `settings.update()`, **read once** — changes need a mixer restart (`POST /restart-mixer` → telnet) |

**Liquidsoap → Controller / UI** — marker files, normally written from an `on_metadata` hook (the pause
acceptance marker is the ordered exception):

- `now-playing.json` — the live track. Written from **`music_meta`, the pre-cross handle**; see [marker
  rules](liquidsoap.md#markers-and-queues) before moving it.
- `jingle-playing.json` — a jingle is on air, so `airVoice` holds every spoken segment until its window
  passes. Jingles play outside the controller's voice serialiser, which is why the marker exists — and it
  stays the safety net whoever is counting. `jingleRatio: 0` disables the automatic rotate (mixer restart);
  manual presses still queue.
- `bed-playing.json` — an instrumental the DJ talks over BETWEEN songs. A bed is queued like a request but is
  **not a song**: `on_meta` branches on the annotation before its `title != ""` gate, so it never reaches
  `now-playing.json`. That silence is why the marker exists — `queue.onBedStarted` is the only way the
  controller learns "air the link now".
- `pause-talk-playing.json` / `pause-talk-voice-accepted.json` / `pause-talk-voice-started.json` — the silent
  break reached the music timeline, then its stable-id voice was pushed into `voice_queue`, then its first
  spoken sample reached the live edge. The middle marker is written by `poll_voice` only **after**
  `voice_queue.push`; the ordered trio is what makes controller-only restart recovery idempotent.
- `voice-playing.json` — a spoken clip started. This is what makes air-time stamps real rather than estimated
  (#1382); see [speech timing](broadcast.md).
- `music-starved.json` — `{starved, since, at}`, the dead-air guard's own state, written on edge **and** as a
  heartbeat so a stale file is detectable. Read by `broadcast/music-starve.ts` and surfaced on the public
  health route. Its writer must never raise (see [marker rules](liquidsoap.md#markers-and-queues)).

`queue.drainToLiquidsoap()` serialises `next.txt` writes. `queue.playJingle()` owns `jingle-now.txt`,
including automatic draws from `playRotateJingle()`. Keep scheduled speech under `announce()` and post-air
bookkeeping in `onSpoken()`. A poll period bounds the wait to notice a file. Rendering, queuing and buffering
add their own delays.

- **A pushed track is "handed over", never "playable".** `item.sent` only means the URI reached `next.txt`;
  Liquidsoap silently drops a request it cannot resolve, and the reconcile sweep needs ~3 auto tracks to
  notice. `proto_subhttp` records an explicit `ready`/`failed` result under the handoff's one-use probe id,
  and `queue.verifyPushResolved()` consumes it over telnet. **Never infer resolution from `dj_queue.queue()`
  membership**: it includes idle/resolving requests and omits a healthy request while boundary prefetch owns
  it. Missing/unknown outcome channels fail open. See [Liquidsoap](liquidsoap.md#continuity).

The [listener feed](../../web/hooks/useStationFeed.ts) polls `/now-playing`, `/state` and `/session` over HTTP
every 5 s in the foreground. A hidden tab pauses or polls every 15 s during background playback. Audio comes
directly from Icecast on `/stream.mp3`. Keep it available for hardware radios, older Safari, cars and Sonos.
Check [the four browser gates](web.md#browser-codecs) before changing Opus selection.

**Controller state** — `session.json` — the live DJ session (chat-history JSON, `broadcast/session.ts`),
archived to `state/sessions/<id>.json` on roll. Controller-internal; Liquidsoap never reads it.

**Prompt memory follows that session, not the booth log.** `Queue.djLog` is a station-wide operator history
and deliberately survives show changes; `queue.getDjRecap()` and `getRecentOpeners()` read only aired
`segment` turns from the editorial session. The recap's line count, lookback minutes and characters per line
live under `settings.djBehaviour` (defaults 10/120/140), are edited in Admin → DJ behaviour, and apply live
without a restart. A genuine show change or 4h hard roll clears those prompts, while an autonomous
daypart/mood soft shift retains them. An ordinary post-roll mic-pass reads the in-memory outgoing snapshot
through `session.priorPromptMemory()` and gives the incoming greeting the fresh session. A final-track
boundary handoff runs before the roll instead: its sign-off reads the still-live outgoing `promptMemory()`,
while its greeting receives an explicit clean slate and the prepared incoming programme angle. Never offer
outgoing raw speech to the incoming prompt.

## Decisions shared by several callers

- **Policy lives in its own module, never inlined at the call site.** `broadcast/voice-policy.ts` (station
  muted), `clock-policy.ts` (wall clock off air), `dj-budget.ts` (daily token cap), `banter-policy.ts` (when a
  guest-show exchange may air), `talk-scheduler.ts` (which scheduled segment may take the ear this minute),
  `handover-policy.ts` (when a show signs off, and what has to play before the next one opens),
  `drain-policy.ts`, `skip-policy.ts`, `util/request-guard.ts` (listener-request safety),
  `util/public-persona.ts`, `broadcast/dj-agent/artist-guard.ts`, `music/blocklist-rules.ts`,
  `music/silence-trim.ts` (dead-air trim), `broadcast/vocal-runway.ts` (how long a voice may talk over a
  track's head), `broadcast/listener-country.ts` (where a beacon's country comes from). Each exists because
  the same decision is reached from several call sites and drifted when it was duplicated. Adding a second
  copy of one of these checks is the bug.

- **The listener country is a CHAIN whose every link fails open.** `broadcast/listener-country.ts` tries
  `cf-ipcountry`, then the header named by `stream.countryHeader`, then an offline MMDB lookup
  (`broadcast/geoip.ts`, `GEOIP_DB_PATH` beating `stream.geoipDbPath`), and an exhausted chain records NO
  country rather than an error — it runs inside the listener's first-load `POST /beacon`. Two things are easy
  to get wrong: a later link must run when an earlier one MISSES, not only when it is absent (`XX`/`T1` are
  Cloudflare saying it does not know, and stopping there is how a configured fallback never gets asked on the
  requests it exists for), and the header-name grammar is `STREAM_COUNTRY_HEADER_RE` in `schemas/settings.ts`,
  imported by the resolver rather than restated — a read path that disagreed with the save path accepts a
  stored value it then refuses to act on. Nothing is bundled: every IP-to-country database is a licensed
  download, so the lookup is inert until an operator supplies a file.

- **A gate's failure direction is a deliberate design choice — never "unify" two of them.**
  `POST /listener-auth` fails OPEN, `POST /station-auth` fails CLOSED (both in `util/listener-auth.ts`), and
  `middleware/station-auth.ts` is the same fail-CLOSED decision wrapped for listener-facing READS
  (`GET /similar-tracks`) — open on a public station, shut on a private one, and deliberately NOT
  `requireAdmin`, so an operator's API agent gets library reads without the admin console; the three
  listener-count gates fail OPEN on an unknown count while `presentListeners()` fails CLOSED; the analysis
  quiet gate fails open in the *opposite* direction from the DJ gates. Same for validation posture:
  `validate*Strict` throws, `normalize*` repairs-or-drops, and neither restates a rule.

- **A public read hands over the whole roster at once** — a persona's `soul` is a system prompt, not a bio, so
  it rides only behind `publishPersonaSouls`, and when off the key is **absent, not empty**. Never widen the
  public shape to TTS config, skills or behaviour dials.

## Continuity and operator actions

- **The station must keep making sound.** Music never stops for a budget, a muted voice switch or an LLM
  outage: the hard token cap stops autonomous model calls and lets Liquidsoap coast on `auto.m3u`;
  `tts.enabled: false` still picks tracks and still honours listener requests, just silently.

- Manual operator actions bypass automatic frequency, budget, voice and clock gates. A scheduled skill remains
  automatic. Keep the distinction between eligibility and the [data
  policy](../../controller/src/skills/abstain-policy.ts). A manual run can still report `aired: false` if
  required data is unavailable. Listener controls have no skip. Only an authenticated operator can call
  `POST /dj/skip`, which first tries to commit the queued pick.

- **Gate before generation, not at the dispatcher.** Gating `speak()` would still have the LLM write every
  script and throw it away.

- **`requestedBy` says which EXEMPTIONS a track gets, never who is waiting.** Four air-path behaviours key off
  its truthiness (length cap, boundary cut, bed reason, sub-crossfade warning) and a studio push sets
  `'studio'` to earn all four — so `settings.requests.maxPending` counts `queue.pendingListenerRequests()`
  (`requestedBy && !operator`), never the raw field. Reading one for the other is how six manual Queue presses
  shut the listener request line with nothing naming the cause.

- For [album blocks](broadcast.md#queue-and-blocks), use the existing `queue.push()` path. Enforce the
  never-play list, keep disc and track order, refuse album shuffle and limit, report truncation at 30 tracks
  and warn on overrun without cutting the block. `QueueItem.block` is identity for display and cancellation.
  The fork [holds handoffs during requests and studio blocks](../../station/docs/controller-changes.md) even
  when lookahead refills a nonempty queue.

- **Operator curation outranks listener signal.** An operator heart skips the `topLiked` window cutoff and
  survives the record trim, because a listener like ageing out is a taste snapshot expiring while an operator
  like ageing out is the DJ forgetting curation set by hand.

- **A dead-air guard that waits before firing is a guard that doesn't fire.** Fire immediately, ramp the
  level. Applies to anything that detects starvation.

- **Degrading must be silent and immediate, not a timeout.** A controller running ahead of its broadcast image
  sees no `voice-playing.json`; `awaitVoiceAir` resolves null *at once* rather than waiting out its timeout,
  because a 20s stall on every booth-log line is worse than the early stamp it fixes. Unmeasured values are
  reported `estimated: true` with timestamps **absent, not zeroed**.

- **Absent or malformed settings must coerce to the pre-existing behaviour**, so an upgrade is byte-identical.
  Every switch above follows this.

- **Multi-station**: switching profiles is a pointer write + mixer restart + controller `process.exit` — never
  hot-swap state paths in-process. State files holding absolute paths must be re-derived at boot. →
  [infrastructure](infrastructure.md)

- [Scheduled backup retention](controller.md#backups-and-persona-imports) can delete only files the same job
  created. Preserve hand-copied restore points, manual exports and other writers’ temporary files.

## Changing the broadcast

Read the measured cases in [broadcast timing](broadcast.md) and [boundary handoffs](show-boundary-handoffs.md)
for changes to scheduling, queueing or voice. See [the fork’s queue
rules](../../station/docs/station-pitfalls.md#очередь-подводки-повторы) before changing lookahead.

- Controller timestamps describe the live edge. Only listener displays apply `stream.bufferSeconds` (default
  22 s). Icecast burst sizes are bytes per mount. The browser’s demux window measured 2.25 s with a true 22.5
  s offset.
- In `talkTick`, one scheduled talker wins the minute. Count short idents and pending audio toward quiet time.
  A blocked slot waits inside its window. Firing slots outrank other slots, and a waiting slot can also
  displace a filler. Keep the unconditional :00 session roll before planning.
- `enforceIntroBudget` trims text for a known song before synthesis. A rendered segment from `announce()` or
  `announceAtNextTrack()` waits for a suitable boundary under `PENDING_VOICE_MAX_AGE_MS`. Use
  `vocal-runway.ts` for measured, instrumental and unknown onsets, the ceiling exception and immediate
  placement.
- A pause-and-talk item carries silence in `next.txt` and processed speech in `say.txt`. Account for the
  incoming crossfade. Persist the matching voice before the silence. [Ordered
  markers](liquidsoap.md#markers-and-queues) cover a controller-only restart with shared writable state.
- A handoff needs confirmation of the final outgoing track. Preserve the existing two-minute limit for a
  delayed pair, clip recovery and session ownership. Keep listener intros and manual triggers eligible. Spoken
  clocks forecast the seam and drop a stale reading.
- Forecast a show-end cut using the station clock, playable duration and any bed. Keep one `liq_cue_out`
  writer. At `liq_show_fade` suppress gestures on both sides. Listener requests are exempt. See [transitions
  and loudness](liquidsoap.md#transitions).
- Keep stem scan and eviction priority aligned. Verify `music/stem-priority.ts` against
  `library-db/stem-scan.ts`. An mtime-only sweep would evict the best tracks first because the scan wrote them
  first.

## Changing track selection

Read [music](music.md) for the selection rules, measurements and regression tests.

- Use `subsonic.songGenres()` at ingest and write `genres`. Match a more specific track tag to a broader show.
  Judge era in both SQL and JS with `resolveEraYear` and `yearUntrusted`.
- Only absolute silence can justify an edge cut. `intro_ms` and `outro.startMs` are relative. Project
  measurements through `library.get()` and shift timestamps through `silence-trim.ts`. Use `getAnnotatedUri`
  for mixer metadata and artwork.
- Serve cached library counts on reads. Recount explicitly or at the appropriate tagger boundary. Keep `moods`
  and `energy` out of embeddings. Bump `TAGGER_CONTRACT_VERSION` only for a semantic change. Calibrate CLAP
  per mood. Preserve raw BPM and fold octaves before timing transitions.
- Apply variety at selection. Keep the seed id out of picks. The album cooldown shares one window and exempts
  compilations. `settings.effectiveMinTrackSec` resolves the selection floor. `maxTrackSeconds` sets a
  cue-out. Never return the input array from a filter whose caller rebuilds the pool in place.
- The blocklist applies everywhere. Check the full credit and `recency.artistParticipantKeys`, splitting only
  on `feat.`, `ft.` or `featuring`. Keep the mirrored schema’s `normText` in step with `recency.nameKey`.

## Infrastructure and settings

- **Keep the entrypoint and the AIO supervisor in lockstep.**
  [broadcast-entrypoint.sh](../../docker/broadcast-entrypoint.sh) and the [AIO
  supervisor](../../docker/aio/supervisor.sh)'s `render_icecast()`/`bootstrap_state_dirs` duplicate five
  things: per-mount burst/queue sizing, listener-auth blocks, the trusted-proxy list **and the
  `trusted-proxies.json` marker recording it** (`render_trusted_proxies` — the marker is what lets admin →
  Listeners say WHY it is showing the edge's address, which on a BYO stack is every boot; a miss must keep
  degrading to the peer address, never to a guess, and an absent marker renders nothing), the state-dir
  bootstrap, and `resolve_max_clients` (env `ICECAST_MAX_CLIENTS` beats the `stream.maxListeners` handoff
  file, and the winning source is logged). Fix one, fix both — `scripts/max-listeners.test.ts`,
  `scripts/state-bootstrap.test.ts` and `scripts/trusted-proxies.test.ts` each drive both copies from one
  table. → [infrastructure](infrastructure.md)

- **State bootstrap is never fatal.** A station that refuses to boot over a permission convenience is strictly
  worse than one on a degraded mount — icecast still serves and the dead-air guard still airs. Guard each step
  and warn; never let `set -eu` abort the entrypoint before icecast starts.

See [configuration](controller.md#configuration-and-secrets) and the [schema
registry](schemas.md#patch-registry) before editing a validator. Preserve the existing numeric and string
coercions. A stricter rule is a separate behaviour change.
