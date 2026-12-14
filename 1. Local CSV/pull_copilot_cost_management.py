"""Collect Graph Cost Management credit aggregates using an app-only Azure CLI login.

Run after authenticating Azure CLI as a service principal, or pipe an app-only
Graph access token to --token-stdin. The output files are independent views,
not additive totals. Graph beta APIs are not supported for production use.
Refresh consumers only after a successful exit.

Per-user rows come from one userUsageRecords call per day plus one
userUsageDetails call per active user and day, up to --user-details calls.
Users past that limit, or without a raw detail, keep their daily total under
the "unattributed" service. User principal names need User.Read.All; without
it the Entra object ID is kept.

spending_policies() reads spending policies and their service settings for the
Fabric notebook's copilot_cost_policy table, and policy_members() reads who each
enabled Cowork policy covers for its cowork_policy_members table; this script
doesn't write them.
"""

import argparse
import base64
import csv
import json
import math
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import UUID

from pull_azure_ai import AzureCLI, CollectionError, publish

GRAPH = "https://graph.microsoft.com"
ROOT = GRAPH + "/beta/copilot/costManagement"
SERVICE_FILE = "CopilotCostServiceDaily.csv"
FUNDING_FILE = "CopilotCostFundingMonthly.csv"
BALANCE_FILE = "CopilotCostBalance.csv"
USER_FILE = "CopilotCostUserServiceDaily.csv"
SERVICE_HEADERS = ["Date", "ServiceId", "ConsumedQuantity", "Unit"]
FUNDING_HEADERS = ["Month", "FundingClass", "ConsumedQuantity", "Unit", "LatestSourceDateTime"]
BALANCE_HEADERS = ["AsOfUTC", "BillingMethod", "PurchasedQuantity", "ConsumedQuantity",
                   "RemainingQuantity", "Unit", "LastModifiedDateTime"]
USER_HEADERS = ["Date", "UserId", "UserPrincipalName", "ServiceId", "ConsumedQuantity",
                "SessionCount", "Unit"]
UNATTRIBUTED = "unattributed"
USER_DETAILS = 5000
GRAPH_PATHS = ("/beta/copilot/costManagement/", "/v1.0/users/", "/v1.0/groups/")
GRAPH_LISTS = ("/v1.0/users",)


class GraphStatusError(CollectionError):
    def __init__(self, code):
        super().__init__(f"Graph request failed with HTTP {code}")
        self.code = code


def graph_url(url):
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or parsed.netloc.lower() != "graph.microsoft.com"
            or not (parsed.path.startswith(GRAPH_PATHS) or parsed.path in GRAPH_LISTS)
            or parsed.fragment or "\\" in url or any(ord(c) <= 32 for c in url)):
        raise CollectionError("Invalid Graph request or continuation URL")
    return url


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class GraphClient:
    def __init__(self, token, opener=None, sleep=time.sleep):
        if not isinstance(token, str) or not token:
            raise CollectionError("Missing Graph access token")
        self.token, self.opener, self.sleep = token, opener or build_opener(NoRedirect()).open, sleep

    def get(self, url):
        url = graph_url(url)
        for attempt in range(4):
            try:
                request = Request(url, headers={"Authorization": "Bearer " + self.token,
                                                "Accept": "application/json"})
                with self.opener(request, timeout=90) as response:
                    data = json.load(response)
                if not isinstance(data, dict) or "error" in data:
                    raise CollectionError("Graph returned an invalid response")
                return data
            except HTTPError as exc:
                if exc.code not in (429, 500, 502, 503, 504) or attempt == 3:
                    raise GraphStatusError(exc.code) from exc
                retry = exc.headers.get("Retry-After")
                if retry is not None and (not retry.isdecimal() or int(retry) > 3600):
                    raise CollectionError("Graph returned an invalid Retry-After") from exc
                self.sleep(int(retry) if retry is not None else 2 ** (attempt + 1))
            except (URLError, OSError, ValueError, UnicodeDecodeError) as exc:
                raise CollectionError(f"Graph response could not be read: {type(exc).__name__}") from exc
        raise CollectionError("Graph retry limit exceeded")

    def list(self, url):
        rows, seen = [], set()
        while url:
            graph_url(url)
            if url in seen or len(seen) >= 10000:
                raise CollectionError("Repeated or excessive Graph continuation pages")
            seen.add(url)
            page = self.get(url)
            if not isinstance(page.get("value"), list):
                raise CollectionError("Graph collection has no value array")
            rows.extend(page["value"])
            url = page.get("@odata.nextLink")
            if url is not None and not isinstance(url, str):
                raise CollectionError("Invalid Graph continuation")
        return rows


