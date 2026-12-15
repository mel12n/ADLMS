"""Automated tests for EUCAST v16.1 official XLSX source and WHONET code traceability."""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from src.evaluation.eucast_breakpoints import (
    DEFAULT_JSON_OUT,
    DEFAULT_JS_OUT,
    DEFAULT_XLSX_PATH,
    canonical_code,
    evaluate_susceptibility,
    get_breakpoint_db,
    normalize_group,
)


class TestEucastWhonetTraceability(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.db = get_breakpoint_db(force_reload=True)
        cls.json_payload = json.loads(DEFAULT_JSON_OUT.read_text(encoding="utf-8"))
        js_raw = DEFAULT_JS_OUT.read_text(encoding="utf-8")
        prefix = "window.ADLMS_BREAKPOINTS = "
        idx = js_raw.index(prefix)
        cls.js_payload = json.loads(js_raw[idx + len(prefix) :].rstrip(";\r\n "))

    def test_stale_csv_deleted_and_xlsx_is_sole_source(self) -> None:
        stale_csv = BASE_DIR / "configs" / "antibiograma_eucast_v16_1.csv"
        self.assertFalse(stale_csv.exists(), "Obsolete configs/antibiograma_eucast_v16_1.csv must be removed")
        self.assertTrue(DEFAULT_XLSX_PATH.is_file(), "Official EUCAST v16.1 XLSX must exist")
        self.assertEqual(self.db["source_file"], "v_16.1_Breakpoint_Tables.xlsx")

    def test_json_and_js_bundles_synchronized(self) -> None:
        self.assertTrue(DEFAULT_JSON_OUT.is_file())
        self.assertTrue(DEFAULT_JS_OUT.is_file())
        self.assertEqual(self.json_payload["source_file"], "v_16.1_Breakpoint_Tables.xlsx")
        self.assertEqual(self.js_payload["source_file"], "v_16.1_Breakpoint_Tables.xlsx")
        self.assertEqual(self.json_payload["aliases"], self.js_payload["aliases"])
        self.assertEqual(self.json_payload["drugs"], self.js_payload["drugs"])
        self.assertGreater(len(self.json_payload["aliases"]), 50)

    def test_whonet_five_column_alias_traceability(self) -> None:
        aliases = self.db["aliases"]
        expected = {
            "AMP": "AM",        # WHONET_ABX_CODE
            "AMK": "AK",        # WHONET_ABX_CODE
            "GEN": "CN",        # WHONET_ABX_CODE
            "GM": "CN",         # WHO_CODE
            "LVX": "LEV",       # WHONET_ABX_CODE
            "TPZ": "TZP",       # EUCAST / legacy code
            "AMPC-CVA": "AMC",  # JAC_CODE (hyphenated)
            "ABPC-SBT": "SAM",  # JAC_CODE (hyphenated)
            "ABPC": "AM",       # JAC_CODE
            "AMS": "SAM",       # DIN_CODE
            "PIPC-TAZ": "TZP",  # JAC_CODE (hyphenated)
        }
        for raw, canon in expected.items():
            with self.subTest(raw=raw):
                self.assertEqual(canonical_code(raw, aliases), canon)

    def test_organism_group_normalization_all_eight_sheets(self) -> None:
        self.assertEqual(normalize_group("Escherichia coli"), "Enterobacterales")
        self.assertEqual(normalize_group("Staphylococcus aureus"), "Staphylococcus")
        self.assertEqual(normalize_group("Pseudomonas aeruginosa"), "Pseudomonas")
        self.assertEqual(normalize_group("Enterococcus faecalis"), "Enterococcus")
        self.assertEqual(normalize_group("Acinetobacter baumannii"), "Acinetobacter")
        self.assertEqual(normalize_group("Streptococcus A,B,C,G"), "Streptococcus A,B,C,G")
        self.assertEqual(normalize_group("Streptococcus pneumoniae"), "S.pneumoniae")
        self.assertEqual(normalize_group("Haemophilus influenzae"), "H.influenzae")

    def test_evaluate_susceptibility_s_i_r_na_by_organism(self) -> None:
        # E. coli with JAC hyphenated code AMPC-CVA -> AMC (S >= 19, R < 19)
        ec_amc_s = evaluate_susceptibility("AMPC-CVA", 20.0, "", "EUCAST", "Escherichia coli", db=self.db)
        self.assertEqual(ec_amc_s["code"], "AMC")
        self.assertEqual(ec_amc_s["category"], "S")

        ec_amc_r = evaluate_susceptibility("AMPC-CVA", 15.0, "", "EUCAST", "Escherichia coli", db=self.db)
        self.assertEqual(ec_amc_r["category"], "R")

        # E. coli with ABPC-SBT -> SAM (S >= 14, R < 14)
        ec_sam = evaluate_susceptibility("ABPC-SBT", 16.0, "", "EUCAST", "Escherichia coli", db=self.db)
        self.assertEqual(ec_sam["code"], "SAM")
        self.assertEqual(ec_sam["category"], "S")

        # S. pneumoniae with AMP -> AM (S >= 22, I 19-21, R < 19)
        sp_i = evaluate_susceptibility("AMP", 20.0, "", "EUCAST", "Streptococcus pneumoniae", db=self.db)
        self.assertEqual(sp_i["code"], "AM")
        self.assertEqual(sp_i["group"], "S.pneumoniae")
        self.assertEqual(sp_i["category"], "I")

        # S. aureus with GM -> CN (S >= 18, R < 18)
        sa_cn = evaluate_susceptibility("GM", 19.0, "", "EUCAST", "Staphylococcus aureus", db=self.db)
        self.assertEqual(sa_cn["code"], "CN")
        self.assertEqual(sa_cn["group"], "Staphylococcus")
        self.assertEqual(sa_cn["category"], "S")

        # P. aeruginosa with TPZ -> TZP (Sin S, I >= 18, R < 18) and GEN -> NA
        pa_tpz = evaluate_susceptibility("TPZ", 22.0, "", "EUCAST", "Pseudomonas aeruginosa", db=self.db)
        self.assertEqual(pa_tpz["code"], "TZP")
        self.assertEqual(pa_tpz["category"], "I")

        pa_gen = evaluate_susceptibility("GEN", 22.0, "", "EUCAST", "Pseudomonas aeruginosa", db=self.db)
        self.assertEqual(pa_gen["code"], "CN")
        self.assertEqual(pa_gen["category"], "NA")

        # K. pneumoniae intrinsic resistance to ampicillin (AMP -> AM)
        kp_amp = evaluate_susceptibility("AMP", 26.0, "", "EUCAST", "Klebsiella pneumoniae", db=self.db)
        self.assertEqual(kp_amp["code"], "AM")
        self.assertEqual(kp_amp["category"], "R")
        self.assertTrue(kp_amp["bio_alert"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
