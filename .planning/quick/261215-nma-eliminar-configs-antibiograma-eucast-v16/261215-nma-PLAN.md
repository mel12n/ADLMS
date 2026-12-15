---
phase: quick-261215-nma
plan: 01
type: execute
wave: 1
depends_on: []
files_modified:
  - configs/antibiograma_eucast_v16_1.csv
  - src/evaluation/eucast_breakpoints.py
  - mvp_web/app.js
  - configs/eucast_v16_1_breakpoints.json
  - mvp_web/breakpoints_data.js
  - tests/test_eucast_whonet_traceability.py
autonomous: true
requirements:
  - EUCAST-OFFICIAL-XLSX
  - WHONET-CODE-TRACEABILITY
must_haves:
  truths:
    - "`configs/antibiograma_eucast_v16_1.csv` is removed from the repository"
    - "`src/evaluation/v_16.1_Breakpoint_Tables.xlsx` remains the sole official breakpoint source in `src/evaluation/eucast_breakpoints.py`"
    - "All non-empty code columns (`WHONET_ABX_CODE`, `WHO_CODE`, `DIN_CODE`, `JAC_CODE`, `EUCAST_CODE`) in `configs/whonet_antibiotics.txt` trace back to canonical EUCAST v16.1 drug codes via `CODE_ALIASES` + dynamic WHONET alias resolution"
    - "Both Python (`evaluate_susceptibility`) and Web MVP (`mvp_web/app.js` + `mvp_web/breakpoints_data.js`) evaluate `S` / `I` / `R` / `NA` by microorganism using the traced canonical drug and all 8 EUCAST v16.1 organism sheets"
    - "`configs/eucast_v16_1_breakpoints.json` and `mvp_web/breakpoints_data.js` are regenerated and verified by automated tests"
  artifacts:
    - path: "src/evaluation/eucast_breakpoints.py"
      provides: "Expanded WHONET/EUCAST alias traceability and canonical code resolution"
    - path: "configs/eucast_v16_1_breakpoints.json"
      provides: "Regenerated EUCAST v16.1 + CLSI M100 JSON bundle with expanded aliases"
    - path: "mvp_web/breakpoints_data.js"
      provides: "Regenerated window.ADLMS_BREAKPOINTS JS bundle with expanded aliases"
    - path: "mvp_web/app.js"
      provides: "Canonical alias fallback in breakpointFor and full 8-sheet organism group normalization"
    - path: "tests/test_eucast_whonet_traceability.py"
      provides: "Automated verification of CSV deletion, XLSX source, WHONET alias traceability, and S/I/R/NA evaluation"
  key_links:
    - from: "src/evaluation/eucast_breakpoints.py"
      to: "configs/whonet_antibiotics.txt"
      via: "_build_whonet_aliases reading WHONET_ABX_CODE, WHO_CODE, DIN_CODE, JAC_CODE, EUCAST_CODE"
    - from: "src/evaluation/eucast_breakpoints.py"
      to: "configs/eucast_v16_1_breakpoints.json"
      via: "export_breakpoints_json()"
    - from: "src/evaluation/eucast_breakpoints.py"
      to: "mvp_web/breakpoints_data.js"
      via: "export_breakpoints_json()"
    - from: "mvp_web/app.js"
      to: "mvp_web/breakpoints_data.js"
      via: "window.ADLMS_BREAKPOINTS.aliases and drugs"
---

<objective>
Remove the obsolete `configs/antibiograma_eucast_v16_1.csv` file, keep `src/evaluation/v_16.1_Breakpoint_Tables.xlsx` as the official EUCAST v16.1 reference, expand WHONET/EUCAST code traceability across all code columns (`WHONET_ABX_CODE`, `WHO_CODE`, `DIN_CODE`, `JAC_CODE`, `EUCAST_CODE`) + `CODE_ALIASES` for organism-specific `S` / `I` / `R` / `NA` evaluation, and regenerate the synchronized JSON and JS bundles.

Purpose: Eliminate stale CSV reference data and ensure any WHONET/WHO/DIN/JAC/EUCAST disk code resolves deterministically to the official EUCAST v16.1 drug entry for clinical susceptibility evaluation in Python and the Web MVP.
Output: Updated `src/evaluation/eucast_breakpoints.py` and `mvp_web/app.js`, deleted `configs/antibiograma_eucast_v16_1.csv`, regenerated `configs/eucast_v16_1_breakpoints.json` and `mvp_web/breakpoints_data.js`, and passing verification tests.
</objective>

