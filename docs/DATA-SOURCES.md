# Data sources

Everything Consumption Central reads, where it comes from, and what it looks like.

> **You don't need all of it.** Every source below is optional. Bring one product and its pages
> work; the rest come up empty. Skip to the section for whatever you have.

Each section gives the click-path, the role required, the file it produces and its columns. Where
Microsoft or GitHub has published a schema, it is cited. Where they have not, the columns are the
ones observed in a real export and are marked as such — check yours matches before you trust it.

**Verification status is marked throughout.** A plausible-but-wrong click path wastes more of your
time than an honest "check the portal", so anything unconfirmed says so.

## Which sources automate

The single question most people arrive with. Answered once, here:

| Source | Automated route | Still needs a download? |
|---|---|---|
| [Cowork / Work IQ](#1-cowork--work-iq-credits--viva-insights-consumption-dashboard) | Certified Power Query connector — direct on Power BI, Dataflow Gen2 on Fabric | **No** |
| [GitHub Copilot](#3-github-copilot-ai-credits) | REST API | **No** |
| [Entra org attributes](#5-org-attributes--microsoft-entra-optional) | Graph PowerShell on a schedule, or the [`Ingest_Org_Graph`](../2.%20Fabric/notebooks/Ingest_Org_Graph.ipynb) Fabric notebook | **No** |
| [Copilot Studio](#2-copilot-studio-credits) | Fabric licensing flow, or opt-in [usage reports preview](../installer/README.md#copilot-studio-usage-reports-preview) on Fabric and No Fabric (delegated admin; previous 14 days; no per-user rows) | **Partly** — CSV remains the fallback and is needed for older history and user detail not supplied by reports. File-backed templates expose preview resources and environment billing in separate tables. |
| [Graph credit aggregates](#graph-copilot-credit-aggregates-beta) | Opt-in app-only Graph collector: Fabric notebook or No Fabric scheduled PC refresh. Its per-user usage feeds the Cowork / Work IQ pages from its first completed week | **No**, after application consent and API authorization |
| [Azure AI Foundry](#4-azure-ai-foundry) | Cost Management Query API + Azure Monitor; scheduled Python collector or Fabric notebook, which also records Copilot pay-as-you-go | **No** |

For manually downloaded exports, a [Power Automate flow](../2.%20Fabric/flows/) can land
the file in the right place. Azure collection does not require that flow.

---

## Graph Copilot credit aggregates (beta)

Use `--data costManagement=api` on either installer route; the default is **skip**.
Manual installations use the [Python collector](../1.%20Local%20CSV/README.md) or
[Fabric notebook](../2.%20Fabric/notebooks/Ingest_Copilot_Cost_Management.ipynb).
An administrator grants application permissions on the existing app registration, with
administrator consent; API authorization must also permit the requests:

| Permission | Why |
|---|---|
| **CopilotCostManagement.Read.All** | Required. The tenant balance needs it, and it also covers the service, funding and per-user usage reports. **CopilotCostManagement-Reports.Read.All** covers only service and funding, so it is insufficient here. |
| **User.Read.All** | Optional. Adds user principal names to per-user rows; without it they keep the Entra object ID, and a 403 on the lookup is not an error. |

Some Cost Management permissions may not yet appear in the Entra permission picker.

The collector reloads fourteen completed UTC days of service and per-user usage and their
calendar funding months, preserves older history, and replaces the balance snapshot:

| CSV | Fabric table | Template table | Grain |
|---|---|---|---|
| `CopilotCostServiceDaily.csv` | `copilot_cost_service_daily` | Copilot Credit Service | Day × service |
| `CopilotCostFundingMonthly.csv` | `copilot_cost_funding_monthly` | Copilot Credit Funding | Month × funding class |
| `CopilotCostBalance.csv` | `copilot_cost_balance` | Copilot Credit Balance | Snapshot × billing method |
| `CopilotCostUserServiceDaily.csv` | `copilot_cost_user_service_daily` | Copilot Credit User Service | Day × user × service |
| — (Fabric only) | `copilot_cost_policy` | SpendingPolicy (after Viva's policy file) | Snapshot × spending policy |
| — (Fabric only) | `cowork_policy_members` | The Cowork seat roster's policy (when Viva gives none) | Snapshot × user × Cowork policy |

The Fabric notebook also reads the spending policies and each policy's service settings into
`copilot_cost_policy`, replaced whole each run (the same contract as DataHub's table).
`CopilotCostManagement.Read.All` covers these reads, as does the least-privileged
`CopilotCostManagement-Policy.Read.All`. If Graph refuses them (HTTP 403 or 404), the run warns,
names the permission, and leaves the table as it was; other failures stop the run before any write.
In the installer's semantic model, `SpendingPolicy` and the seat roster's `VivaPolicyLookup` read
Viva's `viva_spending_policy` first and then `copilot_cost_policy`; where both list a policy,
Viva's row wins. The Local CSV collector doesn't write policies.

The notebook also writes `cowork_policy_members`: who each enabled Cowork policy covers, as
DataHub reads it, replaced whole each run. Full membership also needs `GroupMember.Read.All` and
`User.Read.All` (the assigned groups themselves are read as `assignedGroups/$ref`, which
`CopilotCostManagement.Read.All` covers); the installer doesn't request them. To add them, open the
app registration in Entra, choose **API permissions** > **Add a permission** > **Microsoft Graph** >
**Application permissions**, add both, then **Grant admin consent**. Without them, each user with
Cowork credits gets the policy their Cowork balance names, which `CopilotCostManagement.Read.All`
covers, and `member_count` stays empty because those users aren't the full membership. In the model, a Graph-backed Cowork
week with no Viva policy takes the user's primary policy from this table, so the Cowork seat roster
gets the policy's per-user limit and the Cowork Optimization limit cards fill from API data. A
policy with only a plan limit has no per-user limit, so its users' allowance stays empty.

Per-user rows come from the daily user usage report, then one usage-detail request per active
user-day to split credits by service. `--user-details` (Local CSV) or `USER_DETAIL_LIMIT`
(notebook) caps those requests per run, default 5,000. A user-day over the cap, or whose
detail is not found, is kept under service **Unattributed**. Session counts are filled only
when the user-day used a single service. Missing files/tables yield empty optional views;
invalid supplied data fails refresh.

**How per-user usage reaches the report.** `VivaCreditMetrics`, the table behind the Cowork and
Work IQ pages, takes completed Sunday–Saturday UTC weeks from **Copilot Credit User Service**
from the first such week it covers (the cutover), and keeps
[Viva Insights](#1-cowork--work-iq-credits--viva-insights-consumption-dashboard) rows for weeks
before the cutover or after the last API week. A week counts once it has ended and the
collector has data through its last day; the newest week can still change on the next run.
If Viva already has data for a cutover week that the API covers only in part, the cutover moves
a week later. Viva is therefore optional: it adds earlier history, policy limits and org
attributes. API rows are matched to a person's latest Viva row by Entra ID, then user
principal name, then person ID, and take that row's limits and attributes; unmatched users
show no limits. De-identified Viva exports match only through Entra ID or user principal
name. The service, funding and balance tables stay separate and are not shown on report pages.
The app shows those three CSVs under **Credit aggregates** and skips the per-user CSV.

These are **credits, not currency or invoice settlement**. Service, funding and balance
are overlapping views at different grains; never add them together or add them to
Cowork, Studio or per-person totals. Per-user detail is not reconciled to the processed
totals, and covers every service the API reports. App-only authorization, collection and
file-backed Desktop loading have been checked, and app-only per-user records, per-service
detail and user principal name lookups have returned data. The service report was empty in the
first test; nonempty service ingestion, the Key Vault-backed notebook, service refresh and live
rendering remain unverified. Graph beta is not supported for production use.
See Microsoft's [Cost Management overview](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/api/admin-settings/cost-management/overview).

## 1. Cowork / Work IQ credits — Viva Insights Consumption Dashboard

The main source. Person × week credit consumption for the usage-based-billing Copilot services.
With the [Graph source](#graph-copilot-credit-aggregates-beta) enabled, weeks from its cutover come
from Graph per-user usage instead, and this export becomes optional: it supplies earlier weeks,
policy limits and org attributes.

### Where

| | |
|---|---|
| **Portal** | <https://analysis.insights.cloud.microsoft> |
| **Path** | Insights web app → **Consumption Dashboard** (left nav) → the **download** icon, top right |
| **Role** | Global Administrator, **or** Viva Insights Analyst with global partition access |
| **Licence** | 50+ assigned Viva Insights licences, or 1+ Copilot licence including the Viva Insights service plan |

The export dialog offers **Export by week** or **Export by day**, and then two ways to take the data:

| Button | What it does |
|---|---|
| **Export to CSV** | Downloads a ZIP. This is what path [1](../1.%20Local%20CSV/) uses, and it is the fallback on path [2](../2.%20Fabric/). |
| **Connect data** | Gives a **Partition identifier** and **Query identifier** for a live connection to the **dashboard's own** result, which is multi-table. |

> **For the live-connection paths, do not take the identifiers from here.** Paths
> [2](../2.%20Fabric/) and [3](../3.%20Viva%20Direct/) send no table name, so they need a
> **custom query** — one you build under **Analysis**, whose identifiers come from **Analysis
> results → your query → the link icon**. A custom query returns a single table, which is what those
> paths expect. Building your own is also what lets you tick the spending-policy and employee
> attributes that carry policy names, limits and departments onto the rows.
> **[How to build and run it →](VIVA-QUERY.md)**

A banner in the dialog says **"Includes user identifiers"** when identifiable export is enabled for
you. That is the quickest way to tell which shape you are about to get.

> The Consumption Dashboard is a preview feature and Microsoft has not yet published a dedicated
> page for its export. The steps above are from the live portal (checked 2026-08-04). The related
> Fabric route is documented at [export-query-data-microsoft-fabric][s1f].

### Identified vs de-identified

This matters, and it changes which files you get.

| Variant | Person column | Extra files |
|---|---|---|
| **Identified** | Real `UserPrincipalName` + `EntraId` | — |
| **De-identified** | Anonymised `PersonId` | `PeopleMetaData.csv`, `PersonPolicyMap.csv` |

De-identified is the **default**. Turning identification on is a **Global Administrator or AI
Administrator** job — either role can do every step ([identification-copilot-analytics][s1g]):

**Microsoft 365 admin center → Settings → Org settings → Viva feature access → Viva Insights**

Create or edit a policy with:

| Field | Value |
|---|---|
| App | **Viva Insights** |
| Feature | **Identifiable Export** |
| Access setting | **On** |
| Applies to | Everyone, or a named group |

Scoping limits: **20 users or groups per policy**, **10 policies per feature**, or one tenant-wide
policy. PowerShell works too — `Add-VivaModuleFeaturePolicy` writes to the same store, so a policy
made either way is visible in both.

*(Documented at [identification-copilot-analytics][s1g], updated 2026-08-03. An earlier version of
this page said the click-path was undocumented and that it required Global Admin — both were wrong.
AI Administrator is sufficient, which is a much smaller ask.)*

**Identifiable export is a public preview that processes personal data.** Read the "Previews" section
of the Data Protection Addendum, and check whether per-person reporting needs works-council consent
in your jurisdiction, before you turn it on. Note also that the **Power BI connector does not enforce
Viva's minimum group size** — if you rely on that threshold, you have to apply it in the report
yourself. Identification is **not available in GCC-High or DoD**. End-user opt-out does *not* apply
to Copilot usage data, which stays at row level either way.

Allow **up to 24 hours** for the policy to take effect, then re-export. Existing exports are not
re-keyed retrospectively — only runs after the policy is live carry the identifiable fields.

### What de-identified actually costs you

**Consumption Central reads both shapes without complaint**, so nothing breaks and no figure is
wrong. But de-identified data cannot be joined to anything keyed on a person, and that is most of
the cross-product value:

| | De-identified | Identified |
|---|---|---|
| Cowork / Work IQ credits and cost | ✅ | ✅ |
| Spending-policy limits and budget pages | ✅ | ✅ |
| **One person's spend across Cowork + Studio + GitHub** | ❌ | ✅ |
| **Department, job title, city, manager breakdowns** | ❌ | ✅ |
| **All Products page as a per-person view** | ❌ | ✅ |

The reason is simply that there is no shared key: Studio arrives keyed on `User_Email`, GitHub on
`Username` (bridged to UPN by `GitHubUserMap.csv`), and your Entra export on `userPrincipalName` —
while a de-identified Viva export carries only a hash.

On the CSV path a de-identified export ships `PersonPolicyMap.csv`, which carries `PersonId`,
`PeopleHistoricalId` **and** `userPrincipalName` on the same row. **Include that file and the join
works** — it is the one bridge that resolves the hash. Without it, Cowork stands alone.

### Grain and history

| Export | Grain | Covers | Freshness |
|---|---|---|---|
| **Weekly** | Week | Previous **5 complete months** plus month-to-date | Activity 2–8 days before export |
| **Daily** | Day | Start of the previous month to the export date | Activity up to 2 days before |

Use **weekly** for Consumption Central. Every Cowork page is built on weekly grain, and the forecast fits its
trend across whatever weeks you load.

There is **no scheduled CSV export and no REST API** — each CSV run is a point-in-time download. But
there *is* a certified **Power Query connector**, so Viva consumption **can** be automated:

- **Power BI** — connect direct from Desktop, refresh on a schedule.
  See [3. Viva Direct](../3.%20Viva%20Direct/).
  ([Learn][pbiconn])
- **Fabric** — a Dataflow Gen2 writes query results straight into a Lakehouse table on a schedule.
  See [Set up Viva](../2.%20Fabric/README.md#viva-dataflow).
  ([Learn][fabconn])

Either way, **auto-refresh must also be enabled on the query itself** in Viva Insights → Analysis
results. Miss that and the report refreshes happily against a result that never changes.

The distinction that matters: there is no endpoint you can `curl`, but there is a supported
connector, and it removes the download entirely. Nobody needs to remember to press export for Viva.

Accumulating history beyond the 6-month window is still the best reason to move to the
[Fabric path](../2.%20Fabric/) — the connector reaches only as far back as the export does.

[pbiconn]: https://learn.microsoft.com/en-us/viva/insights/advanced/analyst/power-bi-connector
[fabconn]: https://learn.microsoft.com/en-us/viva/insights/advanced/analyst/export-query-data-microsoft-fabric

### Files and columns

The ZIP is named like `ConsumptionDashboard-Weekly-Identified_Aug04_2026_1859Hours.zip`.

**`PersonServiceCreditsMetrics.csv`** — one row per person × service × policy × week.

| Column | Identified | De-identified | Notes |
|---|---|---|---|
| `UserPrincipalName` | ✅ | — | Real UPN |
| `EntraId` | ✅ | — | Entra object ID |
| `PersonId` | — | ✅ | Anonymised, stable across exports |
| `PeopleHistoricalId` | — | ✅ | Joins to `PeopleMetaData.csv` |
| `ServiceId` | ✅ | ✅ | |
| `ServiceName` | ✅ | ✅ | `Cowork` or `Work IQ API` |
| `SpendingPolicyId` | ✅ | ✅ | All-zero GUID = usage outside any policy |
| `MetricDate` | ✅ | ✅ | Week start |
| `Session count` | ✅ | ✅ | |
| `Spending policy limit` | ✅ | ✅ | The policy's monthly pool |
| `Total Copilot Credits used` | ✅ | ✅ | |
| `User limit` | ✅ | ✅ | Per-person cap, if the policy sets one |

**`SpendingPolicyMetadata.csv`** — one row per policy.

| Column | Notes |
|---|---|
| `SpendingPolicyId` | |
| `Name` | Blank on the all-zero GUID row; Consumption Central renders that as "(Unassigned)" |
| `PlanLimit` | Total monthly credit budget for the whole policy |
| `UserLimit` | Optional per-user cap within it |
| `IncludedServices` | e.g. `Cowork;WorkIQ` |

> ⚠️ **No official column-level schema published.** The above is from real exports. If your file
> differs, Consumption Central matches column names case-insensitively and ignoring spaces, dashes and
> underscores, so minor naming changes are absorbed automatically. A genuinely new column is ignored.

### Spending policy billing columns (optional)

To charge Cowork credits back to the business, add any of these four columns to
`SpendingPolicyMetadata.csv`, one value per policy. Viva Insights doesn't export them, so you add them by hand,
for example from a finance mapping of policy to cost centre.

| Column | Notes |
|---|---|
| `CostCentre` | The cost centre the policy's credits are charged to. `CostCenter` also works; use one, not both |
| `Department` | The department, for charging by department instead |
| `BillingOwner` | Who approves the charge |
| `ChargeCode` | The code a finance system books the charge to |

- **All four are optional.** A file without them still loads, and the Chargeback page and view then
  show every policy as `(Not assigned)`.
- Column names match as above: case, spaces, `_` and `-` are ignored, so `Cost Centre` and `cost_centre` work.
- A blank `CostCentre` or `Department` shows as `(Not assigned)`. People whose spending policy isn't
  in the file are charged separately: as `(Blank)` on the Power BI page, as `(No policy)` in the Fabric
  App, and as a `(No policy)` row under `(Not assigned)` in the app.
- **A re-export from Viva Insights drops the columns.** Keep your mapping and add them back each time.
- Each person is charged to their current policy for the whole period, so the cost centres add up to
  the tenant total.
- The capacity pack is shared pro rata across the tenant: each cost centre's credits are charged at the
  same prepaid share as the whole tenant, at `PrepaidCreditRate`, and the rest at `CreditRate`. See
  [commercial terms](COMMERCIAL-TERMS.md).

Each path reads them from the file it already loads:

- **Local CSV and the app** read `SpendingPolicyMetadata.csv`.
- **Fabric** carries them into `viva_spending_policy` as `cost_centre`, `department`, `billing_owner`
  and `charge_code` (see the [data dictionary](../2.%20Fabric/docs/DATA-DICTIONARY.md)). The Fabric App reads them from
  the Fabric model.
- **Viva Direct** reads them from the spending policy file it already uses, because the connector has
  no policy table.

### Optional Cowork task categories

The separate `CoworkWeeklyMetrics.csv` export supplies person/week/category/type task counts and
fractional credits. It does not replace `PersonServiceCreditsMetrics.csv`. Put each export in its
own subfolder with its matching `PeopleMetaData.csv`, so newer task metadata cannot displace a
legacy companion. Missing task data leaves the new task page blank; the existing pages are unchanged.
When no task file is supplied, Local CSV retains its original shallowest/newest metadata search
anywhere beneath `DataFolder`, including standalone metadata. The same-folder legacy companion
rule applies only when task files coexist.

See [Cowork tasks](COWORK-TASKS.md) for the actual fields, compatibility rules and provisional
expert-equivalent assumptions. Fabric and Dataverse use the optional `cowork_tasks_weekly` table.
Viva Direct keeps its existing query and uses the optional CSV folder for tasks.

### Spending policies

Configured in **M365 admin center → Copilot → Cost Management → Configuration**.

- **PlanLimit** — the monthly credit budget for everyone on the policy. Exhaust it and the whole
  policy loses access for the rest of the billing month, unless additional usage is allowed.
- **UserLimit** — an optional per-person cap, so one heavy user cannot drain the shared pool.

Roles: **Global** or **Billing Administrator** to set billing methods; **AI** or **License
Administrator** to create policies and limits but *not* change the billing method.
([usage-based-billing-manage-copilot-credits][s1c], updated 2026-07-30)

### What "Cowork" is

Cowork is the agentic service inside Microsoft Copilot that carries out multi-step tasks —
sending mail, scheduling, drafting, deep research, scheduled automations.
([cowork][s1d], updated 2026-07-27)

As of August 2026 the two services under usage-based billing are **Cowork** and **Work IQ API**
([usage-based-billing-overview][s1e], updated 2026-07-30). Microsoft has said more will follow, so
treat `ServiceName` as an open list — Consumption Central groups by whatever values it finds.

---

## 2. Copilot Studio credits

### Where

| | |
|---|---|
| **Portal** | <https://admin.powerplatform.microsoft.com> |
| **Path** | **Licensing** → **Products** → **Copilot Studio** → Summary / Environments / Agents tabs |
| **Role** | Power Platform Administrator, or Environment Admin |

([manage-copilot-studio-messages-capacity][s2a], updated 2026-08-04)

> ⚠️ **Export path not documented by Microsoft.** Microsoft documents the *page* — daily consumption
> trend up to 3 months, per-environment breakdowns, per-agent billed vs non-billable credits — but
> not a CSV export from it.
>
> **What is confirmed:** PPAC is a **CSV download** surface for this data. Look for a **Download** or
> **Export** control on each tab.
>
> **There is an API for part of it.** The Power Platform licensing API returns tenant and per-agent
> consumption, at a *daily* grain the CSV does not have:
>
> ```
> GET https://api.powerplatform.com/licensing/entitlements/MCSMessages/resources
>     ?fromDate=YYYY-MM-DD&toDate=YYYY-MM-DD&api-version=2024-10-01
> ```
>
> `MCSMessages` is the entitlement id for Copilot Credits; the product rename did not change it.
> Two paths use it instead of the CSV: the Fabric notebook
> [`Ingest_Studio_Consumption.ipynb`](../2.%20Fabric/notebooks/Ingest_Studio_Consumption.ipynb) and the
> flows in the archived, unsupported
> [Power Automate + Dataverse](../archive/4.%20Power%20Automate%20%2B%20Dataverse/README.md) route.
> [`Ingest_Studio.ipynb`](../2.%20Fabric/notebooks/Ingest_Studio.ipynb) can also read the daily files
> the installer's [Copilot Studio credits flow](../installer/README.md#copilot-studio-credits-flow)
> saves from it (`READ_API_FILES`, off by default; the installer turns it on with the flow). Each run
> replaces the days and months those files cover, one Delta commit per table, so a failed write leaves
> its table as it was, and older days keep their rows.
>
> **Preview usage reports (opt in).** The installer's
> [reports API preview](../installer/README.md#copilot-studio-usage-reports-preview) adds daily
> `FeatureDetailsPerResource` and `BillingDetailsPerEnvironment` reports alongside the existing
> flow. The first provides product, scenario and billed/non-billed credits by agent or other
> resource; the existing report labels those resources as agents and can include other products.
> Product and resource type are retained in the preview detail table, but resource type is not
> displayed by the existing report. The second provides prepaid and PAYG consumption by environment,
> but has no product field to isolate Studio. Those classifications are different, can use different
> dates and need not reconcile. Non-billed credits do not reveal the reason they
> were not billed. The reports have no per-user rows; the old flow and optional per-user CSV
> remain. Manual exports win on their covered scope. This public-preview route requires a
> delegated Global, Power Platform or Dynamics 365 administrator, is unavailable in sovereign
> clouds, and requires Power Automate Premium. Generation, download, paired OneLake publication
> and Fabric ingestion have been tenant-validated, including a valid empty billing report.
> Desktop has also loaded the downloaded pair into the separate file-backed preview tables;
> existing Studio page visuals do not display those tables. Service semantic-model refresh and
> rendered live report validation remain outstanding.
>
> **The per-user grain has no documented API.** The installer's flow also reads credits per user from
> a licensing API route that isn't documented (`/licensing/entitlements/MCSMessages/users`) and saves
> them as `StudioApiUserDaily_*.csv`. That's best effort: when the route fails, the flow skips it.
> `Ingest_Studio` reads those files only with `READ_API_FILES` on, and looks up each user's UPN in
> Microsoft Graph, because the API names users by Entra object ID. Everywhere else, including Local
> CSV, Viva Direct and Fabric without the flow, the per-user page still needs the manual
> `StudioPerUser.csv` export. Even with the flow, only the export carries the user's email as PPAC
> shows it and the M365 Copilot licence flag.
>
> If you cannot find the export and do not want the API, skip it — the Studio pages stay empty and the
> other two products are unaffected.

### Files and columns

The exports are named `EntitlementConsumption*_MCSMessages*.csv`, sometimes with a `_30` / `_180`
day-window suffix. Consumption Central matches those names first and falls back to a looser pattern, so a
renamed file still works.

> *(Filenames confirmed against
> [StudioLens](https://github.com/Keithland89/StudioLens-for-Copilot-Studio), which reads the same
> PPAC exports for a different report.)*

| Export | File |
|---|---|
| Tenant daily | `EntitlementConsumptionTenantDetailsReport_MCSMessages*.csv` |
| Per agent | `EntitlementConsumptionTenantPerAgentDetailsReport_MCSMessages*.csv` |
| Per user | `EntitlementConsumptionTenantPerUserDetailsReport_MCSMessages*.csv` |

**Tenant daily** — tenant × environment × day.

`BillingPlan Id`, `BillingPlan Name`, `Environment Id`, `Environment Name`, `Capacity Type`,
`Entitled Quantity`, `Prepaid Consumed Quantity`, `Pay as you go Consumed Quantity`, `Usage Date`

**Per agent** — agent totals. **No date column.**

`Agent Name`, `Agent Id`, `Product`, `AI Feature/Billable Feature`, `Billed credit`,
`Non-billed credit`, `Channel`, `Knowledge Sources`, `Tool Used`, `LLM Model`, `Scenario Name`,
`Environment Id`, `Environment Name`

`Product` is exposed as a filter using the export's own values. For example, Microsoft's capacity
documentation names Microsoft 365 Copilot Chat, and sample exports can contain GitHub Copilot.
These are examples, not an exhaustive list or a universal definition of "harness". The non-billed
credit column does not explain why a row was non-billed. Admin policy scopes and precedence are
described in [How to read this dashboard](INTERPRETING.md#recommendations-policies-and-billing-evidence).

**Per user** — user × agent totals. **No date column.**

`User Id`, `User Email`, `Agent Id`, `Agent Name`, `Billable credit used`, `Credits used`,
`M365 Copilot Licensed`

> **On the missing dates:** the per-agent and per-user files appear to be period aggregates for the
> current month-to-date, consistent with PPAC's documented "current month-to-date, the last two full
> months" behaviour. Consumption Central therefore treats them as period totals and does **not** plot them on
> a time axis — only the tenant daily file drives Studio trends. Across all three templates,
> **Fitted from history** uses that dated tenant history once at least **28 calendar days** and
> **7 days with positive consumption** are available. It fits a seven-day-smoothed trend, treats
> missing dates within the observed span as zero usage, and bounds monthly growth to -30%/+30%.
> Shorter or unusable histories still produce an explicitly labelled flat run-rate projection.
> The per-agent and per-user files do not supply an independent dated growth curve.
>
> The [Fabric path](../2.%20Fabric/) works around this by labelling each per-agent and per-user export
> with a snapshot month: the month, in UTC, that its file arrived in `Files/landing/studio/`. PPAC's
> exports are month-to-date, so that's the month the export covers. A newer export in the same month
> updates that month's rows and one saved the next month adds a month, so saving one each month builds
> the history the export itself does not carry. A file left in the folder keeps its own month on later
> runs; it never becomes a later month's snapshot.
>
> **Loading an earlier month's export.** Put it in `Files/landing/studio/backfill/<YYYY-MM>/`, the
> folder for the month it covers: last month's export downloaded on the 1st, for example. A file there
> counts as the folder's month on every run, so there's nothing to move or reset afterwards. SharePoint
> and installer uploads reach `Files/landing/studio/` when the upload router next runs, as the pipeline's
> first step, so a file sent that way counts as the month of that run. One uploaded on a month's last
> day may not be routed until the next month. For that one, as for a backfill, create the folder in the
> Lakehouse and upload the file there. Before writing anything, the run stops and lists the paths if
> `backfill/` holds a file outside a month folder, a folder whose name isn't `YYYY-MM`, or a month later
> than the current one. A folder inside a month folder isn't read, and the run says so. A tenant daily
> export keeps its own dates wherever it sits. The notebook's old `SNAPSHOT_MONTH` setting is retired: a
> run with it still set stops and points to the folder, whether it's set in the settings cell or passed
> to the notebook as a parameter (a pipeline Notebook activity's base parameters, or the arguments of
> `notebookutils.notebook.run`).
>
> **Updating from an earlier version.** Earlier versions gave a per-agent or per-user export the month
> of each run that read it, so an export left in `Files/landing/studio/` was stored again as each later
> month's snapshot in `studio_agent` and `studio_user`. Updating leaves those copies in place, and each
> month that holds one stays covered by an export: the current month too, if an earlier version has
> already run this month with an older export in the folder. With `READ_API_FILES` on, the run prints
> "an export covers this month" for such a month and keeps the licensing API figures out of it. That
> month's own export replaces the copied rows it matches on the table's key: upload it as usual for the
> current month, or put it in `backfill/<YYYY-MM>/` for an earlier one. A copied row it has no match
> for, such as an agent it doesn't list, stays.

> **Several environments, several files.** A tenant can export per environment rather than once for
> the whole tenant. Drop them all in the same folder — they are unioned, and a `source_file` column
> records which is which.

> **Watch the free-text columns.** `Knowledge Sources`, `Scenario Name` and `Agent Name` can contain
> commas or line breaks. The Fabric ingester parses with `multiLine` and quote-escaping for exactly
> this reason; anything else reading these files should do the same, or one such value will silently
> shift every column after it on that row.

---

## 3. GitHub Copilot AI credits

Fully documented by GitHub — this is the most reliable of the three.

### Where

| | |
|---|---|
| **Portal** | `https://github.com/enterprises/<slug>/settings/billing` |
| **Path** | Enterprise → **Billing &amp; Licensing** → Usage → **AI usage** → **Get usage report** |
| **Role** | Enterprise owner or billing manager (org owners can download but not view per-user in the UI) |

Choose a date range of **up to 31 days**, click **Email me the report**, and GitHub mails a download
link to your primary account email. The link is valid for **24 hours**.
([view-product-license-use][s3a])

### Columns

`date`, `product`, `sku`, `model`, `quantity`, `unit_type`, `applied_cost_per_quantity`,
`gross_amount`, `discount_amount`, `net_amount`, `username`, `organization`, `repository`,
`cost_center_name` ([billing-reports][s3b])

The app uses this report for per-user, model and billed-amount detail. Viva Insights also has a
reference dashboard with GitHub credit/adoption and model-use insights, but its Consumption
Dashboard export cannot export GitHub metrics. The Viva dashboard has separate role/privacy
requirements and its figures are reference-only. See Microsoft's [Viva export
limitations](https://learn.microsoft.com/en-us/viva/insights/org-team-insights/export-ai-cost-metrics)
and [dashboard notes](https://learn.microsoft.com/en-us/viva/insights/org-team-insights/ai-cost-dashboard).

> ⚠️ Real exports also carry `total_monthly_quota`, `aic_quantity` and `aic_gross_amount`, which are
> **not** in the published reference. They are likely newer additions. Consumption Central reads them where
> present and does not fail when they are absent.

### API — yes, and better than expected

There **are** dedicated AI-credit endpoints, separate from the general billing usage endpoint:

```
GET /enterprises/{enterprise}/settings/billing/ai_credit/usage
GET /enterprises/{enterprise}/settings/billing/premium_request/usage
```

Organisation equivalents exist at `/organizations/{org}/settings/billing/...`.

| | |
|---|---|
| **Filters** | `year`, `month`, `day`, `organization`, `user`, `model`, `product`, `cost_center_id` |
| **History** | **24 months** — far beyond the 31-day web report |
| **Returns per item** | `product`, `sku`, `model`, `unitType`, `pricePerUnit`, `grossQuantity`, `grossAmount`, `discountQuantity`, `discountAmount`, `netQuantity`, `netAmount` |
| **Auth** | **Classic PAT only** — fine-grained PATs are *not* supported |
| **Scope** | `read:enterprise` or `manage_billing:copilot`; enterprise admin or billing manager |
| **Rate limit** | 5,000 req/hr (PAT), 15,000 (GitHub App) |

**The one structural catch:** `user` is a *request filter*, not a field on each row. The response tells
you what a user consumed but does not name them. To build a per-developer view you enumerate seats
first, then loop:

```
GET /enterprises/{e}/copilot/billing/seats           → every licensed user
GET .../ai_credit/usage?user={login}&year=Y&month=M  → once per user, tag rows with {login}
```

At 500 developers that is 500 calls a day — comfortably inside the rate limit.

**Three columns the API cannot give you:** `total_monthly_quota`, `aic_quantity` and
`aic_gross_amount` are in the CSV but not in the API schema (they are undocumented in the CSV
reference too). `repository` is also absent from the AI-credit schema. If you need those, the web
download stays necessary.

> ⚠️ **Not the Copilot Metrics API.** `/copilot/metrics/reports/*` is a different family —
> engagement and productivity, not billing. It does expose `ai_credits_used`, but GitHub documents
> that as *"for consumption analysis, not invoicing totals"*. It carries no gross/discount/net
> amounts. Don't build a cost dashboard on it.

> ⚠️ **A different limitation is often misquoted.** The billing docs say the **detailed usage
> report** is *"available only through the GitHub web interface and cannot be obtained via the REST
> API `/usage` endpoint"*. That is about the general metered-billing report and the general
> `/usage` endpoint — **not** about the AI-credit endpoints above. The AI-credit endpoints are the
> programmatic route.

There is **no way to trigger the emailed report programmatically** — no endpoint, no webhook, no
scheduled blob export. Automation means the API route, not the CSV route.

**([billing/usage reference][s3d], [automate usage reporting][s3e], checked 2026-08-04)**

### Seats and the allowance

You also need a seat list, as `GitHubUserMap.csv`:

`username`, `userPrincipalName`, `displayName`, `plan`, `included_credits`

`plan` must read `Copilot Business` or `Copilot Enterprise` — the seat-price measure keys on it.
`userPrincipalName` is what joins a GitHub user to the Entra org file, so department breakdowns
depend on it.

**Included allowances** ([usage-based-billing-for-organizations-and-enterprises][s3c]):

| Plan | Promotional (1 Jun – 1 Sep 2026) | Standard (from 1 Sep 2026) |
|---|---|---|
| Copilot Business | 3,000 | **1,900** |
| Copilot Enterprise | 7,000 | **3,900** |

Four things worth knowing, all confirmed:

- 1 AI credit = **$0.01**
- Credits are **pooled across the enterprise**, not reserved per person. There is no such thing as an
  individual developer being over their limit — only the pool can be over.
- Included credits **do not roll over**; they reset at 00:00 UTC on the 1st.
- **Code completions and next-edit suggestions are never billed** and never appear in this export.
  A developer can be highly active and consume zero credits.

---

## 4. Azure AI Foundry

**Azure data can be collected without manual downloads.** Cost Management supplies recorded
resource/meter cost and usage quantities; Azure Monitor supplies operational metrics.
These are separate API calls. A Power BI refresh reads the resulting files or tables:
it does not execute the collector.

### Automated setup and template compatibility

| Shipped template | Collection route | What the template actually reads |
|---|---|---|
| **Local CSV** | Schedule [`pull_azure_ai.py`](../1.%20Local%20CSV/pull_azure_ai.py) | `DataFolder\AzureAiSpendDaily.csv` and `DataFolder\AzureAiTokensDaily.csv` |
| **Fabric** | Schedule [`Ingest_Azure_AI.ipynb`](../2.%20Fabric/notebooks/Ingest_Azure_AI.ipynb) | `dbo.azure_ai_spend` and `dbo.azure_ai_tokens` through the Lakehouse SQL analytics endpoint, plus the three Azure page tables below |
| **Viva Direct** | Same Python collector as Local CSV | The same two CSVs in `DataFolder`; the Viva connector does **not** collect Azure data |

Follow the [Azure collection steps](ADVANCED-SETUP.md#automating-azure-collection)
or the [Fabric ingestion steps](ADVANCED-SETUP.md#azure-ingestion-in-fabric).
For Viva Direct, also configure its [optional Azure file source](../3.%20Viva%20Direct/README.md#adding-the-other-products-optional).
Keep the canonical filenames/table names and column headers below.

The shipped templates' saved Power Query definitions accept these collector output contracts.
This is **schema compatibility**, not proof of authentication, Azure collection, gateway access
or a successful refresh in your tenant. Complete the
[Azure acceptance checks](TESTING.md#azure-automation-acceptance) before enabling unattended refresh.
Missing optional files/tables and a failed collection are not the same thing: monitor the
collection job and freshness, even when Power BI shows no error.

The local script also produces `AzureAiDeployments.csv` for inventory inspection.
**None of the three shipped templates loads that file.**

The Azure pages (**9. Azure: Spend & Consumption**, **10. Azure: Capacity & Health** and
**10.1. Billing: Reconciliation**) read three further tables: whole-solution spend, deployment
health and billing reconciliation. On Fabric, `Ingest_Azure_AI` writes them as
`azure_solution_spend`, `azure_deployment_health` and `azure_billing_reconciliation`, on a
best-effort basis: if one of those sections fails, its write included, the run logs a warning and
leaves that table as it was. The Python collector does not produce these tables. The notebook also
writes Copilot Studio and Cowork pay-as-you-go to `copilot_payg_spend`, which no template reads
yet. Columns: [data dictionary](../2.%20Fabric/docs/DATA-DICTIONARY.md#azure-tables).

### Important limits of the shipped Azure page

- Collection uses **ActualCost** and the existing AI-service allowlist, not all Azure spend
  or an Actual/Amortized selector. Supporting infrastructure such as Storage and networking
  is not a complete solution-cost view here.
- `[Foundry Cost]` filters specifically to `ServiceName = "Foundry Models"`. The collectors
  can also return legacy/other AI services and Studio billing rows; these are not all
  included in that card. Do not relabel service names merely to force them into its total.
- `[Foundry Tokens (M)]` converts each billing row by its meter's name, because Azure bills
  older token meters per 1K tokens and newer ones per 1M (their names say `1M Tokens`).
  Per-1K quantities are divided by 1,000, and meters that aren't tokens (pages, images,
  provisioned hours) are left out. A token meter whose name doesn't say `Token` would be
  left out too, so check the meter names in your feed.
  **`[Foundry Cost per 1M Tokens]` divides all Foundry cost by that count**, including the cost
  of meters that aren't tokens. Filter to token meters before reading it as a per-million-token rate.
- Costs have **no currency conversion**. Keep each report's Azure feed in one currency,
  or explicitly filter the model to one currency before aggregating; do not combine
  currencies because a visual happens to display a dollar symbol.
- Monitor input/output counts are distinct from billed quantities. The model's
  `[Total Tokens]` adds input and output families, not the standalone `TotalTokens` metric.
  Do not combine current and legacy aliases for the same measurements: the shipped DAX
  accepts both names and would sum duplicates.
- Tags are read from current resource inventory, not reconstructed historically.
  Missing department tags remain blank; the API cannot infer ownership or per-user cost.
  `ResourceId` and `MeterCategory` are present in the spend output but not retained in
  the shipped model, so keep subscriptions with colliding resource names in separate feeds/models.

Spend and Monitor data can arrive at different times and cover different available histories.
Start with a short window, reconcile the same dates, service filters and currency in Azure,
then increase the collection window. The Python collector and the Fabric notebook both replace
only their window and keep older rows, so history builds up from run to run.

### Where — spend

| | |
|---|---|
| **Portal** | <https://portal.azure.com> |
| **Path** | **Cost Management** → **Cost analysis** → view as **Table** → **Download** |
| **Role** | Cost Management Reader on the subscription |

Group by **Service name**, **Meter** and **Resource**, set granularity to **Daily**, and pick your date
range. Export as CSV. Or schedule it: **Cost Management** → **Exports** → daily to a storage account.

> **Inspect the service names in your own subscription.** `Foundry Models` was observed in the
> original live cost data; legacy services can have other names. The shipped Foundry cost
> measure filters to `Foundry Models`, even though collection supports several AI service names.

> ⚠️ **The dimension is `Meter`, not `MeterName`.** The Cost Management UI and the older API reference
> disagree; the export column is `Meter`. Consumption Central accepts either.

> **Copilot Studio pay-as-you-go can appear under `Microsoft Copilot Studio`.** Compare the
> recorded cost and quantity with consumption estimates using the same period, currency and
> billing scope. Cost Management data can lag or be adjusted; it is not itself a final invoice.
> A difference can reflect timing, scope, discounts or a rate assumption, not just a wrong parameter.

### Columns — `AzureAiSpendDaily.csv`

`UsageDate`, `ServiceName`, `MeterCategory`, `Meter`, `ResourceId`, `ResourceName`, `ResourceGroup`,
`Cost`, `UsageQuantity`, `Currency`, `DepartmentTag`

`DepartmentTag` is optional and comes from an Azure resource tag — whatever you use to attribute
resources to teams. Tag your Foundry resources and the Foundry page can break spend down by department.
Leave it empty and everything else still works.

Model name and token direction are **parsed from `Meter`**, so you do not need to supply them. When
a meter has no recognizable token-direction marker, the model is shown as `Not identified`; the
original meter text remains visible in its own column rather than being presented as a model.
The app's Spend view shows model/meter and service costs from this raw export, scoped by the selected
service and currency. Subscription and application filters apply to the separate Azure solution
spend source, which does not include model names; they do not scope the raw meter table.

<details>
<summary>How the meter name is parsed into <code>Model</code> and <code>TokenDirection</code></summary>

Azure abbreviates the token direction inconsistently between meters, and the abbreviations change
as new models are onboarded. Consumption Central accepts all the spellings seen so far:

| `TokenDirection` | Matched from the meter name |
|---|---|
| `Input` | `input`, `inpt` anywhere; `inp` as a whole word |
| `Output` | `output`, `outpt` anywhere; `opt`, `outp` as whole words |
| `Cached` | `cach` anywhere; `cd`, `cchd` as whole words |
| `Other` | anything else — e.g. `Pay As You Go Copilot Credit`, which is not a token meter |

So `GPT 4.1 Inpt Glbl 1M Tokens` and `5.4 inp Gl 1M Tokens` both resolve to `Input`.

Two rules matter if you are extending this:

- **The short forms match whole words only.** `opt` also sits inside *optimized* and *copilot*, and
  `cd` inside *cdn*, so matching them as substrings would mislabel unrelated meters. The long forms
  are distinctive enough to match anywhere.
- **Cached wins.** A cached meter names the direction too (`GPT 4o Cached Input Tokens`), and cached
  input is priced separately from fresh input, so the cache marker is tested first.

`Model` is whatever precedes the first direction word — `5.4 cd inp Gl 1M Tokens` → `5.4`. A meter
with no recognized direction word is shown as `Not identified`; its full original value remains in
the Meter column.

Hitting a meter spelling that lands in `Other`? Please
[open an issue](https://github.com/microsoft/ConsumptionCentral-for-Microsoft-Copilot/issues) with the
meter string — the list above is only as good as the exports we have seen.

</details>

### Where — tokens and utilisation *(optional)*

| | |
|---|---|
| **Portal** | Azure Portal → your Azure AI Foundry resource → **Monitoring** → **Metrics** |
| **Role** | Monitoring Reader |

Chart `InputTokens`, `OutputTokens` and `ProvisionedUtilization`, split by **Deployment**, daily, then
**Download to Excel**. Or via CLI:

```bash
az monitor metrics list \
  --resource <resource-id> \
  --metric InputTokens OutputTokens ProvisionedUtilization \
  --interval P1D --start-time 2026-05-01 --end-time 2026-08-01 \
  --output tsv
```

> ⚠️ **Metric names changed, and both sets may be live at once.** Older material says
> `ProcessedPromptTokens`, `GeneratedTokens` and `AzureOpenAIProvisionedManagedUtilizationV2`; the
> current names are `InputTokens`, `OutputTokens` and `ProvisionedUtilization`. Checked against live
> resources, a single account can publish **both** sets simultaneously. Consumption Central accepts
> either, and `pull_azure_ai.py` asks each resource which it actually has.
>
> Discover metric definitions before requesting data. Unsupported requests can fail or return no
> usable series. Keep a reported numeric zero, but never convert missing/null telemetry into zero.

> **Validation boundary:** the original investigation observed both naming families, but did not
> establish nonzero deployment-level telemetry in that tenant. Revised collection must be tested
> against your resource's definitions and known activity. A successful empty response alone does
> not prove that there was no traffic.

### Columns — `AzureAiTokensDaily.csv`

`Date`, `ResourceName`, `ResourceGroup`, `Deployment`, `Metric`, `Value`

Long format, one row per metric per day. `Metric` holds the metric name; `Value` holds the number.

### What provisioned utilisation is worth

PTU capacity is paid for whether it is used or not, so idle provisioned throughput is the Azure
equivalent of an unassigned GitHub Copilot seat: real money, invisible on a spend chart, and
recoverable. The Foundry page calls it out below 30%.

If you have no provisioned deployment, utilisation may be absent; token/request metrics can
still be useful. Missing telemetry is not proof that provisioned capacity does not exist.

---

## 5. Org attributes — Microsoft Entra *(optional)*

Without this file every page still works, but you lose department, cost-centre and business-unit
breakdowns. That is most of the chargeback story, so it is worth the effort.

### Where

| | |
|---|---|
| **Portal** | <https://entra.microsoft.com> |
| **Path** | **Microsoft Entra ID** → **Users** → **All users** → **Download users** |
| **Role** | None special — standard users can download the list |

([users-bulk-download][s4a], updated 2026-03-25)

### The catch: not every attribute is standard

| Attribute | Available? |
|---|---|
| `userPrincipalName`, `displayName`, `jobTitle`, `department`, `city`, `country` | ✅ In the standard bulk download |
| `manager` | Standard Entra property, but **not** in the classic download. Use Graph, or the preview download with *Employee org data* selected. |
| `costCenter`, `jobFamily`, `businessUnit` | ❌ **Not standard Entra properties.** Extension attributes, usually populated by an HR sync. Names vary per tenant. |

**Consumption Central does not require any of them.** The org loader recognises a range of spellings, carries
through anything it does not recognise, and creates any expected-but-missing column as empty — so one
absent attribute cannot break the Group By control or any measure that groups by org.

### Getting manager as well

```powershell
Connect-MgGraph -Scopes "User.Read.All"

Get-MgUser -All -Property "userPrincipalName,displayName,department,jobTitle,city,country" -ExpandProperty Manager |
  Select-Object userPrincipalName, displayName, department, jobTitle, city, country,
    @{ N = 'manager'; E = { $_.Manager.AdditionalProperties.userPrincipalName } } |
  Export-Csv -Path "entra_org.csv" -NoTypeInformation -Encoding UTF8
```

For `costCenter` / `jobFamily` / `businessUnit` you need your tenant's own extension attribute names
— ask whoever owns the HR sync, then add them to `-Property` and `Select-Object`. They often live in
`onPremisesExtensionAttributes`.

---

## What happens when something is missing

Consumption Central is built to degrade rather than break:

| Missing | Effect |
|---|---|
| Org file | Pages work; Group By offers fewer attributes; no department breakdown |
| One org column | That attribute disappears from Group By. Nothing else changes. |
| Studio files | Studio pages empty. Cowork and GitHub unaffected. |
| Azure AI spend file | Foundry page empty. Others unaffected. |
| Azure AI tokens file | Foundry cost still works; token and PTU visuals empty. |
| GitHub files | GitHub pages empty. Others unaffected. |
| `PeopleMetaData` / `PersonPolicyMap` | Roster is derived from the metrics file instead — see below |
| Cowork metrics file | Cowork pages empty. This is the one file worth having. |

**On the derived roster.** When the map files are absent — normal for an identified export — the seat
roster is built from the metrics file. That roster can only see people who **consumed something**. A
seat holder with no usage at all has no row in the metrics file and so will not be counted. Seat
counts and allowance totals are therefore **usage-based rather than entitlement-based** on that path.
If you need the full entitled roster, supply the map files from a de-identified export.

---

## Sources

[s1a]: https://learn.microsoft.com/en-us/viva/insights/advanced/admin/manage-settings-copilot-dashboard
[s1b]: https://learn.microsoft.com/en-us/viva/insights/org-team-insights/export-copilot-metrics
[s1c]: https://learn.microsoft.com/en-us/microsoft-365/copilot/usage-based-billing-manage-copilot-credits
[s1d]: https://learn.microsoft.com/en-us/microsoft-365/copilot/cowork/
[s1e]: https://learn.microsoft.com/en-us/microsoft-365/copilot/usage-based-billing-overview-copilot-credits
[s1f]: https://learn.microsoft.com/en-us/viva/insights/advanced/analyst/export-query-data-microsoft-fabric
[s1g]: https://learn.microsoft.com/en-us/viva/insights/identification-copilot-analytics
[s2a]: https://learn.microsoft.com/en-us/power-platform/admin/manage-copilot-studio-messages-capacity
[s3a]: https://docs.github.com/en/billing/how-tos/products/view-productlicense-use
[s3b]: https://docs.github.com/en/billing/reference/billing-reports
[s3c]: https://docs.github.com/en/copilot/concepts/billing/usage-based-billing-for-organizations-and-enterprises
[s3d]: https://docs.github.com/en/enterprise-cloud@latest/rest/billing/usage
[s3e]: https://docs.github.com/en/enterprise-cloud@latest/billing/tutorials/automate-usage-reporting
[s4a]: https://learn.microsoft.com/en-us/entra/identity/users/users-bulk-download

| # | Source | Checked |
|---|---|---|
| s1a | [Manage Copilot Dashboard settings][s1a] | 2026-08-03 |
| s1b | [Export Copilot metrics][s1b] | 2026-08-03 |
| s1c | [Manage Copilot Credits][s1c] | 2026-07-30 |
| s1d | [Microsoft 365 Copilot Cowork][s1d] | 2026-07-27 |
| s1e | [Usage-based billing overview][s1e] | 2026-07-30 |
| s1f | [Export query data to Microsoft Fabric][s1f] | 2026-03-06 |
| s1g | [Identification in Copilot Analytics][s1g] | 2026-08-03 |
| s2a | [Manage Copilot Studio capacity][s2a] | 2026-08-04 |
| s3a | [View product and license use][s3a] | 2026-08-04 |
| s3b | [Billing reports reference][s3b] | 2026-08-04 |
| s3c | [Usage-based billing for orgs and enterprises][s3c] | 2026-08-04 |
| s3d | [REST billing usage endpoints][s3d] | 2026-08-04 |
| s3e | [Automate usage reporting][s3e] | 2026-08-04 |
| s4a | [Bulk download users][s4a] | 2026-03-25 |

Preview features move. If a click-path here does not match what you see, the portal is right and this
document is stale — please open an issue.
