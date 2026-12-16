"""Train lightweight YOLO11n-cls antibiotic disk classifier on data/disk_cls/."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import torch
from ultralytics import YOLO

sys.path.append(str(Path(__file__).resolve().parent.parent.parent))
from src.utils.constants import BASE_DIR, RESULTS_DIR


def train_disk_classifier(
    epochs: int = 50,
    imgsz: int = 96,
    batch: int | None = None,
    model_name: str = "yolo11n-cls.pt",
    export_onnx: bool = True,
):
    """Train YOLO11n-cls with 360-deg rotation and no mirroring for disk text codes."""
    device = 0 if torch.cuda.is_available() else "cpu"
    if batch is None:
        batch = 64 if device == 0 else 32

    data_dir = BASE_DIR / "data" / "disk_cls"
    print(f"Starting {model_name} training on {device} (imgsz={imgsz}, batch={batch}, epochs={epochs})...")

    model = YOLO(model_name)
    results = model.train(
        data=str(data_dir),
        epochs=epochs,
        imgsz=imgsz,
        batch=batch,
        device=device,
        patience=15,
        workers=4 if device == "cpu" else 8,
        optimizer="AdamW",
        lr0=0.001,
        degrees=180.0,
        fliplr=0.0,
        flipud=0.0,
        translate=0.08,
        scale=0.15,
        hsv_h=0.015,
        hsv_s=0.3,
        hsv_v=0.35,
        erasing=0.0,
        save=True,
        project=str(RESULTS_DIR),
        name="yolo11n_disk_cls",
        exist_ok=True,
    )

    best_pt = RESULTS_DIR / "yolo11n_disk_cls" / "weights" / "best.pt"
    if export_onnx and best_pt.is_file():
        print(f"Exporting {best_pt} to ONNX (imgsz={imgsz}, dynamic=True)...")
        best_model = YOLO(str(best_pt))
        best_model.export(format="onnx", imgsz=imgsz, dynamic=True, simplify=True)

    print("Disk classifier training finished.")
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Train YOLO11n-cls on cropped antibiotic disks")
    parser.add_argument("--epochs", type=int, default=50)
    parser.add_argument("--imgsz", type=int, default=96)
    parser.add_argument("--batch", type=int, default=None)
    parser.add_argument("--model", type=str, default="yolo11n-cls.pt")
    parser.add_argument("--no-onnx", action="store_true")
    args = parser.parse_args()

    train_disk_classifier(
        epochs=args.epochs,
        imgsz=args.imgsz,
        batch=args.batch,
        model_name=args.model,
        export_onnx=not args.no_onnx,
    )
