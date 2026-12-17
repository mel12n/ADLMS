---
gsd_state_version: "1.0"
milestone: v1.6
milestone_name: "): Edge Device Demo (TR6948) — [CURRENT]"
current_phase: "2.9"
current_phase_name: mobile plate inspector & direct touch digital caliper
status: planning
stopped_at: Phase 2.8 complete, ready to plan Phase 2.9
last_updated: "2026-12-17T02:58:25.329Z"
last_activity: 2026-12-16
last_activity_desc: "Completed quick task 261216-mbo: cross-platform camera capture improvements"
state_head: 57632b83aea712bbe7c3fcc83a425c6e484e8bce
progress:
  total_phases: 7
  completed_phases: 5
  total_plans: 21
  completed_plans: 21
  percent: 71
---

# ADLMS: Project State (STATE.md)

## Current Status
* **Current Phase:** Phase 10 — TR6948 Benchmark & Variant Lock (READY TO PLAN)
* **Active Milestone:** Milestone 1.6 (v1.6) — Edge Device Demo (TR6948) *(Milestone 1.5 paused; Phases 2.8–2.10 remain pending)*
* **Last Completed Phase:** Phase 9 (Tablet UX & Manual Drug Formulary) — 100% Complete (3/3 plans, `app-debug.apk` 39.18 MB, 22/22 tests & TR6948 Airplane Mode UAT verified)
* **Next Action:** Run `/gsd-plan-phase 10` (`BENCH-01`, `BENCH-02`) — per-stage latency telemetry, `adb` RSS/PSS + `lmkd` profiling, and 10-plate TR6948 benchmark to lock the shipping model variant.
* **Phase 9 UX Note (`UI-01`):** User noted during TR6948 UAT a preference for smooth vertical scroll/layout ergonomics between the **Placa** (plate canvas) and **Resultados** (susceptibility table) sections on the 1024x600 tablet viewport.

---

## Architectural Decisions Log (ADR)

1. **ADR-001: Selection of YOLO11n INT8 on ARM NEON CPU (Zero NPU Dependency) over Classical CV and U-Net**
   * *Decision:* Adopt YOLO11n (~2.58M params, ~1.8 GMACs) quantized to INT8 (PTQ with Kullback-Leibler calibration) running 100% on standard 64-bit ARMv8-A CPUs via **ARM NEON SIMD** / WebAssembly, explicitly discarding dedicated NPU dependency.
   * *Rationale:* Resolves the tradeoff between submillimeter precision ($\text{MAE} = 0.42\text{ mm} \le 0.50\text{ mm}$ threshold, $<0.8\%$ PTQ degradation), entry-level mobile CPU latency ($\approx 550\text{--}600\text{ ms}$, $< 800\text{ ms}$ ceiling), binary weight ($3.8\text{ MB}$ INT8 vs. $12.8\text{ MB}$ FP32), and volatile RAM ($\approx 45\text{--}50\text{ MB}$ active, $< 150\text{ MB}$ ceiling). Enables operation on $\$65\text{--}\$90\text{ USD}$ entry-level phones ($\ge 2\text{ GB}$ RAM, Android Go Edition, Android 9.0+ / iOS 13.0+, $\ge 5\text{--}8\text{ MP}$ camera at $10\text{--}15\text{ cm}$). U-Net is discarded due to excessive RAM ($> 600\text{ MB}$) and latency ($5\text{--}8\text{ s}$); classical Hough + Otsu is discarded due to clinical MAE failure ($1.8\text{--}2.5\text{ mm}$, $>25\%$ failure rate).

2. **ADR-002: Dual-Track Architecture for Academic and Production Synergy**
   * *Decision:* Build Track A (Interactive Web MVP No-Code) for Phase 2 evaluation, and Track B (On-Device Edge AI Suite) for production TRL 5.
   * *Rationale:* Fully satisfies the academic rubric mandate for a web MVP while preserving the long-term Edge AI on-device roadmap.

