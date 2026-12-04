# Install

The installer sets Consumption Central up in your tenant, loads the first data, and refreshes it
every day. To set it up by hand instead, see [Manual](../README.md#manual) in the main README.

In short:

1. [Pick a route](#pick-a-route), and check what it needs.
2. [Start the installer](#start-the-installer).
3. [Answer its questions and approve the plan](#run-it).
4. [Check it worked](#check-it-worked).

## Pick a route

After you sign in, the installer asks **Where should Consumption Central run?** On the command
line, `--target fabric` or `--target pax` answers it. An install stays on the route it started on.

| Route | What it sets up | Needs |
|---|---|---|
| **Fabric** | The [Fabric option](../2.%20Fabric/README.md): a workspace, Lakehouse, notebooks, a pipeline that loads the data each day, the semantic model and the report | A Fabric capacity (F2 or larger, or a trial). [Full list](../installer/README.md#before-you-start) |
| **No Fabric: SharePoint + PAX** | The [Viva Direct](../3.%20Viva%20Direct/README.md) report on a SharePoint folder of your exports, a daily task on a Windows PC that keeps the org file there up to date, and [the app](../app/README.md), which reads the same folder | Power BI Pro, and PowerShell 7.2 or later on the PC that will run the task. Azure Cloud Shell can't set it up. [Full list](../installer/README.md#what-it-needs) |

[Local CSV](../1.%20Local%20CSV/README.md) needs no installer. More in the
[installer's README](../installer/README.md).

**New Fabric installs now default to app-registration API collection without Viva Insights.**
Use the terminal source-checkout command
`node .\installer\bin\consumption-central-installer.js install --api-only --use-az --config .\cc-api-setup.json`.
This profile uses Graph credit APIs; like any new Fabric install it keeps the client secret in
the notebooks by default (no Key Vault needed, after a warning), and other sources are opt-in.
Delegated Studio reports and their Power Automate scheduler are a separate optional feature,
not a setup prerequisite. Existing records keep their choices: `install --api-only` explicitly
resets sources to the core default; `--legacy-sources` selects the older Viva/CSV profile.
See [API-only prerequisites, coverage and acceptance](../installer/README.md#api-only-fabric-setup-no-viva-insights).
This source-checkout option is not a claim that the published 0.2.0 installer contains it.

## Start the installer

Pick one way. They all run the same installer and ask the same questions.

| Your PC | Start with |
|---|---|
| Windows 10 or 11 | [The PowerShell one-liner](#from-powershell) |
| Windows, and you'd rather download a program | [The exe](#run-it) |
| Windows, with a Node.js your IT team has approved | [IT-approved Node.js](#it-approved-nodejs) |
| Locked down, or not Windows (Fabric route only) | [Azure Cloud Shell](#locked-down-tenant--azure-cloud-shell) |
| Nothing can run locally, and no Cloud Shell | Your IT team deploys it, for example with Intune or Configuration Manager, or you run it from an approved admin workstation |
| A clone of this repo, with Node.js | [Without the exe](#without-the-exe) |

If your organisation's policy blocks one of these ways, don't work around it. Use another, or ask
your IT team.

## Run it

1. Start the installer. Paste this into PowerShell (see [From PowerShell](#from-powershell)):

   ```powershell
   irm https://github.com/microsoft/ConsumptionCentral-for-Microsoft-Copilot/releases/download/consumption-central-installer-v0.2.0/install.ps1 | iex
   ```

   Or [download the exe](https://github.com/microsoft/ConsumptionCentral-for-Microsoft-Copilot/releases/download/consumption-central-installer-v0.2.0/ConsumptionCentralInstaller.exe)
   and open it. Both get version 0.2.0. The installer tells you when there's a newer one, and the
   [installer releases](https://github.com/microsoft/ConsumptionCentral-for-Microsoft-Copilot/releases?q=consumption-central-installer-v)
   list them all. To check the exe, see [Check the download](#check-the-download).
2. It opens in your browser, after a moment to unpack the first time. Keep its window open and the
   PC awake and plugged in until it finishes. Closed the page? Press **Enter** in that window.
3. Choose **Set up Consumption Central** and sign in.
4. Choose the route: **Fabric** or **No Fabric: SharePoint + PAX**. See [Pick a route](#pick-a-route).
5. Answer the questions. The defaults suit most organisations. Each route's questions are below.
6. Check the plan and approve it. Nothing is created until you do. The installer stops Windows
   going to sleep while it runs.
7. Wait for it to finish. It shows each step as it goes.
8. Open the link to the report, and on the No Fabric route the app.

<details>
<summary><strong>The Fabric route's questions</strong></summary>

1. **Data sources.** New source-checkout Fabric installs enable Graph credit APIs and skip
   all other sources. Viva/CSV cards are not part of this default profile. Studio reports require
   a separate explicit delegated-admin opt-in; Azure and directory APIs require their own
   permissions. The older published 0.2.0 installer and explicit `--legacy-sources` profile use
   **Upload CSV** for Cowork and Studio credits. In that legacy profile, a CSV
   card says where to export the file, and you can pick the exports to upload now. A source
   that needs more to work asks for it next, such as the Power Platform environment for the
   Studio flow or the Viva Insights query for the Cowork Dataflow. See
   [Data sources and exports](../installer/README.md#data-sources-and-exports).
2. **Change the advanced settings?** **No** (the default) takes the defaults that suit most
   organisations, such as a daily run at 02:00 UTC and the first load as soon as setup
   finishes. See [Advanced settings](../installer/README.md#advanced-settings).
3. **Capacity and workspace.** A new workspace is named `Consumption Central` and its
   Lakehouse `ConsumptionCentral`, or the next free name. A trial or small capacity works; on
   a large tenant, a larger capacity loads and refreshes faster. An existing install keeps its
   names.
4. **App registration:** create one, use your own (it's checked first), or let an admin
   register it. See [If you can't register apps](../installer/README.md#if-you-cant-register-apps).
   The semantic model's connection to the Lakehouse signs in as the app, so even a CSV-only
   install with the model has one.
5. **Where the secrets go:** by default, in the notebooks, so no Azure subscription or Key Vault
   is needed. The installer warns that workspace roles can read them, asks you to confirm, and
   won't write them into a workspace connected to Git. Choose Azure Key Vault instead to keep
   them out of the notebooks; if you can't write to the vault, a vault admin can add the secret. See
   [Where the secrets go](../installer/README.md#where-the-secrets-go).

</details>

<details>
<summary><strong>The No Fabric route's questions</strong></summary>

First it checks your tenant, then this PC: PowerShell
7.2 or later, an execution policy that runs local scripts, and no application control that
limits PowerShell. If this PC can't run the refresh, it says what to install or change, and
stops. Then it asks, one question at a time:

- **What it collects**, then **Change the advanced settings?** **No** keeps the defaults for
  who can view, the new workspace's name, your prices, when the refresh runs (02:00 on this PC)
  and the first load straight after setup.
- **SharePoint folder address**: a folder in a SharePoint document library, for your exports
  and the org file.
- **Power BI workspace for the report**: a new one, or one you're in.
- **Deploy the Consumption Central app?** Yes by default. See
  [The app](../installer/README.md#the-app).
- **Viva Insights partition ID** and **Viva Insights query ID**, for the report's Cowork
  pages. The partition ID is usually your tenant ID, and is the default. Both are optional:
  leave them blank if you don't have the query yet, and the Done page says how to get it from
  a Viva Insights analyst. See [the Viva query](VIVA-QUERY.md).
- **App registration**: create `Consumption Central (PAX)`, or use one you already have. If
  you can't create one or approve its permissions, an admin can register it for you.

`install --target pax --viva-partition <id> --viva-query <id>` gives the Viva Insights IDs in
advance. See [The report](../installer/README.md#the-report).

</details>

<details>
<summary><strong>What the plan shows, and how long it takes</strong></summary>

**The plan**

- **Fabric.** The plan shows every setting, including the defaults, and a **Costs** list of
  what's billed (the Fabric capacity, Power Automate Premium for the Studio flow, Azure Key
  Vault), with links to the pricing pages.
- **No Fabric.** The plan shows what it creates, who gets access to what, what runs on this PC,
  and the costs: Power BI Pro, and Power Apps Premium or Copilot Credits for the app.

**The first load**

- **Fabric.** The first load usually takes under an hour, longer on a trial or small capacity.
  Copilot Studio credits from the flow arrive after its first run, and Cowork credits from the
  Dataflow after you sign in to it: see [After it finishes](#after-it-finishes).
- **No Fabric.** The first load is one pass of PAX over your user directory, in the scheduled
  task on this PC. It usually takes minutes, longer on a large tenant. Keep the PC on and
  signed in until it finishes. The report shows data once you've signed it in to SharePoint.
  If the managed apps CLI isn't signed in, the app step opens a browser for its sign-in.

</details>

<details>
<summary><strong>Going back, the install record, existing workspaces and item names</strong></summary>

**Want to change an answer in the browser?** On Fabric, **Back** revisits the previous question in
a category; **Back to settings** returns from any category question or the plan to **Review and fix
setup**. From there, **Back to deployment route** reopens **Where should Consumption Central run?**
so you can choose **No Fabric: SharePoint + PAX**. No Fabric also has **Back** between questions
and on the plan, and **Back to deployment route** on its first question. Switching routes archives
the old draft and starts with that route's defaults: app-only Graph credits on Fabric, and the
existing export-based defaults on PAX.

Back is for setup choices, not undoing live changes. Once a record is tied to a route, repair
keeps that route. To set up the other separately, use a different install record (`--config`).

It keeps your answers in `Documents\Consumption Central`, in an install record named
`consumption-central-setup.json`. Keep that folder. To run the pipeline, check status, update, or
repair the set-up later, start the installer again the same way. **Manage Consumption Central**
shows the record's full path. If OneDrive syncs your Documents folder, the record follows you to
your other PCs. The record holds no secrets.

**The workspace has gone?** After you sign in, the installer checks that the record is for the
tenant you signed in to and, on the Fabric route, that the record's workspace still exists. If
not, the home page says so. Choose **Start fresh** to set up again. The old record is kept beside
the new one, renamed with the date and time, such as
`consumption-central-setup.20260507-090302.json`. Or choose **Keep this record** to carry on with
it. In the terminal, `install` asks whether to start fresh. If Fabric can't be reached, or you
can't read the workspace, nothing changes.

**Using a workspace that already has things in it?** The installer never changes anything it
didn't create. If one of its names is taken, its own item gets the next free name, such as
`ConsumptionCentral_Pipeline_2` or `Consumption Central 2`. The plan shows the names before you
approve it.

**Item names.** A new install names its items after Consumption Central: the
`Consumption Central` report on `Consumption Central Model`, `ConsumptionCentral_Pipeline`, the
`ConsumptionCentral_Cowork_Credits` Dataflow, the `Consumption Central SQL …` connection and the
`Consumption Central (Fabric)` app registration. The notebooks keep the names they have in
[`2. Fabric/notebooks`](../2.%20Fabric/notebooks), such as `Ingest_Studio`, plus
`ConsumptionCentral_Upload_Router`, `ConsumptionCentral_Refresh_Model` and
`ConsumptionCentral_Load_Status`. On the No Fabric route: the `Consumption Central` report and
semantic model in the `Consumption Central` workspace, the `Consumption Central (PAX)` app
registration, the `Consumption Central - PAX refresh` scheduled task and the
`Consumption Central` app.

</details>

## Check it worked

1. **Read the Done page.** It lists what's left, as cards: who does each step and a message to
   send. See [After it finishes](#after-it-finishes).
2. **Check what loaded.**
   - **Fabric.** After the first run, each source has a card: loaded, failed, skipped, to do or
     still running. A failed card says why and what to do. The same is in the Lakehouse table
     `dbo.load_log`. See [Load status and reruns](../installer/README.md#load-status-and-reruns).
   - **No Fabric.** When the first run finishes, the installer says the org file,
     `entra_org.csv`, is in the SharePoint folder. If it's still running or it failed, the Done
     page has **Wait for the first refresh to finish** or **Fix the first refresh**.
3. **Check status.** Open the installer again and choose **Check status** (`status`). It changes
   nothing.
   - **Fabric.** Recent runs, each source in the latest run, model refreshes, secret and token
     expiry, and the last data check.
   - **No Fabric.** The scheduled task and its last run, with the run's log, when the client
     secret expires, the SharePoint folder, and the model's last refresh and schedule.
4. **Check the data.**
   - **Fabric.** **Check the data** (`check`) asks the semantic model how many rows each source
     gave it and the dates they cover, and how many people in the org data have a department,
     without running the pipeline.
   - **No Fabric.** **Check the folder** (`check`) signs in as the app, with the secret on this
     PC, and checks it can write to the SharePoint folder, as the task does.
5. **Open the report**, and on the No Fabric route the app. Pages for sources you skipped, or
   exports that aren't in the folder yet, stay empty.

Something failed? On the Fabric route, choose **Rerun failed loads** (`rerun-failed`), or see
[Load status and reruns](../installer/README.md#load-status-and-reruns). On the No Fabric route,
read the log that **Check status** names, then choose **Run the refresh** (`run`). See
[The daily refresh](../installer/README.md#the-daily-refresh). If **Check status** says the last
run was **held back**, the new org file failed a check and SharePoint kept the last good one: see
[When a run holds the org file back](../installer/README.md#when-a-run-holds-the-org-file-back).

### After it finishes

The Done page lists what's left. Open your route for the details.

<details>
<summary><strong>No Fabric route</strong></summary>

- **What's left comes first.** The installer's README lists
  [the cards this route can show](../installer/README.md#after-it-finishes), such as **Ask for the
  app's access to the SharePoint site**, **Sign Consumption Central in to SharePoint** and **Ask
  for managed apps to be turned on**.
- **Admin consent.** If you couldn't grant it, send the link the installer gives you to a Global
  Administrator or Privileged Role Administrator. Once they have, open the installer again and
  choose **Check the folder** (`check`), then **Run the refresh** (`run`).
- **Share the report** as on the Fabric route, below. The app is shared with the same group, and its users also need
  read access to the SharePoint folder.
- **The secret expires.** One the installer made lasts 12 months, and in its last 30 days
  **Repair or change** replaces it. **Check status** shows when it expires. **Create a new
  secret** (`rotate-secret`) replaces it at any time; for an app registration you brought, make
  the new secret in Entra ID first.

</details>

<details>
<summary><strong>Fabric route</strong></summary>

- **What's left comes first.** The Done page (and the end of the terminal output) starts with
  "N steps left": a card for each thing still to do, in order, with who does it, why, a link and
  the steps. For a step another admin does, the card has a message to copy and send:
  - **Share the report with the viewer group**, if you chose **Later** when asked.
  - **Replace the GitHub token**, when it has expired or expires within 30 days.
  - **Sign in to the Power Automate flow**, for you or a Power Platform administrator.
  - **Sign in to the Dataflow** `ConsumptionCentral_Cowork_Credits`, when Cowork credits come from
    Viva Insights. Until then the first load skips it and scheduled runs fail at that step.
    That's expected: everything else loads. Then choose **Load Cowork now** (`load-cowork`).
  - **Ask a Viva Insights analyst for the Cowork credits query** (optional), when Cowork credits
    come from the CSV export.
- **Admin consent.** If you couldn't grant it, send the link the installer gives you to a Global
  Administrator or Privileged Role Administrator. They select **Grant admin consent**. Then open
  the installer again and choose **Run now**.
- **Share the report.** The installer creates **Consumption Central Viewers** (or uses a group you
  name) with you as owner, and gives it **Build** on the semantic model. Then:
  1. **Once:** share the report with the group. Straight after the report is published, the
     installer asks you to, with a link to it: choose **…** > **Manage permissions** >
     **Add user**, enter the group and choose **Grant**. Choose **I've shared it** and it isn't
     asked again. Choose **Later** and it's a card on the Done page, and **Repair or change** asks
     again.
  2. **To give someone access:** add them to the group in
     [My Groups](https://myaccount.microsoft.com/groups). You can also run `access`
     (**Manage access** in the browser).

  Keep viewers off workspace roles: a Viewer can read the notebooks, and with no Key Vault the
  secrets are in them. See [Power BI report and viewers](../installer/README.md#power-bi-report-and-viewers).
- **Your own reports.** Connect Power BI Desktop to `Consumption Central Model`, or use
  **Save a copy** on the published report.
- **Someone else takes over the pipeline?** The notebooks run as the person who last changed the
  pipeline, or the schedule's owner. Give them Contributor on the workspace first, and Key Vault
  Secrets User on the vault if the secrets are in one.
- **Secrets expire.** A client secret kept in the notebooks lasts 90 days by default, and each
  install, **Repair or change** and `update` replaces it. **Check status** shows when each secret
  and the GitHub token expire. Replace them with **Create new secrets** (`rotate-secret`) and
  **Replace the GitHub token** (`github-token`).

</details>

## Check the download

Each [installer release](https://github.com/microsoft/ConsumptionCentral-for-Microsoft-Copilot/releases?q=consumption-central-installer-v)
lists the exe's SHA-256, which is also in `ConsumptionCentralInstaller.exe.sha256`. To check your
copy, run this in PowerShell, in the folder you downloaded it to:

```powershell
(Get-FileHash .\ConsumptionCentralInstaller.exe -Algorithm SHA256).Hash
```

It should match, ignoring capitals. If it doesn't, delete the file and download it again.
`install.ps1` checks the zip's SHA-256 for you the same way.

A matching hash confirms the file is the one in the release. It doesn't confirm who published
it: the exe and `install.ps1` aren't code-signed yet. On a PC your organisation doesn't manage,
Edge may say the exe isn't commonly downloaded, and Windows SmartScreen may say it protected your
PC. On a managed PC, if policy blocks the exe, use the [PowerShell one-liner](#from-powershell) or
another way in the table at the top, or ask your IT team.

## From PowerShell

Paste this into PowerShell (Windows PowerShell 5.1 or PowerShell 7). It runs the same installer
as the exe, with the same browser steps:

```powershell
irm https://github.com/microsoft/ConsumptionCentral-for-Microsoft-Copilot/releases/download/consumption-central-installer-v0.2.0/install.ps1 | iex
```

It downloads `ConsumptionCentralInstaller.zip` from that release (Node.js, the installer, the
notebooks, the report templates, the app and the managed apps CLI), checks its SHA-256 against the
one written into `install.ps1`, unpacks it under `%LOCALAPPDATA%\ConsumptionCentral` and opens the
installer in your browser. It needs no admin rights, installs nothing system-wide and changes no
settings. Run a newer release's command to move to it; it removes the old version.

- **Later commands.** It leaves a command behind for the version it unpacked, for example
  `& $env:LOCALAPPDATA\ConsumptionCentral\consumption-central.cmd status`. With no arguments it
  opens the browser steps.
- **Always a fixed version.** Each command is pinned to its release, and each release's notes give
  its own. The installer checks for a newer full release when it starts and shows that release's
  command; it never updates itself. If a release's zip has since been removed, its command says
  so, links to the
  [installer releases](https://github.com/microsoft/ConsumptionCentral-for-Microsoft-Copilot/releases?q=consumption-central-installer-v)
  to pick another, and stops. It doesn't switch versions on its own.
- **Download and run.** To keep the files, download `install.ps1` and
  `ConsumptionCentralInstaller.zip` from the release and, where your execution policy allows
  scripts, run `.\install.ps1 -ZipPath .\ConsumptionCentralInstaller.zip`. Anything after the
  options goes to the installer, for example
  `... -ZipPath .\ConsumptionCentralInstaller.zip status`.
- **If policy blocks it.** If execution policy, endpoint protection or another control blocks
  `irm | iex` or the script, don't work around it. Use another way in the table at the top, or
  ask your IT team.
- **Behind a proxy.** It uses the system proxy. To name one, signed in as you, run
  `$env:CONSUMPTION_CENTRAL_PROXY = 'http://proxy:8080'` first. If the proxy blocks GitHub's
  download host, download the zip in a browser and set `$env:CONSUMPTION_CENTRAL_ZIP` to its path,
  or use `-ZipPath`.
- **Constrained Language Mode** works: the launcher only uses commands allowed there. It skips
  keeping the PC awake, so keep it plugged in and awake yourself. The No Fabric route's daily
  refresh doesn't: it needs PowerShell 7 in full language mode, and the installer checks.
- **Remove it** with `.\install.ps1 -Uninstall` (from the download-and-run steps above), or by
  deleting `%LOCALAPPDATA%\ConsumptionCentral`. That doesn't touch what's in your tenant, or your
  install record in `Documents\Consumption Central`. To remove what's in your tenant, use
  **Uninstall** in the installer first.

AppLocker or Windows Defender Application Control rules that block programs under your profile
stop the unpacked `node.exe`, as they stop the exe. The launcher and the exe spot this and say
what to do instead of showing the raw error. If your IT team has approved a Node.js install, for
example from Company Portal, use [IT-approved Node.js](#it-approved-nodejs). Otherwise use
[Azure Cloud Shell](#locked-down-tenant--azure-cloud-shell), or ask your IT team.

## IT-approved Node.js

If your organisation has installed an approved Node.js (22.13 or later on 22.x, or 24.x; x64),
the PowerShell launcher can run the installer with it instead of the `node.exe` in the zip:

```powershell
$env:CONSUMPTION_CENTRAL_USE_INSTALLED_NODE = '1'; irm https://github.com/microsoft/ConsumptionCentral-for-Microsoft-Copilot/releases/download/consumption-central-installer-v0.2.0/install.ps1 | iex
```

Or, from the [download-and-run](#from-powershell) files,
`.\install.ps1 -ZipPath .\ConsumptionCentralInstaller.zip -UseInstalledNode`.

- **Which Node.js.** The `node` on your PATH. It stops if that's missing, too old or not x64. On
  the No Fabric route, the managed apps CLI that deploys the app needs 24.11 or later. With an
  older one, the installer skips the app, says so, and finishes the rest. **Deploy the app**
  (`deploy-app`) deploys it once you have a newer one.
- **What's still downloaded.** The same zip, checked the same way and unpacked to
  `%LOCALAPPDATA%\ConsumptionCentral`: the installer's JavaScript, the notebooks, the report
  templates, the app and the managed apps CLI. The zip's `node.exe` is unpacked but not run. The
  installer has no native add-ons. The managed apps CLI has one, MSAL's sign-in runtime
  (`msal-node-runtime.node`), which loads from your profile only when it deploys the app.
- **Same install.** It uses the same folders and the same install record as the other ways to
  run it on Windows, so you can switch between them without a second install. The command it
  leaves behind, `consumption-central.cmd`, keeps using the approved Node.js, and the update
  command the installer shows keeps the setting.

## Locked-down tenant / Azure Cloud Shell

If your PC can't run the exe or the PowerShell command (AppLocker, WDAC, or no local PowerShell at
all), run the installer in [Azure Cloud Shell](https://shell.azure.com) instead. Nothing runs on
your PC: the installer runs in Cloud Shell and asks its questions in the terminal. It sets up the
Fabric route only, because the No Fabric route's daily task runs on a Windows PC. Choose
**PowerShell** in Cloud Shell and paste the same command:

```powershell
irm https://github.com/microsoft/ConsumptionCentral-for-Microsoft-Copilot/releases/download/consumption-central-installer-v0.2.0/install.ps1 | iex
```

In Cloud Shell, `install.ps1` doesn't download the Windows zip. It fetches the release's source
from GitHub at the commit written into `install.ps1`, checks it got that commit, and installs the
installer's packages with `npm ci` from the lockfile. If Cloud Shell's Node.js is older than 22.13,
it downloads the Node.js version the release was built with from nodejs.org and checks its SHA-256
against the list nodejs.org publishes. It all goes in `~/.consumption-central`. The first run
takes a minute or two.

- **Options.** To pass options or a command, run
  `& ([scriptblock]::Create((irm https://github.com/microsoft/ConsumptionCentral-for-Microsoft-Copilot/releases/download/consumption-central-installer-v0.2.0/install.ps1))) --use-az status`.
  In Bash, run
  `pwsh -c "irm https://github.com/microsoft/ConsumptionCentral-for-Microsoft-Copilot/releases/download/consumption-central-installer-v0.2.0/install.ps1 | iex"`.
- **Later commands.** It leaves `~/.consumption-central/consumption-central` behind, which works
  from Bash or PowerShell, for example `~/.consumption-central/consumption-central status`. To
  update, run a newer release's command.
- **Terminal only.** Cloud Shell can't open the installer's page in your browser, so `--ui` isn't
  available. The terminal asks the same questions.
- **Signing in.** By default the installer signs you in with a code: it shows a code and a link,
  and you sign in on any device. The tokens stay in memory, so each run asks again. Cloud Shell's
  own sign-in, which the Azure CLI uses until you sign it in, can't get tokens for some of the APIs
  the installer uses. To use `--use-az`, first run `az login --use-device-code`. The installer
  checks the Azure CLI can reach every API it uses before it changes anything, and says which it
  couldn't. The Azure CLI stays signed in between Cloud Shell sessions.
- **If Conditional Access blocks sign-in with a code**, Cloud Shell can't run the installer:
  both ways of signing in use a code there. Ask whoever manages Conditional Access, or run the
  installer on a PC that's allowed.
- **Keep the install record.** It's in `~/consumption-central/consumption-central-setup.json`.
  Your home folder is kept between sessions only if Cloud Shell has a storage account (it then has
  `~/clouddrive`); `install.ps1` warns if it doesn't, and so may a tenant policy that changes new
  storage accounts so Cloud Shell can't mount them. Without the record, running the installer
  again sets up a second copy, so in that case download it before you close Cloud Shell: choose
  **Manage files** > **Download** and enter
  `consumption-central/consumption-central-setup.json`. The installer reminds you at the end of
  each run. In a new session, upload it with **Manage files** > **Upload** and run the installer
  again: it moves the uploaded record from your home folder to where it looks. To carry on from a
  PC later, put the record in `Documents\Consumption Central`.
- **Idle timeout.** Cloud Shell ends a session after 20 minutes without input. If that stops the
  installer, run the same command again: it reuses what's in the install record, skips finished
  steps and doesn't create a second app. `--no-wait` saves waiting for the first load.
- **Remove it** with
  `& ([scriptblock]::Create((irm https://github.com/microsoft/ConsumptionCentral-for-Microsoft-Copilot/releases/download/consumption-central-installer-v0.2.0/install.ps1))) -Uninstall`,
  or by deleting `~/.consumption-central`. Your install record stays.

`install.ps1` spots Cloud Shell from the environment variables it sets. To force it either way,
set `$env:CONSUMPTION_CENTRAL_CLOUD_SHELL` to `1` or `0` first. Cloud Shell is the PowerShell
launcher's only Linux target; on other Linux or macOS machines, use
[Without the exe](#without-the-exe).

## Without the exe

If you can't run the exe, run the installer from a clone of this repo with Node.js 22.13 or later:

```text
cd "installer"
npm install
npx consumption-central-installer --ui
```

Leave out `--ui` to answer the questions in the terminal. Other commands: `run`, `rerun-failed`,
`load-cowork`, `check`, `refresh`, `status`, `update`, `rotate-secret`, `github-token`, `access`,
`upload`, `deploy-app`, `uninstall`, `prereqs` and `preview`. `rerun-failed`, `load-cowork` and
`github-token` are for the Fabric route. `deploy-app` supports the model-backed Fabric app and the
CSV-backed No Fabric app. Add `--help`
for options. The exe takes the same commands, for example `ConsumptionCentralInstaller.exe status`.
`install --yes` keeps the secrets in the notebooks for a new Fabric install; read
[the trade-off](../installer/README.md#where-the-secrets-go) first, and add `--key-vault` to use
Key Vault instead. `--secret-days <n>` sets how long the client secret in the notebooks lasts.

**The app, from a clone.** On the No Fabric route, the installer deploys the app only with
Node.js 24.11 or later, a build of the app and the pinned managed apps CLI. From the repo root:

```text
cd app
npm ci
npm run build
cd ..
npm ci --ignore-scripts --omit=dev --prefix installer/managed-cli
```

Without them, the installer skips the app, says what to do, and finishes the rest. Then choose
**Deploy the app** (`deploy-app`).
