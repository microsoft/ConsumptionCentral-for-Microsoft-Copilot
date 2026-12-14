import json
import unittest
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID

import sync_copilot_cost_notebook as generated

POLICY_COLUMNS = ["spending_policy_id", "name", "plan_limit", "user_limit", "included_services",
                  "audience_type", "status", "billing_methods", "cowork_enabled", "workiq_enabled",
                  "member_count"]
POLICY = {"spending_policy_id": "p1", "name": "Pilot teams monthly cap", "plan_limit": 10000.0,
          "user_limit": 500.0, "included_services": "Cowork", "audience_type": "selectedGroups",
          "status": "enabled", "billing_methods": "prepaidCredits,payAsYouGo", "cowork_enabled": True,
          "workiq_enabled": False, "member_count": None}
MEMBER_COLUMNS = ["user_id", "user_principal_name", "spending_policy_id", "group_id", "source",
                  "is_primary", "first_seen_date", "last_seen_date", "is_current"]


class Frame:
    def __init__(self, spark, rows, schema):
        self.spark, self.rows = spark, list(rows)
        self.dtypes = list(schema)

    @property
    def write(self):
        return Writer(self.spark, self)

    def count(self):
        return len(self.rows)


class Writer:
    def __init__(self, spark, frame):
        self.spark, self.frame, self.predicate = spark, frame, None

    def format(self, _):
        return self

    def mode(self, _):
        return self

    def option(self, name, value):
        if name == "replaceWhere":
            self.predicate = value
        return self

    def saveAsTable(self, table):
        old = self.spark.tables.get(table)
        rows = list(self.frame.rows)
        if old is not None and self.predicate:
            column = self.predicate.split("`")[1]
            cutoff = date.fromisoformat(self.predicate.split("'")[1])
            index = [name for name, _ in old.dtypes].index(column)
            rows = [r for r in old.rows if r[index] is not None and r[index] < cutoff] + rows
        self.spark.tables[table] = Frame(self.spark, rows, self.frame.dtypes)
        self.spark.writes.append(table)


class Spark:
    def __init__(self):
        self.tables, self.writes = {}, []
        self.catalog = SimpleNamespace(tableExists=lambda name: name in self.tables)

    def createDataFrame(self, rows, schema):
        return Frame(self, rows, schema)

    def table(self, name):
        return self.tables[name]


