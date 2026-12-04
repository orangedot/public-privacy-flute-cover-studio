# Public Privacy #1 Flute Cover Studio

A local-first, browser-based collaborative chain-video editor and acoustic overdub suite inspired by **Brigitta Muntendorf's** *Public Privacy #1 Flute Cover* (2013) — *for flute solo and fixed media* ([composer work page](https://brigitta-muntendorf.de/works/public-privacy-1-flute-cover-2013/)).

**Live Deployment:** https://flute-chain-sync.steffen-klaue.workers.dev

Musicians can open the app with zero login, watch and scrub multi-track compositions in a viewport-locked NLE studio, record studio-grade acoustic flute overdubs (or import local media and Final Cut Pro `.fcpxml` timelines), automate *Public Privacy #1* stage displacement, export deterministic MP4/WebM mixes via WebCodecs, and collaborate in real time via Cloudflare Workers, Durable Objects, Yjs, and R2.

---

## Artistic Context

*Flute Cover* is the first piece in Brigitta Muntendorf's *Public Privacy* series (*Social Composing*), in which a live performer enters into a dialogue with YouTube instrumentalists. Amateur and professional flute covers of popular songs are collaged into a social-media-inspired grid, exploring virtuosity, everyday living spaces, and the boundary between private and public—before private-environment performer feeds progressively displace the YouTube videos.

The studio includes a collapsible **About Piece** dialog in the `⋯` overflow menu, a **Stage Collage** layout (`Grid` + `Solo` track roles) with wireframe empty-slot previews in edit mode, and a **Stage & Displacement** automation lane that interpolates layout transitions and displacement curves (`0%`–`100%`) over time.

---

## Implemented Features

### 1. Pro Studio Shell, Theme System & Unified Transport (`src/App.tsx`, `src/components/Monitor.tsx`, `src/utils/theme.ts`)
- **Locked `100dvh` Workbench & Resizable Split:** Compact `48px` header bar with inline-editable piece title, `Studio` / `Stage` view switcher (auto-activating `Stage` on `#mode=view` share links), Light / System / Dark theme switcher (`localStorage` + FOUC-free pre-paint script in `index.html`), and a draggable horizontal split divider (`22%`–`72%`) between stage and timeline.
- **Unified Transport Strip:** Single-source-of-truth transport bar with Play/Pause, Stop, Loop toggle + `In–Out` bounds readout, clickable jump-to-timecode, layout mode selector, master volume, and Fullscreen toggle (scrub slider rendered in `Stage` and `Fullscreen` modes).
- **Docked Collapsible `288px` Inspector (`src/components/Inspector.tsx`):** Inspect and edit single clips (name, enable/disable, track reassignment, timing/fades, 2D focal-point drag pad, cover/contain, zoom, mirror X), batch-edit multi-selected clips, edit track performer/instrument/role/color/mix, and edit stage automation keyframes.

### 2. Sample-Accurate Audio Engine & Proportional Video Sync (`src/engine/studioEngine.ts`, `src/engine/audioBufferCache.ts`)
- **Decoupled Web Audio Graph:** Audio is decoded from local blobs into `AudioBuffer` instances and scheduled via `AudioBufferSourceNode` → clip `GainNode` (equal-power `fadeIn` / `fadeOut` curves) → track `GainNode` (volume × mute/solo) → `StereoPannerNode` → master `GainNode` → `AudioContext.destination` + export/analysis taps.
- **Memory-Safe LRU + Chunked Decoding:** Caches decoded PCM in an LRU cache capped at ~`150 MB`, with 30-second chunked RIFF/WAV and long-track decoding to prevent OOM on large sessions.
- **Hardware Clock Transport & Safari Persistence:** Transport time is anchored directly to `AudioContext.currentTime`. Media blobs are stored in `OPFS` with a Safari-safe `ArrayBuffer`-backed IndexedDB fallback (`flute-chain-blobs-db`), plus fast WebCodecs H.264/AAC (`mp4-muxer`) or VP8/Opus (`webmMuxer.ts`) demo synthesis on first load.
- **Glitch-Free Video Frame Sync:** `<video>` elements remain muted (`video.muted = true`) as frame textures for `compositor.ts`, using proportional `playbackRate` drift steering (`<15 ms` steady, `15–250 ms` proportional steer, `>=250 ms` single seek) and a per-clip last-frame fallback canvas to prevent black flashes while seeking.

