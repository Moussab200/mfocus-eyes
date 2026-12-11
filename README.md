# Mfocus Eyes

A human-like film watcher for short vertical videos (Node.js + ffmpeg, no cloud, no keys).
It watches a finished film the way a viewer would and writes a defect report and an honest 0-10 viewer score.

## What it checks
- Frozen / still stretches (after compensating camera pans) — "still image with a camera move" counts as frozen.
- Long silences and silence share, true-peak audio margin.
- Text ghosts: old labels lingering after a scene cut.
- Subtitle speed and on-screen time (when a script / captions file is given).
- Brand gate: channel badge (logo tile + site name) found by template matching, robust to size and shift.
- Black frames and cut rate.

## Usage
```
node scripts/eyes.js film.mp4 --out report-dir [--script script.json] [--backend none]
```
Outputs `report-dir/defects.json` and `report-dir/viewer-timeline.md`, and prints the viewer score.
`--backend none` runs fully local. Requires `ffmpeg` and `ffprobe` on PATH; Node 20+.

The brand template is `test/fixtures/eyes/badge-ref.png`; replace it with a crop of your own badge.

Messages are in Arabic. Scores are heuristic estimates, not a trained model.

License: MIT.

## Notes
- Fixture `test/fixtures/eyes/badge-ref.png` is also stored as text in `badge-ref.png.b64` (base64, decode to get the PNG; sha256 starts 29a8fc1150a8ab70).
- Needs Node >= 20 and ffmpeg/ffprobe on PATH (we use ffmpeg 9.0 full build). No npm dependencies.

## Human eyes (two-pass viewer review)

`node scripts/eyes-human.js <film.mp4> [--json]`

Watches a vertical Short like a person on a phone:
1. **Pass 1:** the whole film at 2 frames/s (timestamped 2x2 sheets) plus a local Whisper transcript with times; the model reacts as a viewer (first look, story, problems with seconds, swipe point, score).
2. **Pass 2:** an independent inspector sees 8 frames/s of the first and last 4 s plus the final frame, and confirms or withdraws pass-1 claims inside those windows.

Needs ffmpeg/ffprobe and the Codex CLI with a vision-capable model (`codex exec -i`). Set `EYES_LANE` to route through your own lane script instead.
