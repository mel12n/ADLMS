"""Spike 002: Compare global median vs 2D Huber scale plane against Mediciones_validation.csv
on original plates (0 deg) and synthetic perspective tilts (15, 25, 35 deg).
"""

from __future__ import annotations

import csv
import json
import math
import sys
from pathlib import Path
from typing import Any, Dict, List, Tuple

import cv2
import numpy as np
from ultralytics import YOLO

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

SPIKE_001_DIR = ROOT / ".planning" / "spikes" / "001-plane-fit-stability"
if str(SPIKE_001_DIR) not in sys.path:
    sys.path.insert(0, str(SPIKE_001_DIR))

from scale_plane import DISK_DIAMETER_MM, fit_robust_scale_plane
from src.evaluation.eucast_breakpoints import canonical_code, evaluate_susceptibility, get_breakpoint_db
from src.evaluation.measure_zones import CLASS_DISK, CLASS_ZONE, DEFAULT_MODEL_PATH, _polygon_stats

VALID_DIR = ROOT / "data" / "Antibiogram_demo" / "Valid"
CSV_PATH = ROOT / "Mediciones_validation.csv"
OUT_JSON = Path(__file__).resolve().parent / "results.json"


def load_validation_csv(path: Path) -> Dict[Tuple[str, str], float]:
    gt: Dict[Tuple[str, str], float] = {}
    with path.open("r", encoding="utf-8-sig") as f:
        reader = csv.DictReader(f, delimiter=";")
        for row in reader:
            plate = row["Plate"].strip()
            atb = canonical_code(row["atb"].strip())
            mean_mm = float(row["mean"].strip().replace(",", "."))
            gt[(plate, atb)] = mean_mm
    return gt


def load_labelme_disks(json_path: Path) -> List[Dict[str, Any]]:
    data = json.loads(json_path.read_text(encoding="utf-8"))
    out = []
    for s in data.get("shapes", []):
        lbl = (s.get("label") or "").strip()
        if lbl in ("inhibition_zone", "inner_colony", "antibiotic_disk", ""):
            continue
        pts = np.asarray(s.get("points", []), dtype=np.float32)
        if len(pts) == 0:
            continue
        if s.get("shape_type") == "circle" or len(pts) == 2:
            cx, cy = float(pts[0][0]), float(pts[0][1])
        else:
            cx = float(pts[:, 0].mean())
            cy = float(pts[:, 1].mean())
        raw_code = lbl.split("_")[0].upper()
        out.append({"cx": cx, "cy": cy, "code": canonical_code(raw_code), "raw": lbl})
    return out


def perspective_tilt_matrix(w: int, h: int, tilt_deg: float) -> np.ndarray:
    """Create a realistic 3D camera tilt homography around the horizontal x-axis."""
    if abs(tilt_deg) < 1e-3:
        return np.eye(3, dtype=np.float64)
    f = max(w, h) * 1.15
    theta = math.radians(tilt_deg)
    # Center -> 3D rotate around X -> project back
    T_to_center = np.array([[1, 0, -w * 0.5], [0, 1, -h * 0.5], [0, 0, 1]], dtype=np.float64)
    R = np.array([
        [1, 0, 0],
        [0, math.cos(theta), -math.sin(theta)],
        [0, math.sin(theta), math.cos(theta)],
    ], dtype=np.float64)
    K = np.array([[f, 0, w * 0.5], [0, f, h * 0.5], [0, 0, 1]], dtype=np.float64)
    K_inv = np.linalg.inv(K)
    # Combine: K * R * K_inv (with center at w/2, h/2 already in K)
    H = K @ R @ K_inv
    # Normalize so center stays fixed
    H /= H[2, 2]
    return H


