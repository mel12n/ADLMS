"""Spike 003: Generate an interactive self-contained HTML inspector for all Valid plates."""

from __future__ import annotations

import base64
import json
import math
import sys
from pathlib import Path
from typing import Any, Dict, List

import cv2
import numpy as np
from ultralytics import YOLO

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

SPIKE_001_DIR = ROOT / ".planning" / "spikes" / "001-plane-fit-stability"
SPIKE_002_DIR = ROOT / ".planning" / "spikes" / "002-synthetic-perspective-mae"
for p in (SPIKE_001_DIR, SPIKE_002_DIR):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from run_spike_002 import load_labelme_disks, load_validation_csv
from scale_plane import DISK_DIAMETER_MM, fit_robust_scale_plane
from src.evaluation.eucast_breakpoints import evaluate_susceptibility, get_breakpoint_db
from src.evaluation.measure_zones import CLASS_DISK, CLASS_ZONE, DEFAULT_MODEL_PATH, _polygon_stats

VALID_DIR = ROOT / "data" / "Antibiogram_demo" / "Valid"
CSV_PATH = ROOT / "Mediciones_validation.csv"
OUT_HTML = Path(__file__).resolve().parent / "inspector.html"


def encode_thumb(img: np.ndarray, max_dim: int = 720) -> str:
    h, w = img.shape[:2]
    scale = min(1.0, max_dim / max(h, w))
    if scale < 1.0:
        img = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 82])
    if not ok:
        return ""
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


