// @ts-check
/** Command-line entry point. */
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { AZ_LOGIN } from './auth.js';
import { orgUrl } from './clients/dataverse.js';
import { archiveConfig, DEFAULT_CONFIG_FILE, loadConfig, newConfig } from './config.js';
import { HttpError } from './http.js';
import { connect, createCtx, preview, runCommand } from './install.js';
import { adoptUploadedRecord, cloudShellKeepsFiles, cloudShellRecordMessage, commandLine, inCloudShell } from './launch.js';
import { runWizard } from './server.js';
import { loadSources } from './sources.js';
import { PRODUCT, PRODUCT_ID, UPLOAD_DIR } from './product.js';
import { recordWorkspaceGone, staleRecordMessage } from './steps/fabric.js';
import { isResumeLater, MAX_SECRET_DAYS, NOTEBOOK_SECRET_DAYS } from './steps/identity.js';
import { billingScopeFrom, validateBillingScope, validateEnterprise } from './steps/plan.js';
import { githubHost } from './clients/github.js';
import { paxHostProblem, ROUTE_NAMES, settledRoute, TARGETS } from './target.js';
import { isVivaId } from './transform/dataflow.js';
import { c, createUi } from './ui.js';
import { apiOnlyDataSources, defaultDataSources, DATA_SOURCE_IDS, parseDataFlags } from './uploads.js';

/** @typedef {import('./target.js').Target} Target */

const COMMANDS = ['install', 'update', 'run', 'rerun-failed', 'load-cowork', 'check', 'refresh', 'status', 'rotate-secret', 'github-token', 'access', 'upload', 'deploy-app', 'uninstall', 'prereqs', 'preview'];

/** Flags that go with either route: the Fabric route's Dataflow reads the Viva Insights query, and the other route's report does. */
const BOTH_ROUTES = new Set(['viva-partition', 'viva-query']);

/**
 * The route the command line settles: --target, else the install record's route, else the route
 * that the route-specific flags given belong to. Throws when flags from both routes are given, or
 * flags that don't belong to the route.
 * @param {{ target?: Target, fabricFlags: string[], paxFlags: string[], dataSources?: Partial<import('./uploads.js').DataSourceModes> }} args
 * @param {Target | undefined} settled  The install record's route, when it has started on one.
 * @returns {Target | undefined}
 */
export function routeFromFlags(args, settled) {
  const list = (/** @type {string[]} */ flags) => (flags.length > 1 ? `${flags.slice(0, -1).join(', ')} and ${flags[flags.length - 1]} are` : `${flags[0]} is`);
  const { paxFlags } = args;
  const route = args.target ?? settled;
  const data = Object.keys(args.dataSources ?? {});
  const paxData = (route === 'pax' || paxFlags.length > 0) && data.length > 0 && data.every((id) => id === 'costManagement' || id === 'studioCredits');
  const fabricFlags = paxData ? args.fabricFlags.filter((f) => f !== '--data') : args.fabricFlags;
  if (fabricFlags.length && paxFlags.length) {
    throw new Error(`${list(fabricFlags)} for the ${ROUTE_NAMES.fabric} route and ${list(paxFlags)} for the ${ROUTE_NAMES.pax} route, so they can't go together.`);
  }
  const why = args.target ? `--target ${args.target}` : 'this install record';
  const so = (/** @type {string[]} */ flags) => (flags.length > 1 ? "so they don't" : "so it doesn't");
  if (route === 'pax' && fabricFlags.length) throw new Error(`${list(fabricFlags)} for the ${ROUTE_NAMES.fabric} route, ${so(fabricFlags)} go with ${why}.`);
  if (route === 'fabric' && paxFlags.length) throw new Error(`${list(paxFlags)} for the ${ROUTE_NAMES.pax} route, ${so(paxFlags)} go with ${why}.`);
  return route ?? (fabricFlags.length ? 'fabric' : paxFlags.length ? 'pax' : undefined);
}

