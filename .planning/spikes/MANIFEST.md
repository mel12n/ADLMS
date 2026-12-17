# Spike Manifest

## Ideas

### robust-2d-scale-plane
Evaluar si reemplazar la calibración global por mediana (`DISK_DIAMETER_MM / median_disk_px`) por un plano espacial 2D robusto (`diam_px(x, y) = a·x + b·y + c` con Huber/RANSAC y fallback a mediana) mejora la precisión en milímetros (MAE frente a `Mediciones_validation.csv`) y la estabilidad bajo inclinación de perspectiva en placas reales de `data/Antibiogram_demo/Valid`.

**Requirements:**
- Usar `Mediciones_validation.csv` (`mean` como ground truth en mm) y las placas de `data/Antibiogram_demo/Valid`.
- Mantener fallback seguro a la mediana global cuando haya < 4 discos o configuración colineal.
- No modificar código de producción durante el spike; todo vive en `.planning/spikes/`.

### browser-disk-ocr
Evaluar la viabilidad, precisión (cubriendo texto invertido/rotado) y latencia de un OCR ligero en el navegador (`Tesseract.js` WASM + preprocesado de contraste + poda de orientaciones) sobre recortes reales de discos antibióticos, trazando las siglas detectadas al diccionario `ADLMS_BREAKPOINTS` (WHONET/EUCAST v16.1).

**Requirements:**
- No modificar código de producción durante el spike; todo vive en `.planning/spikes/`.
- Usar el diccionario real `mvp_web/breakpoints_data.js` (`aliases` + `drugs`) para normalizar siglas OCR.
- Medir precisión real y latencia por disco/placa sobre recortes reales de placas del proyecto.

### disk-angle-predictor
Evaluar el Camino B: auto-etiquetar el ángulo `0°` de `data/disk_cls` usando `ppocr_rec.onnx` sin anotación manual, entrenar una micro-CNN (`disk_angle.onnx`, `< 1 MB`) con rotación continua `0°–360°` *on-the-fly* para predecir `(sin θ, cos θ)` y reducir las pasadas de OCR de `12` a `1–3` por disco sobre `data/Antibiogram_demo/Valid/`.

**Requirements:**
- No modificar código de producción durante el spike; todo vive en `.planning/spikes/`.
- Medir tasa de auto-etiquetado, error angular en `val`, y comparación `OK / FP / UNK` frente al baseline de `12` ángulos en `Valid/` (`63` discos).

## Spikes

| # | Idea | Name | Type | Validates | Verdict | Tags |
|---|------|------|------|-----------|---------|------|
| 001 | robust-2d-scale-plane | plane-fit-stability | standard | Given placas reales en Valid con >= 4 discos, when se ajusta un plano 2D robusto (Huber IRLS / RANSAC) a (cx, cy) -> diam_px, then el ajuste converge con residuo controlado y fallback seguro si < 4 o colineal | VALIDATED | python, yolo, geometry, calibration |
| 002 | robust-2d-scale-plane | synthetic-perspective-mae | comparison | Given placas reales de Valid (originales y con perspectiva sintética 15/25/35 deg), when se compara mediana global vs plano 2D robusto contra Mediciones_validation.csv, then el plano 2D reduce MAE en mm y evita flips S/I/R bajo perspectiva | PARTIAL | python, perspective, mae, eucast |
| 003 | robust-2d-scale-plane | interactive-plane-inspector | standard | Given un visor HTML interactivo sobre las placas de Valid, when el usuario inspecciona cada placa, then visualiza el gradiente de escala, outliers por disco y delta en mm/SIR vs mediana | VALIDATED | html, visualization, validation |
| 004 | browser-disk-ocr | disk-crop-ocr-accuracy | standard | Given recortes reales de discos de Valid, when Tesseract.js WASM evalua rotaciones 0-330 deg y cruza contra ADLMS_BREAKPOINTS, then identifica codigos canonicos EUCAST incluyendo texto invertido a 180 deg | PARTIAL | ocr, tesseract, wasm, browser, whonet |
| 005 | browser-disk-ocr | orientation-pruning-latency | comparison | Given 21 discos reales, when se compara barrido 12 angulos vs poda 4/6 angulos + early-exit + guardia 1-letra, then latencia baja 3.7x con 0 falsos positivos pero pierde angulos oblicuos | PARTIAL | ocr, latency, orientation, early-exit |
| 006 | browser-disk-ocr | interactive-browser-ocr-demo | standard | Given una pagina HTML interactiva con breakpoints_data.js y plates_data.js, when el usuario ejecuta OCR en navegador, then visualiza recorte rotado, texto OCR, codigo WHONET->EUCAST y log forense JSON | VALIDATED | html, ocr, tesseract, browser, demo |
| 007 | disk-angle-predictor | auto-label-disk-angles | standard | Given 2935 train + 827 val crops en data/disk_cls, when ppocr_rec.onnx barre 24 angulos (0-345 deg) y coincide con la etiqueta de carpeta (>=0.65), then se obtienen >=1000 recortes a 0 deg sin etiquetado manual (3136 obtenidos) | VALIDATED | python, onnx, ocr, auto-labeling |
| 008 | disk-angle-predictor | train-eval-angle-onnx | partial | Given 3136 recortes a 0 deg con rotacion continua 0-360 on-the-fly, when disk_angle.onnx (714 KB) predice (sin, cos) y ppocr_rec.onnx corre en 1-3 pasadas sobre Valid/, then reduce pasadas OCR 75-92% pero cae de 65.1% a 46.0% OK por outliers >30 deg | PARTIAL | pytorch, onnx, angle, ocr, benchmark |
