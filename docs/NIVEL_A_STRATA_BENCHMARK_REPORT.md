# Reporte de Métricas Nivel A (Emulación de Estratos de Entrada) — DeepHalo / ADLMS

**Fecha:** 2026-12-16  
**URL evaluada:** `https://adlms-mvpweb.vercel.app/?mode=edge-wasm&bench=10`  
**Modelo Stage 1:** `yolo11n_seg_416_fp32` (ONNX Runtime Web, `executionProviders: ['wasm']`, `simd: true`)  
**Modelo Stage 2 (en `postprocessMs`):** `ppocr_rec.onnx` podado a `37` clases (`8.54 MB`), estrategia 2 pasadas (`4` ángulos gruesos + `8` ángulos finos)  
**Errores totales:** `0` en ambos estratos (`n = 10` corridas cada uno)

---

## 1. Definición de Perfiles (Nivel A)

El **Nivel A** evalúa latencia y comportamiento de interfaz en el navegador mediante Chrome DevTools (emulación móvil + *CPU throttling*), representando dos estratos del parque de gama de entrada vigente en Chile (2025–2026):

| Perfil / Estrato | Referencia de hardware en Chile | Viewport / DPR | Throttling CPU | Regla de análisis |
| :--- | :--- | :---: | :---: | :--- |
| **Estrato Entrada Estándar** | Samsung Galaxy A06 (Helio G85), Xiaomi Redmi 14C (Helio G81-Ultra), Redmi A5 (UNISOC T7250) — `4 GB RAM` | `360 × 800`, `DPR: 2`, `isMobile: true`, `hasTouch: true` | **`4x slowdown`** | Reportar `n = 10` completo y **`warm (n = 9)`** descartando `run 1` (*cold start*) |
| **Estrato Entrada Inferior** | Motorola Moto E14 (UNISOC T606, Android Go, `2 GB RAM`), Xiaomi Redmi A3 / Honor X5b (Helio G36) | `360 × 800`, `DPR: 2`, `isMobile: true`, `hasTouch: true` | **`6x slowdown`** | Reportar `n = 10` completo y **`warm (n = 9)`** descartando `run 1` (*cold start*) |

> **Nota metodológica:** Chrome DevTools emula viewport, eventos táctiles y restricción de CPU (`4x` / `6x`), pero **no** limita la memoria RAM física ni emula `lmkd` de Android (2 GB RAM); esa validación de memoria corresponde al **Nivel B (Android Studio AVD)**.

---

## 2. Resumen Comparativo por Etapa

### 2.1. Estrato Entrada Estándar (`4x slowdown`, `360×800`, `DPR=2`)

| Métrica | `n = 10` Mín | `n = 10` Mediana | `n = 10` Media | `n = 10` Máx | `warm (n = 9)` Mediana | `warm (n = 9)` Media |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `preprocessMs` | 13.0 ms | 61.5 ms | 75.2 ms | 169.0 ms | 66.0 ms | 82.1 ms |
| **Stage 1 (`ortInferenceMs`)** | 1,169.0 ms | **1,237.5 ms** | 1,453.5 ms | 2,486.0 ms | **1,221.0 ms** | 1,338.8 ms |
| **Stage 2 (`postprocessMs`)** | 21,154.0 ms | **61,411.0 ms** | 58,832.9 ms | 102,041.0 ms | **65,434.0 ms** | 61,395.3 ms |
| **`totalMs` (`TRT`)** | 22,370.0 ms | **62,853.0 ms** | 60,554.6 ms | 104,190.0 ms | **66,721.0 ms** | 62,816.3 ms |

### 2.2. Estrato Entrada Inferior (`6x slowdown`, `360×800`, `DPR=2`)

| Métrica | `n = 10` Mín | `n = 10` Mediana | `n = 10` Media | `n = 10` Máx | `warm (n = 9)` Mediana | `warm (n = 9)` Media |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `preprocessMs` | 22.0 ms | 113.0 ms | 143.0 ms | 384.0 ms | 118.0 ms | 156.4 ms |
| **Stage 1 (`ortInferenceMs`)** | 2,431.0 ms | **4,877.0 ms** | 4,512.0 ms | 5,073.0 ms | **4,893.0 ms** | 4,743.2 ms |
| **Stage 2 (`postprocessMs`)** | 163,512.0 ms | **325,836.0 ms** | 305,849.1 ms | 332,315.0 ms | **326,064.0 ms** | 321,664.3 ms |
| **`totalMs` (`TRT`)** | 169,965.0 ms | **330,746.5 ms** | 310,905.2 ms | 337,332.0 ms | **331,471.0 ms** | 326,565.2 ms |

### 2.3. Contraste con Baseline `1x` y Dispositivo Físico (iPhone 13)