def evaluate_at_angle(
    model: YOLO,
    db: Dict[str, Any],
    gt_map: Dict[Tuple[str, str], float],
    plates: List[str],
    tilt_deg: float,
) -> Dict[str, Any]:
    rows = []
    for plate in plates:
        img = cv2.imread(str(VALID_DIR / f"{plate}.jpg"))
        h, w = img.shape[:2]
        H = perspective_tilt_matrix(w, h, tilt_deg)
        warped = img if tilt_deg == 0 else cv2.warpPerspective(img, H, (w, h), borderMode=cv2.BORDER_REPLICATE)

        lm_disks = load_labelme_disks(VALID_DIR / f"{plate}.json")
        if lm_disks and tilt_deg != 0:
            pts = np.array([[[d["cx"], d["cy"]]] for d in lm_disks], dtype=np.float32)
            w_pts = cv2.perspectiveTransform(pts, H)
            for d, wp in zip(lm_disks, w_pts):
                d["cx"], d["cy"] = float(wp[0][0]), float(wp[0][1])

        res = model.predict(source=warped, conf=0.45, verbose=False)[0]
        disks, zones = [], []
        if res.masks is not None and res.boxes is not None:
            for cls_id, poly in zip(res.boxes.cls.cpu().numpy().astype(int), res.masks.xy):
                st = _polygon_stats(poly)
                if st is None:
                    continue
                cx, cy, diam_px = st
                if cls_id == CLASS_DISK:
                    disks.append({"cx": cx, "cy": cy, "diam_px": diam_px})
                elif cls_id == CLASS_ZONE:
                    zones.append({"cx": cx, "cy": cy, "diam_px": diam_px})

        if not disks:
            continue

        med_px = float(np.median([d["diam_px"] for d in disks]))
        f_med = DISK_DIAMETER_MM / med_px
        plane = fit_robust_scale_plane(disks, w, h, method="huber")

        # 1-to-1 greedy zone pairing (same logic as measure_zones.py)
        pairs = []
        for di, d in enumerate(disks):
            for zi, z in enumerate(zones):
                dist = math.hypot(d["cx"] - z["cx"], d["cy"] - z["cy"])
                if dist <= max(d["diam_px"] * 2.5, z["diam_px"] * 0.45):
                    pairs.append((dist, di, zi))
        pairs.sort(key=lambda x: x[0])
        assigned_zone, used_zones = {}, set()
        for _, di, zi in pairs:
            if di not in assigned_zone and zi not in used_zones:
                assigned_zone[di] = zi
                used_zones.add(zi)

        # Match each detected disk to LabelMe ground-truth disk code
        used_lm = set()
        for di, d in enumerate(disks):
            best_li, best_dist = None, float("inf")
            for li, ld in enumerate(lm_disks):
                if li in used_lm:
                    continue
                dist = math.hypot(ld["cx"] - d["cx"], ld["cy"] - d["cy"])
                if dist < d["diam_px"] * 1.4 and dist < best_dist:
                    best_dist = dist
                    best_li = li
            if best_li is None:
                continue
            used_lm.add(best_li)
            code = lm_disks[best_li]["code"]
            if (plate, code) not in gt_map:
                continue

            gt_mm = gt_map[(plate, code)]
            zi = assigned_zone.get(di)
            if zi is not None:
                z = zones[zi]
                hx, hy = z["cx"], z["cy"]
                z_med_mm = z["diam_px"] * f_med
                z_pln_mm = z["diam_px"] * plane.predict_f_scale(hx, hy)
                med_mm = round(z_med_mm, 1) if z_med_mm > DISK_DIAMETER_MM * 1.08 else DISK_DIAMETER_MM
                pln_mm = round(z_pln_mm, 1) if z_pln_mm > DISK_DIAMETER_MM * 1.08 else DISK_DIAMETER_MM
            else:
                med_mm = DISK_DIAMETER_MM
                pln_mm = DISK_DIAMETER_MM

            cat_gt = evaluate_susceptibility(code, gt_mm, "Enterobacterales", "EUCAST", db=db)["category"]
            cat_med = evaluate_susceptibility(code, med_mm, "Enterobacterales", "EUCAST", db=db)["category"]
            cat_pln = evaluate_susceptibility(code, pln_mm, "Enterobacterales", "EUCAST", db=db)["category"]

            rows.append({
                "plate": plate,
                "atb": code,
                "gt_mm": gt_mm,
                "med_mm": med_mm,
                "pln_mm": pln_mm,
                "err_med": round(med_mm - gt_mm, 2),
                "err_pln": round(pln_mm - gt_mm, 2),
                "cat_gt": cat_gt,
                "cat_med": cat_med,
                "cat_pln": cat_pln,
            })

    abs_med = [abs(r["err_med"]) for r in rows]
    abs_pln = [abs(r["err_pln"]) for r in rows]
    # Only compare S/I/R where EUCAST has a breakpoint (cat_gt != "NA")
    sir_rows = [r for r in rows if r["cat_gt"] != "NA"]
    sir_med_ok = sum(1 for r in sir_rows if r["cat_med"] == r["cat_gt"])
    sir_pln_ok = sum(1 for r in sir_rows if r["cat_pln"] == r["cat_gt"])

    return {
        "tilt_deg": tilt_deg,
        "matched_disks": len(rows),
        "mae_median_mm": round(float(np.mean(abs_med)), 3) if abs_med else 0.0,
        "mae_plane_mm": round(float(np.mean(abs_pln)), 3) if abs_pln else 0.0,
        "rmse_median_mm": round(float(np.sqrt(np.mean(np.square(abs_med)))), 3) if abs_med else 0.0,
        "rmse_plane_mm": round(float(np.sqrt(np.mean(np.square(abs_pln)))), 3) if abs_pln else 0.0,
        "max_err_median_mm": round(float(np.max(abs_med)), 2) if abs_med else 0.0,
        "max_err_plane_mm": round(float(np.max(abs_pln)), 2) if abs_pln else 0.0,
        "sir_total": len(sir_rows),
        "sir_acc_median_pct": round(100.0 * sir_med_ok / max(1, len(sir_rows)), 1),
        "sir_acc_plane_pct": round(100.0 * sir_pln_ok / max(1, len(sir_rows)), 1),
        "rows": rows,
    }


def main() -> None:
    gt_map = load_validation_csv(CSV_PATH)
    plates = sorted({p for p, _ in gt_map.keys()})
    model = YOLO(str(DEFAULT_MODEL_PATH))
    db = get_breakpoint_db()

    summary = []
    print(f"Running Spike 002 on {len(plates)} validated plates ({len(gt_map)} GT measurements)...\n")
    hdr = f"{'Tilt':>6s} | {'N':>3s} | {'MAE Med':>8s} | {'MAE Pln':>8s} | {'Max Med':>8s} | {'Max Pln':>8s} | {'SIR Med%':>8s} | {'SIR Pln%':>8s}"
    print(hdr)
    print("-" * len(hdr))

    for deg in [0, 15, 25, 35]:
        res = evaluate_at_angle(model, db, gt_map, plates, tilt_deg=deg)
        summary.append(res)
        print(
            f"{deg:5d}° | {res['matched_disks']:3d} | {res['mae_median_mm']:7.3f}m | {res['mae_plane_mm']:7.3f}m | "
            f"{res['max_err_median_mm']:7.2f}m | {res['max_err_plane_mm']:7.2f}m | "
            f"{res['sir_acc_median_pct']:7.1f}% | {res['sir_acc_plane_pct']:7.1f}%"
        )

    OUT_JSON.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(f"\nSaved -> {OUT_JSON}")


if __name__ == "__main__":
    main()
