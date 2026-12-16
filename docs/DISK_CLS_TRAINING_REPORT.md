# Informe Técnico: Clasificador Ligero de Discos Antibióticos (`YOLO11n-cls`)

Este documento resume la metodología, preparación de datos, hiperparámetros, resultados y exportación ONNX del clasificador de siglas impresas en discos de difusión Kirby-Bauer (`6,0 mm`), diseñado como **Etapa 2** tras la detección geométrica de `YOLO11n-seg`.

---

## 1. Motivación y Evidencia Empírica Previa

En pruebas previas de OCR genérico en navegador (`Tesseract.js` WASM sobre recortes reales de placas de validación, Spikes 004–006), la lectura de siglas impresas sobre papel filtro de `25–35 px` alcanzó un techo de **42.9% (9/21)** en barrido de 12 ángulos (`676 ms/disco`), debido a que los modelos OCR de documentos se degradan ante tipografía estampada de baja resolución, ruido de grano y rotaciones arbitrarias (`0°–360°`).

En concordancia con la literatura móvil de antibiogramas (*Pascucci et al., 2021 — Antibiogo; Nguyen et al., 2025 — Disc Diffusion Reader*), se adoptó una **arquitectura en dos etapas**:
1. **Etapa 1 (Localización y medición):** `YOLO11n-seg` detecta `antibiotic_disk` (`6,0 mm`), `inhibition_zone` e `inner_colony`.
2. **Etapa 2 (Identificación del fármaco):** Una CNN ligera (`YOLO11n-cls`) clasifica directamente el recorte cuadrado del disco en **cualquier orientación (`0°–360°`)**, trazando la sigla visual predicha contra la tabla oficial **EUCAST v16.1** (`v_16.1_Breakpoint_Tables.xlsx`) y el catálogo **WHONET** (`whonet_antibiotics.txt`) mediante `CODE_ALIASES`.

---

## 2. Construcción y Fusión del Dataset (`data/disk_cls/`)

Se combinaron dos fuentes públicas anotadas con *bounding boxes* sobre placas reales (exportadas en formato YOLOv11 a resolución original, sin *resize* destructivo ni *augmentations* fijas):

| Fuente | Placas | Clases originales | Splits aportados |
| :--- | :---: | :---: | :--- |
| `diskserv2` (`antibiogram/diskerv2`) | 81 | 42 | `train: 62`, `valid: 13`, `test: 6` |
| `dataas` (`pro2-jizxq/dataas-ruu9r` v5) | 212 | 52 | `train: 169`, `valid: 21`, `test: 22` |
| **Total combinado** | **293** | **48 clases conservadas** | **`train: 2,935` / `val: 827` recortes (`96×96` px)** |

### Reglas de preparación ([prepare_disk_cls_dataset.py](file:///c:/Users/cmelian/Git/ADLMS/scripts/prepare_disk_cls_dataset.py))
- **Recorte y relleno:** cada caja YOLO se expande con un *padding* cuadrado del `10%` (`PAD_RATIO = 0.10`) para preservar letras cercanas al borde del disco y se redimensiona a `96×96` px (`INTER_CUBIC`).
- **Normalización de etiquetas visuales:** se unificaron diferencias de formato y potencia que comparten exactamente la misma sigla impresa (p. ej. `AK-30` + `AK 30 → AK`, `CIP-5` + `CIP 5` + `CIP 30 → CIP`), manteniendo separadas las siglas visualmente distintas (`LNZ` vs `LZD`, `IMP` vs `IPM`, `PTZ` vs `TPZ`, `AM` vs `AMP`) para que la CNN aprenda el patrón gráfico real y la capa clínica (`CODE_ALIASES`) resuelva la equivalencia EUCAST/WHONET.
- **Prevención de *data leakage*:** los splits se asignaron por **placa completa** (`train` → `train`, `valid + test` → `val`), verificando hash MD5 contra duplicados y contra `data/Antibiogram_demo/Valid/` (`0` duplicados, `0` colisiones).
- **Umbral mínimo por clase:** se conservaron **48 clases** con `>= 8` muestras en `train` y `>= 1` en `val`. Las 18 clases ultra-raras (`AMB`, `C`, `E`, `FD`, `FLU`, `ITR`, `KCA`, `MCL`, `MH`, `MUP`, `NS`, `NV`, `NX`, `OP`, `P`, `PA`, `RD`, `TE`) quedan delegadas al respaldo *Human-in-the-Loop* (`UNK` + selector manual en `formulary_ui.js`).

