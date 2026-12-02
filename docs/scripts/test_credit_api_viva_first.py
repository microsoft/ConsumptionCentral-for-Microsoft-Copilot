import re
import unittest

from fix_credit_api_viva_first import ANCHOR, NAME, SOURCES, STEP, build, transform
from fix_limit_and_token_measures import TEMPLATES
from fix_pbit_defaults import layout_for
from fix_viva_query_org import Package, PatchError


def parts(raw):
    package = Package(raw)
    schema, encode_schema = layout_for(package.contents["DataModelSchema"], "schema")
    pending, encode_pending = layout_for(package.contents["UnappliedChanges"], "pending")
    expression = next(e for e in schema["model"]["expressions"] if e["name"] == NAME)
    query = next(q for q in pending["queries"] if q["name"] == NAME)
    return package, schema, encode_schema, pending, encode_pending, expression, query


def rewrite(raw, change):
    package, schema, encode_schema, pending, encode_pending, expression, query = parts(raw)
    expression["expression"] = change("\n".join(expression["expression"])).split("\n")
    query["text"] = change("\n".join(query["text"])).split("\n")
    return package.rebuild({"DataModelSchema": encode_schema(schema), "UnappliedChanges": encode_pending(pending)})


class ApiFirstCredits(unittest.TestCase):
    def test_shipped_templates_and_sources_have_one_synchronized_step(self):
        for path in TEMPLATES:
            with self.subTest(path=path.parent.name):
                raw = path.read_bytes()
                *_, expression, query = parts(raw)
                text = "\n".join(expression["expression"])
                self.assertEqual(expression["expression"], query["text"])
                self.assertEqual(text.count(STEP), 1)
                self.assertEqual(build(raw), (raw, []))
        for path in SOURCES:
            with self.subTest(path=path.name):
                text = path.read_text(encoding="utf-8")
                self.assertEqual(text.count(STEP), 1)
                self.assertEqual(transform(text, path.name), text)

    def test_pre_api_template_is_upgraded_without_touching_other_parts(self):
        for path in TEMPLATES:
            with self.subTest(path=path.parent.name):
                shipped = path.read_bytes()
                older = rewrite(shipped, lambda text: text.replace(STEP, ANCHOR))
                candidate, changes = build(older)
                self.assertEqual(changes, [NAME])
                self.assertEqual(parts(candidate)[1], parts(shipped)[1])
                self.assertEqual(parts(candidate)[3], parts(shipped)[3])
                before, after = Package(older).contents, Package(candidate).contents
                for part in before:
                    if part not in ("DataModelSchema", "UnappliedChanges"):
                        self.assertEqual(before[part], after[part])

    def test_edited_step_is_refused(self):
        tampered = rewrite(TEMPLATES[0].read_bytes(), lambda text: text.replace("Day.Sunday", "Day.Monday", 1))
        with self.assertRaises(PatchError):
            build(tampered)

    def test_step_reads_no_data_source(self):
        self.assertIsNone(re.search(r"\b(Sql|Lakehouse|Csv|Web|SharePoint|File|Folder|AzureStorage)\.\w+\(", STEP))
        self.assertIn('#"Copilot Credit User Service"', STEP)


if __name__ == "__main__":
    unittest.main()
