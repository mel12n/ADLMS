---
spike: 005
idea: browser-disk-ocr
name: orientation-pruning-latency
type: comparison
validates: "Given 21 real disks across 2 plates, when comparing 12-angle full sweep vs 4/6-angle cardinal pruning + early-exit + strict 1-letter guard, then latency drops to mobile budget while eliminating 1-letter false positives"
verdict: PARTIAL
related: [004, 006]
tags: [ocr, latency, orientation, early-exit, tesseract]
---

# Spike 005: Orientation Pruning & Latency Comparison

## What This Validates
Head-to-head comparison of rotation schedules (`12-angle` vs `4-angle cardinal` vs `6-angle`) with `early-exit` (`score >= 0.88 && conf >= 0.45`) and a strict 1-letter false-positive guard on the 21 labeled disks from Spike 004.

## How to Run
```bash
node .planning/spikes/005-orientation-pruning-latency/compare_pruning.mjs
```

## Results

| Variant | Hits | False Positives | OCR Calls | Total (21 disks) | Avg / Disk |
|---------|------|-----------------|-----------|------------------|------------|
| **A:** 12-angle full sweep (`0°..330°`) | 8/21 (38.1%) | 2 | 252 | 14,325 ms | 682 ms |
| **B:** 4-angle cardinal + early-exit (`0,180,90,270`) | 5/21 (23.8%) | **0** | 79 | **3,858 ms** | **184 ms** |
| **C:** 6-angle + early-exit (`0,180,90,270,45,315`) | 6/21 (28.6%) | **0** | 117 | 6,323 ms | 301 ms |

- **Verdict:** **PARTIAL** — Latency drops **3.7×** (`682 ms → 184 ms/disk`, ~1.8 s for a 10-disk plate) and false positives drop to **0** with the strict 1-letter guard, **but** pruning to 4 cardinal angles misses disks placed at oblique angles (`30°`, `60°`, `330°`).
- **Implication for build:** If using `Tesseract.js`, start with `[0°, 180°, 90°, 270°]` + early-exit for fast hits (~1.8 s/plate), and optionally run oblique angles (`30°, 60°, ...`) only on remaining `UNK` disks or on user tap.
