"""Merge Roboflow YOLO11 disk datasets into a cropped classification dataset (data/disk_cls/).

Crops each antibiotic disk bounding box with 10% square padding, resizes to 96x96,
normalizes visual drug-code labels (preserving distinct printed letters like LNZ vs LZD
while unifying spacing/dosage variants), deduplicates plate images by MD5, and prevents
leakage against data/Antibiogram_demo/Valid.
"""

from __future__ import annotations

import hashlib
import re
import shutil
from collections import Counter, defaultdict
from pathlib import Path
from typing import Dict, List, Set, Tuple

import cv2
import yaml

BASE_DIR = Path(__file__).resolve().parent.parent
SOURCES = [
    ("diskserv2", BASE_DIR / "data" / "diskserv2_yolo"),
    ("dataas", BASE_DIR / "data" / "dataas_yolo"),
]
VALID_GUARD_DIR = BASE_DIR / "data" / "Antibiogram_demo" / "Valid"
OUT_DIR = BASE_DIR / "data" / "disk_cls"

CROP_SIZE = 96
PAD_RATIO = 0.10
MIN_TRAIN_SAMPLES = 8
MIN_VAL_SAMPLES = 1
IMG_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}


def md5_file(path: Path) -> str:
    h = hashlib.md5()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def normalize_visual_code(raw_name: str) -> str:
    """Extract uppercase printed drug letters (e.g. 'AK 30' -> 'AK', 'LNZ 10' -> 'LNZ')."""
    token = re.split(r"[\s\-_]+", raw_name.strip().upper())[0]
    return re.sub(r"[^A-Z]", "", token)


def load_yaml_names(yaml_path: Path) -> List[str]:
    with yaml_path.open("r", encoding="utf-8") as f:
        data = yaml.safe_load(f)
    names = data.get("names", [])
    if isinstance(names, dict):
        return [names[k] for k in sorted(names.keys())]
    return list(names)


def find_image_for_label(images_dir: Path, stem: str) -> Path | None:
    for ext in IMG_EXTS:
        cand = images_dir / f"{stem}{ext}"
        if cand.is_file():
            return cand
    return None


def crop_disk_patch(img, cx_n: float, cy_n: float, w_n: float, h_n: float):
    ih, iw = img.shape[:2]
    bw = w_n * iw
    bh = h_n * ih
    side = max(bw, bh) * (1.0 + 2.0 * PAD_RATIO)
    if side < 8:
        return None
    half = side * 0.5
    cx, cy = cx_n * iw, cy_n * ih
    x1 = max(0, int(round(cx - half)))
    y1 = max(0, int(round(cy - half)))
    x2 = min(iw, int(round(cx + half)))
    y2 = min(ih, int(round(cy + half)))
    if x2 - x1 < 8 or y2 - y1 < 8:
        return None
    patch = img[y1:y2, x1:x2]
    return cv2.resize(patch, (CROP_SIZE, CROP_SIZE), interpolation=cv2.INTER_CUBIC)


def main() -> None:
    if OUT_DIR.exists():
        shutil.rmtree(OUT_DIR)
    (OUT_DIR / "train").mkdir(parents=True, exist_ok=True)
    (OUT_DIR / "val").mkdir(parents=True, exist_ok=True)

    guard_hashes: Set[str] = set()
    if VALID_GUARD_DIR.is_dir():
        for p in VALID_GUARD_DIR.iterdir():
            if p.suffix.lower() in IMG_EXTS:
                guard_hashes.add(md5_file(p))

    seen_hashes: Set[str] = set()
    skipped_dupes = 0
    skipped_guard = 0
    counts: Dict[str, Counter] = {"train": Counter(), "val": Counter()}
    pending: Dict[str, List[Tuple[str, Path, Tuple[float, float, float, float]]]] = defaultdict(list)

    for src_name, src_dir in SOURCES:
        names = load_yaml_names(src_dir / "data.yaml")
        for split_in, split_out in [("train", "train"), ("valid", "val"), ("test", "val")]:
            lbl_dir = src_dir / split_in / "labels"
            img_dir = src_dir / split_in / "images"
            if not lbl_dir.is_dir() or not img_dir.is_dir():
                continue

            for lbl_path in sorted(lbl_dir.glob("*.txt")):
                img_path = find_image_for_label(img_dir, lbl_path.stem)
                if img_path is None:
                    continue
                digest = md5_file(img_path)
                if split_out == "train" and digest in guard_hashes:
                    skipped_guard += 1
                    continue
                if digest in seen_hashes:
                    skipped_dupes += 1
                    continue
                seen_hashes.add(digest)

                lines = [ln.strip() for ln in lbl_path.read_text(encoding="utf-8").splitlines() if ln.strip()]
                for idx, ln in enumerate(lines):
                    parts = ln.split()
                    if len(parts) < 5:
                        continue
                    cls_id = int(parts[0])
                    if cls_id < 0 or cls_id >= len(names):
                        continue
                    code = normalize_visual_code(names[cls_id])
                    if not code:
                        continue
                    coords = (float(parts[1]), float(parts[2]), float(parts[3]), float(parts[4]))
                    pending[code].append((f"{src_name}_{split_in}_{lbl_path.stem}_{idx}", img_path, coords, split_out))

    kept_classes = []
    dropped_classes = []
    for code, items in sorted(pending.items()):
        n_tr = sum(1 for it in items if it[3] == "train")
        n_va = sum(1 for it in items if it[3] == "val")
        if n_tr < MIN_TRAIN_SAMPLES or n_va < MIN_VAL_SAMPLES:
            dropped_classes.append((code, n_tr, n_va))
            continue
        kept_classes.append(code)
        (OUT_DIR / "train" / code).mkdir(parents=True, exist_ok=True)
        (OUT_DIR / "val" / code).mkdir(parents=True, exist_ok=True)

    by_image: Dict[Path, List[Tuple[str, str, Tuple[float, float, float, float], str]]] = defaultdict(list)
    for code in kept_classes:
        for out_name, img_path, coords, split_out in pending[code]:
            by_image[img_path].append((code, out_name, coords, split_out))

    for img_path, crops in by_image.items():
        img = cv2.imread(str(img_path))
        if img is None:
            continue
        for code, out_name, coords, split_out in crops:
            patch = crop_disk_patch(img, *coords)
            if patch is None:
                continue
            out_path = OUT_DIR / split_out / code / f"{out_name}.jpg"
            cv2.imwrite(str(out_path), patch, [cv2.IMWRITE_JPEG_QUALITY, 95])
            counts[split_out][code] += 1

    print(f"Plates processed: {len(seen_hashes)} | Skipped dupes: {skipped_dupes} | Skipped Valid-guard: {skipped_guard}")
    print(f"Kept classes ({len(kept_classes)}): {', '.join(kept_classes)}")
    print(f"Total crops -> train: {sum(counts['train'].values())}, val: {sum(counts['val'].values())}")
    if dropped_classes:
        print(f"Dropped rare classes ({len(dropped_classes)}): " + ", ".join(f"{c}({tr}/{va})" for c, tr, va in dropped_classes))


if __name__ == "__main__":
    main()
