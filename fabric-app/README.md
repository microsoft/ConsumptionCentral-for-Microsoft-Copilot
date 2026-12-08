# ValueLens and Consumption Central Fabric App

ValueLens and Consumption Central as a web app in your Fabric workspace, in the same green
design as the products' CSV apps. It reads the products' published semantic models live: every
figure comes from the models' own DAX measures, queried at the grain each view needs, as the
person viewing it, so row-level security applies. The app keeps no copy of your data and never
pulls raw rows.

One codebase deploys as three apps. Each is its own Fabric item, so all three can sit in one
workspace:

| Variant | Command | Fabric item id | Shows |
|---|---|---|---|
| `vl` | `npm run deploy:vl` | `valuelens-fabric-app` | ValueLens |
| `cc` | `npm run deploy:cc` | `consumption-central-fabric-app` | Consumption Central |
| `both` | `npm run deploy:both` | `valuelens-consumption-central` | Both, with a switcher in the band |

The joined app works with only one product installed: the missing product's switcher tab doesn't
show, and its pages and filters stay hidden. ValueLens pages that add a Consumption Central figure
(such as credits on the Executive summary) leave it out when that model isn't connected.

> **Kept in two repos.** This folder is copied byte-for-byte between
> `microsoft/ValueLens-for-Microsoft-Copilot` and `microsoft/ConsumptionCentral-for-Microsoft-Copilot`,
> both under `fabric-app/`. Change it in one repo, then copy the whole folder to the other in a
> matching pull request. Keep it product-neutral: no links or paths outside this folder.

## Getting around

A dark-teal band across the top has the product switcher (in the joined app) and the chosen
product's pages as tabs. Each page has a title, a segmented control for its sections, and its
filters. **Assumptions**, **Ask**, **Reports**, **Share** and the theme toggle sit at the top
right and keep the product you were on. Below 640 pixels wide the band stacks and its tabs scroll
sideways. [`DESIGN.md`](DESIGN.md) has the design system and [`PRODUCT.md`](PRODUCT.md) who it's
for and which page shows what.

**Filter people by** chooses the organization column for the global people filter; choose its
values in the adjacent menu. Consumption Central's **Breakdown by** independently chooses a
page's chart/table grouping, without changing that people selection. **Billing period** controls
Cowork and chargeback; Studio's **Tenant billing period** controls tenant totals, not dated
resource reports or undated user snapshots. The global date filter applies only where supported,
with exceptions shown beside the figures. Rates and budgets scroll with the page so they do not
overlap the pinned global filters.

## Before you deploy

- The product's semantic model, published to a Fabric workspace by its installer or by hand from
  its Fabric template (`ValueLens - Fabric.pbit`, `Consumption Central - Fabric.pbit`).
- A workspace on Fabric capacity (F2 or larger, or a trial) to deploy into. *My workspace* won't work.
- The tenant settings **Fabric Apps (preview)** and **Semantic Model Execute Queries REST API**
  turned on.
