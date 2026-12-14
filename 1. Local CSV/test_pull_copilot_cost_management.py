import base64
import csv
import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import date
from email.message import Message
from pathlib import Path
from unittest.mock import Mock
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit

import pull_copilot_cost_management as collector
from pull_azure_ai import CollectionError, publish


class Client:
    def __init__(self):
        self.urls = []

    def list(self, url):
        self.urls.append(url)
        if "serviceUsageRecords" in url:
            return [{"serviceId": "cowork", "consumedQuantity": 1.5, "unit": "copilotCredit"}]
        if "userUsageRecords" in url:
            return []
        return [{"fundingClass": "prepaid", "consumedQuantity": 3,
                 "unit": "copilotCredit", "dataStatus": None}]

    def get(self, url):
        self.urls.append(url)
        return {"billingMethodBalances": [
            {"billingMethod": "payAsYouGo", "consumedQuantity": 2, "unit": "copilotCredit"}]}


USER_A = "11111111-1111-4111-8111-111111111111"
USER_B = "22222222-2222-4222-8222-222222222222"


class UserClient:
    def __init__(self, names_status=None):
        self.urls, self.names_status = [], names_status

    def list(self, url):
        self.urls.append(url)
        return [{"userId": USER_A, "consumedQuantity": 4, "sessionCount": 9, "unit": "copilotCredit"},
                {"userId": USER_B, "consumedQuantity": 1, "sessionCount": 1, "unit": "copilotCredit"},
                {"userId": USER_A, "consumedQuantity": 5, "sessionCount": 3, "unit": "copilotCredit"}]

    def get(self, url):
        self.urls.append(url)
        path = urlsplit(url).path
        if path.endswith("/userUsageDetails/" + USER_A):
            return {"userId": USER_A, "consumedQuantity": 5, "unit": "copilotCredit", "services": [
                {"id": "cowork", "consumedQuantity": 3, "unit": "copilotCredit"},
                {"id": "workIQ", "consumedQuantity": 2, "unit": "copilotCredit"}]}
        if path.endswith("/v1.0/users/" + USER_A) and self.names_status is None:
            return {"userPrincipalName": "Person.A@example.com"}
        raise collector.GraphStatusError(self.names_status if "/v1.0/users/" in path
                                         and self.names_status else 404)


def jwt(claims):
    part = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return "header." + part + ".signature"


LIMITED = {"@odata.type": "#microsoft.graph.limitedCostManagementQuantity", "unit": "copilotCredit"}
UNLIMITED = {"@odata.type": "#microsoft.graph.unlimitedCostManagementQuantity", "unit": "copilotCredit"}
POLICIES = collector.ROOT + "/spendingPolicies"


class PolicyClient:
    """Serves the documented list example over two pages, plus each policy's service settings."""

    def __init__(self, fail=None, status=403):
        self.urls, self.fail, self.status = [], fail, status
        second = POLICIES + "?%24skiptoken=next"
        self.pages = {
            POLICIES: {"value": [{
                "@odata.type": "#microsoft.graph.selectedGroupsSpendingPolicy", "id": "p-groups",
                "displayName": "Pilot teams monthly cap", "status": "enabled",
                "periodLimit": {**LIMITED, "value": 10000}, "perUserLimit": {**LIMITED, "value": 500},
                "billingMethods": "prepaidCredits,payAsYouGo"}], "@odata.nextLink": second},
            second: {"value": [{
                "@odata.type": "#microsoft.graph.allUsersSpendingPolicy", "id": "p-all",
                "displayName": "Tenant wide baseline", "status": "disabled",
                "periodLimit": UNLIMITED, "perUserLimit": UNLIMITED, "billingMethods": "notSpecified"}]},
            POLICIES + "/p-groups/serviceSettings": {"value": [
                {"serviceId": "cowork", "state": "enabled"}, {"serviceId": "workIQ", "state": "disabled"}]},
            POLICIES + "/p-all/serviceSettings": {"value": [
                {"serviceId": "workIQ", "state": "enabled"}, {"serviceId": "cowork", "state": "enabled"}]},
        }
        self.client = collector.GraphClient("not-a-real-token")
        self.client.get = self.get

    def get(self, url):
        self.urls.append(url)
        if self.fail and self.fail in url:
            raise collector.GraphStatusError(self.status)
        return self.pages[url]

    def list(self, url):
        return self.client.list(url)


