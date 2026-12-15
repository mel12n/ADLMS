---
spike: 006
idea: browser-disk-ocr
name: interactive-browser-ocr-demo
type: standard
validates: "Given an interactive HTML page loading breakpoints_data.js, plates_data.js, and Tesseract.js in the browser, when the user selects a plate and runs OCR, then they can inspect rotated disk crops, raw OCR text, WHONET->EUCAST resolution, and latency logs"
verdict: VALIDATED
related: [004, 005]
tags: [html, ocr, tesseract, browser, demo, observability]
---

# Spike 006: Interactive Browser OCR Demo

## What This Validates
Standalone browser demo (`index.html`) that exercises `Tesseract.js` WASM + `mvp_web/breakpoints_data.js` + `mvp_web/plates_data.js` end-to-end with selectable 4-angle vs 12-angle schedules and JSON forensic log export.

## How to Run
Serve from the repository root:
```bash
python -m http.server 8099
```
Open: `http://localhost:8099/.planning/spikes/006-interactive-browser-ocr-demo/index.html`

## Results
- **Verdict:** **VALIDATED** — Interactive demo built with per-disk rotated canvas preview, WHONET/EUCAST dictionary resolution, and ISO-timestamped forensic JSON log export.