def quantity(record, name, optional=False):
    value = record.get(name)
    if value is None and optional:
        return ""
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise CollectionError(f"Invalid {name} in Graph response")
    return value


def text(record, name):
    value = record.get(name)
    if not isinstance(value, str) or not value:
        raise CollectionError(f"Invalid {name} in Graph response")
    return value


def unit(record):
    value = text(record, "unit")
    if value != "copilotCredit":
        raise CollectionError("Unexpected credit unit in Graph response")
    return value


def optional_status(record, field):
    status = record.get("dataStatus")
    if status is None:
        return ""
    if not isinstance(status, dict):
        raise CollectionError("Invalid dataStatus in Graph response")
    value = status.get(field)
    if value is not None and not isinstance(value, str):
        raise CollectionError("Invalid freshness timestamp in Graph response")
    return value or ""


def distinct(rows, key):
    result = {}
    for row in rows:
        identity = tuple(row[name] for name in key)
        if identity in result and result[identity] != row:
            raise CollectionError("Conflicting Graph records in the same reporting window")
        result[identity] = row
    return list(result.values())


def sessions(record):
    value = record.get("sessionCount")
    if value is None:
        return ""
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise CollectionError("Invalid sessionCount in Graph response")
    return value


def user_id(record):
    value = text(record, "userId")
    try:
        return str(UUID(value))
    except ValueError as exc:
        raise CollectionError("Invalid userId in Graph response") from exc


def user_services(client, user, day):
    start = day.isoformat() + "T00:00:00Z"
    end = (day + timedelta(days=1)).isoformat() + "T00:00:00Z"
    url = ROOT + "/usageReports/userUsageDetails/" + quote(user, safe="") + "?" + urlencode(
        {"startDateTime": start, "endDateTime": end, "$expand": "services"})
    try:
        detail = client.get(url)
    except GraphStatusError as exc:
        if exc.code == 404:  # usageDataUnavailable: no raw detail for this user and day.
            return []
        raise
    items = detail.get("services")
    if not isinstance(items, list):
        raise CollectionError("Graph user detail has no services array")
    totals = {}
    for item in items:
        if not isinstance(item, dict):
            raise CollectionError("Invalid Graph user service record")
        unit(item)
        service = text(item, "id")
        totals[service] = totals.get(service, 0) + quantity(item, "consumedQuantity")
    return list(totals.items())


def user_names(client, users, limit):
    names = {}
    for user in users[:limit]:
        try:
            data = client.get(GRAPH + "/v1.0/users/" + quote(user, safe="") + "?"
                              + urlencode({"$select": "userPrincipalName"}))
        except GraphStatusError as exc:
            if exc.code == 404:
                continue
            if exc.code == 403:
                print("User.Read.All is not granted; user rows keep the Entra object ID.")
                break
            raise
        name = data.get("userPrincipalName")
        if isinstance(name, str) and name:
            names[user] = name
    return names


def collect_users(client, start, end, limit=USER_DETAILS):
    rows, calls, capped = [], 0, 0
    day = end - timedelta(days=1)
    while day >= start:  # Newest days first, so the detail limit favours recent data.
        url = ROOT + "/usageReports/userUsageRecords?" + urlencode(
            {"startDate": day.isoformat(), "endDate": (day + timedelta(days=1)).isoformat(),
             "$top": 100})
        records = {}
        for item in client.list(url):
            if not isinstance(item, dict):
                raise CollectionError("Invalid Graph user record")
            unit(item)
            # Later pages read current data, so a repeated user keeps the latest values.
            records[user_id(item)] = (quantity(item, "consumedQuantity"), sessions(item))
        for user, (total, count) in records.items():
            if not total and not count:
                continue
            split = []
            if total and calls < limit:
                calls += 1
                split = user_services(client, user, day)
            elif total:
                capped += 1
            split = split or [(UNATTRIBUTED, total)]
            for service, consumed in split:
                rows.append({"Date": day.isoformat(), "UserId": user, "UserPrincipalName": "",
                             "ServiceId": service, "ConsumedQuantity": consumed,
                             "SessionCount": count if len(split) == 1 else "",
                             "Unit": "copilotCredit"})
        day -= timedelta(days=1)
    if capped:
        print(f"{capped} user-days exceeded the user detail limit and are unattributed.")
    users = list(dict.fromkeys(row["UserId"] for row in rows))
    names = user_names(client, users, max(limit, 0)) if users else {}
    for row in rows:
        row["UserPrincipalName"] = names.get(row["UserId"], "")
    return distinct(rows, ["Date", "UserId", "ServiceId"])


