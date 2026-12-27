"""Negative controls for evidence collection. No application or provider access."""
import copy
import json
from pathlib import Path
import runpy
import tempfile
import unittest

audit = runpy.run_path("scripts/check-functional.py")


class FunctionalEvidence(unittest.TestCase):
    def test_invalid_contracts(self):
        caps = json.loads(Path(audit["INVENTORY"]).read_text())
        gaps = json.loads(Path(audit["REGISTER"]).read_text())
        audit["validate"](caps, gaps)
        for field, value in (("id", caps[1]["id"]), ("acceptance", []),
                             ("status", "verified"), ("verification", []),
                             ("platforms", ["unknown"]), ("criticality", "P9")):
            changed = copy.deepcopy(caps)
            changed[0][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                audit["validate"](changed, gaps)

    def test_an_open_blocker_says_what_the_owner_can_do(self):
        caps = json.loads(Path(audit["INVENTORY"]).read_text())
        gaps = json.loads(Path(audit["REGISTER"]).read_text())
        blocked = next(i for i, gap in enumerate(gaps) if gap["status"] == "open" and gap["classification"] == "verification blocker")
        for field in ("unavailable", "tried", "owner_action", "cost"):
            changed = copy.deepcopy(gaps)
            changed[blocked][field] = ""
            with self.subTest(field=field), self.assertRaises(ValueError):
                audit["validate"](caps, changed)

    def test_incomplete_results(self):
        for runner, line in (("node","✔ saves (12.4ms)"), ("cargo","test store::saves ... ok")):
            test = {"runner":runner, "case":"saves"}
            self.assertEqual(audit["outcome"](test,line,runner,{}),"passed")
            for output in ("",line+"\n"+line,"test saves ... ignored","﹣ saves (2ms)"):
                self.assertNotEqual(audit["outcome"](test,output,runner,{}),"passed")

    def test_skips_do_not_disappear(self):
        test = {"case":"saves","runner":"node"}
        for skipped in ("﹣ saves (1ms) # SKIP", "✔ saves (1ms) # TODO"):
            for log in (skipped, skipped + "\n✔ saves (2ms)"):
                self.assertNotEqual(audit["outcome"](test,log,"node",[]),"passed")

    def test_expected_failure_is_not_success(self):
        for runs in ([], [{"status":"failed"}], [{"status":"skipped"}]):
            data = {"specs":[{"file":"editor.spec.js", "title":"saves", "tests":[
                {"status":"expected", "expectedStatus":"failed", "results":runs}]}]}
            self.assertNotEqual(audit["ui_results"](json.dumps(data))[0][2],"passed")

    def test_duplicate_title(self):
        data = {"testResults":[{"name":"tests/editor.ts", "assertionResults":[
            {"title":"saves", "status":"pending"}, {"title":"saves", "status":"passed"}]}]}
        test = {"path":"tests/editor.ts", "case":"saves", "runner":"separate"}
        results = audit["ui_results"](json.dumps(data))
        self.assertEqual(audit["outcome"](test,"","ui",results),"missing or ambiguous")

    def test_wrong_screen(self):
        test = {"path":"tests/editor.ts", "case":"saves", "runner":"separate"}
        result = audit["outcome"](test,"","ui",[("tests/list.ts","saves","passed")])
        self.assertNotEqual(result,"passed")

    def test_combined_report_counts_each_check_once_and_never_hides_one(self):
        def report(suite, *results, **changes):
            tests = [dict(path=f"{n}.test", case=n, runner=n, result=r) for n, r in zip(("a", "b", "c"), results)]
            gaps = [dict(id="G1", capability="X-A-001", status="open", severity="P1", classification="confirmed defect"),
                    dict(id="G2", capability="X-A-001", status="resolved", severity="P0", classification="confirmed defect")]
            data = dict(repository="X", suite=suite, sha="1", date="d", comparison="0", gaps=gaps, executed=True,
                        journeys={"X-A-001": dict(name="Do it", tests=tests, passed=[t["case"] for t in tests if t["result"] == "passed"])}, **changes)
            path = Path(folder, suite + data["sha"])
            path.write_text(json.dumps(data))
            return path
        with tempfile.TemporaryDirectory() as folder:
            away = audit["UNCOLLECTED"]
            node, ui = report("node", "passed", away, away), report("ui", away, "missing or ambiguous", away)
            combined, summary = audit["combine"]([node, ui])
            self.assertEqual(combined["totals"], {"passed":1, "failed":1, "not run":1})
            self.assertEqual((combined["complete"], combined["defects"]), (0, {"P0":0, "P1":1}))
            self.assertIn("| X-A-001 Do it | 1 | 1 | 1 | G1 |", summary)
            # The list of passed checks covers every suite, whichever report comes first.
            for order in ([node, ui], [ui, node]):
                self.assertEqual(audit["combine"](order)[0]["journeys"]["X-A-001"]["passed"], ["a"])
            # A suite whose job stopped before it began has no results, whatever its report says of each check.
            ui.write_text(json.dumps(dict(json.loads(ui.read_text()), executed=False)))
            self.assertEqual(audit["combine"]([node, ui])[0]["totals"], {"passed":1, "failed":0, "not run":2})
            for wrong in ([], [node, node]):
                with self.assertRaises(ValueError):
                    audit["combine"](wrong)
            # Reports that disagree about a result, or about which checks exist, are refused in either order.
            for lie in (report("ui", "✖", "passed", away), report("ui", away, "passed")):
                for order in ([node, lie], [lie, node]):
                    with self.assertRaises(ValueError):
                        audit["combine"](order)
            other = json.loads(ui.read_text())
            ui.write_text(json.dumps(dict(other, sha="2")))
            with self.assertRaises(ValueError):
                audit["combine"]([node, ui])


if __name__ == "__main__":
    unittest.main()