3. **ADR-003: Human-in-the-Loop Clinical Safety Paradigm**
   * *Decision:* Always require explicit technologist confirmation prior to generating and dispatching HL7 FHIR payloads.
   * *Rationale:* Aligns with ESCMID guidelines (*Greutmann et al., 2024*) and NCh-ISO 15189:2022 clinical governance standards.

4. **ADR-004: Milestone 1.5 Parallel User UI Track & Clinical Precision Dark Instrument Design Contract**
   * *Decision:* Evolve `mvp_web/` into a full Responsive Web App / PWA (full-screen mobile app on phones + multi-panel Clinical Workstation on desktop, retaining Twin-Phone mode as a presentation toggle) governed by `/gsd-ui-phase`, `/impeccable` (`Operate` mode), and `/design-taste-frontend` (`DESIGN_VARIANCE: 4`, `MOTION_INTENSITY: 4`, `VISUAL_DENSITY: 7`).
   * *Rationale:* Enables parallel frontend progress (camera alignment UI, direct canvas caliper, specimen intake, audit log, FHIR report studio) while manual dataset labeling of `Antibiogram_demo/Train` proceeds.

5. **ADR-005: Canonical 3-Class Segmentation Schema with Non-Destructive Drug-Code Collapsing**
   * *Decision:* Standardize YOLO11n-seg training (`configs/dataset.yaml`, `src/data/labelme_to_yolo.py`, `src/models/train_yolo.py`) on 3 canonical classes (`0: antibiotic_disk`, `1: inhibition_zone`, `2: inner_colony`). Preserve individual disk drug-code labels (`tgc_15`, `lev_5`, `fox_30`, etc.) in the source LabelMe `.json` files, collapsing them into `antibiotic_disk` at YOLO-seg `.txt` export time.
   * *Rationale:* Prevents class dilution across 40+ low-count drug codes on a 20–80 plate dataset while retaining `inner_colony` detection for CLSI/EUCAST resistant-subpopulation assessment and keeping drug-code ground truth intact for future OCR/classifier stages. First 20 prototype plates (484 shapes: 239 disks, 188 zones, 57 inner colonies) are converted and isolated with matching `.jpg` images in `data/Antibiogram_demo/Train_yolo/`.

6. **ADR-006: Live End-to-End Inference Pipeline from `best.pt` + EUCAST v16.1 Workbook to `run_web_mvp.py`**
   * *Decision:* Parse `src/evaluation/v_16.1_Breakpoint_Tables.xlsx` natively (`src/evaluation/eucast_breakpoints.py`), implement Section 4.6 Dual Cross-Validation (`src/evaluation/cross_validation.py`: 36-ray radial Sobel $\Delta r \le 1.2\text{ mm}$ + EUCAST intrinsic resistance alerts), boost Clinical Formulary OCR in `src/evaluation/measure_zones.py`, and serve live `POST /api/analyze` inference from `run_web_mvp.py` into `mvp_web/` (Track A) and `streamlit_app.py` (Track B).
   * *Rationale:* Connects the trained `YOLO11n-seg` model (`results/yolo11n_microbiology/weights/best.pt`) directly to the interactive clinician Web MVP and ensures clinical decisions match EUCAST v16.1 (2026-06-24) and NCh-ISO 15189:2022 audit logging (`AUDITED_BY_TECHNOLOGIST`).

---

## Technical Debt & Gaps
* [ ] Full training on large dataset needs to be executed on desktop PC / Colab GPU (Phase 3).
* [ ] Live LIS endpoint integration currently simulated via local FHIR R4 JSON export (Phase 4).

## Current Position

Phase: 2.9 — mobile plate inspector & direct touch digital caliper
Plan: Not started
Status: Ready to plan
Last activity: 2026-12-16 - Completed quick task 261216-g6u: Actualizar ROTATION_ANGLES a 12 angulos cada 30 deg en disk_classifier.js y verificar pruebas

## Session

**Last session:** 2026-11-27T12:36:40.611Z
**Stopped at:** Phase 2.8 complete, ready to plan Phase 2.9
**Resume file:** None

