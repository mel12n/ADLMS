# Spike 002: Perspective MAE & S/I/R Benchmark vs `Mediciones_validation.csv`

**Idea:** `robust-2d-scale-plane`
**Verdict:** PARTIAL / CONDITIONAL VALIDATED (Wins clearly under perspective tilt >= 15 deg; adds ~0.10 mm variance on flat plates unless gated by a minimum tilt threshold)

## Validates
Given the 5 validated plates in `data/Antibiogram_demo/Valid` with 53 real measurements in `Mediciones_validation.csv`, compare global median vs Huber 2D scale plane at `0°` (original) and synthetic perspective tilts (`15°`, `25°`, `35°`).

## Results
| Tilt | Matched N | MAE Median (mm) | MAE Plane 2D (mm) | Max Err Med | Max Err Plane | S/I/R Acc Med | S/I/R Acc Plane |
|---|---|---|---|---|---|---|---|
| **0°** | 51 | **1.229** | 1.333 | **5.90** | 6.10 | 78.9% | 78.9% |
| **15°** | 35 | 1.680 | **1.249** | 4.90 | **4.60** | 67.9% | **78.6%** |
| **25°** | 24 | 1.425 | **1.296** | 5.30 | **4.50** | 78.9% | **84.2%** |
| **35°** | 11 | 1.373 | 1.373 | 5.00 | 5.00 | 87.5% | 87.5% |

## Key Findings
1. **Under 15° perspective tilt**, the 2D Huber plane cuts MAE by **25.7%** (`1.680 -> 1.249 mm`) and prevents S/I/R degradation (**`78.6%` vs `67.9%`**).
2. **At 0° (flat plates)**, fitting a 3-parameter plane when disk masks have high segmentation noise (e.g. `IMG_20230313_102749` with `7.47%` residual std) introduces `+0.10 mm` extra MAE.
3. **At 35°**, YOLO detection drops to `11` matched disks (`< 4` disks per plate on several plates), triggering safe median fallback (`MAE Med == MAE Pln`).
4. **Design rule for production:** Gate the 2D plane with a minimum tilt/improvement threshold (e.g., activate only when `tilt_pct >= 5.0%` and `huber_std_pct < median_std_pct * 0.85`).

## Artifacts
- `run_spike_002.py` — Perspective homography + EUCAST S/I/R benchmark script.
- `results.json` — Full per-disk and aggregate metrics.
