"""2D spatial scale plane fitting (Huber IRLS, RANSAC, OLS) for Kirby-Bauer disk calibration."""

from __future__ import annotations

import itertools
import math
from dataclasses import dataclass
from typing import Any, Dict, List, Literal, Tuple

import numpy as np

DISK_DIAMETER_MM = 6.0


@dataclass
class ScalePlaneResult:
    method: str
    a: float
    b: float
    c: float
    img_w: int
    img_h: int
    median_px: float
    used_fallback: bool
    fallback_reason: str
    residual_std_px: float
    residual_std_pct: float
    max_abs_res_pct: float
    tilt_pct: float
    residuals_px: List[float]
    predicted_px: List[float]
    outlier_indices: List[int]

    def predict_diam_px(self, cx: float, cy: float) -> float:
        if self.used_fallback or self.img_w <= 0 or self.img_h <= 0:
            return self.median_px
        xn = (cx - self.img_w * 0.5) / (self.img_w * 0.5)
        yn = (cy - self.img_h * 0.5) / (self.img_h * 0.5)
        val = self.a * xn + self.b * yn + self.c
        if not math.isfinite(val) or val <= 0.0:
            return self.median_px
        return float(val)

    def predict_f_scale(self, cx: float, cy: float) -> float:
        return DISK_DIAMETER_MM / self.predict_diam_px(cx, cy)


def _normalize_coords(disks: List[Dict[str, Any]], w: int, h: int) -> Tuple[np.ndarray, np.ndarray]:
    xs = np.array([(d["cx"] - w * 0.5) / max(1.0, w * 0.5) for d in disks], dtype=np.float64)
    ys = np.array([(d["cy"] - h * 0.5) / max(1.0, h * 0.5) for d in disks], dtype=np.float64)
    X = np.column_stack([xs, ys, np.ones(len(disks), dtype=np.float64)])
    z = np.array([float(d["diam_px"]) for d in disks], dtype=np.float64)
    return X, z


def _fit_huber_irls(X: np.ndarray, z: np.ndarray, median_px: float, max_iter: int = 25) -> np.ndarray:
    beta = np.array([0.0, 0.0, median_px], dtype=np.float64)
    for _ in range(max_iter):
        res = z - X @ beta
        mad = float(np.median(np.abs(res))) * 1.4826
        delta = max(0.02 * median_px, 1.345 * mad, 0.75)
        abs_r = np.abs(res)
        w = np.where(abs_r <= delta, 1.0, delta / np.maximum(abs_r, 1e-9))
        W_sqrt = np.sqrt(w)[:, None]
        Xw = X * W_sqrt
        zw = z * np.sqrt(w)
        beta_new, *_ = np.linalg.lstsq(Xw, zw, rcond=None)
        if np.linalg.norm(beta_new - beta) < 1e-5:
            beta = beta_new
            break
        beta = beta_new
    return beta


def _fit_ransac(X: np.ndarray, z: np.ndarray, median_px: float) -> np.ndarray:
    n = len(z)
    thresh = max(1.2, 0.035 * median_px)
    best_inliers = None
    best_score = float("inf")

    combos = list(itertools.combinations(range(n), 3))
    if len(combos) > 250:
        rng = np.random.default_rng(42)
        idx = rng.choice(len(combos), size=250, replace=False)
        combos = [combos[i] for i in idx]

    for i, j, k in combos:
        Xs = X[[i, j, k]]
        if abs(np.linalg.det(Xs)) < 1e-3:
            continue
        beta_s = np.linalg.solve(Xs, z[[i, j, k]])
        res = np.abs(z - X @ beta_s)
        inliers = res <= thresh
        # MSAC score: capped squared error
        score = float(np.sum(np.minimum(res, thresh) ** 2))
        if int(np.sum(inliers)) >= 3 and score < best_score:
            best_score = score
            best_inliers = inliers

    if best_inliers is None or int(np.sum(best_inliers)) < 4:
        return _fit_huber_irls(X, z, median_px)
    return _fit_huber_irls(X[best_inliers], z[best_inliers], median_px)