| Condición de ejecución | Stage 1 (`ortInferenceMs`) | Stage 2 (`postprocessMs`) | `TRT` (`totalMs`) | Observación |
| :--- | :---: | :---: | :---: | :--- |
| **iPhone 13 físico (Safari, warm, corrida 2)** | **268 ms** | **1,061 ms** | **1,340 ms** | Cumple meta `< 800 ms` (inferencia) y `<= 2,000 ms` (`TRT`) |
| **iPhone 13 físico (Safari, cold, corrida 1)** | 264 ms | 1,922 ms | 6,003 ms | Carga inicial de sesión/modelos |
| **Desktop Chrome `1x` (mediana `warm n=9` / `n=10`)** | 783.5 ms (`n=10`) | 28,952.0 ms (`n=10`) | **29,558.0 ms** (`warm n=9`) | Post-poda `ppocr_rec.onnx` (`8.54 MB`) |
| **Nivel A — Estrato Estándar (`4x`, mediana `warm n=9`)** | **1,221.0 ms** | **65,434.0 ms** | **66,721.0 ms** | ~`2.26x` sobre `1x` en `TRT warm` |
| **Nivel A — Estrato Inferior (`6x`, mediana `warm n=9`)** | **4,893.0 ms** | **326,064.0 ms** | **331,471.0 ms** | ~`11.21x` sobre `1x` en `TRT warm` (~5.5 min/placa) |

---

## 3. Registro Completo de Corridas (`?mode=edge-wasm&bench=10`)

### 3.1. Estrato Entrada Estándar (`4x slowdown`)

| `run` | `plate` | `preprocessMs` | `ortInferenceMs` | `postprocessMs` | `totalMs` | `errors` |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: |
| 1 *(cold)* | `gn_a` | 13 | 2,486 | 35,771 | 40,199 | 0 |
| 2 | `gp_a` | 24 | 1,183 | 42,739 | 43,945 | 0 |
| 3 | `gn_b` | 46 | 1,169 | 21,154 | 22,370 | 0 |
| 4 | `test_01` | 144 | 1,211 | 21,261 | 22,616 | 0 |
| 5 | `gn_a` | 57 | 1,254 | 82,415 | 83,726 | 0 |
| 6 | `gp_a` | 43 | 2,106 | 102,041 | 104,190 | 0 |
| 7 | `gn_b` | 66 | 1,221 | 65,434 | 66,721 | 0 |
| 8 | `test_01` | 169 | 1,428 | 57,388 | 58,985 | 0 |
| 9 | `gn_a` | 97 | 1,189 | 81,533 | 82,819 | 0 |
| 10 | `gp_a` | 93 | 1,288 | 78,593 | 79,975 | 0 |

### 3.2. Estrato Entrada Inferior (`6x slowdown`)

| `run` | `plate` | `preprocessMs` | `ortInferenceMs` | `postprocessMs` | `totalMs` | `errors` |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: |
| 1 *(cold)* | `gn_a` | 22 | 2,431 | 163,512 | 169,965 | 0 |
| 2 | `gp_a` | 58 | 5,073 | 319,755 | 324,887 | 0 |
| 3 | `gn_b` | 118 | 4,985 | 331,522 | 336,625 | 0 |
| 4 | `test_01` | 384 | 4,635 | 330,340 | 335,360 | 0 |
| 5 | `gn_a` | 122 | 4,893 | 332,315 | 337,332 | 0 |
| 6 | `gp_a` | 59 | 4,913 | 299,476 | 304,449 | 0 |
| 7 | `gn_b` | 108 | 4,305 | 325,608 | 330,022 | 0 |
| 8 | `test_01` | 376 | 5,029 | 326,064 | 331,471 | 0 |
| 9 | `gn_a` | 120 | 3,995 | 328,660 | 332,776 | 0 |
| 10 | `gp_a` | 63 | 4,861 | 301,239 | 306,165 | 0 |

---

## 4. Hallazgos Técnicos Clave

1. **Estabilidad funcional:** Ambos estratos completaron `10/10` corridas consecutivas con `0` errores (`[ADLMS_BENCH_DONE] {"runs":10,"model":"yolo11n_seg_416_fp32","simd":true,"errors":0}`).
2. **Cuello de botella dominante en Stage 2 (`postprocessMs`):** Tanto en `4x` como en `6x`, `postprocessMs` (que incluye el OCR rotacional de discos con `ppocr_rec.onnx` en WASM) concentra **`> 97%` del `TRT`**.
   - En `4x` (`warm`), Stage 1 tarda **`1.22 s`** (mediana), mientras Stage 2 tarda **`65.43 s`**.
   - En `6x` (`warm`), Stage 1 tarda **`4.89 s`** (mediana), mientras Stage 2 tarda **`326.06 s`** (~5.4 minutos por placa).