def main() -> None:
    model = YOLO(str(DEFAULT_MODEL_PATH))
    db = get_breakpoint_db()
    gt_map = load_validation_csv(CSV_PATH)
    s2_summary = json.loads((SPIKE_002_DIR / "results.json").read_text(encoding="utf-8"))

    jpgs = sorted(VALID_DIR.glob("*.jpg"))
    plates_data: List[Dict[str, Any]] = []

    for jpg_path in jpgs:
        plate = jpg_path.stem
        img = cv2.imread(str(jpg_path))
        h, w = img.shape[:2]
        res = model.predict(source=img, conf=0.45, verbose=False)[0]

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

        med_px = float(np.median([d["diam_px"] for d in disks])) if disks else 0.0
        f_med = DISK_DIAMETER_MM / med_px if med_px > 0 else 0.0
        plane = fit_robust_scale_plane(disks, w, h, method="huber")

        # Pair zones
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

        # Optional LabelMe codes for GT lookup
        json_path = VALID_DIR / f"{plate}.json"
        lm_disks = load_labelme_disks(json_path) if json_path.is_file() else []
        used_lm = set()

        # Draw clean visual overlay on image
        vis = img.copy()
        disk_rows = []
        for di, d in enumerate(disks):
            is_outlier = di in plane.outlier_indices
            color = (60, 60, 240) if is_outlier else (30, 200, 110)
            cv2.circle(vis, (int(d["cx"]), int(d["cy"])), max(8, int(d["diam_px"] * 0.5)), color, 4)
            cv2.putText(
                vis, f"#{di+1}", (int(d["cx"]) - 18, int(d["cy"]) - int(d["diam_px"] * 0.6)),
                cv2.FONT_HERSHEY_SIMPLEX, 0.9, color, 2, cv2.LINE_AA
            )

            code = ""
            if lm_disks:
                best_li, best_dist = None, float("inf")
                for li, ld in enumerate(lm_disks):
                    if li in used_lm:
                        continue
                    dist = math.hypot(ld["cx"] - d["cx"], ld["cy"] - d["cy"])
                    if dist < d["diam_px"] * 1.4 and dist < best_dist:
                        best_dist = dist
                        best_li = li
                if best_li is not None:
                    used_lm.add(best_li)
                    code = lm_disks[best_li]["code"]

            zi = assigned_zone.get(di)
            if zi is not None:
                z = zones[zi]
                hx, hy = z["cx"], z["cy"]
                cv2.circle(vis, (int(hx), int(hy)), max(10, int(z["diam_px"] * 0.5)), (240, 180, 40), 2)
                z_med = z["diam_px"] * f_med
                z_pln = z["diam_px"] * plane.predict_f_scale(hx, hy)
                med_mm = round(z_med, 1) if z_med > DISK_DIAMETER_MM * 1.08 else DISK_DIAMETER_MM
                pln_mm = round(z_pln, 1) if z_pln > DISK_DIAMETER_MM * 1.08 else DISK_DIAMETER_MM
            else:
                med_mm = DISK_DIAMETER_MM
                pln_mm = DISK_DIAMETER_MM

            gt_mm = gt_map.get((plate, code)) if code else None
            cat_med = evaluate_susceptibility(code, med_mm, "Enterobacterales", "EUCAST", db=db)["category"] if code else "-"
            cat_pln = evaluate_susceptibility(code, pln_mm, "Enterobacterales", "EUCAST", db=db)["category"] if code else "-"

            disk_rows.append({
                "idx": di + 1,
                "atb": code or "-",
                "diam_px": round(d["diam_px"], 1),
                "pred_px": plane.predicted_px[di] if di < len(plane.predicted_px) else round(med_px, 1),
                "res_px": plane.residuals_px[di] if di < len(plane.residuals_px) else 0.0,
                "outlier": is_outlier,
                "gt_mm": gt_mm,
                "med_mm": med_mm,
                "pln_mm": pln_mm,
                "delta_mm": round(pln_mm - med_mm, 1),
                "cat_med": cat_med,
                "cat_pln": cat_pln,
            })

        med_std_pct = round(100.0 * float(np.std([d["diam_px"] - med_px for d in disks])) / max(1e-6, med_px), 2) if disks else 0.0
        plates_data.append({
            "plate": plate,
            "has_gt": any(r["gt_mm"] is not None for r in disk_rows),
            "disk_count": len(disks),
            "median_px": round(med_px, 1),
            "med_std_pct": med_std_pct,
            "huber_std_pct": plane.residual_std_pct,
            "tilt_pct": plane.tilt_pct,
            "used_fallback": plane.used_fallback,
            "fallback_reason": plane.fallback_reason,
            "outliers": len(plane.outlier_indices),
            "img_data": encode_thumb(vis),
            "disks": disk_rows,
        })

    payload = json.dumps({"plates": plates_data, "perspective": s2_summary})
    html = f"""<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8" />
<title>ADLMS Spike 003 — 2D Scale Plane Inspector</title>
<style>
  :root {{ --bg: #0f172a; --panel: #1e293b; --border: #334155; --text: #e2e8f0; --muted: #94a3b8; --accent: #38bdf8; --ok: #10b981; --warn: #f59e0b; --bad: #f43f5e; }}
  * {{ box-sizing: border-box; font-family: system-ui, -apple-system, sans-serif; }}
  body {{ margin: 0; background: var(--bg); color: var(--text); display: grid; grid-template-columns: 280px 1fr; height: 100vh; }}
  aside {{ background: var(--panel); border-right: 1px solid var(--border); overflow-y: auto; padding: 14px; }}
  aside h2 {{ font-size: 14px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 0 0 10px; }}
  .plate-btn {{ width: 100%; text-align: left; background: transparent; border: 1px solid transparent; color: var(--text); padding: 9px 10px; border-radius: 8px; cursor: pointer; margin-bottom: 6px; display: flex; justify-content: space-between; align-items: center; font-size: 13px; }}
  .plate-btn:hover {{ background: #273549; }}
  .plate-btn.active {{ background: #0c4a6e; border-color: var(--accent); }}
  .badge {{ font-size: 11px; padding: 2px 6px; border-radius: 99px; background: #334155; color: var(--text); }}
  .badge.gt {{ background: #065f46; color: #6ee7b7; }}
  main {{ overflow-y: auto; padding: 20px 26px; }}
  .kpi-grid {{ display: grid; grid-template-columns: repeat(5, minmax(120px, 1fr)); gap: 10px; margin-bottom: 18px; }}
  .kpi {{ background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 12px; }}
  .kpi .lbl {{ font-size: 11px; color: var(--muted); text-transform: uppercase; }}
  .kpi .val {{ font-size: 20px; font-weight: 700; margin-top: 4px; }}
  .layout {{ display: grid; grid-template-columns: 440px 1fr; gap: 20px; align-items: start; }}
  .card {{ background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px; }}
  img.plate-img {{ width: 100%; border-radius: 8px; display: block; }}
  table {{ width: 100%; border-collapse: collapse; font-size: 13px; }}
  th, td {{ padding: 7px 8px; border-bottom: 1px solid var(--border); text-align: right; }}
  th:first-child, td:first-child, th:nth-child(2), td:nth-child(2) {{ text-align: left; }}
  th {{ color: var(--muted); font-weight: 600; font-size: 11px; text-transform: uppercase; }}
  tr.outlier {{ background: rgba(244, 63, 94, 0.14); }}
  .pos {{ color: var(--ok); }} .neg {{ color: var(--bad); }}
  .persp-bar {{ margin-top: 22px; }}
</style>
</head>
<body>
<aside>
  <h2>Placas Valid (13)</h2>
  <div id="plateList"></div>
</aside>
<main>
  <h1 id="plateTitle" style="margin:0 0 14px;font-size:20px;"></h1>
  <div class="kpi-grid" id="kpis"></div>
  <div class="layout">
    <div class="card">
      <img id="plateImg" class="plate-img" />
      <p style="font-size:12px;color:var(--muted);margin:8px 0 0;">Verde = disco inlier · Rojo = disco outlier · Amarillo = halo YOLO</p>
    </div>
    <div class="card">
      <table id="diskTable"></table>
    </div>
  </div>
  <div class="card persp-bar">
    <h3 style="margin:0 0 10px;font-size:14px;color:var(--muted);text-transform:uppercase;">Benchmark Perspectiva Sintética vs Mediciones_validation.csv (Spike 002)</h3>
    <table id="perspTable"></table>
  </div>
</main>
<script>
const DATA = {payload};
let activeIdx = 0;

function renderSidebar() {{
  const el = document.getElementById('plateList');
  el.innerHTML = DATA.plates.map((p, i) => `
    <button class="plate-btn ${{i === activeIdx ? 'active' : ''}}" onclick="selectPlate(${{i}})">
      <span>${{p.plate}}</span>
      <span>
        ${{p.has_gt ? '<span class="badge gt">GT</span>' : ''}}
        <span class="badge">${{p.tilt_pct}}%</span>
      </span>
    </button>
  `).join('');
}}

function selectPlate(i) {{
  activeIdx = i;
  renderSidebar();
  const p = DATA.plates[i];
  document.getElementById('plateTitle').textContent = p.plate + (p.has_gt ? ' (con Mediciones_validation.csv)' : '');
  document.getElementById('plateImg').src = p.img_data;
  document.getElementById('kpis').innerHTML = `
    <div class="kpi"><div class="lbl">Discos</div><div class="val">${{p.disk_count}}</div></div>
    <div class="kpi"><div class="lbl">Mediana px</div><div class="val">${{p.median_px}}</div></div>
    <div class="kpi"><div class="lbl">Std Med → Huber</div><div class="val">${{p.med_std_pct}}% → ${{p.huber_std_pct}}%</div></div>
    <div class="kpi"><div class="lbl">Tilt del plano</div><div class="val">${{p.tilt_pct}}%</div></div>
    <div class="kpi"><div class="lbl">Outliers / Fallback</div><div class="val">${{p.outliers}} / ${{p.used_fallback ? 'Sí' : 'No'}}</div></div>
  `;
  document.getElementById('diskTable').innerHTML = `
    <thead><tr><th>#</th><th>ATB</th><th>Disco px</th><th>Plano px</th><th>Res px</th><th>GT mm</th><th>Med mm</th><th>Plano mm</th><th>Δ mm</th><th>S/I/R</th></tr></thead>
    <tbody>
      ${{p.disks.map(d => `
        <tr class="${{d.outlier ? 'outlier' : ''}}">
          <td>#${{d.idx}}</td>
          <td><b>${{d.atb}}</b></td>
          <td>${{d.diam_px}}</td>
          <td>${{d.pred_px}}</td>
          <td>${{d.res_px > 0 ? '+' : ''}}${{d.res_px}}</td>
          <td>${{d.gt_mm ?? '-'}}</td>
          <td>${{d.med_mm}}</td>
          <td><b>${{d.pln_mm}}</b></td>
          <td class="${{d.delta_mm > 0 ? 'pos' : (d.delta_mm < 0 ? 'neg' : '')}}">${{d.delta_mm > 0 ? '+' : ''}}${{d.delta_mm}}</td>
          <td>${{d.cat_med}} → <b>${{d.cat_pln}}</b></td>
        </tr>
      `).join('')}}
    </tbody>
  `;
}}

document.getElementById('perspTable').innerHTML = `
  <thead><tr><th>Inclinación</th><th>N</th><th>MAE Mediana (mm)</th><th>MAE Plano 2D (mm)</th><th>Max Err Med</th><th>Max Err Plano</th><th>S/I/R Mediana</th><th>S/I/R Plano 2D</th></tr></thead>
  <tbody>
    ${{DATA.perspective.map(r => `
      <tr>
        <td><b>${{r.tilt_deg}}°</b></td>
        <td>${{r.matched_disks}}</td>
        <td>${{r.mae_median_mm}}</td>
        <td><b>${{r.mae_plane_mm}}</b></td>
        <td>${{r.max_err_median_mm}}</td>
        <td>${{r.max_err_plane_mm}}</td>
        <td>${{r.sir_acc_median_pct}}%</td>
        <td><b>${{r.sir_acc_plane_pct}}%</b></td>
      </tr>
    `).join('')}}
  </tbody>
`;

selectPlate(0);
</script>
</body>
</html>"""
    OUT_HTML.write_text(html, encoding="utf-8")
    print(f"Generated {OUT_HTML} ({len(plates_data)} plates)")


if __name__ == "__main__":
    main()
