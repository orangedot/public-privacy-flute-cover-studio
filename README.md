# Public Privacy #1 Flute Cover Studio

A quiet, browser-based rehearsal and collage studio inspired by **Brigitta Muntendorf's** *Public Privacy #1 Flute Cover* (2013) — *for flute solo and fixed media* ([composer work page](https://brigitta-muntendorf.de/works/public-privacy-1-flute-cover-2013/)).

Open the studio directly in your browser with no account required:

**Open Studio:** https://flute-chain-sync.orangedot.workers.dev

---

## What This Studio Is For

In *Flute Cover*, a live performer enters into dialogue with online flute covers—collaging amateur and professional performances in everyday living spaces into a shared visual grid before the live performer gradually displaces the collage.

This studio lets you:
- **Layer & align flute takes** on a multi-track timeline—video, audio, or still images.
- **Record acoustic flute overdubs** directly against your existing tracks with headphones, a count-in metronome, and natural uncolored mic capture.
- **Shape the visual stage** between a grid collage and a solo spotlight, automating how the soloist displaces the collage over time.
- **Rehearse together online** by sharing a private room link for co-editing or watch-only listening.
- **Export a finished video** or exchange timelines with Final Cut Pro (`.fcpxml`).

---

## Getting Started

When you open the studio for the first time, it starts as an empty workspace with **Quick-Start cards** so you can immediately:

- **Record Flute Overdub** with headphone monitoring, count-in metronome, and latency calibration.
- **Import Audio / Video / Image** files directly from your computer onto new tracks.
- **Import Final Cut Pro (`.fcpxml`)** timelines and relink local media.
- **Start Shared Rehearsal Room** to collaborate live or invite watch-only guests.

Everything you record or import stays locally on your device for instant playback and scrubbing—nothing is uploaded unless you explicitly create a shared room.

---

## Working in the Studio

### 1. Adding & Recording Takes (`+ Add Take`)
- **Import existing media:** Drop in video, audio, or image files from your computer.
- **Record a new flute overdub:**
  - Put on headphones so the backing tracks and metronome click do not bleed into your microphone.
  - Choose your microphone, camera, and headphone output, set your input gain so the meter stays comfortably below clipping, and pick a **Count-In** (`1`, `2`, or `4` bars) and **Tempo**.
  - After recording, use the audition slider if you want to nudge the take's timing by a few milliseconds before placing it on the timeline.

### 2. Arranging & Mixing Performers
- **Move & arrange:** Drag any clip horizontally in time, or drag it vertically onto another performer's track (or down to the bottom `+ Drop clip to create new track` zone).
- **Trim & fade:** Hover over a clip's left or right edge to trim its start or end; drag the top-left or top-right corner handles to shape smooth fade-ins and fade-outs.
- **Mix:** Each track header has **Volume**, **Pan** (double-click to re-center), **Mute (`M`)**, **Solo (`S`)**, and a drag handle on the left to reorder visual layering.
- **Fine adjustments (`Inspector`):** Double-click any clip or track—or toggle **Inspector** in the top bar—to rename takes, reassign tracks, mute individual clips, or reframe/zoom a performer's camera crop.

### 3. Shaping the Stage (*Public Privacy #1*)
Choose a layout in the transport bar:
- **Auto Grid:** Automatically arranges all active performers in balanced tiles.
- **Side-by-Side / Picture-in-Picture:** Places performers next to each other or overlays smaller windows.
- **Stage Collage:** Splits the frame between **Grid** performers and **Solo** performers (toggle `Grid` / `Solo` on each track).
- **Stage & Displacement Automation:** Double-click on the *Stage & Displacement* lane above the tracks to add keyframes that crossfade between layouts and smoothly shift how much the solo stage displaces the grid (`0%` to `100%`).

### 4. Rehearsal Navigation & Looping
- **Markers (`M`):** Drop rehearsal cue markers along the ruler and jump between them with `[` and `]`.
- **Looping (`I` / `O` / `L`):** Set loop In/Out points and toggle looping for practicing difficult passages.
- **Stage View:** Switch between **Studio** and **Stage** in the top bar (or open **Fullscreen**) for distraction-free viewing and gallery playback.

### 5. Sharing & Exporting
- **Share (`Share`):** Generate a private room link. Share the **Edit** link with collaborators who should add or arrange takes, or the **View** link for watch-only guests (which opens directly in clean Stage view).
- **Export (`Export`):** Render your finished ensemble mix as an `.mp4` or `.webm` video (full piece or loop range only).
- **Final Cut Pro (`⋯` menu):** Import or export `.fcpxml` timelines to continue editing in Final Cut Pro.

---

## Essential Shortcuts

| Key | Action |
|---|---|
| `Space` | Play / Pause |
| `I` / `O` / `L` | Set Loop In / Out / Toggle Loop |
| `M` / `[` `]` | Add Marker / Jump to Previous or Next Marker |
| `Cmd/Ctrl + Z` | Undo (`Cmd/Ctrl + Shift + Z` to Redo) |
| `?` | View all keyboard shortcuts |

---

## Technical Details & Developer Guide

Looking for audio/video architecture, WebCodecs/Web Audio internals, Cloudflare Workers/Durable Objects/R2 setup, tests, or build instructions?

👉 **[Read the Technical Documentation →](TECHNICAL.md)**
