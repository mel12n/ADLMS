---
spike: 004
idea: browser-disk-ocr
name: disk-crop-ocr-accuracy
type: standard
validates: "Given real disk crops from Valid plates, when Tesseract.js WASM with whitelist A-Z0-9 and contrast preprocessing evaluates rotations (0-330 deg) and matches against ADLMS_BREAKPOINTS, then it identifies canonical EUCAST codes including 180 deg inverted text"
verdict: PARTIAL
related: [005, 006]
tags: [ocr, tesseract, wasm, browser, whonet, eucast]
---

# Spike 004: Disk Crop OCR Accuracy (`Tesseract.js` WASM)

## What This Validates
Given real labeled disk crops from `data/Antibiogram_demo/Valid/` (`IMG_20230313_102749.jpg` and `IMG_20230313_102655.jpg`, 21 disks total), when `Tesseract.js` WASM (`eng`, `tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789`) evaluates multiple rotations (`0°–330°`) and maps hits against `mvp_web/breakpoints_data.js` (`aliases` + `drugs`), then it recovers canonical EUCAST codes including inverted (`180°`) and orthogonal (`90°/270°`) text.

## Research
Checked `tesseract.js` v5/v6/v7 (`createWorker('eng')`, `worker.setParameters`, `PSM` modes). Installed `tesseract.js@7.0.0` + `sharp` locally inside this spike directory.

| Approach | Tool | Pros | Cons | Status |
|----------|------|------|------|--------|
| `Tesseract.js` WASM | `tesseract.js@7.0.0` | Zero training, works offline in browser, ~56 ms/angle | Trained on document lines; struggles on 25–35 px circular stamped disks | Tested |
| `EasyOCR` (Python) | `easyocr` | Higher scene-text accuracy | Python-only, cannot run in browser/Vercel | Reference baseline |

## How to Run
```bash
node .planning/spikes/004-disk-crop-ocr-accuracy/run_ocr_spike.mjs
```

## What to Expect
Per-disk log showing ground truth (`GT`), predicted canonical code (`PRED`), winning rotation angle (`ang`), raw OCR text (`raw`), latency (`ms`), and overall hit rate.

## Investigation Trail
1. **Iter 1 (`PSM.SPARSE_TEXT`, `r*1.15`, 8 angles):** `1/21 (4.8%)`, `118 ms/disk`. Almost all disks returned `raw=""` because `SPARSE_TEXT` drops 2–3 char tokens and `r*1.15` included dark agar border.
2. **Iter 2 (`PSM.SINGLE_BLOCK`, `r*0.82` + CLAHE, 8 angles):** `5/21 (23.8%)`, `367 ms/disk`. Text started appearing (`LEV 5`, `TOB 10`, `AK`, `MXF`), but 1-letter codes (`C`, `S`, `P`, `F`) hijacked `score=1.0` over 2–3 letter matches.
3. **Iter 3 (length-weighted scoring + `editDistance=1` + `extend(24)`):** `5/21 (23.8%)`, `315 ms/disk`. Arbitrary `editDistance=1` on 2-char tokens caused false matches (`RS -> AZA`, `QV -> QD`); disk rim still produced `"4"`, `"N"`, `"A"` noise.
4. **Iter 4 (SVG circular mask):** `0/21 (0.0%)`. Even-odd SVG mask occluded the disk center and lacked `density: 300` metadata.
5. **Iter 5 (tighter inner crop `r*0.74`, `withMetadata({ density: 300 })`, no `editDistance=1`):** `7/21 (33.3%)`, `324 ms/disk`. Cleanly recovered `LEV`, `FOX 30`, `P`, `TOB 10`, `F`, `SXT`, `AK 30`.
6. **Iter 6 (12 angles `30°` step + `blur(0.6)` + `r*0.85`):** **`9/21 (42.9%)`**, **`676 ms/disk` (`14.21 s` for 21 disks)**. Recovered `LEV`, `FOX`, `RD` (`180°`), `P` (`270°`), `TOB` (`180°`), `ETP` (`60°`), `SXT` (`330°`), `AK` (`180°`), `MXF` (`90°`).

## Results
- **Verdict:** **PARTIAL** (`9/21` = **42.9%** exact canonical hits, `676 ms/disk` at 12 angles).
- **Key findings:**
  - `Tesseract.js` **does** read 180°-inverted and 90°-rotated disk labels (`TOB 10`, `RD`, `MXF`, `ETP 10`, `FOX`) when cropped inside the disk with `300 dpi` metadata and `PSM.SINGLE_BLOCK`.
  - **1-letter code trap:** Single-letter EUCAST codes (`C`, `E`, `F`, `P`, `S`, `W`) cause most false positives when noisy fragments appear; production matching must require strict confidence/isolation for 1-letter codes (or prefer `UNK` fallback to the manual formulary picker).
  - **Resolution ceiling:** On 25–35 px disk patches, document-trained LSTM Tesseract hits ~43% ceiling; useful as a **pre-fill suggestion** alongside the manual formulary picker, not as an autonomous replacement.
