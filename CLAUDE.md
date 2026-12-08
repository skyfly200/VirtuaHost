# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

An AI DJ audio-generation pipeline for an online radio station, deployed as
Netlify Functions with Netlify Blobs for storage. Google Gemini both writes
DJ script lines and synthesizes them to speech. This is deliberately just
the generation/storage core — a webhook (e.g. WhatsApp via Twilio),
scheduling are future work that will call `POST /api/generate`. Getting clips onto a live
Icecast/Liquidsoap stream is handled by the separate Chips Voice server in `chips-voice/`:
`lib/handoff.ts` posts each generated clip to its `/ingest` endpoint (or, with `STATION_MODE=queue`, the station daemon collects it) (see `docs/INTEGRATION.md`).
`krap-station/` holds the KRAP ElevenLabs voice scripts and RadioDJ helper (Sylvia's; leave them as they are).

**New to this repo, especially Sylvia: read `docs/FOR-SYLVIA.md` first.** It maps each KRAP script to the server-side feature
that replicates it (virtual host, ElevenLabs dialogue, the "underground" audio treatment, spot import) and lists what is verified.

## Commands

- `npm install` — install dependencies
- `netlify link` — connect this directory to a Netlify site (required once,
  locally, for `netlify dev` to provide Netlify Blobs)
- `npm run dev` — `netlify dev`, runs the functions locally against
  `/api/*`; needs `GEMINI_API_KEY` set (see `.env.example`)
- `npm run build` — typecheck only (`tsc --noEmit`); Netlify bundles
  functions itself at deploy time via esbuild, there is no separate build
  output
- `npm test` — `vitest run`; Gemini and Netlify Blobs are mocked, so this
  needs no credentials and no `netlify link`
  - single test file: `npx vitest run test/lib/wav.test.ts`
  - single test by name: `npx vitest run -t "rejects invalid JSON bodies"`
- `npm run lint` — `eslint .` (flat config in `eslint.config.js`)

## Architecture

```
public/                    the web UI (static, no build step): sign-in, then a grouped menu (Create: Studio, Flier, Promos; Library; Plan: Schedules, Dynamic; Station: Stations, Personas, Control; Admin: Users) that turns into a drawer on phones. Studio replaces the old Generate and Voice Lab tabs
netlify/functions/*.mts   thin Netlify Function adapters (routing/config only)
        |
lib/handlers/*.ts         request handling logic, framework-agnostic (Request -> Response)
        |
lib/gemini.ts             Gemini client: writeDjLine() (text model), synthesizeSpeech() (TTS model)
lib/wav.ts                 wraps Gemini's raw PCM in a WAV header
lib/handoff.ts             optional push of each generated clip to the station server (Chips Voice /ingest)
lib/store.ts               Netlify Blobs wrapper: saveClip/getClip/listClips
```

- **Functions are thin on purpose.** `netlify/functions/generate.mts` and
  `clips.mts` only wire up routing (`config.path`) and Netlify's request
  context; all real logic lives in `lib/handlers/*.ts` as plain functions
  taking a `Request` and returning a `Response`. This is what makes the
  handlers unit-testable with `vitest` directly, without spinning up
  `netlify dev` — see `test/functions/*.test.ts` for the pattern (mock
  `lib/gemini.js` and `lib/store.js`, call the handler function directly).
- **Provider choice (OpenRouter or Gemini).** `lib/ai.ts` picks the provider: OpenRouter when `OPENROUTER_API_KEY` is set
  (`lib/openrouter.ts`: chat completions for writing, `/audio/speech` for voice; writing and speech models are chosen per
  request from `OPENROUTER_TEXT_MODELS` / `OPENROUTER_SPEECH_MODELS`, or any slug with `OPENROUTER_ALLOW_ANY_MODEL=true`),
  else Gemini directly via `lib/gemini.ts`. `PROVIDER` forces one; with neither key the API answers 503 with instructions.
  `lib/formats.ts` holds the tones and script formats (structure hints and examples) that shape AI-written lines and that
  `GET /api/options` serves to the test console. Google speech models on OpenRouter return raw PCM (wrapped to WAV);
  others return MP3. The speech request shape is NOT verified against the live service (see the header of `lib/openrouter.ts`).
- **Gemini client (direct provider), two models.** `lib/gemini.ts` lazily constructs a
  single `GoogleGenAI` client from `GEMINI_API_KEY` and uses it for both
  `writeDjLine()` (a `gemini-3.6-flash`-class text model, for `mode: "ai"`
  requests) and `synthesizeSpeech()` (a Gemini TTS model with
  `responseModalities: ["AUDIO"]`). `mode: "say"` requests skip
  `writeDjLine()` entirely and synthesize the given text verbatim.
- **Gemini TTS returns headerless PCM** (16-bit, mono, 24kHz by default) —
  `lib/wav.ts#pcmToWav()` wraps it in a minimal RIFF/WAVE header so stored
  clips are directly playable files, not raw samples.
- **Storage has no separate database.** `lib/store.ts` keeps a single
  Netlify Blobs store (`dj-clips`) where each clip's audio bytes are keyed
  `clips/{id}.wav`, with its `ClipMetadata` (input text/prompt, generated
  script, voice, timestamps, etc.) attached via Blobs' per-blob metadata
  feature rather than a second store or JSON file. `listClips()` lists blob
  keys under that prefix and fetches each one's metadata individually — fine
  at single-station scale, would need a real index if clip volume grew a
  lot.
- **Logging** (`lib/log.ts`): `createLogger(scope)` writes one JSON line per event (time, level, scope, msg, fields) to stdout/stderr, where Netlify's function logs pick it up. Pass caught errors as `err` (name, message, short stack are logged); fields named like key/token/secret/password are redacted. `LOG_LEVEL=debug|info|warn|error|silent` (default info). Upstream failures (script/speech, hand-off, queue, proxy, schedule runs) and sign-in outcomes are logged; never log secrets or request bodies.
- **Users, roles, ownership and quotas** (`lib/user-store.ts`, `lib/quota.ts`, `lib/handlers/users.ts`, `/api/users`, Users tab, `docs/USERS.md`): people live in Netlify Blobs (store `auth`, `users/<name>.json`) behind `user-store.ts`, the only file to change to move to a real database. `LOGIN_USERS` entries are bootstrap admins (read-only in the UI). Roles are `admin` and `user`. `authorize(req, {admin?})` in `lib/auth.ts` returns the `Principal` (the account is looked up on every request, so disabling a user takes effect at once); `checkAuth` is the async yes/no form. Clips, personas and schedules carry `ownerId` (set by `ownerFor`, unset for admins and the ACCESS_KEY = shared); `canView`/`canModify` enforce it. Stations, host settings and the Control proxy are admin-write. Quotas (`lib/quota.ts`): per-user daily/monthly AI requests and caps on clips and schedules, defaults from `QUOTA_*`, admins unlimited; scheduled runs spend the owner's quota.
- **Account settings, email and linked logins** (`lib/profile-store.ts`, `lib/oauth.ts`, `lib/handlers/oauth.ts`, `docs/USERS.md`): separate cards per concern; Google/GitHub sign-in only for accounts that linked them first.
- **Per-user and per-station AI keys and models** (`lib/credentials.ts`, `lib/provider-keys.ts`, `lib/with-keys.ts`, `lib/handlers/keys.ts`, `/api/keys`, `public/shared/keybox.js`, `docs/KEYS.md`): a person or a station can save their own OpenRouter/Gemini key (AES-256-GCM in Blobs store `secrets`, key from `SECRETS_KEY` or `SESSION_SECRET`, write-only: only the last four characters come back). Resolution is person > station > site (env). Handlers resolve it once and run the request inside `withKeys(who, stationId, fn)` (an `AsyncLocalStorage` scope), so `apiKey()`, `activeProvider()` and the model helpers in `openrouter.ts` stay synchronous; calls outside a scope use only the site keys. A station can limit models (`textModels`/`speechModels` on the profile), which also binds people using their own key; a person's own key with no station limit may name any model and is not charged against their AI quota. Scheduled runs and host links use the schedule owner's / station's keys.
- **Drop templating** (`lib/drop-template.ts`, `lib/handlers/template.ts`, `GET|POST /api/template`, `docs/DROPS.md`): `{{time}}`, `{{weather}}`, `{{dj}}`, `{{pick: a | b}}`, `{{name|fallback}}` etc. are filled in by `renderTemplate` AFTER the AI writes the line and BEFORE it is spoken (`handleGenerate`, `makeClip` for schedules and host links); `promptHelp(ctx)` tells the writer which placeholders exist (and not to invent values); `seconds` on `/api/generate` sets a length target; stations carry `lat`/`lon`/`tempUnit`/`variables`. Weather is Open-Meteo (not verified live), only fetched when used, cached 10 minutes; a missing value uses its fallback or is dropped, never spoken as braces.
- **Places, coverage, alerts, MCP** (`lib/places.ts`, `lib/geo.ts`, `lib/coverage.ts`, `lib/alerts.ts`, `lib/mcp-tools.ts`, `lib/handlers/mcp.ts`, `lib/internal-api.ts`, `chips-voice/hub/alerts.js`, `docs/ALERTS.md`, `COVERAGE.md`, `MCP.md`, `GREENLIGHT-AND-IONOS.md`): a station's place is found by name (`GET /api/places`, Open-Meteo geocoder) and fills lat/lon/tz/city in the station editor; `coverageKm` is a typed circle, and `transmitter` (power, antenna, height, surroundings, optional HAAT and directional pattern) feeds the quick terrain-free model in `lib/propagation.ts` (ERP, free-space field strength, horizon, clutter allowance; strong/good/fringe = 70/60/48 dBuV/m; circle or ellipse): `lib/coverage.ts` (`stationReachKm`, `stationsNear` with `covers` and `reachKm`, `alertProbePoints` = centre + 8 edge points), `GET|POST /api/coverage`, `GET /api/stations?near=`; the editor draws the rings live; alerts probe the coverage edge (hub: `radiusKm`). US NWS alerts: site read-only side (`{{alert}}` placeholders, `GET /api/alerts`) and the hub's watches (`notify` default; `broadcast` speaks via the voice server and uses the hub broadcast); it relays NWS data and is NOT EAS. `POST /api/mcp` is a dependency-free stateless MCP server whose tools call the site's own handlers in-process as the caller (`internalApi`), so auth, roles, ownership and quotas apply; tools of kind `air` (public stream, delete) need `confirm: true`; `MCP_READ_ONLY=true` offers only read tools. None of it verified against live NWS, Open-Meteo or an MCP client.
- **Cost estimates, price tiers and cheaper defaults** (`lib/pricing.ts`, `lib/handlers/estimate.ts`, `POST /api/estimate`, `public/shared/estimate.js`): before any AI step (write, speak, flier read, flier promo) the UI asks `/api/estimate`, which counts tokens (~4 chars each), uses OpenRouter's listed prices (`modelPrices()` in `openrouter.ts`, cached an hour; a small built-in table of the default text models marked "approx") and returns tokens, USD (likely and ceiling, or null when unpriced), a tier (budget/standard/premium/unknown) and a warning for premium, unpriced or >=5x-the-default models; the UI confirms before spending. Speech cost is shown only when a price is listed (models bill differently); ElevenLabs is shown in characters of credits. `GET /api/options` carries `models.info` (tier and USD per million tokens per model) and the pickers label non-standard tiers. Defaults lean cheap: writing `openai/gpt-4o-mini`, speech `hexgrad/kokoro-82m` first in the built-in list (no tone or delivery tags; pick the Google model for those).
- **Model lists, free models and content filtering** (`allTextModels`/`ensureListed` in `lib/openrouter.ts`, `lib/content.ts`, `public/shared/modelinfo.js`): the built-in writing candidates (gpt-4o-mini, Haiku 5.5, Gemini, DeepSeek, Llama) are verified against OpenRouter's live `/models` and hidden if unlisted; `:free` models are added (capped, labelled, choosable without ALLOW_ANY). Every model gets a `filtered`/`light`/`open`/`unknown` content label (OpenRouter's `is_moderated` when reported, otherwise name hints that are NOT tests); `explicit: true` on `/api/generate` adds a no-censoring line to the writing prompt and the UI hides filtered models while it is on.
- **ElevenLabs voice clones** (`lib/elevenlabs.ts`, key `elevenlabs` in `lib/credentials.ts`/`provider-keys.ts`, `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICES`): speech models `elevenlabs/<model id>` appear whenever an ElevenLabs key is in scope (person > station > site), and `ai.speak` sends them to ElevenLabs' text-to-speech with the voice (a name from the account, clones first, or a voice id). The words are still written by OpenRouter or Gemini. Not verified against the live service.
- **Downloads** (`public/shared/download.js`): every generated-audio view has a Download menu (as saved, WAV, MP3). Conversion is in the browser (Web Audio decode, WAV writer, lamejs from cdnjs for MP3).
- **Error handling convention**: handlers return `502` (not `500`) when a
  Gemini call itself fails (script generation or speech synthesis), and
  `400` for malformed/missing request fields — this distinguishes "your
  request was bad" from "the upstream model call failed" for callers.