/** The `--help` text, naming the command the way it was started. */
export const help = () => `Sets up ${PRODUCT.name}: its data, semantic model and report, on one of two routes.
  ${ROUTE_NAMES.fabric}: notebooks and a pipeline in a Fabric workspace load a Lakehouse each day.
  ${ROUTE_NAMES.pax}: the report reads Viva Insights and the CSV exports in a
    SharePoint folder itself, and a daily task on this Windows PC runs PAX to keep the org file
    there. Viewers open the same files in the app.
The install record says which route an install is on, so the other commands need no flag.

Usage: ${commandLine('[command] [options]')}
       ${commandLine('--ui [options]')}

Commands:
  install          Set up ${PRODUCT.name}, or repair it from the install record (default)
  update           Push this checkout to the install: Fabric's notebooks, pipeline and semantic
                   model, or PAX's scripts on this PC, the report and the app
  run              Fabric: run the pipeline now, then the data check. PAX: run the refresh now,
                   which replaces the org file
  rerun-failed     Fabric: run again only the loads that failed in the latest pipeline run
  load-cowork      Fabric: once the Cowork Dataflow is signed in, refresh it, load the Viva
                   credits and refresh the semantic model
  check            Fabric: run the data check again, without the pipeline. PAX: check the app
                   registration can still write to the SharePoint folder
  refresh          Refresh the semantic model now
  status           Show recent runs and refreshes, the last data check and when secrets expire
  rotate-secret    Create new client secrets: Fabric's for Key Vault and the model's connection,
                   or PAX's in Credential Manager on this PC
  github-token     Fabric: replace the GitHub token the GitHub billing notebook reads, e.g.
                   when it expires
  access           Who can view: the viewer group, its members and owners, its Build on the
                   model and the report share
  upload [files]   Upload files. Fabric: CSV exports to the drop folder (${UPLOAD_DIR}),
                   which the next run loads. PAX: files such as CSV exports to the SharePoint
                   folder, which the report reads each time it refreshes
  deploy-app       Deploy this install's app (Fabric: model-backed; PAX: CSV-backed)
  uninstall        Fabric: delete the workspace's managed private endpoints, then the workspace.
                   PAX: remove the task, the app, the report and the site access the installer
                   gave; SharePoint keeps its files
  prereqs          Check the roles, licences, capacities and Azure access you have and lack.
                   Read-only; works before anything is installed. --target pax checks the
                   ${ROUTE_NAMES.pax} route's
  preview          Write what would be deployed to a folder, without signing in

Options:
  --ui                 Run the installer in your browser instead of the terminal, and choose
                       the command there. Only this computer can reach the page.
  --no-open            With --ui: print the link instead of opening the browser
  --config <file>      Install record (default ./${DEFAULT_CONFIG_FILE})
  --source <dir>       The repo folder to deploy from (default: this checkout)
  --tenant <id>        Tenant ID or domain to sign in to
  --target <target>    The route, fabric or pax. install asks when it's left out, and an install
                       record keeps the route it started on
  --device-code        Sign in with a code on another device instead of a browser. The default
                       in Azure Cloud Shell
  --use-az             Use the account you are signed in to with the Azure CLI. In Azure Cloud
                       Shell, run ${AZ_LOGIN} first
  --out <dir>          With preview: where to write (default ./${PRODUCT_ID}-preview)
  --viva-partition <id>
  --viva-query <id>    With install: the Viva Insights partition and query the Cowork credits come
                       from. On the ${ROUTE_NAMES.fabric} route the Cowork credits Dataflow reads
                       them (needs coworkCredits=api); on the other, the report does
  --yes                Take saved answers and defaults without asking. It never lets Fabric clear a
                       model's data: add --allow-model-reset for that
  --no-wait            Don't wait for the first load or a refresh to finish
  --verbose            Print each API call
  -h, --help           Show this help
  -v, --version        Show the version

${ROUTE_NAMES.fabric} route options. Without --target or an install record, they choose this route:
  --api-only           Default for NEW Fabric installs: app-registration Graph credit APIs,
                       no Viva Insights or CSV sources. With install/preview, explicitly reset
                       a saved source selection to this profile before applying --data.
                       Other sources default to skip; opt into supported APIs with --data.
                       This profile is saved in the install record and cannot enable Viva.
  --legacy-sources     With install/preview: explicitly choose the separate Viva/CSV source
                       profile. Existing install records keep their saved choices by default.
  --data <id=mode>     With install: how a source arrives, api, csv or skip. Repeat it or use
                       commas, e.g. --data studioCredits=flow,github=api. flow is the Power
                       Automate flow, the api mode of studioCredits. Use studioCredits=reports
                       to explicitly opt in to delegated-only Studio reports. These optional
                       sources are not required for the app-registration core dashboard.
                       Sources: ${DATA_SOURCE_IDS.join(', ')}
  --csv <file>         With install: an export to upload during the install. Repeat for more.
  --studio-flow        With install: same as --data studioCredits=api, the daily flow that reads
                       Copilot Studio credits from the licensing API
  --flow-environment <url>
                       With install: the Power Platform environment to create the flows in
  --flow-identity <user|app>
                       With install: who the flows write to OneLake as. user (default): a person
                       signs in to an HTTP with Microsoft Entra ID connection; no Key Vault.
                       app: the app registration, with its secret from Key Vault. The vault must
                       allow public network access.
  --github-enterprise <slug>
                       With install: the enterprise, as in github.com/enterprises/<slug>, whose
                       Copilot billing Ingest_GitHub_API reads (needs github=api)
  --github-host <https://host>
                       With install: GitHub Cloud web host (default https://github.com).
                       For data residency, https://<subdomain>.ghe.com (needs github=api)
  --billing-scope <id> With install: the subscription (/subscriptions/<id>), billing account or
                       billing profile Ingest_CommercialTerms reads the credit rate from (needs
                       commercialTerms=api)
  --run                With upload: run the pipeline straight after, to load the files now
  --no-key-vault       With install: no Key Vault, the default for a new Fabric install. The client
                       secret goes in the notebooks, where anyone with a role in the workspace can
                       read it. Same as --secret-in-notebook.
  --key-vault          With install: keep the client secret in Azure Key Vault instead, so workspace
                       roles don't expose it. Needed with --yes to choose Key Vault for a new install.
  --secret-days <n>    With install or rotate-secret, and no Key Vault: how many days the secret in
                       the notebooks lasts, 1 to ${MAX_SECRET_DAYS} (default ${NOTEBOOK_SECRET_DAYS}). Each install, repair or update
                       replaces it.
  --allow-model-reset  With install, update or access: when Fabric can't update a model and keep its
                       data, clear the data and reload it without asking. Reports on that model show
                       no data until the reload finishes

${ROUTE_NAMES.pax} route options. Without --target or an install record, they choose this route:
  --target pax --data costManagement=api,studioCredits=reports
                       Opt in to the Graph beta collector and Studio usage reports preview.
  --environment-id <id>
                       With install or deploy-app: the Power Platform environment for a new app.
                       Default: your developer environment
  --folder <path>      With upload: a subfolder of the SharePoint folder to upload to, such as
                       Exports/2026. Missing folders are created
  --accept-drop        With run: read the user directory now and publish the org file even when
                       it has under half the rows of the last one, after a genuine drop such as a
                       clean-up of old accounts. For this run only: the daily runs check again
`;

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 */
export function parseCli(argv, env = process.env) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: 'string' },
      source: { type: 'string' },
      tenant: { type: 'string' },
      target: { type: 'string' },
      'device-code': { type: 'boolean' },
      'use-az': { type: 'boolean' },
      out: { type: 'string' },
      yes: { type: 'boolean', short: 'y' },
      'no-wait': { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      ui: { type: 'boolean' },
      'no-open': { type: 'boolean' },
      verbose: { type: 'boolean' },
      data: { type: 'string', multiple: true },
      'api-only': { type: 'boolean' },
      'legacy-sources': { type: 'boolean' },
      csv: { type: 'string', multiple: true },
      'studio-flow': { type: 'boolean' },
      'flow-environment': { type: 'string' },
      'flow-identity': { type: 'string' },
      'viva-partition': { type: 'string' },
      'viva-query': { type: 'string' },
      'github-enterprise': { type: 'string' },
      'github-host': { type: 'string' },
      'billing-scope': { type: 'string' },
      run: { type: 'boolean' },
      'secret-in-notebook': { type: 'boolean' },
      'no-key-vault': { type: 'boolean' },
      'key-vault': { type: 'boolean' },
      'secret-days': { type: 'string' },
      'allow-model-reset': { type: 'boolean' },
      'environment-id': { type: 'string' },
      folder: { type: 'string' },
      'accept-drop': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  const command = values['dry-run'] ? 'preview' : positionals[0] ?? 'install';
  const files = command === 'upload' ? positionals.slice(1) : [];
  if (command !== 'upload' && positionals.length > 1) throw new Error(`Unexpected argument: ${positionals[1]}`);
  if (!COMMANDS.includes(command)) throw new Error(`Unknown command "${command}". Try --help.`);
  if (values.run && command !== 'upload') throw new Error('--run goes with upload.');
  if (values['accept-drop'] && command !== 'run') throw new Error('--accept-drop goes with run.');
  const noVaultFlag = values['no-key-vault'] ? '--no-key-vault' : values['secret-in-notebook'] ? '--secret-in-notebook' : undefined;
  if (values['api-only'] && noVaultFlag) throw new Error('--api-only requires secure credential storage; inline notebook secrets are not supported.');
  if (noVaultFlag && command !== 'install') throw new Error(`${noVaultFlag} goes with install.`);
  if (values['key-vault'] && command !== 'install') throw new Error('--key-vault goes with install.');
  if (values['key-vault'] && noVaultFlag) throw new Error(`--key-vault can't go with ${noVaultFlag}.`);
  /** @type {number | undefined} */
  let secretDays;
  if (values['secret-days'] !== undefined) {
    if (command !== 'install' && command !== 'rotate-secret') throw new Error('--secret-days goes with install or rotate-secret.');
    secretDays = Number(values['secret-days']);
    if (!Number.isInteger(secretDays) || secretDays < 1 || secretDays > MAX_SECRET_DAYS) throw new Error(`--secret-days must be a whole number from 1 to ${MAX_SECRET_DAYS}.`);
  }
  const installOnly = ['studio-flow', 'flow-environment', 'flow-identity', 'viva-partition', 'viva-query', 'github-enterprise', 'github-host', 'billing-scope'].filter((k) => values[/** @type {'studio-flow'} */ (k)] !== undefined);
  if ((values.data?.length || values.csv?.length || installOnly.length) && !['install', 'preview'].includes(command)) {
    throw new Error(`--data, --csv${installOnly.map((k) => ` and --${k}`).join('')} go with install. To add exports later, use upload.`);
  }
  const identity = values['flow-identity'];
  if (identity !== undefined && identity !== 'user' && identity !== 'app') throw new Error('--flow-identity must be "user" or "app".');
  if (identity === 'app' && noVaultFlag) throw new Error(`--flow-identity app reads the secret from Key Vault, so it can't go with ${noVaultFlag}.`);
  if (values['api-only'] && !['install', 'preview'].includes(command)) throw new Error('--api-only goes with install or preview.');
  if (values['legacy-sources'] && !['install', 'preview'].includes(command)) throw new Error('--legacy-sources goes with install or preview.');
  if (values['api-only'] && values['legacy-sources']) throw new Error('Choose one of --api-only and --legacy-sources.');
  if (values['api-only'] && (values.csv?.length || values['viva-partition'] || values['viva-query'])) {
    throw new Error('--api-only cannot use CSV exports or Viva Insights.');
  }
  const dataSources = {
    ...(values['api-only'] ? apiOnlyDataSources() : {}),
    ...parseDataFlags(values.data ?? []),
  };
  if (values['api-only'] && (dataSources.coworkCredits !== 'skip' || dataSources.coworkTasks !== 'skip'
      || Object.values(dataSources).includes('csv'))) {
    throw new Error('--api-only requires Cowork Viva credits and tasks to be skipped, and all other sources to use an API or Skip.');
  }
  for (const k of /** @type {const} */ (['viva-partition', 'viva-query'])) {
    if (values[k] !== undefined && !isVivaId(values[k])) throw new Error(`--${k} should be a GUID, as Viva Insights shows it.`);
  }
  const githubEnterprise = values['github-enterprise']?.trim();
  const ghHost = values['github-host'] === undefined ? undefined : githubHost(values['github-host']);
  const billingScope = values['billing-scope'] === undefined ? undefined : billingScopeFrom(values['billing-scope']);
  for (const [flag, value, check] of /** @type {const} */ ([
    ['--github-enterprise', githubEnterprise, validateEnterprise],
    ['--billing-scope', billingScope, validateBillingScope],
  ])) {
    const ok = value === undefined ? true : check(value);
    if (ok !== true) throw new Error(`${flag} should be ${ok[0].toLowerCase()}${ok.slice(1)}`);
  }
  /** @type {string | undefined} */
  let flowEnvironment;
  if (values['flow-environment'] !== undefined) {
    try {
      flowEnvironment = orgUrl(values['flow-environment']);
    } catch {
      throw new Error('--flow-environment should be the environment URL, such as https://contoso.crm.dynamics.com.');
    }
  }
  if (values['device-code'] && values['use-az']) throw new Error('Choose one of --device-code and --use-az.');
  const cloudShell = inCloudShell(env);
  if (values.ui && cloudShell) throw new Error('Azure Cloud Shell can\'t open the installer\'s page in your browser. Leave out --ui to answer in the terminal.');
  const target = values.target;
  if (target !== undefined && !TARGETS.includes(/** @type {Target} */ (target))) throw new Error('--target must be "fabric" or "pax".');
  if (target === 'pax' && cloudShell) throw new Error(/** @type {string} */ (paxHostProblem({ platform: process.platform, cloudShell })));
  const environmentId = values['environment-id'];
  if (environmentId !== undefined) {
    if (command !== 'install' && command !== 'deploy-app') throw new Error('--environment-id goes with install or deploy-app.');
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(environmentId)) throw new Error('--environment-id should be the environment\'s ID, as the Power Platform admin center shows it, such as Default-<tenant ID>.');
  }
  if (values.folder !== undefined && command !== 'upload') throw new Error('--folder goes with upload.');
  const fabricFlags = [
    ...(values['api-only'] ? ['--api-only'] : []),
    ...(values['legacy-sources'] ? ['--legacy-sources'] : []),
    ...(values.data?.length ? ['--data'] : []),
    ...(values.csv?.length ? ['--csv'] : []),
    ...installOnly.filter((k) => !BOTH_ROUTES.has(k)).map((k) => `--${k}`),
    ...(values.run ? ['--run'] : []),
    ...(noVaultFlag ? [noVaultFlag] : []),
    ...(values['key-vault'] ? ['--key-vault'] : []),
    ...(values['secret-days'] !== undefined ? ['--secret-days'] : []),
    ...(values['allow-model-reset'] ? ['--allow-model-reset'] : []),
  ];
  const paxFlags = [
    ...(environmentId !== undefined ? ['--environment-id'] : []),
    ...(values.folder !== undefined ? ['--folder'] : []),
    ...(values['accept-drop'] ? ['--accept-drop'] : []),
  ];
  routeFromFlags({ target: /** @type {Target | undefined} */ (target), fabricFlags, paxFlags, dataSources }, undefined);
  if (values.ui && (target !== undefined || paxFlags.length)) throw new Error('With --ui, choose where it runs on the page.');
  if (values.ui && (positionals.length || values['dry-run'])) throw new Error('--ui opens a home page where you choose what to do. Leave out the command.');
  if (values.ui && values.yes) throw new Error('Choose one of --ui and --yes.');
  if (values.ui && (values['api-only'] || values['legacy-sources'] || values.data?.length || values.csv?.length || installOnly.length)) throw new Error('With --ui, choose data sources and exports on the Data sources page.');
  if (values['allow-model-reset'] && !['install', 'update', 'access'].includes(command)) throw new Error('--allow-model-reset goes with install, update or access.');
  if (values.ui && values['allow-model-reset']) throw new Error('With --ui, the page asks before a model\'s data is cleared. Leave out --allow-model-reset.');
  return {
    command,
    configFile: resolve(values.config ?? DEFAULT_CONFIG_FILE),
    sourceDir: values.source,
    tenantId: values.tenant,
    target: /** @type {Target | undefined} */ (target),
    environmentId,
    folder: values.folder,
    fabricFlags,
    paxFlags,
    // Cloud Shell has no browser to sign in with.
    method: /** @type {'browser' | 'device-code' | 'azure-cli'} */ (values['use-az'] ? 'azure-cli' : values['device-code'] || cloudShell ? 'device-code' : 'browser'),
    cloudShell,
    outDir: values.out ?? `${PRODUCT_ID}-preview`,
    yes: !!values.yes,
    wait: !values['no-wait'],
    ui: !!values.ui,
    open: !values['no-open'],
    verbose: !!values.verbose,
    dataSources,
    apiOnly: !!values['api-only'],
    legacySources: !!values['legacy-sources'],
    csvFiles: values.csv ?? [],
    studioFlow: values['studio-flow'],
    flowEnvironment,
    flowIdentity: /** @type {import('./config.js').FlowIdentity | undefined} */ (identity),
    vivaPartition: values['viva-partition']?.trim(),
    vivaQuery: values['viva-query']?.trim(),
    githubEnterprise,
    githubHost: ghHost,
    billingScope,
    files,
    run: values.run,
    acceptDrop: !!values['accept-drop'],
    secretInNotebook: !!noVaultFlag,
    useKeyVault: !!values['key-vault'],
    secretDays,
    allowModelReset: !!values['allow-model-reset'],
    help: !!values.help,
    version: !!values.version,
  };
}