<execution_context>
@~/.gemini/antigravity/gsd-core/workflows/execute-plan.md
@~/.gemini/antigravity/gsd-core/templates/summary.md
</execution_context>

<context>
@src/evaluation/eucast_breakpoints.py
@configs/whonet_antibiotics.txt
@mvp_web/app.js
</context>

<tasks>

<task type="auto">
  <name>Task 1: Delete stale CSV and expand WHONET/EUCAST code traceability in Python & Web MVP</name>
  <files>configs/antibiograma_eucast_v16_1.csv, src/evaluation/eucast_breakpoints.py, mvp_web/app.js</files>
  <action>
1. Delete `configs/antibiograma_eucast_v16_1.csv` from the repository (do NOT modify `mvp_web/app.js` line 1297's browser download filename unless needed, as that is a client-side export filename, not a static config file).
2. In `src/evaluation/eucast_breakpoints.py`:
   - Keep `DEFAULT_XLSX_PATH = BASE_DIR / "src" / "evaluation" / "v_16.1_Breakpoint_Tables.xlsx"` as the official EUCAST v16.1 source.
   - Add a helper `_build_whonet_aliases(whonet_path: Path, known_codes: Optional[set[str]] = None) -> Dict[str, str]` that starts from `dict(CODE_ALIASES)` and parses `configs/whonet_antibiotics.txt` (tab-delimited). For each row, resolve the row's canonical drug code in priority order: (a) `EUCAST_CODE` or `WHONET_ABX_CODE` mapped through `CODE_ALIASES` if in `known_codes`, (b) matching `ANTIBIOTIC` (lowercased) against `EUCAST_AGENT_CATALOG` prefixes, or (c) matching `ATC_CODE` against known catalog/extra drug ATC codes. For every matched row, map each non-empty uppercase code in `("WHONET_ABX_CODE", "WHO_CODE", "DIN_CODE", "JAC_CODE", "EUCAST_CODE")` — and if it contains `-` or `_`, also its head token when unambiguous — to the canonical EUCAST code without overwriting existing `CODE_ALIASES` entries or creating conflicting mappings.
   - Add a cached accessor `get_code_aliases(whonet_path: Path = DEFAULT_WHONET_PATH, force_reload: bool = False) -> Dict[str, str]` and update `canonical_code(raw_code: str, aliases: Optional[Dict[str, str]] = None) -> str` so it checks both the full uppercase `raw_code` (e.g. `AMPC-CVA`, `ABPC-SBT`) and the `[-_]`-split stripped head token against the expanded alias map before returning the canonical code.
   - Update `_load_whonet_metadata` to scan all 5 code columns (`EUCAST_CODE`, `WHONET_ABX_CODE`, `WHO_CODE`, `DIN_CODE`, `JAC_CODE`) and update `parse_eucast_xlsx` to store the full merged `aliases` dictionary (`_build_whonet_aliases(whonet_path, set(drugs.keys()))`) in the returned DB payload (`"aliases": merged_aliases`).
   - Update `evaluate_susceptibility` to use `db["aliases"]` when canonicalizing `abx_code`.
3. In `mvp_web/app.js`:
   - Update `baseCode(code)` so it first checks `CODE_ALIASES[String(code || '').trim().toUpperCase()]` before splitting on `[-_]` (matching Python `canonical_code` for hyphenated JAC/WHONET codes like `AMPC-CVA` and `ABPC-SBT`).
   - Update `breakpointFor(disc)` to look up `DRUGS[disc.key] || DRUGS[baseCode(disc.code)]` so any traced WHONET/WHO/DIN/JAC/EUCAST code evaluates even if `disc.key` was not pre-populated.
   - Update `normalizeGroup(groupOrOrg)` to also recognize `Streptococcus A,B,C,G`, `S.pneumoniae`, and `H.influenzae` (matching `GROUP_ALIASES` in `eucast_breakpoints.py`).
  </action>
  <verify>
    <automated>venv\Scripts\python.exe -c "from pathlib import Path; assert not Path('configs/antibiograma_eucast_v16_1.csv').exists(); from src.evaluation.eucast_breakpoints import parse_eucast_xlsx, canonical_code; db = parse_eucast_xlsx(); assert len(db['aliases']) > 50; assert canonical_code('AMPC-CVA', db['aliases']) == 'AMC'; print('OK', len(db['aliases']))"</automated>
  </verify>
  <done>`configs/antibiograma_eucast_v16_1.csv` is deleted; `parse_eucast_xlsx()` returns expanded WHONET/EUCAST aliases (>50 entries) from `configs/whonet_antibiotics.txt` backed by `src/evaluation/v_16.1_Breakpoint_Tables.xlsx`; `mvp_web/app.js` `baseCode`, `breakpointFor`, and `normalizeGroup` align with Python.</done>
</task>

<task type="auto">
  <name>Task 2: Regenerate JSON/JS breakpoint bundles and verify S/I/R/NA traceability with tests</name>
  <files>configs/eucast_v16_1_breakpoints.json, mvp_web/breakpoints_data.js, tests/test_eucast_whonet_traceability.py</files>
  <action>
1. Run `venv\Scripts\python.exe src/evaluation/eucast_breakpoints.py` to regenerate `configs/eucast_v16_1_breakpoints.json` and `mvp_web/breakpoints_data.js` from `src/evaluation/v_16.1_Breakpoint_Tables.xlsx` and `configs/whonet_antibiotics.txt`.
2. Create `tests/test_eucast_whonet_traceability.py` testing:
   - `configs/antibiograma_eucast_v16_1.csv` does not exist.
   - `configs/eucast_v16_1_breakpoints.json` and `mvp_web/breakpoints_data.js` exist, specify `source_file == "v_16.1_Breakpoint_Tables.xlsx"`, and contain identical `aliases` and `drugs` maps.
   - WHONET codes from all 5 columns (`WHONET_ABX_CODE`, `WHO_CODE`, `DIN_CODE`, `JAC_CODE`, `EUCAST_CODE`) — including `AMP`, `AMK`, `GEN`, `GM`, `LVX`, `TPZ`, `AMPC-CVA`, `ABPC-SBT` — resolve to canonical EUCAST codes and evaluate `S` / `I` / `R` / `NA` accurately by microorganism (`Escherichia coli`, `Staphylococcus aureus`, `Pseudomonas aeruginosa`, `Klebsiella pneumoniae` intrinsic resistance, `Streptococcus pneumoniae`).
3. Run `tests/test_eucast_whonet_traceability.py` and the existing `formulary_ui.js` tests in `tests/test_phase9_tablet_formulary.mjs` (`buildDrugCatalog` & `filterDrugCatalog`) to confirm zero regressions.
  </action>
  <verify>
    <automated>venv\Scripts\python.exe tests/test_eucast_whonet_traceability.py && node --test --test-name-pattern="formulary_ui.js" tests/test_phase9_tablet_formulary.mjs</automated>
  </verify>
  <done>`configs/eucast_v16_1_breakpoints.json` and `mvp_web/breakpoints_data.js` are regenerated from `src/evaluation/v_16.1_Breakpoint_Tables.xlsx`, `tests/test_eucast_whonet_traceability.py` passes all assertions, and `formulary_ui.js` tests pass.</done>
</task>

</tasks>

<verification>
- `Test-Path configs/antibiograma_eucast_v16_1.csv` returns `False`.
- `venv\Scripts\python.exe tests/test_eucast_whonet_traceability.py` exits 0.
- `node --test --test-name-pattern="formulary_ui.js" tests/test_phase9_tablet_formulary.mjs` exits 0.
</verification>

<success_criteria>
- `configs/antibiograma_eucast_v16_1.csv` deleted.
- `src/evaluation/v_16.1_Breakpoint_Tables.xlsx` is the official reference in `src/evaluation/eucast_breakpoints.py`.
- All 5 WHONET code columns (`WHONET_ABX_CODE`, `WHO_CODE`, `DIN_CODE`, `JAC_CODE`, `EUCAST_CODE`) + `CODE_ALIASES` trace to canonical EUCAST v16.1 codes for `S` / `I` / `R` / `NA` evaluation by microorganism in Python and `mvp_web/app.js`.
- `configs/eucast_v16_1_breakpoints.json` and `mvp_web/breakpoints_data.js` regenerated and verified.
</success_criteria>

<output>
After completion, create `.planning/quick/261215-nma-eliminar-configs-antibiograma-eucast-v16/261215-nma-SUMMARY.md`
</output>