def fit_robust_scale_plane(
    disks: List[Dict[str, Any]],
    img_w: int,
    img_h: int,
    method: Literal["huber", "ransac", "ols"] = "huber",
) -> ScalePlaneResult:
    if not disks:
        return ScalePlaneResult(
            method=method, a=0.0, b=0.0, c=0.0, img_w=img_w, img_h=img_h,
            median_px=0.0, used_fallback=True, fallback_reason="no_disks",
            residual_std_px=0.0, residual_std_pct=0.0, max_abs_res_pct=0.0,
            tilt_pct=0.0, residuals_px=[], predicted_px=[], outlier_indices=[],
        )

    z = np.array([float(d["diam_px"]) for d in disks], dtype=np.float64)
    median_px = float(np.median(z))

    def _fallback(reason: str) -> ScalePlaneResult:
        res = z - median_px
        std_px = float(np.std(res))
        return ScalePlaneResult(
            method=method, a=0.0, b=0.0, c=median_px, img_w=img_w, img_h=img_h,
            median_px=median_px, used_fallback=True, fallback_reason=reason,
            residual_std_px=std_px,
            residual_std_pct=round(100.0 * std_px / max(1e-6, median_px), 2),
            max_abs_res_pct=round(100.0 * float(np.max(np.abs(res))) / max(1e-6, median_px), 2),
            tilt_pct=0.0,
            residuals_px=[round(float(r), 3) for r in res],
            predicted_px=[round(median_px, 3) for _ in disks],
            outlier_indices=[i for i, r in enumerate(res) if abs(r) > max(1.5, 0.06 * median_px)],
        )

    if len(disks) < 4:
        return _fallback(f"too_few_disks ({len(disks)} < 4)")

    X, z = _normalize_coords(disks, img_w, img_h)
    # Check geometric conditioning (collinearity / clustered disks)
    s = np.linalg.svd(X, compute_uv=False)
    cond_ratio = float(s[-1] / max(1e-9, s[0]))
    if cond_ratio < 0.03:
        return _fallback(f"ill_conditioned (svd_ratio={cond_ratio:.4f})")

    if method == "ols":
        beta, *_ = np.linalg.lstsq(X, z, rcond=None)
    elif method == "ransac":
        beta = _fit_ransac(X, z, median_px)
    else:
        beta = _fit_huber_irls(X, z, median_px)

    a, b, c = float(beta[0]), float(beta[1]), float(beta[2])
    pred = X @ beta

    # Sanity check: predicted values at disks must stay within [0.6*med, 1.5*med]
    if np.any(pred <= 0.6 * median_px) or np.any(pred >= 1.5 * median_px):
        return _fallback("extreme_prediction")

    res = z - pred
    std_px = float(np.std(res))
    outlier_thresh = max(1.5, 0.06 * median_px)
    outliers = [i for i, r in enumerate(res) if abs(r) > outlier_thresh]

    # Tilt across the disk bounding span
    span_pct = 100.0 * (float(np.max(pred)) - float(np.min(pred))) / max(1e-6, median_px)

    return ScalePlaneResult(
        method=method,
        a=a,
        b=b,
        c=c,
        img_w=img_w,
        img_h=img_h,
        median_px=median_px,
        used_fallback=False,
        fallback_reason="",
        residual_std_px=round(std_px, 3),
        residual_std_pct=round(100.0 * std_px / max(1e-6, median_px), 2),
        max_abs_res_pct=round(100.0 * float(np.max(np.abs(res))) / max(1e-6, median_px), 2),
        tilt_pct=round(span_pct, 2),
        residuals_px=[round(float(r), 3) for r in res],
        predicted_px=[round(float(p), 3) for p in pred],
        outlier_indices=outliers,
    )
