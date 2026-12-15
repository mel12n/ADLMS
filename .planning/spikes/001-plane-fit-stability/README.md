# Spike 001: 2D Scale Plane Fit Stability

**Idea:** `robust-2d-scale-plane`
**Verdict:** VALIDATED (Huber IRLS selected over RANSAC and OLS)

## Validates
Given real plates in `data/Antibiogram_demo/Valid` with >= 4 disks, when fitting a robust 2D linear plane `diam_px(x, y) = a·x_norm + b·y_norm + c` to `(cx, cy) -> diam_px`, then the fit converges with lower residual std than the global median and falls back safely when `< 4` disks or collinear.

## Results (13 Valid Plates)
- **Huber IRLS** reduced residual std (%) on **13/13** plates compared to global median (e.g., `IMG20230324104554`: `3.96% -> 2.08%` with `10.44%` perspective tilt; `IMG20230323111120`: `3.74% -> 2.52%` with `8.57%` tilt).
- **Huber vs RANSAC:** Huber outperformed RANSAC on real plates (`IMG20230323111143`: Huber `6.21%` vs RANSAC `10.29%` due to 3-point subset sensitivity).
- **Edge cases:** `< 4` disks and collinear disks both triggered `used_fallback=True` cleanly. With a severe synthetic outlier (`68 px` vs `45 px`), OLS shifted `c` to `47.53` while Huber recovered `45.08` and flagged the outlier.

## Artifacts
- `scale_plane.py` — Pure-NumPy Huber IRLS, RANSAC, and OLS plane fitter with SVD conditioning check and median fallback.
- `run_spike_001.py` — Benchmark script.
- `results.json` — Raw per-plate metrics.