def collect(client, start, end, as_of, user_details=USER_DETAILS):
    if start >= end:
        raise CollectionError("The collection window must contain at least one completed UTC day")
    services = []
    day = start
    while day < end:
        url = ROOT + "/usageReports/serviceUsageRecords?" + urlencode(
            {"startDate": day.isoformat(), "endDate": (day + timedelta(days=1)).isoformat()})
        for item in client.list(url):
            if not isinstance(item, dict):
                raise CollectionError("Invalid Graph service record")
            services.append({"Date": day.isoformat(), "ServiceId": text(item, "serviceId"),
                             "ConsumedQuantity": quantity(item, "consumedQuantity"), "Unit": unit(item)})
        day += timedelta(days=1)

    funding = []
    month = start.replace(day=1)
    while month < end:
        url = ROOT + "/usageReports/fundingUsageRecords?" + urlencode({"month": month.strftime("%Y-%m")})
        for item in client.list(url):
            if not isinstance(item, dict):
                raise CollectionError("Invalid Graph funding record")
            funding.append({"Month": month.isoformat(), "FundingClass": text(item, "fundingClass"),
                            "ConsumedQuantity": quantity(item, "consumedQuantity"), "Unit": unit(item),
                            "LatestSourceDateTime": optional_status(item, "latestSourceDateTime")})
        month = (month.replace(day=28) + timedelta(days=4)).replace(day=1)

    snapshot = client.get(ROOT + "/getTenantCreditBalance")
    balances = snapshot.get("billingMethodBalances")
    if not isinstance(balances, list):
        raise CollectionError("Graph balance response has no billingMethodBalances array")
    balance = []
    for item in balances:
        if not isinstance(item, dict):
            raise CollectionError("Invalid Graph balance record")
        balance.append({"AsOfUTC": as_of, "BillingMethod": text(item, "billingMethod"),
                        "PurchasedQuantity": quantity(item, "purchasedQuantity", optional=True),
                        "ConsumedQuantity": quantity(item, "consumedQuantity"),
                        "RemainingQuantity": quantity(item, "remainingQuantity", optional=True),
                        "Unit": unit(item),
                        "LastModifiedDateTime": optional_status(item, "lastModifiedDateTime")})
    return {
        SERVICE_FILE: (SERVICE_HEADERS, distinct(services, ["Date", "ServiceId"])),
        FUNDING_FILE: (FUNDING_HEADERS, distinct(funding, ["Month", "FundingClass"])),
        BALANCE_FILE: (BALANCE_HEADERS, distinct(balance, ["BillingMethod"])),
        USER_FILE: (USER_HEADERS, collect_users(client, start, end, user_details)),
    }


POLICY_TABLE = "copilot_cost_policy"
# The same columns as DataHub's copilot_cost_policy. policy_members() sets member_count when it can
# read policy membership; otherwise it stays empty.
POLICY_COLUMNS = ["spending_policy_id", "name", "plan_limit", "user_limit", "included_services",
                  "audience_type", "status", "billing_methods", "cowork_enabled", "workiq_enabled",
                  "member_count"]
POLICY_SERVICE_NAMES = {"cowork": "Cowork", "workIQ": "WorkIQ"}
POLICY_AUDIENCES = {"#microsoft.graph.allUsersSpendingPolicy": "allUsers",
                    "#microsoft.graph.selectedGroupsSpendingPolicy": "selectedGroups"}
POLICY_PERMISSION = "CopilotCostManagement-Policy.Read.All or CopilotCostManagement.Read.All"


def optional_text(value):
    return (value.strip() or None) if isinstance(value, str) else None


def limit_value(limit):
    """A costManagementQuantity's value; None when it's unlimited or missing."""
    if limit is None:
        return None
    if not isinstance(limit, dict):
        raise CollectionError("Invalid spending policy limit in Graph response")
    if "unlimited" in str(limit.get("@odata.type") or "").lower() or limit.get("value") is None:
        return None
    value = limit["value"]
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise CollectionError("Invalid spending policy limit in Graph response")
    return float(value)


