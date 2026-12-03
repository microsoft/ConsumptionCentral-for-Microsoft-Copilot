# 1. Local CSV

**The quickest way to see it working.** Download your exports, put them in a folder, open the
template.

Works with Power BI Pro — no Fabric capacity needed. Bring whichever products you have; missing ones
just leave their pages empty.

---

## Three steps

### 1. Make a folder

Anywhere. `C:\Consumption Central\Data` is fine.

### 2. Put your exports in it

| Product | Where to get it |
|---|---|
| **Cowork / Work IQ** | Viva Insights → Analysis → build a query → download CSV |
| **Copilot Studio** | Power Platform admin centre → Licensing → Copilot Studio |
| **GitHub Copilot** | GitHub → Billing → AI usage report |
| **Azure AI Foundry** | Azure Cost Analysis → export, or run [`pull_azure_ai.py`](pull_azure_ai.py) |

File names don't have to match exactly — the template recognises the usual variations.

To charge Cowork credits back to cost centres or departments, add the optional billing columns to
`SpendingPolicyMetadata.csv` before you load: see
[Spending policy billing columns](../docs/DATA-SOURCES.md#spending-policy-billing-columns-optional).

**[Full click-paths and permissions →](../docs/DATA-SOURCES.md)**

### 3. Open the template

Open **`Consumption Central - Local CSV.pbit`**, paste your folder path into `DataFolder`, click
**Load**.

That's it.

---

## Try it with sample data first

The **[sample-data](sample-data/)** folder holds a synthetic dataset covering all four products.
Point `DataFolder` at it and the whole report fills in — no exports needed.

---

## Parameters

| | |
|---|---|
| **`DataFolder`** | Your folder path — the only one that matters |
| Everything else | Has a sensible default. Leave it |

<details>
<summary>The optional ones, if your pricing differs</summary>

| | Default | Change it when |
|---|---|---|
| `CreditRate` | $0.01 | Your agreement isn't list price |
| `PrepaidCreditRate` | $0.008 | You bought credits up front |
| `PrepaidCreditBalance` | 0 | You have a prepaid balance |
| `GitHubBusinessSeatPrice` | $19 | Your GitHub pricing differs |
| `GitHubEnterpriseSeatPrice` | $39 | As above |
| `BillingPeriodWeeks` | 4 | Your billing period isn't monthly |

**[Where to find your real rates →](../docs/COMMERCIAL-TERMS.md)**

</details>

---

## Department breakdowns

If your Viva query includes department or job title, they appear automatically. If it doesn't, add
them to the query in Viva Insights and re-run — easier than supplying a separate file.

**[More on org data →](../docs/ORG-DATA.md)**

---

## Optional task categories

Add `CoworkWeeklyMetrics.csv` and its own `PeopleMetaData.csv` in a separate export subfolder
beneath `DataFolder`. The new **2.1. Cowork: Tasks** page works with task-only data, while older
exports without tasks still work. Do not replace the legacy metrics or their metadata companion.
Without a task file, the legacy `PeopleMetaData.csv` lookup still searches anywhere beneath
`DataFolder`, choosing the shallowest then newest match, including standalone metadata.
With tasks present, keep legacy metadata beside the selected legacy metrics file to isolate
it from the task companion.
See [task fields, empty states and editable value assumptions](../docs/COWORK-TASKS.md).

## Optional Graph credit aggregates (beta)

The standalone [`pull_copilot_cost_management.py`](pull_copilot_cost_management.py) collects
service and per-user usage by completed UTC day, funding usage by calendar month, and the current
tenant balance into four separate CSV files. These are overlapping credit views, not currency
amounts or additive totals. Place them beneath `DataFolder` to load the template's
**Copilot Credit Service**, **Copilot Credit Funding**, **Copilot Credit Balance** and
**Copilot Credit User Service** tables. Per-user usage (`CopilotCostUserServiceDaily.csv`)
feeds the Cowork and Work IQ pages from its first completed Sunday–Saturday UTC week; the
Viva Insights export becomes optional and supplies earlier weeks, policy limits and org
attributes ([how the two combine](../docs/DATA-SOURCES.md#graph-copilot-credit-aggregates-beta)).
The other three views are not shown on report pages. To inspect them in the app,
choose those three CSVs along with the other files you want to view through **Change data**
(the selection replaces the current dataset), then open **Cowork & Work IQ > Credit aggregates**.

An administrator must grant the app Microsoft Graph **application**
`CopilotCostManagement.Read.All` permission and consent. The API also checks application
authorization; consent alone does not guarantee access. Optional **application**
`User.Read.All` adds user principal names to per-user rows; without it they keep the Entra
object ID. Sign in to Azure CLI as that app using an appropriate secure credential, then run:

```powershell
python "1. Local CSV\pull_copilot_cost_management.py" "<output-folder>" --days 14
```

Run this from the repository root. The optional `--days` range is 1–366. Per-user service
detail takes one request per active user-day; `--user-details` caps those, and the user-name
lookups, per run (default 5,000; `0` keeps every user-day under service **Unattributed**). The
collector retains
older daily and monthly history and replaces the balance snapshot. All API requests must
succeed before publication starts, but the file replacements are not one transaction. If a
run fails, do not refresh dependent consumers; inspect the error and rerun successfully. The
collector and app-only authorization have been tenant-validated, including per-user detail, and
Desktop has loaded the resulting files. The service report was empty in the first test, so
nonempty service ingestion remains unverified. Graph beta is not supported for production.

## Next steps

- **Automate the Azure export** — schedule [`pull_azure_ai.py`](pull_azure_ai.py) instead of
  downloading by hand. **[How →](../docs/ADVANCED-SETUP.md#automating-azure-collection)**
- **Outgrown a folder?** **[2. Fabric](../2.%20Fabric/)** collects straight into Lakehouse tables and
  keeps history beyond Viva's 6-month export window.