export function version() {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  return String(pkg.version);
}

/**
 * Applies --data, the flow flags, the Viva IDs, the GitHub enterprise and the billing scope to the
 * install record's answers. The Data sources screen then opens with them, and --yes takes them as
 * they are.
 * @param {import('./config.js').InstallConfig} config
 * @param {{ dataSources: Partial<import('./uploads.js').DataSourceModes>, apiOnly?: boolean, legacySources?: boolean, studioFlow?: boolean, flowEnvironment?: string, flowIdentity?: import('./config.js').FlowIdentity, vivaPartition?: string, vivaQuery?: string, githubEnterprise?: string, githubHost?: string, billingScope?: string }} args
 */
export function applyDataFlags(config, args) {
  if (args.apiOnly) config.apiOnly = true;
  if (args.legacySources) {
    config.apiOnly = false;
    config.dataSources = defaultDataSources();
  }
  // --studio-flow is the same as studioCredits=api; with csv or alone, it means api.
  const studio = args.studioFlow && !['skip', 'reports'].includes(args.dataSources.studioCredits ?? '') ? { studioCredits: /** @type {const} */ ('api') } : {};
  const sources = { ...args.dataSources, ...studio };
  if (Object.keys(sources).length) config.dataSources = { ...config.dataSources, ...sources };
  if (config.apiOnly && (config.dataSources.coworkCredits !== 'skip' || config.dataSources.coworkTasks !== 'skip' ||
      Object.values(config.dataSources).includes('csv'))) {
    throw new Error('The default app-registration API profile cannot use Viva Insights or CSV exports. Select --legacy-sources explicitly for that separate profile.');
  }
  if (args.flowEnvironment && args.flowEnvironment !== config.uploads.flowEnvironment?.url) config.uploads.flowEnvironment = { url: args.flowEnvironment };
  if (args.flowIdentity) config.uploads.flowIdentity = args.flowIdentity;
  if (args.vivaPartition) config.consumption.vivaPartition = args.vivaPartition;
  if (args.vivaQuery) config.consumption.vivaQuery = args.vivaQuery;
  if (args.githubEnterprise) {
    const gh = (config.github ??= {});
    if (gh.enterprise && gh.enterprise.toLowerCase() !== args.githubEnterprise.toLowerCase()) {
      // As in the plan: the token's owner may not manage the new enterprise's billing.
      delete gh.tokenSetAt;
      delete gh.tokenExpires;
    }
    gh.enterprise = args.githubEnterprise;
  }
  if (args.githubHost !== undefined) {
    const gh = (config.github ??= {});
    const host = githubHost(args.githubHost);
    if (githubHost(gh.host) !== host) {
      delete gh.tokenSetAt;
      delete gh.tokenExpires;
    }
    gh.host = host;
  }
  if (args.billingScope) {
    const ct = (config.commercialTerms ??= {});
    if (!ct.scope || billingScopeFrom(ct.scope).toLowerCase() !== args.billingScope.toLowerCase()) {
      // A new scope is read again after setup, and the plan names it again.
      delete ct.ranAt;
      delete ct.status;
      delete ct.scopeName;
    }
    ct.scope = args.billingScope;
  }
}