def spending_policies(client):
    """copilot_cost_policy rows, or None when Graph refuses the policy reads (HTTP 403 or 404).

    None leaves the table as it is. Every policy and its service settings are read before
    anything is returned, so a failed read never yields a partial policy list.
    """
    try:
        policies = {}
        for item in client.list(ROOT + "/spendingPolicies"):
            if not isinstance(item, dict):
                raise CollectionError("Invalid Graph spending policy record")
            policy = optional_text(item.get("id"))
            if policy is None or policy in policies:
                raise CollectionError("Missing or duplicate spending policy id in Graph response")
            policies[policy] = item
        settings = {}
        for policy in sorted(policies):
            states = {}
            for item in client.list(ROOT + "/spendingPolicies/" + quote(policy, safe="") + "/serviceSettings"):
                if not isinstance(item, dict):
                    raise CollectionError("Invalid Graph spending policy service setting")
                service = optional_text(item.get("serviceId"))
                if service is not None:
                    states[service] = optional_text(item.get("state"))
            settings[policy] = states
    except GraphStatusError as exc:
        if exc.code not in (403, 404):
            raise
        print(f"Spending policies were not read: {exc} (needs {POLICY_PERMISSION}); "
              f"{POLICY_TABLE} is left as it is.")
        return None
    rows = []
    for policy in sorted(policies):
        item, states = policies[policy], settings[policy]
        billing = item.get("billingMethods")
        if isinstance(billing, list):
            billing = ",".join(str(method) for method in billing)
        kind = item.get("@odata.type")
        rows.append({
            "spending_policy_id": policy, "name": optional_text(item.get("displayName")),
            "plan_limit": limit_value(item.get("periodLimit")),
            "user_limit": limit_value(item.get("perUserLimit")),
            "included_services": ";".join(sorted(POLICY_SERVICE_NAMES.get(service, service)
                                                 for service, state in states.items()
                                                 if state == "enabled")) or None,
            "audience_type": POLICY_AUDIENCES.get(kind, optional_text(kind)),
            "status": optional_text(item.get("status")), "billing_methods": optional_text(billing),
            "cowork_enabled": states.get("cowork") == "enabled",
            "workiq_enabled": states.get("workIQ") == "enabled", "member_count": None,
        })
    return rows


MEMBERS_TABLE = "cowork_policy_members"
# DataHub's cowork_policy_members columns. "api" rows come from policy membership; "balance" rows from
# the Cowork policy Graph reports for a user with Cowork credits that membership didn't cover.
MEMBER_COLUMNS = ["user_id", "user_principal_name", "spending_policy_id", "group_id", "source",
                  "is_primary", "first_seen_date", "last_seen_date", "is_current"]
MEMBER_PERMISSIONS = {"assigned groups": "CopilotCostManagement-Assignment.Read.All or CopilotCostManagement.Read.All",
                      "group members": "GroupMember.Read.All", "users": "User.Read.All"}
BALANCE_PERMISSION = "CopilotCostManagement-UserData.Read.All or CopilotCostManagement.Read.All"
BALANCE_LOOKUPS = 5000


def member_users(client, url, keep):
    """{user ID (lower case): UPN (lower case) or None} for the users in a Graph collection that keep() accepts."""
    users = {}
    for item in client.list(url):
        if not isinstance(item, dict):
            raise CollectionError("Invalid Graph member record")
        user = optional_text(item.get("id"))
        if user is not None and keep(item):
            name = optional_text(item.get("userPrincipalName"))
            users[user.lower()] = name.lower() if name else None
    return users


