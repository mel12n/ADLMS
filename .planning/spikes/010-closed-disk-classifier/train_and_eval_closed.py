import json
import random
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont
from torch.utils.data import DataLoader, Dataset

REPO_ROOT = Path(r"c:\Users\cmelian\Git\ADLMS")
TRAIN_DIR = REPO_ROOT / "data" / "Antibiogram_demo" / "Train"
VALID_DIR = REPO_ROOT / "data" / "Antibiogram_demo" / "Valid"
OUT_DIR = Path(__file__).resolve().parent
ONNX_PATH = OUT_DIR / "closed_disk_cls.onnx"
RESULTS_PATH = OUT_DIR / "results.json"

IMG_SIZE = 64


def load_disk_crops(folder: Path):
    items = []
    for jp in sorted(folder.glob("*.json")):
        meta = json.loads(jp.read_text(encoding="utf-8"))
        ip = folder / meta["imagePath"]
        if not ip.is_file():
            continue
        im = Image.open(ip).convert("RGB")
        for s in meta.get("shapes", []):
            lbl = s.get("label", "").strip().upper()
            if lbl in ("INHIBITION_ZONE", "UNK", ""):
                continue
            code = lbl.split("_")[0]
            pts = np.array(s["points"], dtype=np.float32)
            if s.get("shape_type") == "circle" and len(pts) == 2:
                cx, cy = pts[0]
                r = float(np.linalg.norm(pts[1] - pts[0]))
            else:
                cx, cy = pts.mean(0)
                r = float(np.max(np.linalg.norm(pts - [cx, cy], axis=1)))
            x1 = max(0, int(cx - r * 1.05))
            y1 = max(0, int(cy - r * 1.05))
            x2 = min(im.width, int(cx + r * 1.05))
            y2 = min(im.height, int(cy + r * 1.05))
            if x2 > x1 + 4 and y2 > y1 + 4:
                crop = im.crop((x1, y1, x2, y2)).resize((80, 80), Image.BILINEAR)
                items.append((jp.name, lbl, code, crop))
    return items


def load_font(size: int):
    for name in ("arialbd.ttf", "calibrib.ttf", "verdanab.ttf", "tahomabd.ttf", "arial.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except Exception:
            pass
    return ImageFont.load_default()


def generate_synthetic_crops(classes, per_class=35):
    potencies = ["5", "10", "15", "20", "25", "30", "100", "200"]
    items = []
    for code in classes:
        if code == "INNER":
            continue
        for _ in range(per_class):
            bg_val = random.randint(95, 210)
            bg = (bg_val, int(bg_val * random.uniform(0.92, 1.02)), int(bg_val * random.uniform(0.78, 0.94)))
            im = Image.new("RGB", (80, 80), bg)
            draw = ImageDraw.Draw(im)
            disk_v = random.randint(205, 248)
            disk_col = (disk_v, disk_v - random.randint(0, 8), disk_v - random.randint(0, 14))
            r = random.randint(28, 34)
            cx = 40 + random.randint(-2, 2)
            cy = 40 + random.randint(-2, 2)
            draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=disk_col, outline=(160, 160, 155))

            ink_v = random.randint(15, 85)
            ink = (ink_v, ink_v, ink_v)
            f_size = 15 if len(code) <= 2 else 12
            font = load_font(f_size)
            draw.text((cx, cy - 5), code, fill=ink, font=font, anchor="mm")
            if random.random() < 0.75:
                pot = random.choice(potencies)
                f_pot = load_font(10)
                draw.text((cx, cy + 9), pot, fill=ink, font=f_pot, anchor="mm")

            if random.random() < 0.6:
                im = im.filter(ImageFilter.GaussianBlur(radius=random.uniform(0.3, 1.1)))
            items.append(("synthetic", code, code, im))
    return items


class DiskRotDataset(Dataset):
    def __init__(self, items, class_to_idx, train=True):
        self.items = items
        self.class_to_idx = class_to_idx
        self.train = train

    def __len__(self):
        return len(self.items) * (4 if self.train else 1)

    def __getitem__(self, idx):
        _, _, code, crop = self.items[idx % len(self.items)]
        img = crop
        if self.train:
            ang = random.uniform(0, 360)
            img = img.rotate(ang, resample=Image.BILINEAR)
            if random.random() < 0.7:
                img = ImageEnhance.Brightness(img).enhance(random.uniform(0.75, 1.25))
                img = ImageEnhance.Contrast(img).enhance(random.uniform(0.8, 1.25))
            # slight center crop jitter
            dx = random.randint(-4, 4)
            dy = random.randint(-4, 4)
            img = img.crop((8 + dx, 8 + dy, 72 + dx, 72 + dy)).resize((IMG_SIZE, IMG_SIZE), Image.BILINEAR)
        else:
            img = img.crop((8, 8, 72, 72)).resize((IMG_SIZE, IMG_SIZE), Image.BILINEAR)

        arr = np.array(img, dtype=np.float32) / 255.0
        arr = (arr - 0.5) / 0.5
        arr = np.transpose(arr, (2, 0, 1))
        y = self.class_to_idx.get(code, 0)
        return torch.from_numpy(arr), y


class DSBlock(nn.Module):
    def __init__(self, cin, cout, stride=1):
        super().__init__()
        self.dw = nn.Conv2d(cin, cin, 3, stride=stride, padding=1, groups=cin, bias=False)
        self.bn1 = nn.BatchNorm2d(cin)
        self.pw = nn.Conv2d(cin, cout, 1, bias=False)
        self.bn2 = nn.BatchNorm2d(cout)

    def forward(self, x):
        x = F.relu6(self.bn1(self.dw(x)), inplace=True)
        x = F.relu6(self.bn2(self.pw(x)), inplace=True)
        return x