- **Sign-in.** `lib/auth.ts#checkAuth` guards every `/api/*` function (called first in each handler, so adapters cannot skip it).
  Two ways in, either is enough: a login session token (`Authorization: Bearer`, from `POST /api/login`; bootstrap admins in `LOGIN_USERS`
  as `name:scrypt.<salt>.<hash>`, other users in Blobs, tokens signed with `SESSION_SECRET`, stateless HMAC in `lib/session.ts`, wrong passwords
  throttled through Netlify Blobs in `lib/throttle.ts`) or the optional machine key `ACCESS_KEY` (`x-api-key` or Bearer). With
  neither configured the API answers 503 rather than being open; `AUTH_DISABLED=true` is the explicit local-dev opt-out.
  `npm run hash-password -- <user>` makes an entry for the first admin; everyone else is added in the Users tab (see Users, roles above).
- **The UI and its proxy.** `public/index.html` is one page (`app.js`): login, then tabs. `studio/`, `dynamic/` and `panel/` (and the shared editors in `shared/`) are
  ES modules that draw into a tab, using clients from `shared/kit.js`. Every tab except Stations runs on this site's own `/api/*`
  (Studio included: `public/shared/speaker.js` speaks and mixes, `public/generate/fx.js` previews effects in the browser). Control (the old hub screen) talks to
  `/api/hub/*`, which `lib/handlers/proxy.ts` forwards (after the auth check, with `HUB_KEY`, https only, same-origin paths, 5 MB body cap) to the
  hub in `chips-voice/`; that tab is switched off (a "not connected" card) until `HUB_URL`+`HUB_KEY` are set. `GET /api/options` reports `features`.
  The page itself is public and holds no secrets; the session credential lives in `sessionStorage`.
