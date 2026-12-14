# Data dictionary

The Delta table contracts Consumption Central reads, and what each column means.

If you build your own pipeline instead of using the notebooks, match this and the template works
unchanged. The tables are deliberately close to the source exports — renamed to `snake_case` and
typed, but not reshaped — so you can compare a table against the CSV it came from without a
translation step.

**Every table is optional.** A missing table is a supported state: the pages for that product come
up empty and every other page is unaffected. A customer with GitHub Copilot but no Copilot Studio
loads the same template and simply sees no Studio pages populated. Nothing needs commenting out.

Every table also carries **`_loaded_at`** (timestamp), written by the ingester. Not used by the
report; useful when a number looks wrong and you need to know when it arrived. The exceptions are
[`copilot_org_data`](#copilot_org_data), which is replaced whole on every run, the
[Azure tables](#azure-tables) and the [Graph credit tables](#graph-copilot-credit-tables).

---

## `viva_credits_weekly`

Cowork and Work IQ credit consumption. **One row per person × service × policy × week.** Absent it,
the Cowork pages are empty and the rest of the report is unaffected.

| Column | Type | Notes |
|---|---|---|
| `person_id` | string | **Join key.** The real UPN on an identified export, the hashed ID on a de-identified one. |
| `user_principal_name` | string | Identified exports only; null otherwise |
| `entra_id` | string | Identified exports only |
| `people_historical_id` | string | De-identified exports only; joins to the person map |
| `service_id` | string | |
| `service_name` | string | `Cowork` or `Work IQ API`. Treat as an open list — Microsoft is adding services. |
| `spending_policy_id` | string | All-zero GUID = usage recorded outside any policy window |
| `metric_date` | date | Week start |
| `session_count` | int | |
| `spending_policy_limit` | long | The policy's monthly pool, carried inline on every row |
| `credits_used` | double | |
| `user_limit` | long | Per-person cap, where the policy sets one |

**Merge key:** `person_id`, `service_id`, `spending_policy_id`, `metric_date`.

All four are needed. A person can hold rows under two policies in the same week — their own, and the
all-zero GUID for usage outside a policy window — and dropping the policy from the key would collapse
those into one and lose credits.

**Sources.** `Ingest_Viva_Consumption` loads this from the CSV exports in `Files/landing/viva`, from
`viva_credits_dataflow`, or both. `viva_credits_dataflow` is the staging table a Dataflow Gen2 writes
from the live Viva query, with the export's own column names; the report never reads it directly. For
the weeks it covers it replaces the CSV rows, because it is the fresher copy.

---

<a id="cowork_tasks_weekly"></a>

## `cowork_tasks_weekly`

Optional **person x week x category x initiation-type** fact. Independent of `viva_credits_weekly`;
do not union its credits into consumption billing or infer service/policy attributes.
The task page can work when no legacy consumption table exists.

| Column | Type | Notes |
|---|---|---|
| `person_id` | string | Required normalized person key; UPN accepted as fallback when supplied |
| `user_principal_name` | string | Optional; never infer one from anonymous IDs |
| `metric_date` | date | Required week-start date |
| `task_category` | string | Optional open category list; missing maps to `Not supplied` |
| `task_type` | string | Optional initiation type; not completion status |
| `credits_used` | double | Optional fractional credits; null means missing, not zero |
| `task_count` | long | Required finite nonnegative whole reported count |
| `people_historical_id` | string | Optional historical metadata key |
| `organization` | string | Optional historical task organization |
| `function_type` | string | Optional historical function |
| `is_copilot_licensed` | boolean | Optional licence flag |
| `category_key`, `type_key` | string | Lowercase normalized labels used by the notebook merge; model derives these if absent |

**Merge key:** `person_id`, `metric_date`, `category_key`, `type_key`. Inline metadata is enriched
only from the task export's own companion directory. Identical duplicates collapse; conflicting
observations or metadata keys fail before the merge. Missing or empty input never deletes history.
The source notebook preserves fractional precision using the existing double-precision credit
convention rather than rounding to integer credits or fixed four-decimal currency.

See [Cowork task inputs and assumptions](../../docs/COWORK-TASKS.md).

---

<a id="viva_spending_policy"></a>

## `viva_spending_policy`

Policy names and limits. One row per policy. Optional: without it, policies show as GUIDs but
pricing is unaffected, because the limits already travel inline on the metrics rows.

| Column | Type | Notes |
|---|---|---|
| `spending_policy_id` | string | |
| `name` | string | `(Unassigned)` for the all-zero GUID row, which has no name in the export |
| `plan_limit` | long | Monthly credit budget for the whole policy |
| `user_limit` | long | Optional per-person cap within it |
| `included_services` | string | e.g. `Cowork;WorkIQ` |
| `cost_centre` | string | Optional `CostCentre` column (`CostCenter` also accepted). Null when blank or missing; the Chargeback page shows `(Not assigned)` |
| `department` | string | Optional `Department` column. Null when blank or missing; shown as `(Not assigned)` |
| `billing_owner` | string | Optional `BillingOwner` column: who approves the charge |
| `charge_code` | string | Optional `ChargeCode` column: the finance code the charge is booked to |

The four billing columns are added to the spending policy file by hand, so a fresh Viva export
doesn't have them; re-add them after each export. Header matching ignores case, spaces, `_` and `-`.
See [Spending policy billing columns](../../docs/DATA-SOURCES.md#spending-policy-billing-columns-optional).

**Load:** full replace. Small and slow-moving.

---

## `studio_tenant_daily`

Copilot Studio consumption. One row per environment × billing plan × capacity type × day. This is
the dated Studio table Consumption Central plots over time.

| Column | Type | Notes |
|---|---|---|
| `billing_plan_id` | string | Export plan ID; the legacy API uses an all-zero GUID. Preview report rows use the reported entitlement or billing policy ID, when present. |
| `billing_plan_name` | string | Often blank; preview rows use `Power Platform reports API` |
| `environment_id` | string | |
| `environment_name` | string | |
| `capacity_type` | string | e.g. `MCSMessages` |
| `source_file` | string | Export lineage, or `ppac-api` / `ppac-api-users` for API-derived rows |
| `entitled_quantity` | double | Prepaid entitlement |
| `prepaid_consumed` | double | Prepaid consumption; estimated for the legacy API |
| `payg_consumed` | double | Pay-as-you-go consumption; estimated for the legacy API |
| `usage_date` | date | Parsed from the export's usage date or the preview billing report's billed date |

**Key:** `usage_date`, `environment_id`, `billing_plan_id`, `capacity_type`. Each run writes the days
its exports cover in one Delta commit: an export row replaces the stored row with its key, other rows
on those days stay, and where two files share a key the newer file wins.

> **Licensing API files (optional, off by default).** With `READ_API_FILES = True`, `Ingest_Studio`
> also reads daily files a Power Automate flow saves from the Power Platform licensing API. It keeps
> them in `studio_agent_daily` and `studio_user_daily`, which the report does not read, and rolls
> them up into this table, `studio_agent` and `studio_user` with `source_file = 'ppac-api'`, or
> `'ppac-api-users'` for days summed from the per-user file alone. An export always wins where it
> covers the same day and environment, or the same month for agents and users. Each run replaces the
> API rows for the days and months its files cover, in one Delta commit per table: a failed write
> leaves the table as it was, and days and months the files don't cover keep their rows. The
> `'ppac-api-users'` rows are rebuilt on every run. Their funding split is estimated from billed
> credits; non-billed credits are not assigned to either funding category because their reason and
> funding are not reported. They remain in the user consumption tables.
>
> **Usage reports preview (separate opt-in).** A completed report pair replaces API rows in its
> date window, preserving manual export precedence and older history. The billing report supplies
> prepaid and PAYG amounts rather than the legacy flow's estimated split. The feature report
> retains `product`, `resource_type`, optional `harness_type` and `scenario_name` in versioned `studio_report_agent_daily`
> rows. Existing detail tables gain the optional harness column in the same atomic write, with
> older rows retaining null for metadata their report did not supply. The
> report-facing monthly agent table is rebuilt from the prevailing preview and legacy
> daily rows. It retains product but does not expose resource or harness type. Missing types stay
> null; they are not inferred from product or resource name. Preview rows can be for other
> products and resources, not only Studio agents; the existing report labels them as agents. The
> billing report has no product dimension, so its totals cannot be isolated to Studio. Preview
> reports do not supply user rows. Header-only billing reports are valid: resource credits can
> be present with no tenant billing rows. Report generation, download and paired OneLake
> publication have been tenant-validated; the APIs remain preview/beta.

---

## `studio_agent`

Per-agent consumption. Preview reports can also contain other resource types; their resource IDs
and names populate the existing agent fields. **The export carries no date** — it is a month-to-date
aggregate — so the ingester labels each export with a `snapshot_month` and keys on it.

| Column | Type | Notes |
|---|---|---|
| `snapshot_month` | date | Added by the ingester: the first of the month, in UTC, that the export's file arrived in `Files/landing/studio/`, or its `backfill/<YYYY-MM>/` folder's month. A file with no modification time counts as the month of the run. |
| `agent_name` | string | Preview: reported resource name, not necessarily an agent |
| `agent_id` | string | Preview: reported resource ID, not necessarily an agent |
| `product` | string | e.g. `Copilot Studio` |
| `billable_feature` | string | From `AI Feature/Billable Feature` |
| `billed_credit` | double | Chargeable |
| `non_billed_credit` | double | Not billed; the source does not identify the reason |
| `channel` | string | e.g. `M365 Copilot` |
| `knowledge_sources` | string | |
| `tool_used` | string | |
| `llm_model` | string | |
| `scenario_name` | string | |
| `environment_id` | string | |
| `environment_name` | string | |
| `source_file` | string | Export lineage, or `ppac-api` for API-derived monthly rows |

**Export key:** `snapshot_month`, `agent_id`, `billable_feature`, `channel`, `environment_id`.
The export replaces API rows for its whole month, including preview days later than the export.
API-derived monthly rows also retain product and scenario when aggregating preview data.

> **Names or IDs can be blank.** The preview report's descriptive fields and IDs can be absent;
> the ingester retains those rows without inventing identities. Slicers can only show values the
> source provides.

> **Read these as cumulative, not incremental.** Two snapshots in the same month show growth to date,
> not new consumption. Consumption Central therefore treats them as period totals and never plots them on a
> time axis — which is also why the Studio forecast extends a daily run rate rather than fitting a
> curve.
>
> **The template reads the LATEST `snapshot_month` only.** Once exports from two months are loaded, an
> agent has a row for each month; summing them would multiply that agent's credits by the number of
> months loaded, and each of those rows is already a month-to-date total. The history is kept
> because it is worth having, not because the report adds it up.

---

## `studio_user`

Per-user consumption. Same no-date caveat as `studio_agent`.

| Column | Type | Notes |
|---|---|---|
| `snapshot_month` | date | Added by the ingester, as for `studio_agent` |
| `user_id` | string | |
| `user_email` | string | Lowercased. **Joins to `org_attributes.user_principal_name`.** |
| `agent_id` | string | |
| `agent_name` | string | |
| `billable_credit_used` | double | |
| `credits_used` | double | |
| `m365_copilot_licensed` | boolean | Parsed from the export's text |
| `source_file` | string | Lineage |

**Key:** `snapshot_month`, `user_id`, `agent_id`, written as `studio_agent` is.

> **This need not match the tenant total.** User reports can omit consumption with no associated
> user, and total user credits can include non-billed credits. Tenant funding and user figures use
> different classifications, sources and dates, so their difference is not a measure of unassigned
> usage.

---

## `github_ai_usage`

GitHub Copilot AI credit consumption. Person × day, further split by SKU and model.

| Column | Type | Notes |
|---|---|---|
| `usage_date` | date | UTC |
| `username` | string | GitHub login, lowercased |
| `product` | string | e.g. `copilot` |
| `sku` | string | e.g. `coding_agent_ai_credit` |
| `model` | string | e.g. `claude-sonnet-4` |
| `quantity` | double | |
| `unit_type` | string | e.g. `ai-credits` |
| `applied_cost_per_quantity` | double | $0.01 per credit at publication |
| `gross_amount` | double | Before the included allowance |
| `discount_amount` | double | Absorbed by the allowance |
| `net_amount` | double | **What you actually pay** |
| `total_monthly_quota` | double | CSV only — absent from the API |
| `organization` | string | |
| `repository` | string | CSV only — absent from the AI-credit API |
| `cost_center_name` | string | Where cost centres are configured |

**Merge key:** `usage_date`, `username`, `sku`, `model`, `repository` (CSV) or
`usage_date`, `username`, `sku`, `model` (API — no repository).

> **Code completions never appear here.** They are unlimited on every paid plan and are not billed,
> so a highly active developer can consume zero credits. This table is spend, not activity.

---

## `github_user_map`

GitHub seats. One row per developer. Needed for seat cost, which is usually the larger half of the
GitHub bill.

| Column | Type | Notes |
|---|---|---|
| `username` | string | GitHub login, lowercased. Joins to `github_ai_usage`. |
| `user_principal_name` | string | **Joins to `org_attributes`.** GitHub does not know this — see below. |
| `display_name` | string | |
| `plan` | string | Must read exactly `Copilot Business` or `Copilot Enterprise` |
| `included_credits` | long | Per-seat monthly allowance |

**Load:** full replace. Current state — someone who moved plan should appear once, on the current one.

> **`plan` must match exactly.** The seat-price measure keys on the string, so an unexpected spelling
> silently prices everyone as Business. Both ingesters warn if they see anything else.
>
> **`user_principal_name` is not something GitHub holds.** If your enterprise uses SAML SSO,
> `GET /enterprises/{e}/consumed-licenses` returns `saml_name_id`, which is usually the UPN — the API
> notebook does this automatically. Otherwise maintain a mapping table. Do not guess from the email
> pattern: it is wrong often enough to misattribute cost to the wrong department, which is worse than
> having no department at all.

---

## `org_attributes`

Department, cost centre and so on. One row per person. Optional, but it is what turns consumption
into chargeback.

| Column | Type | Standard Entra? |
|---|---|---|
| `user_principal_name` | string | ✅ **Join key**, lowercased and trimmed |
| `display_name` | string | ✅ |
| `department` | string | ✅ |
| `job_title` | string | ✅ |
| `job_family` | string | ❌ Extension attribute |
| `city` | string | ✅ |
| `country` | string | ✅ |
| `cost_center` | string | ❌ Extension attribute |
| `manager` | string | ⚠️ Standard property, but not in the classic bulk download |
| `business_unit` | string | ❌ Extension attribute |

**Load:** full replace. Current state, not history — someone who changed department should appear
once, in their new one.

> **Any of these may be absent** and the ingester creates them empty rather than failing. One missing
> attribute costs you that one breakdown and nothing else.
>
> **The join is case- and whitespace-sensitive**, so UPNs are lowercased and trimmed on both sides.
> The Org ingester ends with a match-rate check for exactly this reason — empty department
> breakdowns are nearly always a UPN mismatch rather than a modelling problem.
>
> **On a de-identified Viva export the match rate will be 0%**, and that is expected: hashed person
> IDs cannot match real UPNs. Department breakdowns need an identified export.

---

<a id="copilot_org_data"></a>

## `copilot_org_data`

Every user in Microsoft Entra ID, read through Microsoft Graph by
[`Ingest_Org_Graph`](../notebooks/Ingest_Org_Graph.ipynb). One row per user. An alternative to
`org_attributes` that needs no export: the template reads the first of `copilot_org_data` and
`org_attributes` that has rows, in that order, then keeps only the people on the licensed roster
(or every row, if none match).

| Column | Type | Notes |
|---|---|---|
| `PersonId` | string | UPN, as Entra holds it. A user without one fails the run. |
| `PersonId_Normalized` | string | `PersonId` lowercased and trimmed |
| `displayName` | string | |
| `Department` | string | Department breakdowns leave out people without one |
| `JobTitle` | string | |
| `companyName` | string | |
| `officeLocation` | string | |
| `city` | string | |
| `country` | string | |
| `accountEnabled` | string | `True` or `False`. Disabled accounts are kept. |
| `managerUPN` | string | Blank where no manager is set |

**Load:** full replace on every run. A run that finds no users fails rather than emptying the
table, unless `ALLOW_EMPTY_SNAPSHOT = True`.

> The template matches people on any identifier column it recognises (`PersonId`,
> `PersonId_Normalized`, a UPN or an email column), lowercased and trimmed on both sides.

---

## `commercial_terms`

**Optional, and unlike the others it holds no consumption data at all.** One row, one column per
commercial figure. Where a column is present its value overrides the matching template parameter;
where it is absent, or the table does not exist, the parameter is used. So a customer with a
pipeline gets their real numbers without anyone retyping them, and a customer without one is
unaffected.

The reason to bother: **Azure Cost Management knows the rate you actually pay.** Divide cost by
quantity on the Copilot credit meter and you have the negotiated rate rather than the $0.01 list
price. See [COMMERCIAL-TERMS.md](../../docs/COMMERCIAL-TERMS.md).

| Column | Type | Notes |
| --- | --- | --- |
| `credit_rate` | double | Cost per pay-as-you-go credit. Overrides `CreditRate`. |
| `prepaid_credit_rate` | double | Effective cost per pre-purchased credit. Overrides `PrepaidCreditRate`. |
| `prepaid_credit_balance` | double | Credits bought up front. Overrides `PrepaidCreditBalance`. |
| `github_business_seat` | double | Monthly price per Copilot Business seat. Overrides `GitHubBusinessSeatPrice`. |
| `github_enterprise_seat` | double | Monthly price per Copilot Enterprise seat. Overrides `GitHubEnterpriseSeatPrice`. |

Every column is optional; supply only the ones you know. A one-row table with just `credit_rate` is
a perfectly good use of this.

> **More than one row and only the first is read.** This is a settings table, not a history — if you
> want to keep old rates, keep them somewhere else. Re-pricing history against a rate that changed
> mid-period is a bigger question than this template answers.

---

## Azure tables

[`Ingest_Azure_AI`](../notebooks/Ingest_Azure_AI.ipynb) writes these for one subscription. Each run
reads the last `DAYS` complete UTC days again (90 by default) and replaces only the rows from that
window's first day on. Older rows stay, so history builds up from run to run. `azure_ai_spend`
and `azure_ai_tokens` feed the Foundry figures; their columns are listed in
[Azure ingestion in Fabric](../../docs/ADVANCED-SETUP.md#azure-ingestion-in-fabric). The last three
below are best effort: if a run cannot read their source or write the table, it logs a warning and
leaves the table as it was.

The two monthly tables, `azure_deployment_health` and `azure_billing_reconciliation`, replace whole
months from the first month the window covers in full. When the window starts part-way through a
month, that month's stored rows stay if they were written after it ended; otherwise the run's rows
replace them. A monthly row is complete only for a month that one run reads in full, so keep `DAYS`
at least 30 plus the days between runs (31 for a daily schedule); the default 90 does that with room
to spare.

### `copilot_payg_spend`

Copilot Studio and Cowork credits billed pay-as-you-go to Azure through Power Platform billing
policies. **One row per day × subscription × meter × service tag × currency**, from Cost Management
for `SUBSCRIPTION_ID` and every subscription in `PAYG_SUBSCRIPTION_IDS`. No template reads it yet.

| Column | Type | Notes |
|---|---|---|
| `UsageDate` | date | UTC |
| `SubscriptionId` | string | The subscription billed |
| `Meter` | string | e.g. `Pay As You Go Copilot Credit` |
| `ServiceTag` | string | Azure's `serviceName` tag: `cowork` on Cowork charges, blank on Copilot Studio |
| `Product` | string | `Copilot Studio` or `Cowork`, from the tag; any other tag value passes through |
| `Cost` | double | In `Currency`; nothing is converted |
| `UsageQuantity` | double | Credits, on the credit meter |
| `Currency` | string | |

Billing can lag usage by a day or more. A duplicate grain or an unexpected tag key fails the run
rather than double counting or guessing the product.

### `azure_deployment_health`

Model deployments and how they ran, for the **Azure: Capacity & Health** page. **One row per
deployment per calendar month.** ARM supplies the inventory and Azure Monitor the telemetry. Past
months list the deployments that reported telemetry; the current month lists every deployment, so an
idle one shows as having no telemetry rather than disappearing.

| Column | Type | Notes |
|---|---|---|
| `SnapshotDate` | date | Last day the row covers: the month end, or the last complete day this month |
| `MetricDate` | date | Month end |
| `SubscriptionName` | string | |
| `SubscriptionId` | string | |
| `ResourceId` | string | The AI account, lowercased |
| `DeploymentId` | string | Same value as `DeploymentName` |
| `DeploymentName` | string | |
| `Application` | string | Tag `Application`, `App`, `Solution`, `Workload` or `Project`, on the deployment or else its account |
| `ModelName` | string | |
| `ModelVersion` | string | |
| `SkuName` | string | e.g. `GlobalStandard`, `ProvisionedManaged` |
| `Region` | string | The account's location |
| `PtuCapacity` | double | Provisioned SKUs only. On Standard SKUs capacity is a rate limit, not PTUs, so this is blank. |
| `MeanUtilizationPct` | double | 0–100, the mean of daily averages. Provisioned only. |
| `PeakUtilizationPct` | double | The highest daily maximum. Provisioned only. |
| `Requests` | double | Month total |
| `ServerErrors5xx` | double | Month total of 5xx responses |
| `Throttles429` | double | Month total of 429 responses |
| `MeanLatencyMs` | double | Weighted by daily requests |

Blank telemetry means none was reported, not zero.

### `azure_solution_spend`

What the whole AI solution costs, for the **Azure: Spend & Consumption** page. **One row per day ×
resource × service × currency**, covering the AI services and every other resource in a resource
group that holds an AI account.

| Column | Type | Notes |
|---|---|---|
| `UsageDate` | date | UTC |
| `SubscriptionName` | string | |
| `SubscriptionId` | string | |
| `ResourceId` | string | Lowercased |
| `ResourceName` | string | |
| `ResourceGroup` | string | |
| `Application` | string | Resource tag `Application`, `App`, `Solution`, `Workload` or `Project` |
| `DepartmentTag` | string | The resource's department tag, as in `azure_ai_spend` |
| `ServiceName` | string | Cost Management service |
| `ServiceCategory` | string | `Model` (Foundry Models, Azure OpenAI), `AI service` (the other AI services) or `Supporting` (anything else in those resource groups) |
| `ActualCost` | double | As billed |
| `AmortizedCost` | double | With reservations and prepurchases spread over their term |
| `Currency` | string | |
| `TotalTokensM` | double | Millions of tokens, from Azure Monitor |
| `PaygTokensM` | double | Millions of tokens billed pay-as-you-go, from the token meters |
| `InputPaygCost`, `OutputPaygCost`, `CachedPaygCost` | double | Pay-as-you-go token cost by direction. `Model` rows only. |
| `Requests` | double | From Azure Monitor |
| `SpeechHours`, `DocumentPages`, `Images` | double | Not collected yet; always blank |
| `AllocationStatus` | string | `Tagged` when `Application` or `DepartmentTag` is set, otherwise `Untagged` |
| `PricingModel` | string | `PAYG`, `Provisioned` or `PAYG + Provisioned`, from the meters billed |
| `BillingScope` | string | `Subscription: <name>` |

`TotalTokensM` and `Requests` sit on one row per resource and day, so they can be summed. Usage with
no cost that day gets a zero-cost `Foundry Models` row to carry it.

### `azure_billing_reconciliation`

Estimated against actual AI spend, for the **Billing: Reconciliation** page. **Two rows per month ×
service × pool × currency**: a `UsageEstimate` (metered quantity × the public Azure Retail Prices
list price) and the `AzureActual` it is compared with. List prices exclude negotiated discounts,
credits and reservations, so some variance is expected under an enterprise agreement.

| Column | Type | Notes |
|---|---|---|
| `Period` | string | `yyyy-MM` |
| `PeriodStart` | date | First day of the month, or of the collection window |
| `PeriodEnd` | date | Last day of the month, or the last complete day collected |
| `Product` | string | Cost Management service, e.g. `Foundry Models` |
| `PoolName` | string | `Foundry Provisioned Pool` for provisioned meters, otherwise `Foundry PAYG Pool` |
| `Representation` | string | `UsageEstimate` or `AzureActual` |
| `Amount` | double | Blank on a `UsageEstimate` row when no meter had a list price |
| `Currency` | string | |
| `Status` | string | The same on both rows: `Reconciled` (within 1%), `Variance within tolerance` (within 5%), `Unexplained variance`, or `Unpriced` |
| `EvidenceType` | string | Where `Amount` came from |
| `Notes` | string | Meters priced, cost left unpriced, and the list-price caveat |

Variance is judged on the priced meters only; cost on meters without a list price is stated in
`Notes` instead.

---

## Graph Copilot credit tables

[`Ingest_Copilot_Cost_Management`](../notebooks/Ingest_Copilot_Cost_Management.ipynb) writes these
from the Microsoft Graph Cost Management beta, with app-only access. Each run reads the last `DAYS`
completed UTC days again (14 by default) and replaces daily rows from that window's first day on,
and monthly rows from that day's month on. Older rows stay. The balance is a snapshot and is
replaced whole. Quantities are **credits, not currency**, and `Unit` is always `copilotCredit`. The
four tables overlap at different grains: never add them to each other. See
[Graph Copilot credit aggregates](../../docs/DATA-SOURCES.md#graph-copilot-credit-aggregates-beta)
for permissions and caveats.

### `copilot_cost_service_daily`

**One row per completed UTC day × service.** The template's **Copilot Credit Service** table.

| Column | Type | Notes |
|---|---|---|
| `Date` | date | UTC |
| `ServiceId` | string | The API's governed service, e.g. `cowork` |
| `ConsumedQuantity` | double | Credits |
| `Unit` | string | `copilotCredit` |

### `copilot_cost_funding_monthly`

**One row per calendar month × funding class.** The template's **Copilot Credit Funding** table.
The current month is partial.

| Column | Type | Notes |
|---|---|---|
| `Month` | date | First day of the month |
| `FundingClass` | string | As the API reports it, e.g. prepaid or pay-as-you-go |
| `ConsumedQuantity` | double | Credits |
| `Unit` | string | `copilotCredit` |
| `LatestSourceDateTime` | string | Latest source timestamp from the record's data status; empty when absent |

### `copilot_cost_balance`

**One row per billing method**, as of the run. The template's **Copilot Credit Balance** table.

| Column | Type | Notes |
|---|---|---|
| `AsOfUTC` | string | When the run took the snapshot |
| `BillingMethod` | string | |
| `PurchasedQuantity` | double | Credits; null when the API omits it |
| `ConsumedQuantity` | double | Credits |
| `RemainingQuantity` | double | Credits; null when the API omits it |
| `Unit` | string | `copilotCredit` |
| `LastModifiedDateTime` | string | From the record's data status; empty when absent |

### `copilot_cost_user_service_daily`

**One row per completed UTC day × user × service.** The template's **Copilot Credit User Service**
table, which feeds `VivaCreditMetrics` and so the Cowork and Work IQ pages from its first completed
Sunday–Saturday week.

| Column | Type | Notes |
|---|---|---|
| `Date` | date | UTC |
| `UserId` | string | Entra object ID. **Join key** to `viva_credits_weekly.entra_id`. |
| `UserPrincipalName` | string | Null without the optional `User.Read.All` permission, or for users beyond `USER_DETAIL_LIMIT` |
| `ServiceId` | string | From the user's usage detail, e.g. `cowork` or `copilotCode`; `unattributed` when the run's `USER_DETAIL_LIMIT` was reached or no detail was found |
| `ConsumedQuantity` | double | Credits |
| `SessionCount` | long | Only when the user-day used a single service; otherwise null |
| `Unit` | string | `copilotCredit` |

Per-user detail is not reconciled to the service totals.

### `copilot_cost_policy`

**One row per spending policy**, replaced whole each run. Read from Graph
`/copilot/costManagement/spendingPolicies` and each policy's `serviceSettings`; the columns match
DataHub's `copilot_cost_policy`. When Graph refuses the reads (HTTP 403 or 404) the table keeps its
rows. The installer's model reads it into **SpendingPolicy** (and `VivaPolicyLookup`) after
`viva_spending_policy`: where both list a policy, Viva's row wins.

| Column | Type | Notes |
|---|---|---|
| `spending_policy_id` | string | **Join key** to the model's `SpendingPolicyId` |
| `name` | string | Display name |
| `plan_limit` | double | Monthly policy limit in credits; null when unlimited |
| `user_limit` | double | Monthly per-user limit in credits; null when unlimited |
| `included_services` | string | Enabled services, `;`-separated (`Cowork`, `WorkIQ`, else the service ID) |
| `audience_type` | string | `allUsers` or `selectedGroups` |
| `status` | string | `enabled`, `disabled`, `provisioning` or `provisioningFailed` |
| `billing_methods` | string | e.g. `prepaidCredits,payAsYouGo` |
| `cowork_enabled` | boolean | The `cowork` service setting is `enabled` |
| `workiq_enabled` | boolean | The `workIQ` service setting is `enabled` |
| `member_count` | long | Members `cowork_policy_members` read for the policy; null when membership wasn't read |
| `snapshot_at` | timestamp | UTC run time |
| `_loaded_at` | timestamp | UTC run time |

### `cowork_policy_members`

**One row per user and enabled Cowork spending policy**, replaced whole each run; the columns match
DataHub's `cowork_policy_members`. Membership (`source` = `api`) comes from each selected-groups
policy's assigned groups (read as `assignedGroups/$ref`, which `CopilotCostManagement.Read.All`
covers) and their transitive user members, or every enabled member user for an all-users policy.
Membership also needs `GroupMember.Read.All` and `User.Read.All`, which the installer doesn't
request. Without them, or for a user with Cowork credits whom membership didn't cover, the user's
Cowork balance names their policy (`source` = `balance`); `CopilotCostManagement.Read.All` covers
that read. `member_count` is filled only when membership was read, so balance rows, which cover only
users with credits, never look like a complete member list. When Graph refuses both, the table keeps its rows.
The installer's model gives a Graph-backed Cowork week with no Viva policy the user's primary policy,
so the seat roster gets that policy's per-user limit; Viva's policy, where present, wins.

| Column | Type | Notes |
|---|---|---|
| `user_id` | string | Entra object ID, lower case; joins `copilot_cost_user_service_daily.UserId` |
| `user_principal_name` | string | Lower case; null when Graph didn't return it |
| `spending_policy_id` | string | **Join key** to `copilot_cost_policy.spending_policy_id` |
| `group_id` | string | The assigned group the user came through; null for all-users and balance rows |
| `source` | string | `api` (membership) or `balance` (the user's Cowork balance) |
| `is_primary` | boolean | One per user: the policy their Cowork balance names, else their only policy, else a selected-groups policy before an all-users one |
| `first_seen_date` | date | UTC run date |
| `last_seen_date` | date | UTC run date |
| `is_current` | boolean | Always true: the table is the current snapshot |
| `_loaded_at` | timestamp | UTC run time |

---

## How they relate

```
org_attributes ──────┬── user_principal_name ──── viva_credits_weekly.person_id
                     │                            (identified exports only)
                     ├── user_principal_name ──── github_user_map.user_principal_name
                     │                                   └── username ── github_ai_usage
                     └── user_principal_name ──── studio_user.user_email

viva_credits_weekly ── spending_policy_id ─────── viva_spending_policy, then copilot_cost_policy
copilot_cost_user_service_daily.UserId ── user_id ── cowork_policy_members ── spending_policy_id ── copilot_cost_policy
viva_credits_weekly ── entra_id ───────────────── copilot_cost_user_service_daily.UserId

studio_tenant_daily ── environment_id ─────────── studio_agent.environment_id
studio_agent ───────── agent_id ───────────────── studio_user.agent_id
```

The three products share **no key with each other** — a GitHub login, a Viva person ID and a Studio
user ID are unrelated. They meet only through `org_attributes`, and only when every source carries a
matching UPN. That is why the combined page normalises to a monthly run rate per product rather than
attempting a single per-person total across all three, and why it says so on its face.

Where `copilot_org_data` has rows, it takes the place of `org_attributes` in every join above. The
Azure tables, and the Graph service, funding and balance tables, share no key with any of these.
`copilot_cost_user_service_daily` is matched to Viva people by Entra ID, then user principal name,
then person ID, inside the model's `VivaCreditMetrics` query rather than by a relationship.