3. **Brecha frente a hardware real Apple Silicon vs. WASM bajo throttling:** En el iPhone 13 real (`Safari WASM SIMD`), el pipeline completo en caliente toma **`1.34 s`** (`ort 268 ms`, `post 1,061 ms`), cumpliendo la meta `<= 2.0 s`; en cambio, bajo emulación CPU severa (`4x` y `6x`), el OCR multi-ángulo en WASM monohilo escala de forma no lineal, haciendo inviable el uso clínico interactivo en el estrato inferior sin WebGPU/WebNN o reducción adicional del costo OCR.

---

## 5. Validación en Dispositivo Físico Android Offline (`ADVANCE TR6948`)

Además de la emulación Nivel A en navegador, se compiló el APK actualizado (`android/app/build/outputs/apk/debug/app-debug.apk`, `60.38 MB`, con `yolo11n_seg_416_fp32.onnx` + `ppocr_rec.onnx` de 37 clases + `disk_classifier.js`) y se ejecutó `bench=10` de forma **100% offline** mediante `WebViewAssetLoader` sobre una tablet física conectada por USB:

- **Dispositivo:** `ADVANCE TR6948` (`Android 10`, `ABI: armeabi-v7a`, SoC `sun50iw10p1` / `ceres`, pantalla `1024×600 @ 160 dpi`, WebView `119.0.6045.163`)
- **Memoria física total (`MemTotal`):** `991,852 kB` (~**1 GB RAM** — más restrictivo que los `2 GB` del Moto E14)
- **Consumo de memoria final (`dumpsys meminfo`):** `TOTAL PSS = 270,983 kB` (~`264.6 MB`), `TOTAL SWAP PSS = 178 kB`, `0` cierres por `lmkd` / OOM y **`0` errores** en `10/10` corridas.

### 5.1. Resumen Estadístico (`ADVANCE TR6948`, Offline APK)

| Métrica | `n = 10` Mín | `n = 10` Mediana | `n = 10` Media | `n = 10` Máx | `warm (n = 9)` Mediana | `warm (n = 9)` Media |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `preprocessMs` | 250.0 ms | 346.5 ms | 353.2 ms | 449.0 ms | 339.0 ms | 342.6 ms |
| **Stage 1 (`ortInferenceMs`)** | 5,750.0 ms | **6,111.0 ms** | 6,034.5 ms | 6,477.0 ms | **6,096.0 ms** | 5,985.3 ms |
| **Stage 2 (`postprocessMs`)** | 52,690.0 ms | **57,608.0 ms** | 61,942.5 ms | 78,795.0 ms | **57,394.0 ms** | 62,400.3 ms |
| **`totalMs` (`TRT`)** | 59,129.0 ms | **67,517.0 ms** | 69,128.6 ms | 84,978.0 ms | **63,510.0 ms** | 68,728.8 ms |

### 5.2. Registro Completo de Corridas (`ADVANCE TR6948`)

| `run` | `plate` | `preprocessMs` | `ortInferenceMs` | `postprocessMs` | `totalMs` | `errors` |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: |
| 1 *(cold)* | `gn_a` | 449 | 6,477 | 57,822 | 72,727 | 0 |
| 2 | `gp_a` | 250 | 6,159 | 53,548 | 59,958 | 0 |
| 3 | `gn_b` | 317 | 6,206 | 75,953 | 82,476 | 0 |
| 4 | `test_01` | 415 | 6,096 | 65,012 | 71,524 | 0 |
| 5 | `gn_a` | 296 | 6,132 | 55,527 | 61,956 | 0 |
| 6 | `gp_a` | 313 | 6,126 | 52,690 | 59,129 | 0 |
| 7 | `gn_b` | 339 | 5,843 | 78,795 | 84,978 | 0 |
| 8 | `test_01` | 388 | 5,750 | 67,726 | 73,864 | 0 |
| 9 | `gn_a` | 354 | 5,761 | 57,394 | 63,510 | 0 |
| 10 | `gp_a` | 411 | 5,795 | 54,958 | 61,164 | 0 |

### 5.3. Conclusión Comparativa (Emulación Nivel A vs. Hardware Físico Ultra-Entrada)
- **Validación de memoria (criterio Nivel B):** La ejecución conjunta de `yolo11n_seg_416_fp32.onnx` + `ppocr_rec.onnx` (`8.54 MB`) mantuvo un consumo total de **`~264.6 MB` PSS**, completando `10` inferencias consecutivas sin `OOM` incluso en un equipo de **`~1 GB RAM` física**.
- **Calibración del modelo de emulación:** En `TRT warm`, la tablet física (`63.51 s`) se alineó estrechamente con el **Estrato Entrada Estándar (`4x`: `66.72 s`)**, mientras que `Stage 1` en 32-bit `armeabi-v7a` (`6.10 s`) fue ligeramente más lento que `6x` (`4.89 s`) y `Stage 2` en hardware real (`57.39 s`) evitó la penalización sintética extrema de `6x` (`326.06 s`).