def cowork_memberships(client, policies):
    """{policy id: {user ID: (group ID or None, UPN or None)}} for each enabled Cowork policy, as DataHub reads it.

    Selected-groups policies: their assigned groups' users, nested groups included and disabled accounts
    skipped. All-users policies: every enabled member (not guest) user. None when Graph refuses a read
    (HTTP 403); a group that no longer exists (HTTP 404) is skipped.
    """
    members, groups, everyone, step = {}, {}, None, "assigned groups"
    try:
        for row in policies:
            if row["status"] != "enabled" or not row["cowork_enabled"]:
                continue
            policy = row["spending_policy_id"]
            if row["audience_type"] == "allUsers":
                step = "users"
                if everyone is None:
                    everyone = member_users(
                        client, GRAPH + "/v1.0/users?" + urlencode(
                            {"$select": "id,userPrincipalName,accountEnabled,userType", "$top": 999}),
                        lambda item: item.get("accountEnabled") is True and item.get("userType") == "Member")
                members[policy] = {user: (None, name) for user, name in everyone.items()}
            elif row["audience_type"] == "selectedGroups":
                step = "assigned groups"
                assigned = set()
                # $ref gives the group IDs with the Cost Management permission alone; the plain list
                # returns group objects, which also needs a directory permission.
                for item in client.list(ROOT + "/spendingPolicies/" + quote(policy, safe="")
                                        + "/microsoft.graph.selectedGroupsSpendingPolicy/assignedGroups/$ref"):
                    link = optional_text(item.get("@odata.id")) if isinstance(item, dict) else None
                    try:
                        group = str(UUID(urlsplit(link).path.rsplit("/groups/", 1)[1]))
                    except (AttributeError, IndexError, TypeError, ValueError) as exc:
                        raise CollectionError("Invalid Graph assigned group reference") from exc
                    assigned.add(group)
                found = {}
                step = "group members"
                for group in sorted(assigned):
                    if group not in groups:
                        try:
                            groups[group] = member_users(
                                client, GRAPH + "/v1.0/groups/" + quote(group, safe="") + "/transitiveMembers?"
                                + urlencode({"$select": "id,userPrincipalName,accountEnabled", "$top": 999}),
                                lambda item: item.get("@odata.type", "#microsoft.graph.user") == "#microsoft.graph.user"
                                and item.get("accountEnabled") is not False)
                        except GraphStatusError as exc:
                            if exc.code != 404:
                                raise
                            print(f"Group {group} assigned to spending policy {policy} wasn't found; it's skipped.")
                            groups[group] = {}
                    for user, name in groups[group].items():
                        found.setdefault(user, (group, name))
                members[policy] = found
            else:
                print(f"Spending policy {policy}: audience {row['audience_type']} isn't known; its members aren't read.")
    except GraphStatusError as exc:
        if exc.code != 403:
            raise
        print(f"Spending policy members were not read: {exc} reading {step} (needs {MEMBER_PERMISSIONS[step]}); "
              "users with Cowork credits get their policy from their Cowork balance instead.")
        return None
    return members


def cowork_balance_policy(client, user):
    """The spending policy Graph says governs this user's Cowork usage, or None."""
    url = (ROOT + "/userBalances/" + quote(user, safe="") + "/serviceBalances?"
           + urlencode({"$filter": "serviceId eq 'cowork'"}))
    for item in client.list(url):
        if isinstance(item, dict) and item.get("serviceId") == "cowork":
            policy = optional_text(item.get("spendingPolicyId"))
            if policy:
                return policy
    return None


def policy_members(client, policies, usage, today, limit=BALANCE_LOOKUPS):
    """cowork_policy_members rows, or None to leave the table as it is.

    Every enabled Cowork policy's members come from cowork_memberships(). A user in more than one of
    them, and a user with Cowork credits in usage (collect()'s user rows) whom membership didn't
    cover, are looked up in their Cowork balance, up to limit users. Exactly one row per user is
    primary: the balance's policy, else the only policy, else a selected-groups policy before an
    all-users one. Sets each policy row's member_count when membership was read. The rows are the
    current snapshot: first_seen_date and last_seen_date are today.
    """
    if policies is None:
        return None
    cowork = {row["spending_policy_id"].lower(): row for row in policies
              if row["status"] == "enabled" and row["cowork_enabled"]}
    membership = cowork_memberships(client, policies)
    for row in policies:
        found = (membership or {}).get(row["spending_policy_id"])
        row["member_count"] = None if found is None else len(found)
    active = {}
    for row in usage:
        if str(row["ServiceId"]).lower() == "cowork" and row["ConsumedQuantity"]:
            name = (row["UserPrincipalName"] or "").lower() or None
            active[row["UserId"].lower()] = active.get(row["UserId"].lower()) or name
    in_cowork = {}
    for policy, users in (membership or {}).items():
        for user in users:
            in_cowork.setdefault(user, []).append(policy)
    several = [user for user, found in in_cowork.items() if len(found) > 1]
    uncovered = [user for user in active if user not in in_cowork]
    lookup = sorted(several, key=lambda user: (user not in active, user)) + sorted(uncovered)
    balances, refused = {}, False
    for user in lookup[:limit]:
        try:
            policy = cowork_balance_policy(client, user)
        except GraphStatusError as exc:
            if exc.code == 404:
                continue
            if exc.code != 403:
                raise
            print(f"Cowork balances were not read: {exc} (needs {BALANCE_PERMISSION}).")
            refused = True
            break
        if policy:
            balances[user] = policy
    if len(lookup) > limit:
        print(f"{len(lookup) - limit} user(s) weren't looked up in their Cowork balance (limit {limit}).")
    if membership is None and refused:
        print(f"{MEMBERS_TABLE} is left as it is.")
        return None

    def preferred(found):
        return min(found, key=lambda policy: (cowork[policy.lower()]["audience_type"] != "selectedGroups",
                                              policy.lower()))

    rows = []
    for user, found in sorted(in_cowork.items()):
        balance = (balances.get(user) or "").lower()
        primary = next((policy for policy in found if policy.lower() == balance), None) or preferred(found)
        for policy in sorted(found):
            group, name = membership[policy][user]
            rows.append({"user_id": user, "user_principal_name": name or active.get(user),
                         "spending_policy_id": policy, "group_id": group, "source": "api",
                         "is_primary": policy == primary, "first_seen_date": today, "last_seen_date": today,
                         "is_current": True})
    for user in sorted(uncovered):
        if user in balances:
            rows.append({"user_id": user, "user_principal_name": active[user],
                         "spending_policy_id": balances[user], "group_id": None, "source": "balance",
                         "is_primary": True, "first_seen_date": today, "last_seen_date": today,
                         "is_current": True})
    return rows