/**
 * When the install record's workspace is gone, offers to set the record aside and start fresh.
 * Only install can start fresh; other commands stop and say so.
 * @param {{ ui: import('./ui.js').Ui, config: import('./config.js').InstallConfig, file: string, fabric: { getWorkspace: (id: string) => Promise<any> }, tenantId?: string, command: string }} o
 * @returns {Promise<boolean>} whether the record was set aside
 */
export async function startFresh(o) {
  const gone = await recordWorkspaceGone({ config: o.config, fabric: o.fabric, tenantId: o.tenantId });
  if (!gone) return false;
  const why = staleRecordMessage(gone);
  if (o.command !== 'install') throw new Error(`${why} To start fresh, run install.`);
  if (o.ui.yes) throw new Error(`${why} To start fresh, run install without --yes.`);
  o.ui.warn(why);
  if (!(await o.ui.confirm('Start fresh? The old install record is kept beside the new one, renamed with the date and time.', true))) return false;
  o.ui.ok(`The old install record is now ${archiveConfig(o.file)}`);
  return true;
}

/**
 * @param {string[]} argv
 * @returns {Promise<number>} Exit code.
 */
export async function main(argv) {
  let verbose = false;
  try {
    const args = parseCli(argv);
    verbose = args.verbose;
    if (args.help) {
      process.stdout.write(help());
      return 0;
    }
    if (args.version) {
      process.stdout.write(`${version()}\n`);
      return 0;
    }
    const debug = verbose ? (/** @type {string} */ m) => process.stderr.write(`${c.dim(m)}\n`) : undefined;
    if (args.ui) {
      await runWizard({ configFile: args.configFile, sourceDir: args.sourceDir, tenantId: args.tenantId, method: args.method, open: args.open, version: version(), debug });
      return 0;
    }
    const ui = createUi({ yes: args.yes });
    const uploaded = args.cloudShell && args.command !== 'prereqs' ? adoptUploadedRecord(args.configFile) : undefined;
    const loaded = loadConfig(args.configFile);
    let config = loaded.config;
    const existed = loaded.existed;
    const settled = settledRoute(config);
    if (settled && args.target && args.target !== settled && !['prereqs', 'preview'].includes(args.command)) {
      throw new Error(`This install record is for the ${ROUTE_NAMES[settled]} route. Use a separate --config file to set up the other route.`);
    }
    let target = routeFromFlags(args, settled);
    if (!existed && target === 'pax') config = newConfig('pax');
    if (target) config.target = target;
    const sources = loadSources(args.sourceDir);
    applyDataFlags(config, args);

    ui.line(c.bold(`Consumption Central installer ${version()}`));
    if (args.command === 'preview') {
      preview({ ui, config, sources, outDir: args.outDir });
      return 0;
    }
    if (args.command !== 'install' && args.command !== 'prereqs' && !existed) throw new Error(`No install record at ${args.configFile}. Run the installer first, or pass --config.`);
    if (uploaded) ui.note(`Moved the install record you uploaded from ${uploaded}.`);
    if (existed) ui.note(`Install record: ${args.configFile}`);
    if (args.cloudShell && args.command !== 'prereqs') {
      ui.note('Azure Cloud Shell signs you out after 20 minutes without input. If that stops the installer, run the same command again: it carries on from the install record. --no-wait saves waiting for the first load.');
    }

    ui.note(args.method === 'azure-cli' ? 'Using your Azure CLI sign-in…' : 'Signing in…');
    const { api, user, getToken } = await connect({
      tenantId: args.tenantId ?? config.tenantId,
      method: args.method,
      ui,
      debug,
      checkTokens: args.cloudShell && args.method === 'azure-cli',
    });
    if (existed && args.command !== 'prereqs' && (await startFresh({ ui, config, file: args.configFile, fabric: api.fabric, tenantId: user.tenantId, command: args.command }))) {
      config = loadConfig(args.configFile).config;
      // The old record's route went with it.
      target = routeFromFlags(args, undefined);
      if (target === 'pax') config = newConfig('pax');
      if (target) config.target = target;
      applyDataFlags(config, args);
    }
    const ctx = createCtx({ ui, config, file: args.configFile, api, user, sources, getToken });
    ctx.targetChosen = !!target;
    if (args.environmentId) ctx.environmentId = args.environmentId;
    ctx.csvFiles = args.csvFiles;
    if (args.secretInNotebook) ctx.secretInNotebook = true;
    if (args.useKeyVault) ctx.useKeyVault = true;
    if (args.allowModelReset) ctx.allowModelReset = true;
    if (args.secretDays) config.app.secretDays = args.secretDays;
    try {
      const ok = await runCommand(ctx, args.command, { wait: args.wait, files: args.files, run: args.run, folder: args.folder, acceptDrop: args.acceptDrop });
      return ok ? 0 : 1;
    } finally {
      // Also after a failure part way: the record is what lets the next run carry on.
      if (args.cloudShell && !cloudShellKeepsFiles() && existsSync(args.configFile)) ui.warn(cloudShellRecordMessage(args.configFile));
    }
  } catch (err) {
    const e = /** @type {any} */ (err);
    if (e?.name === 'ExitPromptError') {
      process.stderr.write('\nCancelled.\n');
      return 130;
    }
    if (isResumeLater(e)) {
      process.stderr.write(`\n${c.yellow('!')} ${e.message}\n`);
      return 0;
    }
    if (/device_code_expired|expired_token|code_expired/i.test(String(e?.message ?? e?.errorCode ?? ''))) {
      process.stderr.write(`\n${c.red('✗')} The sign-in code expired before it was used. Run the installer again and enter the new code within 15 minutes.\n`);
      return 1;
    }
    process.stderr.write(`\n${c.red('✗')} ${e?.message ?? String(err)}\n`);
    if (verbose && err instanceof HttpError && err.body) process.stderr.write(`${c.dim(JSON.stringify(err.body, null, 2))}\n`);
    else if (verbose && e?.stack) process.stderr.write(`${c.dim(e.stack)}\n`);
    return 1;
  }
}