class NotebookTests(unittest.TestCase):
    def test_notebook_is_generated_and_cells_compile(self):
        book = json.loads(generated.NOTEBOOK.read_text(encoding="utf-8"))
        self.assertEqual(book, generated.notebook())
        for cell in book["cells"]:
            if cell["cell_type"] == "code":
                compile("".join(cell["source"]), "notebook", "exec")

    def context(self, spark, collector, policies=None, members=None):
        item = SimpleNamespace
        return {
            "TENANT_ID": "00000000-0000-0000-0000-000000000001",
            "CLIENT_ID": "00000000-0000-0000-0000-000000000002",
            "KEY_VAULT_URL": "https://example.vault.azure.net/",
            "CLIENT_SECRET_NAME": "test", "DAYS": 14, "USER_DETAIL_LIMIT": 5000,
            "UUID": UUID, "datetime": datetime, "timedelta": timedelta, "timezone": timezone,
            "date": date, "GRAPH": "https://graph.microsoft.com",
            "notebookutils": item(credentials=item(getSecret=lambda *_: "test")),
            "requests": item(post=lambda *a, **k: item(status_code=200, json=lambda: {"access_token": "test"})),
            "app_token": lambda value: value["accessToken"], "GraphClient": lambda token: token,
            "collect": collector, "CollectionError": RuntimeError, "spark": spark,
            "spending_policies": policies or (lambda _client: []),
            "POLICY_TABLE": "copilot_cost_policy", "POLICY_COLUMNS": POLICY_COLUMNS,
            "policy_members": members or (lambda _client, _policies, _usage, _today: []),
            "MEMBERS_TABLE": "cowork_policy_members", "MEMBER_COLUMNS": MEMBER_COLUMNS,
            "DateType": lambda: "date", "DoubleType": lambda: "double", "LongType": lambda: "bigint",
            "StringType": lambda: "string", "BooleanType": lambda: "boolean",
            "TimestampType": lambda: "timestamp", "StructField": lambda name, kind, _: (name, kind),
            "StructType": lambda fields: fields,
            "SERVICE_FILE": "services", "FUNDING_FILE": "funding", "BALANCE_FILE": "balance",
            "USER_FILE": "users",
        }

    @staticmethod
    def datasets(_client, start, _end, _now, limit):
        assert limit == 5000
        return {
            "services": (None, [{"Date": start.isoformat(), "ServiceId": "service",
                                  "ConsumedQuantity": 3, "Unit": "copilotCredit"}]),
            "funding": (None, [{"Month": start.replace(day=1).isoformat(), "FundingClass": "prepaid",
                                "ConsumedQuantity": 3, "Unit": "copilotCredit", "LatestSourceDateTime": ""}]),
            "balance": (None, [{"AsOfUTC": "now", "BillingMethod": "prepaid", "PurchasedQuantity": "",
                                "ConsumedQuantity": 3, "RemainingQuantity": "", "Unit": "copilotCredit",
                                "LastModifiedDateTime": ""}]),
            "users": (None, [{"Date": start.isoformat(), "UserId": "user", "UserPrincipalName": "",
                              "ServiceId": "cowork", "ConsumedQuantity": 2, "SessionCount": "",
                              "Unit": "copilotCredit"},
                             {"Date": start.isoformat(), "UserId": "other",
                              "UserPrincipalName": "person@example.com", "ServiceId": "unattributed",
                              "ConsumedQuantity": 1, "SessionCount": 4, "Unit": "copilotCredit"}]),
        }

    def test_reloads_windows_preserving_old_history_and_replaces_snapshot(self):
        spark = Spark()
        context = self.context(spark, self.datasets)
        exec(generated.RUN, context)
        service = spark.table("copilot_cost_service_daily")
        today = datetime.now(timezone.utc).date()
        old_day = today - timedelta(days=100)
        service.rows.append((old_day, "older", 2.0, "copilotCredit"))
        service.rows.append((today - timedelta(days=2), "stale", 99.0, "copilotCredit"))
        spark.table("copilot_cost_balance").rows.append(("old", "stale", None, 1.0, None, "copilotCredit", ""))
        exec(generated.RUN, context)
        self.assertEqual({row[1] for row in spark.table("copilot_cost_service_daily").rows}, {"older", "service"})
        self.assertEqual([row[1] for row in spark.table("copilot_cost_balance").rows], ["prepaid"])
        start = today - timedelta(days=14)
        self.assertEqual(spark.table("copilot_cost_user_service_daily").rows, [
            (start, "user", None, "cowork", 2.0, None, "copilotCredit"),
            (start, "other", "person@example.com", "unattributed", 1.0, 4, "copilotCredit")])

    def test_collection_or_schema_failure_prevents_all_writes(self):
        spark = Spark()
        collector = Mock(side_effect=RuntimeError("unavailable"))
        with self.assertRaisesRegex(RuntimeError, "unavailable"):
            exec(generated.RUN, self.context(spark, collector))
        self.assertEqual(spark.writes, [])
        spark.tables["copilot_cost_balance"] = Frame(spark, [], [("ConsumedQuantity", "string")])
        with self.assertRaisesRegex(RuntimeError, "nothing was written"):
            exec(generated.RUN, self.context(spark, self.datasets))
        self.assertEqual(spark.writes, [])

    def test_empty_success_clears_only_the_requested_window(self):
        spark = Spark()
        exec(generated.RUN, self.context(spark, self.datasets))
        today = datetime.now(timezone.utc).date()
        old = today - timedelta(days=100)
        spark.table("copilot_cost_service_daily").rows.append((old, "older", 2.0, "copilotCredit"))

        def empty(*_):
            return {key: (None, []) for key in ("services", "funding", "balance", "users")}

        exec(generated.RUN, self.context(spark, empty))
        self.assertEqual([row[1] for row in spark.table("copilot_cost_service_daily").rows], ["older"])
        self.assertEqual(spark.table("copilot_cost_balance").rows, [])

    def test_policies_replace_the_snapshot_and_a_refused_read_keeps_it(self):
        spark = Spark()
        exec(generated.RUN, self.context(spark, self.datasets, lambda _client: [POLICY]))
        rows = spark.table("copilot_cost_policy").rows
        self.assertEqual([row[:11] for row in rows], [tuple(POLICY[c] for c in POLICY_COLUMNS)])
        self.assertEqual(rows[0][11], rows[0][12])
        self.assertEqual([name for name, _ in spark.table("copilot_cost_policy").dtypes][-2:],
                         ["snapshot_at", "_loaded_at"])

        spark.writes.clear()
        exec(generated.RUN, self.context(spark, self.datasets, lambda _client: None))
        self.assertNotIn("copilot_cost_policy", spark.writes)
        self.assertEqual(spark.table("copilot_cost_policy").rows, rows)

        exec(generated.RUN, self.context(spark, self.datasets, lambda _client: []))
        self.assertEqual(spark.table("copilot_cost_policy").rows, [])

    def test_first_run_without_policy_access_creates_an_empty_policy_table(self):
        spark = Spark()
        exec(generated.RUN, self.context(spark, self.datasets, lambda _client: None))
        self.assertEqual(spark.table("copilot_cost_policy").rows, [])

    def test_policy_failure_prevents_all_writes(self):
        spark = Spark()
        failing = Mock(side_effect=RuntimeError("HTTP 503"))
        with self.assertRaisesRegex(RuntimeError, "HTTP 503"):
            exec(generated.RUN, self.context(spark, self.datasets, failing))
        self.assertEqual(spark.writes, [])

    def test_policy_members_replace_their_snapshot_and_a_refused_read_keeps_it(self):
        spark = Spark()
        today = datetime.now(timezone.utc).date()
        seen = []

        def members(_client, policies, usage, day):
            seen.append((policies, [row["UserId"] for row in usage], day))
            return [{"user_id": "user", "user_principal_name": None, "spending_policy_id": "p1",
                     "group_id": None, "source": "balance", "is_primary": True, "first_seen_date": day,
                     "last_seen_date": day, "is_current": True}]

        exec(generated.RUN, self.context(spark, self.datasets, lambda _client: [POLICY], members))
        self.assertEqual(seen, [([POLICY], ["user", "other"], today)])
        table = spark.table("cowork_policy_members")
        rows = table.rows
        self.assertEqual([row[:9] for row in rows], [("user", None, "p1", None, "balance", True, today, today, True)])
        self.assertEqual([name for name, _ in table.dtypes], MEMBER_COLUMNS + ["_loaded_at"])

        spark.writes.clear()
        exec(generated.RUN, self.context(spark, self.datasets, members=lambda *_: None))
        self.assertNotIn("cowork_policy_members", spark.writes)
        self.assertEqual(spark.table("cowork_policy_members").rows, rows)

        fresh = Spark()
        exec(generated.RUN, self.context(fresh, self.datasets, members=lambda *_: None))
        self.assertEqual(fresh.table("cowork_policy_members").rows, [], "a first run still creates it, empty")


if __name__ == "__main__":
    unittest.main()
