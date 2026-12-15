# Spike 003: Interactive 2D Scale Plane Inspector

**Idea:** `robust-2d-scale-plane`
**Verdict:** VALIDATED

## Validates
Given a self-contained HTML viewer (`inspector.html`) over all 13 plates in `data/Antibiogram_demo/Valid` (with ground-truth comparison for the 5 plates in `Mediciones_validation.csv`), the user can visually inspect:
- Inlier (green) vs outlier (red) antibiotic disks and YOLO halos (yellow)
- Spatial tilt %, residual std improvement (`Mediana % -> Huber %`), and fallback status
- Per-disk `diam_px`, plane prediction, residual, `GT (mm)`, `Med (mm)`, `Plano (mm)`, `Δ mm`, and `S/I/R` impact
- Full Spike 002 perspective benchmark (`0° / 15° / 25° / 35°`).

## Artifacts
- `build_inspector.py` — Generates `inspector.html` with embedded JPEG thumbnails and interactive tables.
- `inspector.html` — Open directly in any browser.