class ClosedDiskNet(nn.Module):
    def __init__(self, num_classes):
        super().__init__()
        self.stem = nn.Sequential(
            nn.Conv2d(3, 32, 3, stride=2, padding=1, bias=False),
            nn.BatchNorm2d(32),
            nn.ReLU6(inplace=True),
        )
        self.features = nn.Sequential(
            DSBlock(32, 64, stride=2),
            DSBlock(64, 64, stride=1),
            DSBlock(64, 128, stride=2),
            DSBlock(128, 128, stride=1),
            DSBlock(128, 192, stride=2),
            DSBlock(192, 192, stride=1),
        )
        self.drop = nn.Dropout(0.2)
        self.head = nn.Linear(192, num_classes)

    def forward(self, x):
        x = self.stem(x)
        x = self.features(x)
        x = x.mean(dim=(2, 3))
        x = self.drop(x)
        return self.head(x)


def main():
    torch.manual_seed(42)
    np.random.seed(42)
    random.seed(42)

    train_items = load_disk_crops(TRAIN_DIR)
    valid_items = load_disk_crops(VALID_DIR)
    classes = sorted({c for _, _, c, _ in train_items})
    class_to_idx = {c: i for i, c in enumerate(classes)}
    synth_items = generate_synthetic_crops(classes, per_class=35)
    # Mix real (3x oversampled) + synthetic
    mixed_train = train_items * 3 + synth_items
    print(f"Real train: {len(train_items)}, Synth: {len(synth_items)}, Mixed: {len(mixed_train)}, Classes: {len(classes)}, Valid: {len(valid_items)}")

    train_ds = DiskRotDataset(mixed_train, class_to_idx, train=True)
    train_loader = DataLoader(train_ds, batch_size=64, shuffle=True, num_workers=0)

    model = ClosedDiskNet(len(classes))
    opt = torch.optim.AdamW(model.parameters(), lr=3e-3, weight_decay=1e-4)
    epochs = 25
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs)

    t0 = time.perf_counter()
    for ep in range(1, epochs + 1):
        model.train()
        total_loss, correct, n = 0.0, 0, 0
        for xb, yb in train_loader:
            opt.zero_grad()
            logits = model(xb)
            loss = F.cross_entropy(logits, yb, label_smoothing=0.05)
            loss.backward()
            opt.step()
            total_loss += loss.item() * len(yb)
            correct += (logits.argmax(dim=1) == yb).sum().item()
            n += len(yb)
        sched.step()
        if ep in (1, 5, 10, 15, 20, 25):
            print(f"Epoch {ep:02d}/{epochs} | loss={total_loss/n:.4f} | train_acc={correct/n*100:.1f}%")

    train_sec = time.perf_counter() - t0
    model.eval()

    dummy = torch.randn(1, 3, IMG_SIZE, IMG_SIZE)
    torch.onnx.export(
        model,
        dummy,
        str(ONNX_PATH),
        input_names=["input"],
        output_names=["logits"],
        dynamic_axes={"input": {0: "batch"}, "logits": {0: "batch"}},
        opset_version=13,
    )
    onnx_kb = ONNX_PATH.stat().st_size / 1024.0
    print(f"Exported {ONNX_PATH.name} ({onnx_kb:.1f} KB) in {train_sec:.1f}s")

    # Evaluate on Valid/ with ONNX Runtime (1 pass per disk!)
    sess = ort.InferenceSession(str(ONNX_PATH), providers=["CPUExecutionProvider"])
    inp_name = sess.get_inputs()[0].name

    # Warmup
    sess.run(None, {inp_name: np.zeros((1, 3, IMG_SIZE, IMG_SIZE), dtype=np.float32)})

    t_eval0 = time.perf_counter()
    preds = []
    for plate, lbl, gt_code, crop in valid_items:
        img = crop.crop((8, 8, 72, 72)).resize((IMG_SIZE, IMG_SIZE), Image.BILINEAR)
        arr = np.array(img, dtype=np.float32) / 255.0
        arr = (arr - 0.5) / 0.5
        x = np.transpose(arr, (2, 0, 1))[None, ...]
        logits = sess.run(None, {inp_name: x})[0][0]
        probs = np.exp(logits - np.max(logits))
        probs /= np.sum(probs)
        idx = int(np.argmax(probs))
        conf = float(probs[idx])
        preds.append((plate, lbl, gt_code, classes[idx], conf))
    eval_ms = (time.perf_counter() - t_eval0) * 1000.0

    for thresh in (0.0, 0.50, 0.65):
        ok = fp = unk = 0
        for _, _, gt_code, pred_code, conf in preds:
            if conf < thresh:
                unk += 1
            elif pred_code == gt_code:
                ok += 1
            else:
                fp += 1
        print(f"Valid/ (thresh={thresh:.2f}): OK={ok}/{len(valid_items)} ({ok/len(valid_items)*100:.1f}%), FP={fp}, UNK={unk}, time={eval_ms:.1f} ms")

    RESULTS_PATH.write_text(json.dumps({
        "train_crops": len(train_items),
        "num_classes": len(classes),
        "valid_crops": len(valid_items),
        "onnx_kb": round(onnx_kb, 1),
        "train_sec": round(train_sec, 1),
        "eval_ms_total": round(eval_ms, 1),
        "eval_ms_per_disk": round(eval_ms / max(1, len(valid_items)), 2),
    }, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