### 3. Pro-Grade Acoustic Flute Overdub Suite (`src/components/AddTakeModal.tsx`, `src/engine/recorderEngine.ts`)
- **Manual Device & Raw Capture Controls:** Explicit selectors for `audioinput`, `videoinput`, and `audiooutput` (`setSinkId` where supported); independent manual toggles for `echoCancellation`, `noiseSuppression`, and `autoGainControl` (**all OFF by default**); Mono/Stereo, `48000`/`44100 Hz`, `720p`/`1080p`/Audio-Only, `30`/`60 fps`, bitrate presets, preview mirror, and **Video + Audio** or **Lossless 24-bit/16-bit PCM `.wav`** (`AudioWorklet`) capture.
- **Input Conditioning & Metering:** `-24 dB` to `+24 dB` input trim, `Off` / `60 Hz` / `80 Hz` / `120 Hz` high-pass filter, `-1 dBFS` brickwall safety limiter with gain-reduction readout, bypass toggle for raw capture, and a 60 fps canvas Peak + RMS dBFS meter with peak-hold and clickable clip reset.
- **Overdub Monitoring & Count-In Metronome:** Headphone monitoring banner, off-by-default direct mic monitoring, backing timeline sync (`00:00`, playhead, or custom punch-in), configurable count-in (`Off`, `1/2/4 bars`, custom seconds), `40–240 BPM`, `2/4, 3/4, 4/4, 5/4, 6/8` meters, and visual/audible click routed strictly to headphones.
- **Latency Calibration & Post-Take Audition:** Automatic `baseLatency + outputLatency` compensation, persistent manual offset (`-300..+300 ms`), **Loopback Click Calibration** (chirp cross-correlation), and synchronized A/B audition with a `-250..+250 ms` micro-nudge slider.

### 4. 2D NLE Timeline, Waveforms & FCPXML Round-Trip (`src/components/Timeline.tsx`, `src/engine/waveform.ts`)
- **2D Cross-Track Clip & Track Editing:** Pointer-captured 2D cross-track clip dragging with ghost preview and bottom `+ Drop clip to create new track` drop zone, 6-dot track Z-order drag handles, `6px` left/right trim handles, top-corner `Fade In`/`Fade Out` handles with live tooltips, marquee & `Shift`/`Cmd` multi-selection, clip enable/disable, and `248px` mixer headers (`Vol` dB readout, `Pan` double-click reset, `⋯` track menu).
- **Retinal Waveforms:** Full-blob `100 peaks/sec` min/max envelopes persisted in IndexedDB (`flute-chain-waveforms-db`) keyed by SHA-256, normalized for quiet acoustic flute signals and rendered with DPR scaling.
- **FCPXML Round-Trip (`src/engine/fcpxmlParser.ts`, `src/engine/fcpxmlExporter.ts`):** Import `.fcpxml` / `.fcpxmld` bundles and export valid `.fcpxml` v1.10 with rational `N/Ds` timestamps, `<spine>` gaps/clips, connected `lane` tracks, `Grid`/`Solo` roles, volume/pan, and fades.
- **Built-in Diagnostics (`src/utils/diagnostics.ts`):** Ring-buffered event logger and copyable Markdown diagnostic snapshot (available in the UI) with automatic secret/token redaction.

### 5. Deterministic Offline WebCodecs Export (`src/engine/exporter.ts`, `src/components/ExportModal.tsx`)
- **Offline Audio Mixdown:** Renders through `OfflineAudioContext` at `48000 Hz` stereo using the exact track/clip/fade graph (skipping disabled clips).
- **Deterministic Video Rendering:** Seeks each active `<video>` frame-by-frame (`24`/`25`/`30`/`60 fps`, `720p`/`1080p`, Full Timeline or Loop Range), composites via `compositor.ts`, and encodes **`.mp4` (H.264 + AAC)** via `mp4-muxer` or **`.webm` (VP9/VP8 + Opus)** via `webmMuxer.ts`, with automatic `MediaRecorder` fallback on unsupported browsers and `AbortController` cancellation.

### 6. Online Multiplayer Watch & Edit (`worker/`, `src/sync/`, `src/components/ShareRoomModal.tsx`)
- **Content-Addressed Media (`SHA-256`):** Streaming/chunked SHA-256 hashing (`src/engine/hash.ts`) stores media blobs keyed by hash.
- **Cloudflare Worker + SQLite Durable Objects + R2 (`worker/src/index.ts`):**
  - Serves both the SPA static assets (`[assets]`) and `/api/rooms/*` endpoints on a single origin.
  - `RoomDurableObject` uses WebSocket Hibernation (`ctx.acceptWebSocket`) and SQLite storage for canonical `Y.Doc` binary state and transport anchors.
  - Zero-login capability authentication via URL `#fragment` (`#k=<token>&mode=edit|view`) validated over WebSocket auth and Bearer headers.
  - R2 media endpoints (`HEAD`, `PUT`, `GET` with `Range` support, and optional `aws4fetch` presigned URLs) with documented 60-day lifecycle expiry (`worker/R2_LIFECYCLE.md`).

