import json
import sys
import unittest
from unittest.mock import patch
from types import ModuleType

import numpy as np
import audit


class Contract(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.train, cls.test, cls.info = audit.split()

    def test_partition(self):
        self.assertEqual((len(self.train), len(self.test), self.info["purged"]), (1673, 595, 585))
        for field in ("qid", "question"):
            self.assertTrue({r[field] for r in self.train}.isdisjoint(r[field] for r in self.test))
        self.assertEqual(len({r["id"] for r in self.test}), 595)

    def test_all_labels_are_outside_features(self):
        row = audit.read(audit.BASE/"mathdial/data/test.jsonl")[0]
        alt = dict(row, conversation=row["conversation"].replace("(telling)", "(generic)"),
                   **{"self-correctness": "No", "teacher_described_confusion": "revealed"})
        self.assertEqual(audit.clean(row, "a")["stats"], audit.clean(alt, "b")["stats"])

    def test_actual_upstream_evaluator(self):
        # The evaluator imports a JSON reader with a legacy OpenAI dependency.
        # Replace only the unused reader. Run the pinned metric on all 2,861 dialogues.
        utils = ModuleType("utils")
        utils.read_jsonl = None
        with patch.dict(sys.modules, {"utils": utils}), patch.object(
                sys, "path", [str(audit.BASE/"mathdial/interactivetutoring")] + sys.path):
            import evaluate
            for s in ("train", "test"):
                for row in audit.read(audit.BASE/f"mathdial/data/{s}.jsonl"):
                    ans = row["ground_truth"].strip().splitlines()[-1].strip()
                    turns = row["conversation"].split("|EOM|")
                    _, reference = evaluate.evaluate_at_k(turns, ans, 7)
                    self.assertEqual(audit.baseline(row["conversation"], ans), reference)

    def test_tagless_timeline_and_aliases(self):
        raw = "Teacher: (focus)why?|EOM|Mariana: 20|EOM|Teacher: (generic)20 is right"
        parsed = audit.parse(raw)
        self.assertEqual(parsed[1], ["S", "20"])
        self.assertTrue(audit.baseline(raw, "20"))
        self.assertEqual(audit.features("?", "20", parsed)[0]["教师先说出答案数值"], 0)

    def test_numerical_boundary(self):
        self.assertTrue(audit.hit("$1,023.00", "1023"))
        self.assertFalse(audit.hit("150", "50"))

    def test_examples(self):
        rows = {r["id"]: r for r in self.test}
        self.assertEqual((rows["D0505"]["focus"], rows["D0505"]["base"]), (22, 0))
        self.assertEqual(rows["D0124"]["label"], "unresolved")
        self.assertEqual((rows["D0278"]["full"], rows["D0278"]["label"]), (0, "reveal"))

    def test_tie(self):
        y, s = np.array([1, 0, 1, 0]), np.array([1, 1, 0, 0])
        for k, mean in enumerate([.5, 1, 1.5, 2], 1):
            self.assertEqual(audit.expected(s, y, k), mean)

    def test_whole_case_workload(self):
        cases = [dict(length=n, label="reveal") for n in (5000, 5500, 1)]
        w = audit.workload(cases, draws=3)
        self.assertEqual(w["model"]["hits"][:4], [0, 1, 1, 3])

    def test_shipped_results(self):
        fitted, _ = audit.fit(self.train)
        ranked = audit.rank(fitted, self.test.copy())
        self.assertEqual(fitted[1].C, .01)
        result = audit.evaluate(ranked)
        published = json.loads((audit.BASE/"site/metrics.json").read_text())
        for k, v in result.items():
            self.assertEqual(v, published[k])
        self.assertEqual(audit.workload(ranked), published["workload"])
        self.assertEqual((result["hits"],result["fullExpected"]), (27,26.39))
        snapshot = (audit.BASE/"site/benchmark.js").read_text(encoding="utf8")
        data = json.loads(snapshot.removeprefix("const benchmark = ").strip().removesuffix(";"))
        self.assertEqual([r["id"] for r in data["cases"]], [r["id"] for r in ranked])
        self.assertEqual(data["metrics"],published)
