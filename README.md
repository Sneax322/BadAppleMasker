# MASK // 01 — Dual-Image Silhouette Compositor

A local, client-side web workbench inspired by industrial hardware interfaces that composites **Image A** into the dark regions and **Image B** into the bright regions of a monochrome silhouette video (such as *Bad Apple!!*). Everything runs entirely in the browser with zero server uploads.

## Features

- **Real-Time Masking:** WebGL fragment shader compositing with automatic 2D Canvas fallback.
- **Hardcoded Default + Custom Source:** Loads `./video_1.mp4` automatically on startup (falling back to a built-in procedural silhouette demo if the file is absent).
- **Dual-Tone Validation:** Optional custom video uploads (file or URL) are checked locally across multiple frames in `STRICT` or `LENIENT` mode to reject non-monochrome videos.
- **Dual Patch Bays:** Drag-and-drop, file upload, clipboard paste, and instant `SWAP A ⇄ B`.
- **Precision Controls:** Threshold, edge softness, invert mask, fit mode (`cover` / `contain`), and per-layer scale/offset transforms.
- **Transport & Export:** Play/pause, loop, audio toggle, timeline scrubber, PNG frame snapshot, and local WebM export (`MediaRecorder` + `captureStream`) with audio passthrough when available.
- **Responsive Layout:** Asymmetric desktop workbench that stacks cleanly down to `375px` mobile viewports.

## Project Structure

```text
mask-01/
├── index.html      # Main workbench markup
├── styles.css      # Monochrome industrial hardware stylesheet
├── app.js          # WebGL shader pipeline, validation, and export logic
├── README.md       # Project documentation
├── .gitignore      # Standard ignores
└── assets/         # Optional local media directory
```

## Quick Start

1. Clone or extract this repository.
2. *(Optional)* Place your local *Bad Apple!!* video file in the root directory as `video_1.mp4`.
3. Serve locally (required for WebGL texture security and audio/video playback):

```bash
# Python 3
python -m http.server 8000

# or Node.js
npx serve .
```

4. Open `http://localhost:8000` in a modern browser.

## Deploying to GitHub Pages

1. Push the contents of `mask-01/` to a GitHub repository.
2. Go to **Settings → Pages**.
3. Under **Build and deployment**, select **Deploy from a branch**, choose `main` and `/ (root)`, then click **Save**.
4. Note: Do not commit copyrighted video/audio files to a public repository. When `video_1.mp4` is omitted, the app runs the procedural demo stream and accepts user-supplied local files.

## License

MIT