---

## 3. Hiperparámetros de Entrenamiento ([train_disk_cls.py](file:///c:/Users/cmelian/Git/ADLMS/src/models/train_disk_cls.py))

Entrenado en CPU (`13th Gen Intel Core i5-1335U`, `Ultralytics 8.4.218`, `PyTorch 2.14.0+cpu`):

| Parámetro | Valor | Justificación técnica |
| :--- | :---: | :--- |
| Modelo base | `yolo11n-cls.pt` | `47` capas fusionadas, `1,587,512` parámetros, `0.1 GFLOPs` a `96×96`. |
| `imgsz` / `batch` | `96` / `32` | Resolución nativa del parche del disco; bajo consumo de RAM y latencia mínima en WASM. |
| `epochs` / `patience` | `50` / `15` | Convergencia completa en `15m 24s` (`0.250 h`). |
| `optimizer` / `lr0` | `AdamW` / `0.001` | Ajuste fino estable sobre `48` clases. |
| `degrees` | **`180.0`** | Rotación aleatoria completa `[-180°, +180°]` (`360°`) para invarianza ante texto invertido o inclinado. |
| `fliplr` / `flipud` | **`0.0` / `0.0`** | **Desactivados explícitamente**: el espejo invierte letras asimétricas (`L`, `P`, `C`, `E`, `R`, `F`) y corrompe la lectura. |
| `translate` / `scale` | `0.08` / `0.15` | Tolerancia a pequeños descentrados del recorte proveniente de `YOLO11n-seg`. |
| `hsv_h` / `hsv_s` / `hsv_v` | `0.015` / `0.3` / `0.35` | Robustez ante variaciones de iluminación, sombra y color del agar. |
| `erasing` | `0.0` | Evita ocultar caracteres en códigos cortos de 2–3 letras. |

---

## 4. Resultados y Exportación ONNX

Evaluación final sobre el conjunto de validación (`827` recortes en `48` clases):

| Métrica | Resultado |
| :--- | :--- |
| **Top-1 Accuracy (`val`)** | **`97.6%` (`0.976`)** |
| **Top-5 Accuracy (`val`)** | **`99.3%` (`0.993`)** |
| **Velocidad de inferencia (CPU)** | **`0.7 ms / disco`** (~7 ms por placa de 10 discos) |
| **Peso PyTorch (`best.pt`)** | `3.3 MB` |
| **Peso ONNX (`best.onnx`, opset 18, `dynamic=True`)** | `6.1 MB` — entrada `(N, 3, 96, 96)`, salida `(N, 48)` |

### Comparativa frente al Spike de OCR genérico
- `Tesseract.js` (12 ángulos, Spike 004): `42.9%` acierto exacto, `676 ms/disco`.
- `YOLO11n-cls` (`96×96`, rotación `±180°`): **`97.6%` Top-1**, **`0.7 ms/disco`** (~965× más rápido y +54.7 puntos porcentuales de precisión).

### Artefactos generados
- Script de preparación: `scripts/prepare_disk_cls_dataset.py`
- Script de entrenamiento: `src/models/train_disk_cls.py`
- Pesos y métricas: `results/yolo11n_disk_cls/weights/best.pt`, `results/yolo11n_disk_cls/weights/best.onnx`, `results/yolo11n_disk_cls/results.csv`, `results/yolo11n_disk_cls/confusion_matrix.png`