---

## Keyboard Shortcuts (`?` for searchable modal)

| Shortcut | Action |
|---|---|
| `Space` / `K` | Play / Pause |
| `←` / `→` | Step playhead `±0.25s` (`Shift`: `±1s`, `Alt/Opt`: `±1 frame`) |
| `Home` / `End` | Jump to start (`00:00`) / timeline end |
| `M` | Add rehearsal marker at playhead |
| `[` / `]` | Jump to Previous / Next marker |
| `I` / `O` / `L` | Set Loop In / Loop Out / Toggle Loop |
| `Cmd/Ctrl + Z` | Undo |
| `Cmd/Ctrl + Shift + Z` / `Ctrl + Y` | Redo |
| `S` / `B` | Split clip at playhead |
| `Q` / `W` | Trim clip start / end to playhead |
| `D` | Enable / Disable selected clip(s) |
| `,` / `.` | Nudge selected clip(s) earlier / later (`Shift`: `±1s`, `Alt`: `±0.05s`) |
| `Alt + ↑` / `Alt + ↓` | Move selected clip(s) up / down one track |
| `Cmd/Ctrl + C` / `V` / `D` / `A` | Copy / Paste at playhead / Duplicate / Select all clips |
| `Delete` / `Shift + Delete` | Delete / Ripple delete selected clip(s) |
| `N` | Toggle timeline grid snapping |
| `=` / `-` / `Shift + Z` | Zoom in / Zoom out / Fit project width |
| `Shift + M` / `Shift + S` | Mute / Solo active track |
| `Cmd/Ctrl + I` | Toggle docked Inspector |
| `Shift + V` | Toggle Studio / Stage view |
| `Cmd/Ctrl + Shift + L` | Cycle Light / Dark / System theme |
| `?` | Open Keyboard Shortcuts modal |

---

## Project Structure

```text
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
├── src
│   ├── App.tsx
│   ├── index.css
│   ├── main.tsx
│   ├── components
│   │   ├── AddTakeModal.tsx
│   │   ├── ExportModal.tsx
│   │   ├── ImportFcpxmlModal.tsx
│   │   ├── Inspector.tsx
│   │   ├── Monitor.tsx
│   │   ├── ShareRoomModal.tsx
│   │   ├── ShortcutsModal.tsx
│   │   └── Timeline.tsx
│   ├── engine
│   │   ├── audioBufferCache.ts / .test.ts
│   │   ├── compositor.ts
│   │   ├── exporter.ts / .test.ts
│   │   ├── fcpxmlExporter.ts / .test.ts
│   │   ├── fcpxmlParser.ts / .test.ts
│   │   ├── hash.ts
│   │   ├── history.ts
│   │   ├── nleFeatures.test.ts
│   │   ├── recorderEngine.ts / .test.ts
│   │   ├── seedGenerator.ts
│   │   ├── studioEngine.ts
│   │   ├── waveform.ts
│   │   └── webmMuxer.ts
│   ├── storage
│   │   ├── db.ts
│   │   └── opfs.ts
│   ├── sync
│   │   ├── ntpClock.ts
│   │   ├── roomClient.ts
│   │   ├── roomCrypto.ts
│   │   ├── sync.test.ts
│   │   └── yjsStudioBinding.ts
│   ├── types/studio.ts
│   └── utils
│       ├── diagnostics.ts / .test.ts
│       ├── shortcuts.ts / .test.ts
│       ├── theme.ts / .test.ts
│       ├── time.ts
│       └── timelineHelpers.ts / .test.ts
└── worker
    ├── R2_LIFECYCLE.md
    ├── package.json
    ├── tsconfig.json
    ├── wrangler.toml
    └── src/index.ts
```

---

## Development, Testing & Cloudflare Deployment

### Local Development
```bash
npm install
npm run dev
```

### Unit Tests
```bash
node --experimental-strip-types --test src/engine/*.test.ts src/sync/*.test.ts src/utils/*.test.ts
```

### Build & Deploy Unified App + Worker + R2 to Cloudflare
```bash
npm run build
cd worker
npm install
npx wrangler r2 bucket create flute-chain-media
npm run typecheck
npm run deploy
```
See [worker/R2_LIFECYCLE.md](file:///Users/whatever/Projekte/175_anyvideo/worker/R2_LIFECYCLE.md) for R2 CORS configuration and optional `aws4fetch` presigned URL secrets.
