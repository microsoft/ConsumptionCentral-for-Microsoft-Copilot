"""Exercise the shipped notebook's snapshot parser without a Spark dependency."""
import ast
from datetime import date, datetime, timezone
import json
from pathlib import Path
import re
from types import SimpleNamespace
import unittest


NOTEBOOK = Path(__file__).resolve().parents[2] / "2. Fabric" / "notebooks" / "Ingest_Studio.ipynb"


def parser():
    cells = json.loads(NOTEBOOK.read_text(encoding="utf-8"))["cells"]
    definitions = [
        node for cell in cells if cell["cell_type"] == "code"
        for node in ast.parse("".join(cell["source"])).body
        if isinstance(node, ast.FunctionDef) and node.name in ("norm", "entitlement_snapshots")
    ]
    scope = {"date": date, "datetime": datetime, "timezone": timezone, "re": re}
    exec(compile(ast.Module(body=definitions, type_ignores=[]), str(NOTEBOOK), "exec"), scope)
    return scope["entitlement_snapshots"]


def snapshot(**changes):
    return {
        "Snapshot Date": "2026-10-01", "Tenant Entitled": "1000",
        "Tenant Prepaid Consumed": "0", "Tenant PAYG Consumed": "12.5",
        "Tenant Consumed Updated": "2026-09-30T00:00:00Z",
        "Status": "WithinCapacity", "source_file": "StudioApiEntitlement_20261001T010000Z.csv",
        **changes,
    }


class EntitlementSnapshotTests(unittest.TestCase):
    def test_tenant_values_deduplicate_environment_rows_without_summing(self):
        rows = [snapshot(**{"Environment Id": "env-a"}), snapshot(**{"Environment Id": "env-b"})]
        self.assertEqual(parser()(rows), [(date(2026, 10, 1), 1000.0, 0.0, 12.5,
                                           datetime(2026, 9, 30), "WithinCapacity")])

    def test_latest_file_replaces_same_day_without_adding_cumulative_totals(self):
        rows = [snapshot(), snapshot(**{"source_file": "StudioApiEntitlement_20261001T020000Z.csv",
                                         "Tenant PAYG Consumed": "18"})]
        self.assertEqual(parser()(reversed(rows))[0][3], 18.0)
        self.assertEqual(parser()(rows)[0][3], 18.0)

    def test_conflicting_tenant_values_in_same_file_fail(self):
        with self.assertRaisesRegex(ValueError, "conflicting tenant totals"):
            parser()([snapshot(), snapshot(**{"Tenant PAYG Consumed": "99"})])

    def test_missing_invalid_or_nonfinite_values_never_become_zero(self):
        for changes in ({"Tenant Entitled": None}, {"Snapshot Date": "bad"},
                        {"Tenant PAYG Consumed": "NaN"}, {"Tenant PAYG Consumed": "inf"},
                        {"Tenant Prepaid Consumed": "-1"}, {"Tenant Consumed Updated": "bad"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                parser()([snapshot(**changes)])

    def test_empty_input_is_not_a_zero_snapshot(self):
        self.assertEqual(parser()([]), [])

    def test_notebook_materializes_tenant_snapshots_without_any_resource_or_user_data(self):
        created, writes = [], []
        class Output:
            def withColumn(self, name, value):
                self.loaded_at = (name, value)
                return self
        output = Output()
        def create(rows, schema):
            created.append((rows, schema))
            return output
        rows = [snapshot(**{"Environment Id": "a"}), snapshot(**{"Environment Id": "b"})]
        raw = SimpleNamespace(toLocalIterator=lambda: iter(
            SimpleNamespace(asDict=lambda r=r: r) for r in rows))
        scope = {"date": date, "datetime": datetime, "timezone": timezone,
                 "norm": lambda name: re.sub(r"[ _\-/]", "", name).lower(),
                 "READ_API_FILES": True, "PAT_API_ENTITLEMENT": ["StudioApiEntitlement*.csv"],
                 "read": lambda *patterns, **kwargs: raw,
                 "spark": SimpleNamespace(createDataFrame=create),
                 "F": SimpleNamespace(current_timestamp=lambda: "load-time"),
                 "replace_rows": lambda *args: writes.append(args),
                 "date_in": lambda column, days: (column, days)}
        cells = json.loads(NOTEBOOK.read_text(encoding="utf-8"))["cells"]
        cell = next("".join(c["source"]) for c in cells if "def entitlement_snapshots(" in "".join(c["source"]))
        exec(compile(cell, str(NOTEBOOK), "exec"), scope)
        self.assertEqual(len(created[0][0]), 1)
        self.assertEqual(created[0][0][0][3], 12.5)
        self.assertIn("consumption_updated timestamp", created[0][1])
        self.assertEqual(writes, [(output, "studio_entitlement_snapshot", ("snapshot_date", [date(2026, 10, 1)]))])
        self.assertEqual(output.loaded_at, ("_loaded_at", "load-time"))
        writes.clear()
        scope["read"] = lambda *patterns, **kwargs: None
        exec(compile(cell, str(NOTEBOOK), "exec"), scope)
        self.assertEqual(writes, [], "no invented snapshot when no API file exists")


if __name__ == "__main__":
    unittest.main()