def app_token(payload):
    token = payload.get("accessToken") if isinstance(payload, dict) else None
    try:
        encoded = token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
    except (AttributeError, IndexError, ValueError, UnicodeDecodeError, TypeError) as exc:
        raise CollectionError("Azure CLI did not return a readable Graph access token") from exc
    roles = claims.get("roles") if isinstance(claims, dict) else None
    if (not isinstance(claims, dict) or claims.get("scp") or not isinstance(roles, list)
            or "CopilotCostManagement.Read.All" not in roles):
        raise CollectionError("The Azure CLI login must be an app with the consented "
                              "CopilotCostManagement.Read.All application permission")
    return token


def preserve_history(outdir, datasets, start, end):
    for filename, column, window_start in (
        (SERVICE_FILE, "Date", start), (FUNDING_FILE, "Month", start.replace(day=1)),
        (USER_FILE, "Date", start),
    ):
        headers, rows = datasets[filename]
        path = Path(outdir) / filename
        try:
            with path.open(newline="", encoding="utf-8-sig") as handle:
                reader = csv.DictReader(handle)
                if reader.fieldnames != headers:
                    raise CollectionError(f"{filename} has an unexpected schema")
                old = []
                for row in reader:
                    if None in row or None in row.values():
                        raise CollectionError(f"{filename} contains a malformed row")
                    try:
                        day = date.fromisoformat(row[column])
                    except (ValueError, TypeError) as exc:
                        raise CollectionError(f"{filename} has an invalid {column}") from exc
                    if day < window_start or day >= end:
                        old.append(row)
        except FileNotFoundError:
            old = []
        except (OSError, UnicodeDecodeError, csv.Error) as exc:
            raise CollectionError(f"{filename} cannot be read") from exc
        datasets[filename] = (headers, old + rows)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", help="Output folder")
    parser.add_argument("--days", type=int, default=14, help="Completed UTC days to reload")
    parser.add_argument("--user-details", type=int, default=USER_DETAILS,
                        help="Per-user detail calls per run; 0 keeps user totals unattributed")
    parser.add_argument("--token-stdin", action="store_true", help="Read an app-only Graph token from standard input")
    args = parser.parse_args(argv)
    if not 1 <= args.days <= 366:
        parser.error("--days must be between 1 and 366")
    if not 0 <= args.user_details <= 100000:
        parser.error("--user-details must be between 0 and 100000")
    try:
        now = datetime.now(timezone.utc)
        end = now.date()
        token = ({"accessToken": sys.stdin.read().strip()} if args.token_stdin
                 else AzureCLI().run(["account", "get-access-token", "--resource", GRAPH]))
        datasets = collect(GraphClient(app_token(token)), end - timedelta(days=args.days), end,
                           now.isoformat(), args.user_details)
        preserve_history(args.folder, datasets, end - timedelta(days=args.days), end)
        publish(args.folder, datasets)
        print("Graph credit data collected. The files are separate views, not additive.")
    except CollectionError as exc:
        print(f"Collection failed: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