- [Node.js](https://nodejs.org/) 24.15 or later, or 22.22 or later, and a Fabric sign-in that can
  create items in the workspace.

## Deploy

From this folder:

```powershell
npm install
npm run deploy:both -- --workspace-uri "https://app.fabric.microsoft.com/groups/<workspace-id>/list"
```

Use `deploy:vl` or `deploy:cc` for a single product. Add `--dry-run` first to see which models it
found and what `rayfin up` would do, without deploying. Sign in when asked, then open the
**Fabric portal** link it prints.

The script:

1. **Finds the models** in the target workspace through the Fabric REST API, by name:

   | Product | A model matches when its name is | or starts with | or contains |
   |---|---|---|---|
   | ValueLens | `Analytics Hub Model`, `ValueLens Model`, `ValueLens - Fabric`, `ValueLens - Fabric OneLake` | `Analytics Hub Model`, `ValueLens` | ` - ValueLens`, as in `<owner> - ValueLens (sample)` |
   | Consumption Central | `Analytics Hub Consumption Model`, `ValueLens Consumption Model`, `Consumption Central - Fabric` | those, or `Consumption Central` | ` - Consumption Central` |

   Names are matched ignoring case, and consumption models never count as ValueLens. When
   exactly one model matches, it is used. When several match, the script never picks one: it
   lists them and asks which to use, or, with `--yes` or no terminal to ask in, stops and asks
   you to name it. Name a model yourself with
   `--vl-model <id>` or `--cc-model <id>` (the id is in its URL:
   `app.powerbi.com/groups/<workspaceId>/datasets/<itemId>`), and add
   `--model-workspace-id <id>` when the models live in another workspace. A single-product app
   stops if its model isn't found; the joined app deploys with whichever it finds.
2. **Writes `public/fabric.config.json`** with the variant and the models it found, keeping any
   other keys already in that file (see [Optional settings](#optional-settings)).
3. **Runs `rayfin up`** with the variant's own item id and deployment record, so the three
   variants never update each other's item. The build bakes the variant in. Each variant's record
   is kept in `rayfin/.variants/<variant>/` (gitignored); running the same command again updates
   that item.
4. **Puts back** `rayfin/rayfin.yml`, `public/fabric.config.json` and `.env.local` as they were.

| Option | |
|---|---|
| `--variant <vl\|cc\|both>` | Which app. The `deploy:*` scripts set it. |
| `--workspace-uri <url>` or `--workspace-id <id>` | The workspace to deploy into. |
| `--vl-model <id>`, `--cc-model <id>` | A model to use instead of finding one by name. |
| `--model-workspace-id <id>` | Where those models live, when not the target workspace. |
| `--data-agent <id>` | A Fabric data agent in the target workspace for the **Ask** page. |
| `--studio-credits` | Explicitly enable optional delegated Studio licensing/snapshot views. Off by default. |
| `--studio-reports` | Explicitly enable optional delegated Studio resource-report detail. Off by default; not service-principal supported. |
| `--azure` | Explicitly enable Azure billing/views collected with separately authorized app credentials. Off by default. |
| `--tenant <id>` | Your Entra tenant, when your account spans several. |
| `--token <token>` | A Fabric API token for finding models and checking existing apps. Otherwise it uses `FABRIC_TOKEN`, your `rayfin` sign-in, then the Azure CLI. |
| `--app-name <name>` | A distinct isolated Fabric display name, with separate deployment records. Cannot be an original app's name or ID. |
| `--app-id <guid>` | An explicitly saved app ID to update. The ID, name, type, workspace, and any local saved record must match. |
| `--output-json <path>` | Credential-free result, written only after confirmed deployment. The path, relative to the caller's working directory or absolute, must not already exist. |
| `--dry-run`, `-n` | Find the models and preview `rayfin up` without deploying. |
| `--yes`, `-y` | Accept Rayfin prompts only for a verified saved app ID. Fresh creations never accept name-based adoption. |

The app can't look the models up itself: in Fabric it can only run DAX against the models it was
deployed with. So the script finds them at deploy time; deploy again after replacing a model.

Consumption Central defaults to the Graph-backed app-registration core. Optional capabilities
are recorded as `app.features.studioCredits`, `app.features.studioReports` and
`app.features.azure` in runtime configuration; absent means false. Existing model rows do not
enable them. Each deployment explicitly resets omitted flags to false, including when a saved
configuration enabled them previously. Disabled sources produce no optional queries, navigation,
totals or setup warnings. Updating a report/model alone does not replace an older app bundle:
redeploy the app with the intended flags. Studio reports require delegated administrator
authentication; Power Automate is one optional collection scheduler, not a core prerequisite.

### Installer entry point

After restoring dependencies with `npm ci`, an installer that already knows its freshly deployed
model can run this from `fabric-app` without model discovery:

```powershell
node scripts\deploy.mjs --variant cc --workspace-id <workspace-guid> --cc-model <semantic-model-guid> --tenant <tenant-guid> --app-name "CC API acceptance unique-run" --output-json ".\deployment-results\unique-run.json" --yes
```

Use Node 22 or 24, an authenticated Rayfin deployment identity with workspace item-creation
permission, and the tenant settings listed above. Authenticate with `npx rayfin login` first for
unattended installation. A Fabric token with permission to list workspace items is also required
for collision checks: the script reuses Rayfin's cached sign-in, or accepts `FABRIC_TOKEN`,
`--token`, or an existing Azure CLI session. Use the same identity and tenant as Rayfin.
Explicit model IDs bypass model discovery, not these safety checks.
`--token` / `FABRIC_TOKEN` are read/check credentials, not a substitute for Rayfin deployment
authentication. The app enables its SQL data service for saved settings. Its binding is
`semanticModels.cc = { workspaceId, itemId }` in the generated runtime configuration, and the
build sets `VITE_APP_VARIANT=cc`. Add `--model-workspace-id` only if the model lives elsewhere.
For a named app, the deployment record is kept under
`rayfin\.variants\cc\named\<workspace-and-name-hash>`; preserve the whole directory privately to
update that exact app. These Rayfin records and environment files can contain credentials and
must not be attached to installer reports. The result file contains only this allowlisted schema:

```json
{
  "status": "completed",
  "appName": "CC API acceptance unique-run",
  "workspaceId": "<workspace-guid>",
  "tenantId": "<tenant-guid>",
  "modelId": "<model-guid>",
  "appId": "<app-item-guid>",
  "url": "https://app.fabric.microsoft.com/groups/<workspace-guid>/appbackends/<app-item-guid>?ctid=<tenant-guid>"
}
```

Success requires **exit code 0 and `status: completed`**. No result file is written on failure,
interruption, unconfirmed deployment, or dry run. After an interrupted/failed deployment, inspect
Fabric and the saved record before retrying: remote changes may already have occurred. The output
is written after restoring original local files, and never overwrites an existing file.
`tenantId` may be `null` if neither Rayfin nor the caller supplied it; installers should always pass
`--tenant`. A confirmed, credential-free `url` is required. For `both`, `modelId` identifies
Consumption Central's model when present, otherwise ValueLens's. The generated runtime binding
still includes both models. No tokens, publishable keys, raw logs, connection strings, or
authenticated URL parameters are copied into this result.

The script checks every page of workspace items before deploying. Name collisions apply only to
code-first app items (`AppBackend`, Rayfin's item type); a semantic model or report may share the
app's display name. It refuses to adopt an existing same-name app without its own matching record,
rejects stale/renamed/duplicate targets, and
verifies the resulting item ID and name afterward. It never deletes or renames an original app.
An installer may pass `--app-id <recorded-ID>` to recover an explicitly saved deployment when
local Rayfin state is unavailable; an ID conflicting with existing local state is refused.
The global/default `rayfin\.deployments.json` is never used to adopt an app. On first creation,
Rayfin is run without name-reuse confirmation or stdin, so even a late collision cannot be accepted
by its `--yes` behavior.
An exclusive local lock prevents overlapping runs from swapping shared configuration; a lock left
by an interrupted process must be inspected before manually removing it. Existing output files are
never overwritten; choose a fresh result path for each invocation.

Without `--app-name`, the original per-variant state remains at `rayfin\.variants\cc`; Rayfin uses
the existing project ID `consumption-central-fabric-app` as the Fabric item's display name.
Interactive model choices remain available, as do Rayfin prompts when updating a verified saved ID.
`--dry-run` skips app lookup/verification and previews Rayfin without persisting deployment state;
it does not prove a live app or its data works.

### Authentication and preview availability

The repository pins `@microsoft/rayfin-cli` **1.35.1** as an npm development dependency; use
`npm ci` (including dev dependencies) and `npx rayfin` rather than assuming a global CLI exists.
CLI installation alone does not enable Fabric Apps: the target tenant must permit the preview,
the workspace must have Fabric capacity, and the deployment identity needs item-write access.

The pinned CLI supports these non-browser/unattended authentication paths:

- Set **`RAYFIN_TOKEN`** to an externally acquired Fabric-audience bearer token. Rayfin and this
  script's safety checks both honor it; inherit it through the installer child process. Supply
  `--tenant` explicitly. Tokens must remain valid throughout deployment; no automatic retry
  follows an authentication or deployment failure.
- Reuse a previously authenticated Rayfin session.
- Configure an existing service principal with `npx rayfin login --service-principal --tenant <id>
  --client-id <id> --client-secret <secret>`. Provisioning identities or granting access is not
  performed by this script. Handle credentials through a secure process; do not log the command
  with real secrets or commit Rayfin's private authentication state.

An existing Azure CLI user sign-in can be reused without a separate Rayfin login:
acquire its access token for `https://api.fabric.microsoft.com` in the intended
tenant and pass it only through the child process's `RAYFIN_TOKEN` environment
variable. Azure CLI sign-in alone is not automatically used by `rayfin up`;
`deploy.mjs`'s Azure CLI fallback supplies safety checks, not deployment auth.
Never print the token or put it in command arguments or deployment result files.

`npx rayfin login --tenant <id>` normally uses browser login and falls back to device code when
browser login fails. There is **no explicit `--device-code` option** in this version. Device code
still requires human authentication and is not an unattended bootstrap mechanism.
`--yes` does not authenticate. Without an existing session, `RAYFIN_TOKEN`, or configured
service-principal credentials, unattended app deployment is blocked before deployment.
These CLI capabilities are verified from the installed version/help, **not by a live sign-in or
deployment**. An installer must report app deployment/authentication as unavailable or failed
separately rather than claim end-to-end installation succeeded when no confirmed app result exists.

### Reconciling an interrupted post-deployment verification

After Rayfin returns successfully, the helper reads its private deployment registry, lists workspace
items again, verifies the app's recorded ID/name/type, and validates its portal URL. A failed
post-deployment read is **not** evidence that deployment failed or that the app does not exist.
The error now identifies this phase, the recorded ID when available, the private recovery-record
path, and a safe HTTP/network error code. Raw response/error contents and credentials are not printed.

Keep the installer app step pending until a read-only Core GET of the exact recorded ID confirms
the expected display name and `AppBackend` type. Do not retry creation, delete an item, or synthesize
a completed result from the local record alone. Preserve the named state's `.deployments.json`
and `.env` privately. If a further deployment is genuinely needed after reconciliation, pass only
that verified ID with `--app-id`; never adopt an item by display name. No automatic retry occurs.
The helper restores the original `public\fabric.config.json` and Rayfin state; the built
`dist\fabric.config.json`, when still present, contains the binding used for that build, not proof
of live rendered acceptance.

## Share it

Each person needs:

- the app: *Run and interact* on the item (share it with a group once), not a workspace role;
- the data: **Build** on each model the app reads.

Queries run as the person viewing, so the models' row-level security decides what they see.

## Optional settings

Put any of these in `public/fabric.config.json` before you deploy; the script keeps them. The file
is gitignored, so your tenant's values stay out of the repo.

- `"access": { "groupId": "<object id>", "groupName": "...", "contact": "you@example.com", "requestUrl": "https://..." }`:
  who to ask for access, shown when someone can't read the data. `requestUrl` is optional and
  must be https.
- `"modules": { ... }`: optional ValueLens sources your install left off, so their pages stay
  hidden without probing (see [`src/lib/runtime-config.ts`](src/lib/runtime-config.ts)).
- `"reporting": { "currency": "EUR", "exchangeRate": 0.92 }`: the reporting currency for the
  Value page before anyone changes it in the app.

**Ask** links to a Fabric data agent over the same models: create one in the target workspace,
then deploy with `--data-agent <id>`. Data agents need a paid Fabric capacity (F2 or larger, or
Power BI Premium) and the tenant settings for Copilot and data agents. Without one, the page
lists the kinds of questions it answers.

## Optional data

### API-only Consumption Central

New installations default to Graph per-user credits collected with application permissions.
No Viva Insights or delegated Studio report setup is required. Optional Consumption sources
are enabled only by literal booleans in the deployed `fabric.config.json` (or Azure `app.config.json`):

```json
{"app":{"features":{"studioCredits":false,"studioReports":false,"azure":false}}}
```

Missing flags default false. Old populated snapshot, monthly/report, or Azure tables never opt
an installation in. Disabled sources are not queried or shown as setup failures. Their tabs,
overview products and runway cards are omitted. `studioCredits` enables only the optional
licensing snapshot; `studioReports` independently enables delegated report detail, not licensing;
`azure` enables the selected Azure source views and product-attributed Copilot billing.

Installer calls to `scripts\deploy.mjs` map saved source choices to `--studio-credits`
(`studioCredits=api` or `reports`), `--studio-reports` (`studioCredits=reports` only),
and `--azure` (Azure explicitly selected). A default invocation omits all three flags and resets
stale optional flags to false. These flags neither collect data nor change source authentication.
An existing opted-in model and its chosen SQL OAuth connection remain supported unchanged.

- **Cowork / Work IQ:** Microsoft Graph per-user credits are supported without Viva Insights.
  Graph does not report Cowork task categories, so task mix is unavailable, not zero.
- **Optional Copilot Studio reports:** dated tenant consumption, per-resource details, and per-user details are
  independent source grains. The app does not infer users, agents, model or feature consumption
  from tenant licensing balances.
- **Studio resource features:** `FeatureDetailsPerResource` identifies resources, not necessarily
  agents, and reports no users, tasks, or sessions. The app labels these as reported resources,
  keeps resource IDs distinct, ignores agent-identity filters, and restricts resource/model/feature
  consumption to `Product = Copilot Studio`, excluding Power Automate and Dataverse.
  Reports-mode models expose `Credit Consumption (Agent)[Usage_Date]`, related to `Date`.
  The app probes this optional field separately and applies the date bar to dated resource,
  model and feature views without narrowing them to the latest snapshot. Their loaded date
  span is shown; the tenant/PAYG Period control does not set their dates. Legacy resource
  snapshots remain usable, explicitly undated and unfiltered by dates. A failed date probe
  remains an error unless it specifically identifies the absent optional column.
- **Native entitlement snapshot:** newer installer models expose an optional, unrelated
  `Studio Entitlement Snapshot` table with `Snapshot Date`, `Entitled Credits`, `Prepaid Consumed`,
  `PAYG Consumed`, `Consumption Updated`, and `Status`. The app shows only its latest snapshot,
  tenant-wide and without page filters. Cumulative balances are never added to daily totals,
  product comparisons, or budget runway. Older models without this table continue to show their
  existing consumption; permissions and network failures remain visible errors.
- **Azure:** no loaded cost source means unknown spend, not successful zero. Source-query and
  billing-query failures retain their errors and retry actions. Product comparisons blank missing
  sources rather than displaying zero, while a genuine measured zero from a loaded source stays zero.
  The overview prefers `AzureSolutionSpend` through `[Azure Selected Cost]`, with matching reporting
  dates, coverage and billing currency, so supported services such as Azure Cognitive Search and
  Foundry Tools are not restricted to the legacy Foundry Models category. Only an absent solution
  feed falls back to `[Reporting Foundry Cost]`. Mixed solution currencies are not summed.
  Copilot PAYG billing reads `CopilotPaygSpend` separately; overlapping `AzureAiSpend` and PAYG
  exports are never added together in the overview or PAYG billing total.
  Studio billed cost/credits require explicit `Product = "Copilot Studio"`. Blank and
  `Unattributed` products appear as their own Unattributed cost/credit bucket and chart label,
  outside Studio and other attributed-product totals. A shared Copilot Credit meter alone
  does not establish a Studio charge.

The app leaves out ValueLens pages and sections whose optional data hasn't arrived. When it opens,
it counts the rows in the ValueLens model's optional sources (unfiltered), in one query.
**Feedback** needs `ProductFeedback` and **Work patterns** needs `M365 Activity`. Without
registry data, **Governance** shows how to connect the Agent 365 registry instead of empty
sections, and the **Agents** leaderboard drops its registry columns. Governance's **Shadow AI**
section needs `Defender Status`. Everything shows while the check runs, or if it fails, and a page
comes back on the next open once its data loads.

## Bounded detail lists

Person and registry detail lists return the top 1,000 rows, with deterministic tie-breakers.
Consumption's Studio agent list follows the same limit. Sorting or filtering inside a grid acts on
those returned rows; use the page filters to query another selection. Truncation notices identify
omitted rows and flag unavailable full counts rather than substituting the displayed row count.

Group and grand totals still cover the full filtered population, including groups whose people are
outside the cap. Leaderboard and Studio concentration are computed across all person rows;
Leaderboard returns only the top 1%, 5% and 25% cuts. Value by habit returns whole-population
habit totals and concentration cuts, not a truncated person list. Agent spotlights return
full-population maxima and tie counts with two named winners.

## How pages load

The app is built to stay quick for a large tenant (about 20,000 people):

- **The last 12 weeks by default on a large tenant.** When more than 10,000 people have Copilot
  activity, the ValueLens date filter starts at **Last 12 weeks**; **Show all dates** widens it in
  one click. A smaller tenant starts on **All dates**. Consumption Central keeps every date until
  you choose a range. `LARGE_TENANT_PEOPLE` in `src/lib/filters.ts` sets the threshold.
- **One tab at a time.** Each page shows one section at a time, and opening a tab runs only that
  tab's queries. Downloads and report packs still include every section.
- **Long lists wait for a click.** Leaderboard rankings and by-organization and by-person lists
  load when you choose **Show …**. The cards above them still count everyone.
- **The next pages load in the background**, one query at a time, and wait whenever the page on
  screen is loading. `PREFETCH` in `src/components/prefetcher.tsx` turns this off.
- **A busy model slows down on its own.** If Power BI throttles a model, only that model's queries
  back off (1, 2, 4, 8, then 15 seconds, for up to a minute), then the card shows **Power BI is
  busy** with **Try again**. Cards ask again by themselves once the model answers. The browser
  console logs each step (`Fabric app: …`).
- **Results last for the visit.** Up to 1,000 results stay in memory for up to an hour. Nothing is
  kept between opens.

## Settings in the app

Anyone who can open the app can change these, and the change applies for everyone in that app.
Share the item only with people who should.

- **Rates & packs** and **Monthly budgets** (Consumption): your pay-as-you-go and prepaid rates,
  Capacity Pack balance, and optional monthly budgets for the Budget runway.
- **Prices** (Value, Cost vs value): the Copilot licence price, the reporting currency and its
  exchange rate.
- **Time per task** (Assumptions): the minutes each task would take without Copilot.

The app saves these in a small SQL database under its item. The Power BI reports don't see them.

## Reports

**Reports** at the top right lists report packs: named, ordered lists of sections from any page.
The built-in packs can't be edited, but **Save a copy** starts your own. **Download PDF** and
**Download PowerPoint** are on every page and pack, with the filters and the date the data runs
to; **Download CSV** is on each chart and table.

## Change the app

| Task | How |
|---|---|
| Preview live | `npm run dev` (add `-- --mode vl` or `-- --mode cc` for one product), then open a deployed item in Fabric with `&devUri=http://localhost:5173` on the URL |
| Test | `npm test` and `npm run lint` |
| Build a variant | `npm run build -- --mode vl` (or `cc`, `both`) |
| Edit a query | `src/queries/<page>/`: a `.dax` query and a `.ts` definition per visual |
| Edit a page | `src/screens/<page>/` |
| Change the variants | `src/lib/app-variant.ts` and `VARIANTS` in `scripts/deploy.mjs` |

`fabric.yaml` holds placeholders for local builds and tests; deploys use `public/fabric.config.json`.
Don't commit IDs or the redirect URI that `rayfin up` adds to `rayfin/rayfin.yml`. Never deploy
with the item id `valuelens`: an older app uses it. [`AGENTS.md`](AGENTS.md) has the conventions
for coding agents.