class CollectorTests(unittest.TestCase):
    def test_selectors_funding_and_balance_are_distinct(self):
        client = Client()
        datasets = collector.collect(client, date(2026, 1, 31), date(2026, 2, 2), "snapshot")
        daily = datasets[collector.SERVICE_FILE][1]
        self.assertEqual([r["Date"] for r in daily], ["2026-01-31", "2026-02-01"])
        self.assertEqual(parse_qs(urlsplit(client.urls[0]).query),
                         {"startDate": ["2026-01-31"], "endDate": ["2026-02-01"]})
        funding = datasets[collector.FUNDING_FILE][1]
        self.assertEqual([r["Month"] for r in funding], ["2026-01-01", "2026-02-01"])
        balance = datasets[collector.BALANCE_FILE][1][0]
        self.assertEqual((balance["PurchasedQuantity"], balance["RemainingQuantity"]), ("", ""))
        self.assertEqual(balance["AsOfUTC"], "snapshot")

    def test_history_is_preserved_and_window_replaced(self):
        with tempfile.TemporaryDirectory() as folder:
            first = collector.collect(Client(), date(2026, 1, 1), date(2026, 1, 3), "old")
            publish(folder, first)
            second = collector.collect(Client(), date(2026, 1, 2), date(2026, 1, 4), "new")
            collector.preserve_history(folder, second, date(2026, 1, 2), date(2026, 1, 4))
            publish(folder, second)
            with (Path(folder) / collector.SERVICE_FILE).open(newline="", encoding="utf-8") as handle:
                self.assertEqual([r["Date"] for r in csv.DictReader(handle)],
                                 ["2026-01-01", "2026-01-02", "2026-01-03"])
            with (Path(folder) / collector.FUNDING_FILE).open(newline="", encoding="utf-8") as handle:
                self.assertEqual(len(list(csv.DictReader(handle))), 1)

    def test_bad_existing_file_does_not_publish(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / collector.SERVICE_FILE
            path.write_text("bad\n", encoding="utf-8")
            datasets = collector.collect(Client(), date(2026, 1, 1), date(2026, 1, 2), "now")
            with self.assertRaises(CollectionError):
                collector.preserve_history(folder, datasets, date(2026, 1, 1), date(2026, 1, 2))
            self.assertEqual(path.read_text(encoding="utf-8"), "bad\n")

    def test_app_only_token_required(self):
        token = jwt({"roles": ["CopilotCostManagement.Read.All"]})
        self.assertEqual(collector.app_token({"accessToken": token}), token)
        for claims in ({"scp": "CopilotCostManagement.Read.All"},
                       {"roles": ["CopilotCostManagement-Reports.Read.All"]},
                       {"roles": None}, {}):
            with self.subTest(claims=claims), self.assertRaises(CollectionError):
                collector.app_token({"accessToken": jwt(claims)})

    def test_follows_pages_and_rejects_untrusted_or_repeated_continuation(self):
        first = collector.ROOT + "/usageReports/serviceUsageRecords?startDate=2026-01-01&endDate=2026-01-02"
        second = first + "&%24skiptoken=abc"
        client = collector.GraphClient("not-a-real-token")
        pages = {first: {"value": [1], "@odata.nextLink": second}, second: {"value": [2]}}
        client.get = lambda url: pages[url]
        self.assertEqual(client.list(first), [1, 2])
        pages[second]["@odata.nextLink"] = first
        with self.assertRaises(CollectionError):
            client.list(first)
        pages[second]["@odata.nextLink"] = "https://example.com/steal"
        with self.assertRaises(CollectionError):
            client.list(first)

    def test_unknown_unit_and_conflicting_records_fail(self):
        client = Client()
        client.list = lambda url: [{"serviceId": "cowork", "consumedQuantity": 1, "unit": "dollars"}]
        with self.assertRaises(CollectionError):
            collector.collect(client, date(2026, 1, 1), date(2026, 1, 2), "now")
        with self.assertRaises(CollectionError):
            collector.distinct([{"key": "x", "value": 1}, {"key": "x", "value": 2}], ["key"])

    def test_user_rows_split_by_service_with_names(self):
        client = UserClient()
        rows = collector.collect_users(client, date(2026, 7, 1), date(2026, 7, 2))
        self.assertEqual(parse_qs(urlsplit(client.urls[0]).query),
                         {"startDate": ["2026-07-01"], "endDate": ["2026-07-02"], "$top": ["100"]})
        self.assertEqual(parse_qs(urlsplit(client.urls[1]).query),
                         {"startDateTime": ["2026-07-01T00:00:00Z"],
                          "endDateTime": ["2026-07-02T00:00:00Z"], "$expand": ["services"]})
        found = {(r["UserId"], r["ServiceId"]): (r["ConsumedQuantity"], r["SessionCount"],
                                                 r["UserPrincipalName"]) for r in rows}
        self.assertEqual(found, {
            (USER_A, "cowork"): (3, "", "Person.A@example.com"),
            (USER_A, "workIQ"): (2, "", "Person.A@example.com"),
            (USER_B, "unattributed"): (1, 1, ""),  # 404: no raw detail for the day.
        })

    def test_user_detail_limit_and_missing_user_read(self):
        client = UserClient(names_status=403)
        with redirect_stdout(io.StringIO()) as output:
            rows = collector.collect_users(client, date(2026, 7, 1), date(2026, 7, 3), limit=1)
        details = [u for u in client.urls if "userUsageDetails" in u]
        self.assertEqual(len(details), 1)
        self.assertIn("startDateTime=2026-07-02", details[0])
        self.assertEqual(len([u for u in client.urls if "/v1.0/users/" in u]), 1)
        self.assertEqual({r["UserPrincipalName"] for r in rows}, {""})
        self.assertEqual(sorted((r["Date"], r["ServiceId"]) for r in rows if r["UserId"] == USER_A),
                         [("2026-07-01", "unattributed"), ("2026-07-02", "cowork"),
                          ("2026-07-02", "workIQ")])
        self.assertIn("User.Read.All", output.getvalue())
        self.assertIn("exceeded the user detail limit", output.getvalue())

    def test_invalid_user_id_or_failed_detail_fails(self):
        client = UserClient()
        client.list = lambda url: [{"userId": "../x", "consumedQuantity": 1, "unit": "copilotCredit"}]
        with self.assertRaises(CollectionError):
            collector.collect_users(client, date(2026, 7, 1), date(2026, 7, 2))
        client = UserClient()
        client.get = Mock(side_effect=collector.GraphStatusError(503))
        with self.assertRaises(CollectionError):
            collector.collect_users(client, date(2026, 7, 1), date(2026, 7, 2))

    def test_spending_policies_follow_pages_and_map_limits_and_services(self):
        client = PolicyClient()
        rows = collector.spending_policies(client)
        self.assertEqual([list(row) for row in rows], [collector.POLICY_COLUMNS] * 2)
        self.assertEqual(rows, [
            {"spending_policy_id": "p-all", "name": "Tenant wide baseline", "plan_limit": None,
             "user_limit": None, "included_services": "Cowork;WorkIQ", "audience_type": "allUsers",
             "status": "disabled", "billing_methods": "notSpecified", "cowork_enabled": True,
             "workiq_enabled": True, "member_count": None},
            {"spending_policy_id": "p-groups", "name": "Pilot teams monthly cap", "plan_limit": 10000.0,
             "user_limit": 500.0, "included_services": "Cowork", "audience_type": "selectedGroups",
             "status": "enabled", "billing_methods": "prepaidCredits,payAsYouGo", "cowork_enabled": True,
             "workiq_enabled": False, "member_count": None}])
        self.assertEqual(client.urls[:2], [POLICIES, POLICIES + "?%24skiptoken=next"])

    def test_refused_policy_reads_leave_the_table_and_name_the_permission(self):
        for fail, status in (("/spendingPolicies", 403), ("/spendingPolicies", 404),
                             ("/serviceSettings", 403)):
            with self.subTest(fail=fail, status=status), redirect_stdout(io.StringIO()) as output:
                self.assertIsNone(collector.spending_policies(PolicyClient(fail, status)))
                self.assertIn("CopilotCostManagement-Policy.Read.All", output.getvalue())

    def test_other_policy_failures_and_bad_records_fail(self):
        with self.assertRaises(collector.GraphStatusError):
            collector.spending_policies(PolicyClient("/serviceSettings", 503))
        for change in ({"id": "p-all"}, {"id": ""}, {"periodLimit": {**LIMITED, "value": "lots"}},
                       {"perUserLimit": {**LIMITED, "value": float("inf")}}, {"periodLimit": 5}):
            client = PolicyClient()
            client.pages[POLICIES]["value"][0].update(change)
            with self.subTest(change=change), self.assertRaises(CollectionError):
                collector.spending_policies(client)

    def test_graph_throttling_waits_for_retry_after(self):
        headers = Message()
        headers["Retry-After"] = "9"
        attempts, waits = [], []

        def open_request(request, timeout):
            attempts.append(request)
            if len(attempts) == 1:
                raise HTTPError(request.full_url, 429, "Throttled", headers, None)
            return io.BytesIO(b'{"value":[]}')

        client = collector.GraphClient("not-a-real-token", opener=open_request, sleep=waits.append)
        self.assertEqual(client.list(collector.ROOT + "/usageReports/serviceUsageRecords"), [])
        self.assertEqual(waits, [9])
        self.assertEqual(len(attempts), 2)


if __name__ == "__main__":
    unittest.main()