---

## Accumulated Context

### Roadmap Evolution
- Phase 11 added: Pipeline Precision Upgrade & Fase 3 Report (`ROI -> CLAHE -> Inference`, Sobel threshold/refinement, perspective handling, real ONNX XAI activation map, and Fase 3 documentation in `C:\Users\cmelian\Git\Anteproyecto\f3_s09cmelian_avance.md`; subagent model routing: Neon for thinking/reading agents, Hydrogen for writing agents).

## Performance Metrics

| Plan | Duration | Tasks | Files |
|------|----------|-------|-------|
| Phase 11 P03 | 6min | 3 tasks | 5 files |

### Quick Tasks Completed

| # | Description | Date | Commit | Directory |
|---|-------------|------|--------|-----------|
| 261215-nma | Eliminar antibiograma_eucast_v16_1.csv, mantener v_16.1_Breakpoint_Tables.xlsx y ampliar trazabilidad WHONET/EUCAST | 2026-12-15 | 275aaa4 | [261215-nma-eliminar-configs-antibiograma-eucast-v16](./quick/261215-nma-eliminar-configs-antibiograma-eucast-v16/) |
| 261216-en3 | Integrar clasificador YOLO11n-cls best.onnx en mvp_web edge_detector con mapa de 48 clases y fallback UNK | 2026-12-16 | fc208da | [261216-en3-integrar-clasificador-yolo11n-cls-best-o](./quick/261216-en3-integrar-clasificador-yolo11n-cls-best-o/) |
| 261216-fmz | Integrar PP-OCRv3 ONNX (ppocr_rec.onnx) en mvp_web para reconocimiento multiangulo de discos con diccionario WHONET/EUCAST y fallback UNK | 2026-12-16 | bcadefd | [261216-fmz-integrar-pp-ocrv4-onnx-en-mvp-web-para-r](./quick/261216-fmz-integrar-pp-ocrv4-onnx-en-mvp-web-para-r/) |
| 261216-g6u | Actualizar ROTATION_ANGLES a 12 angulos cada 30 deg en disk_classifier.js y verificar pruebas | 2026-12-16 | bf4cd05 | [261216-g6u-actualizar-rotation-angles-a-12-angulos-](./quick/261216-g6u-actualizar-rotation-angles-a-12-angulos-/) |
| 261216-hzm | Optimizar OCR Stage 2 (37 clases podado, 4->12 coarse-to-fine, batch unico N*K) | 2026-12-16 | e7241bc | [261216-hzm-aplica-los-puntos-2-3-y-4-ocr-4-to-12-co](./quick/261216-hzm-aplica-los-puntos-2-3-y-4-ocr-4-to-12-co/) |
| 261216-mbo | Cross-platform camera capture: 1080p ideal, continuous focus, ImageCapture.takePhoto() with video fallback | 2026-12-16 | 14610b8 | [261216-mbo-implementa-las-mejoras-de-captura-de-cam](./quick/261216-mbo-implementa-las-mejoras-de-captura-de-cam/) |
| 261216-w70 | UI mobile floating tab bar, centered UNK modal with disk crop preview, and inference loading pop-up | 2026-12-16 | 3606d6e | [261216-w70-ui-mobile-floating-tab-bar-centered-unk-](./quick/261216-w70-ui-mobile-floating-tab-bar-centered-unk-/) |
| 261216-wjy | Skip unused CLAHE/blur when 0 detections and add postprocess sub-stage telemetry (decode_ms, cv_ms, ocr_ms) | 2026-12-16 | a68c302 | [261216-wjy-skip-unused-clahe-blur-when-0-detections](./quick/261216-wjy-skip-unused-clahe-blur-when-0-detections/) |
| 261216-x5t | Yield paint frame before inference and stage updates so loading popup always renders on warm runs | 2026-12-16 | 57632b8 | [261216-x5t-yield-paint-frame-before-inference-and-s](./quick/261216-x5t-yield-paint-frame-before-inference-and-s/) |