- **Write first, then speak; preview before saving.** `mode: "ai"` with `textOnly: true` returns just the written line; the UI shows it for
  editing, then speaks it as plain "say" text with `preview: true` (audio returned, nothing stored). `[sfx:name]` and `[music:name vol=0.2]`
  tags are mixed in the browser (`public/generate/mixer.js`: synthesised built-in effects, library files, a music bed), and the mixed WAV is saved
  with `POST /api/clips` (raw audio body, details in the `x-clip-meta` header). Per-model tone and tag support is in `lib/cues.ts` (`docs/CUES.md`).
- **Station profiles** (`lib/station-profile.ts`, `lib/station-profile-store.ts`, `/api/stations`, Stations tab, `docs/STATIONS.md`): data-only profiles (name, tagline, time zone, default persona/voice/model/fx, skip list, links, a note on its future connection) that work before any server exists. One is "active" (header picker, `public/shared/station.js`); generate, schedules, flier, the queue and clip `info.station` carry its id, and a daemon with `STATION_ID` collects only its own items. Settings are per station: the virtual host config/status (`lib/host-store.ts`, `/api/host?station=`, `/api/station/host*?station=`, `public/shared/hostcard.js`) and send defaults (`autoplay`, `preempt`, `defaultFx` on the profile, used by `lib/station-send.ts`).
- **Personas** (`lib/personas.ts`, `lib/persona-library.ts`, `lib/persona-store.ts`, `/api/personas`, Personas tab): character brief, tone, voice, speech model, writing model (`textModel`), tags, emoji, line banks (song links, station IDs, promos, sign-offs, time-of-day); nine example personas ship built in; an admin can edit one (the edit is stored under the example's own id and replaces it for everyone, `DELETE` resets it, anyone else duplicates it). CHIP is not an example: `lib/persona-seeds.ts` creates it once as an ordinary stored persona (marker `seeds/chip`, so deleting it keeps it gone; the same data is in `docs/personas/`). The tab has a sample explorer (`public/personas/explorer.js`), import/export and the virtual host settings.
  `POST /api/personas/generate` drafts one with the writing model; `persona` on `/api/generate` shapes the AI-written line and sets default delivery.
- **Sound library and uploads** (`lib/library/`, `lib/library/uploads.ts`, `lib/handlers/uploads.ts`, `/api/library`, `/api/uploads`, Library tab, `public/shared/{uploader,audioslots}.js`, `docs/LIBRARY.md`, `docs/SOUND-EFFECTS.md`): sfx and music folders read from OwnCloud (WebDAV) and/or Google Drive (service account), read-only, plus **uploaded files** (Blobs store `dj-uploads`, always available, kinds `sfx`, `music`, `intro`, `outro`; the browser converts them to mono 32 kHz WAV; shared by the station, owner or admin edits; `UPLOAD_MAX_PER_USER`). Files are only fetched by name from a fresh listing, never by a client-supplied path. Tags `[music:]`, `[intro:]`, `[outro:]`, `[sfx:]` use them by name; the Studio and schedules have Background/Intro/Outro pickers (`audio` on `/api/generate` and `content.audio`). The premix script reads the library too (with `SITE_URL`/`ACCESS_KEY`).
- **Clip metadata and expiry** (`lib/clip-info.ts`, `docs/CLIP-METADATA.md`): every clip has `info` (title, kind, tags, persona, event, `expiresAt`, extra) written into the
  audio (ID3v2.4 / WAV LIST+`vhmd`), served at `/api/clips/:id/meta`, carried on queue items, and passed by the daemon to Liquidsoap as `annotate:` plus a `<id>.json` sidecar.
  An expired clip is refused by the queue, skipped by `claimNext`, rechecked by the daemon at play time, and schedules have an `until` date.
- **Flier tool** (`lib/flier.ts`, `lib/handlers/flier.ts`, `public/flier/`): `/api/flier/read` (vision model or pasted text -> event, times resolved in the event's time zone),
  `/api/flier/promo` (spots in a persona's voice from the confirmed facts, dates spoken as weekday+date, never "tonight"); the saved promo expires when the event ends/starts.
- **Library clips and Promos** (`public/library/clips.js`, `public/promos/promos.js`, `public/shared/clipcard.js`): the Library tab lists every saved clip (search, kind, status, station filters) with a play button; the Promos page lists promo clips with their event, airing status and linked repeat schedules. Cards can send a clip to the station, edit its details/expiry (`PATCH /api/clips/:id`, which rewrites the audio's tags via `retag`) or delete it (`DELETE /api/clips/:id`).
- **Schedules** (`lib/schedule.ts`, `lib/scheduler.ts`, `lib/schedule-store.ts`, `/api/schedules`, `netlify/functions/tick.mts` every minute, only with `BACKGROUND_JOBS=on`; see Background jobs): once / every N minutes / daily at a local time (any IANA time zone, DST-safe) with weekdays, an end date (`until`) and a run count; each run makes the clip and queues it (`STATION_MODE=queue`).
- **Premix** (`scripts/premix.mjs`, `.github/workflows/premix.yml`, `premix/`): scripts with `[sfx:]` tags mixed with ffmpeg in GitHub Actions.
- **Station queue and daemon** (`lib/queue-store.ts`, `lib/station-send.ts`, `/api/queue`, `/api/station/*`, `station-daemon/`): with `STATION_MODE=queue`
  every saved clip is queued in Blobs; the zero-dependency daemon on the streaming server polls with `STATION_KEY`, downloads, applies the Chips Voice fx
  preset (ffmpeg), pushes to Liquidsoap's `announce`/`announce_live` queue and acks. Outbound-only from the station. Leases expire after 90 s (3 attempts).
  The **virtual host** (`lib/host.ts`, `lib/host-link.ts`, `lib/make-clip.ts`, `/api/host`, `/api/station/host*`, `station-daemon/host.mjs`): the site keeps its settings and writes+voices
  each link; the daemon's loop watches Icecast and plays it as the next track begins. Configured in the Personas tab.
  Tests: `npm run test:daemon`. `scripts/premix.mjs --publish` can save premixed files (and queue them with `# send: air|library`).
- **Station hand-off is optional and never fails a generation.** When `STATION_URL` and
  `STATION_INGEST_TOKEN` are set, `handleGenerate` posts the WAV to the station after
  `saveClip`. A station error is reported in the response's `handoff` field but the request
  still returns `201`, because the clip is already generated and stored. Requests can set
  `play`, `preempt` or `handoff: false`.
- **Sound-effect tags** (`lib/sfx-mix.ts`, `docs/SOUND-EFFECTS.md`). `[sfx:name]` (options `over`, `vol=`, `wait=`) is mixed in on the server, in `speakText`/`makeClip` (schedules, host links, script lines) and `handleGenerate`: each stretch of words is spoken on its own and the effects (15 built-in synthesised ones, or WAV files from the sound library) are mixed between them. It needs a voice that returns WAV (`canMix`: Gemini, Google speech models on OpenRouter); MP3 voices (ElevenLabs, most OpenRouter models) still have the tags removed. Responses carry `sfx: {applied, skipped}`; `sfxTagsRemoved` only when nothing was mixed. `[music:name]` beds, `[intro:name]` and `[outro:name]` are mixed the same way from the sound library (uploads and WAV files), one of each per clip. `sfx: true` on `/api/generate` (mode ai), `/api/scripts/draft` and a schedule's `content.sfx` lets the writer place tags (`sfxHelp`). Chips Voice's `/speak` mixes its own with ffmpeg: `docs/SETUP.md`.
- **Several stations.** `chips-voice/hub/` (zero-dependency Node) controls stations that speak the agent API (a Chips Voice server, or `chips-voice/agent-radiodj/` for RadioDJ);
  Their UI is the Dynamic, Control and Stations tabs in `public/` (see above). Tests: `node --test test/*.test.js` inside `hub/` and `agent-radiodj/`. See `docs/HUB.md`.

- **Just-in-time drops, two clocks, scoped keys** (`chips-voice/hub/jit.js`, `validate.js`, `chips-voice/agent-radiodj/{agent,puller,schedule,tz,audit}.js`, `lib/timezones.ts`, `lib/copy-guard.ts`, `lib/model-health.ts`, `public/dynamic/`, `docs/HUB.md` sections 10-11): the hub writes and speaks lines shortly before they air (shadow mode default, approval queue, kill switches, caps, fail open to the planned clip), stations behind NAT pull them; `broadcastTz` (the station) and `machineTz` (the PC) are separate everywhere; `SERVICE_KEYS` are scoped keys for unattended jobs. Anything touching a real RadioDJ is flagged "needs live verification".
- **Scripts, the Studio and conversations** (`lib/scripts.ts`, `lib/script-store.ts`, `lib/script-draft.ts`, `lib/script-clip.ts`, `lib/audio-join.ts`, `lib/handlers/scripts.ts`, `/api/scripts`, `public/studio/`, `public/shared/{casteditor,lineeditor}.js`, `docs/SCRIPTS.md`): a script is what is said (one voice, or a conversation of up to 4 speakers, `Name: line` per line) plus the cast (a persona, voice and role per speaker). It is saved, drafted by the AI from the cast's persona briefs (`POST /api/scripts/draft`, copy guard per speaker), spoken line by line in each speaker's voice and joined into one clip (`mode: "script"` on `/api/generate`; WAV joins with real gaps, MP3 by frames, mixed formats are refused), and reused: in the Studio, in schedules (`content.kind: "script"`, optionally written fresh each run) and in hub dynamic slots (`script: {id, mode: fixed|draft}`). `scripts.read` is a service-key scope.
- **Hub on Netlify and Neon (in progress)** (`chips-voice/hub/pg-store.js`, `chips-voice/hub/migrations/`, `lib/hub/{db,pull,locks}.ts`, `lib/handlers/hub-pull.ts`, `/api/pull/stations/:id/...`, `DATABASE_URL`): the hub's data in Postgres tables (one per collection, records as JSON) and the pull-station calls served by the site with single-statement atomic changes and named locks. The just-in-time tick runs inside `netlify/functions/tick.mts` (every minute, only with `BACKGROUND_JOBS=on`) and `hub-slot-background.mts` (one slot, signed call) through `lib/hub/{runner,audio,dispatch,jit-cjs}.ts` over the hub's own `jit.js`; audio goes to the Blobs store `hub-audio`. The hub server still runs on its JSON file; slot sync, the Control/Dynamic tabs and alerts have not moved. Plan and status: `docs/ROADMAP.md` (Platform).
- **Roadmap** is `docs/ROADMAP.md` (song requests, song-neutral evergreens, relay shows, Google Calendar, alerts).
- **Handoff** is `docs/HANDOFF.md`: decisions made, setup checklist, and every known gap that is not on the roadmap. Read it first in a new session.
- **Background jobs** (`lib/background.ts`, `lib/tick.ts`, `netlify/functions/tick.mts`, `scripts/background-jobs.mjs`): the hub tick and the schedules run as ONE scheduled function, every minute, and only when `BACKGROUND_JOBS=on`. Netlify counts every call, even one that returns at once, so with it off the build step (`netlify.toml` command) removes `tick.mts` from the deploy and nothing is scheduled. Switch it in Netlify's environment variables and redeploy; `/api/options` reports `features.backgroundJobs` and the Schedules tab says when it is off ("Run now" still works).
