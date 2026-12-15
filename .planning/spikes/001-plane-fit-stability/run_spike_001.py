"""Spike 001: Evaluate 2D robust scale plane stability on real Valid plates + edge cases."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import cv2
import numpy as np
from ultralytics import YOLO

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.evaluation.measure_zones import CLASS_DISK, DEFAULT_MODEL_PATH, _polygon_stats
from scale_plane import fit_robust_scale_plane

VALID_DIR = ROOT / "data" / "Antibiogram_demo" / "Valid"
OUT_JSON = Path(__file__).resolve().parent / "results.json"


def run_edge_case_tests() -> dict:
    # 1. < 4 disks -> fallback
    few = [{"cx": 100, "cy": 100, "diam_px": 40.0}, {"cx": 200, "cy": 200, "diam_px": 41.0}]
    r_few = fit_robust_scale_plane(few, 1000, 1000, method="huber")

    # 2. Collinear disks -> fallback
    collinear = [
        {"cx": 100, "cy": 100, "diam_px": 40.0},
        {"cx": 300, "cy": 300, "diam_px": 41.0},
        {"cx": 500, "cy": 500, "diam_px": 42.0},
        {"cx": 700, "cy": 700, "diam_px": 43.0},
    ]
    r_col = fit_robust_scale_plane(collinear, 1000, 1000, method="huber")

    # 3. Single corrupted outlier disk among 8 good disks on tilted plane
    rng = np.random.default_rng(7)
    tilted = []
    for x in [250, 500, 750]:
        for y in [250, 500, 750]:
            xn, yn = (x - 500) / 500, (y - 500) / 500
            d = 45.0 + 4.0 * xn - 3.0 * yn + float(rng.normal(0, 0.25))
            tilted.append({"cx": x, "cy": y, "diam_px": d})
    tilted[4]["diam_px"] = 68.0  # severe segmentation merge outlier

    r_ols = fit_robust_scale_plane(tilted, 1000, 1000, method="ols")
    r_hub = fit_robust_scale_plane(tilted, 1000, 1000, method="huber")
    r_ran = fit_robust_scale_plane(tilted, 1000, 1000, method="ransac")

    return {
        "few_disks_fallback": r_few.used_fallback,
        "few_disks_reason": r_few.fallback_reason,
        "collinear_fallback": r_col.used_fallback,
        "collinear_reason": r_col.fallback_reason,
        "outlier_test": {
            "ols_a_b_c": [round(r_ols.a, 2), round(r_ols.b, 2), round(r_ols.c, 2)],
            "huber_a_b_c": [round(r_hub.a, 2), round(r_hub.b, 2), round(r_hub.c, 2)],
            "ransac_a_b_c": [round(r_ran.a, 2), round(r_ran.b, 2), round(r_ran.c, 2)],
            "huber_outliers": r_hub.outlier_indices,
            "ransac_outliers": r_ran.outlier_indices,
        },
    }


def main() -> None:
    model = YOLO(str(DEFAULT_MODEL_PATH))
    jpgs = sorted(VALID_DIR.glob("*.jpg"))
    plate_rows = []

    print(f"Running Spike 001 on {len(jpgs)} plates in {VALID_DIR}...\n")
    header = f"{'Plate':22s} | {'Disks':>5s} | {'MedPx':>6s} | {'MedStd%':>7s} | {'HubStd%':>7s} | {'RanStd%':>7s} | {'Tilt%':>6s} | {'Outliers':>8s}"
    print(header)
    print("-" * len(header))

    for p in jpgs:
        img = cv2.imread(str(p))
        h, w = img.shape[:2]
        res = model.predict(source=img, conf=0.45, verbose=False)[0]
        disks = []
        if res.masks is not None and res.boxes is not None:
            for cls_id, poly in zip(res.boxes.cls.cpu().numpy().astype(int), res.masks.xy):
                if cls_id == CLASS_DISK:
                    st = _polygon_stats(poly)
                    if st is not None:
                        cx, cy, diam_px = st
                        disks.append({"cx": cx, "cy": cy, "diam_px": diam_px})

        med_px = float(np.median([d["diam_px"] for d in disks])) if disks else 0.0
        med_std_pct = round(100.0 * float(np.std([d["diam_px"] - med_px for d in disks])) / max(1e-6, med_px), 2) if disks else 0.0

        r_ols = fit_robust_scale_plane(disks, w, h, method="ols")
        r_hub = fit_robust_scale_plane(disks, w, h, method="huber")
        r_ran = fit_robust_scale_plane(disks, w, h, method="ransac")

        row = {
            "plate": p.stem,
            "width": w,
            "height": h,
            "disk_count": len(disks),
            "median_px": round(med_px, 2),
            "median_std_pct": med_std_pct,
            "ols_std_pct": r_ols.residual_std_pct,
            "huber_std_pct": r_hub.residual_std_pct,
            "ransac_std_pct": r_ran.residual_std_pct,
            "huber_tilt_pct": r_hub.tilt_pct,
            "ransac_tilt_pct": r_ran.tilt_pct,
            "huber_fallback": r_hub.used_fallback,
            "huber_outliers": r_hub.outlier_indices,
            "ransac_outliers": r_ran.outlier_indices,
        }
        plate_rows.append(row)
        print(
            f"{p.stem:22s} | {len(disks):5d} | {med_px:6.1f} | {med_std_pct:7.2f} | "
            f"{r_hub.residual_std_pct:7.2f} | {r_ran.residual_std_pct:7.2f} | {r_hub.tilt_pct:6.2f} | {str(r_hub.outlier_indices):>8s}"
        )

    edge = run_edge_case_tests()
    print("\nEdge cases:", json.dumps(edge, indent=2))

    OUT_JSON.write_text(json.dumps({"plates": plate_rows, "edge_cases": edge}, indent=2), encoding="utf-8")
    print(f"\nSaved -> {OUT_JSON}")


if __name__ == "__main__":
    main()
