// @ts-check
/**
 * The API-only report says why a page is empty when its source isn't part of this install, instead
 * of showing blank figures. Only note and status measures change, and only while the source table
 * has no rows at all: once data loads, every measure reads exactly as the template wrote it.
 */

/** @typedef {{ github?: boolean, azure?: boolean }} ApiSources */

export const AZURE_NOTE_TABLE = 'AzureDeploymentHealth';
export const AZURE_NOTE_MEASURE = 'Azure Health Source Note';

const COWORK_TASKS_NO_SOURCE = 'No Cowork task data: tasks come only from the optional Viva Insights Cowork task export, '
  + "which this API-only install doesn't load. The Graph credit APIs don't provide tasks or task categories.";
const STUDIO_NO_USERS = 'No per-user Studio rows: per-user credits need the Power Platform admin center user export, '
  + "which the current API doesn't expose, so user, licence and concentration figures stay blank. "
  + 'Tenant, environment and agent figures are unaffected. ';

/** @param {ApiSources} sources */
export const githubReason = (sources) => (sources.github
  ? 'GitHub Copilot is connected, but no billed usage has loaded yet. Check the GitHub notebook run and its token.'
  : "GitHub Copilot isn't connected to this install, so these pages have no rows. Add it with install --data github=api; it uses a separate GitHub token.");

/** @param {ApiSources} sources */
export const azureReason = (sources) => (sources.azure
  ? 'The Azure source is configured, but no deployment or health rows have loaded yet. Check the Azure AI notebook run and its Azure role assignments.'
  : "Azure capacity and health aren't configured for this install, so this page has no rows. Add the optional Azure source with install --data azureAi=api; it needs separately granted Azure access.");

/** The GitHub note on each GitHub page: consumption, cost, optimization and forecast. */
export const GITHUB_NOTES = ['GHCP Basis Note', 'GHCP Cost Headline', 'GHCP Seat Review Note', 'GHCP Forecast Summary'];

/** @param {string} text */
const daxString = (text) => `"${text.replaceAll('"', '""')}"`;
/** @param {string} table */
const noRows = (table) => `ISBLANK(CALCULATE(COUNTROWS('${table.replaceAll("'", "''")}'), REMOVEFILTERS()))`;
/** @param {string | string[]} expression */
const text = (expression) => (Array.isArray(expression) ? expression.join('\n') : String(expression));

/**
 * @param {import('./model.js').ModelBim['model']} model
 * @param {string} table
 * @param {string} name
 */
function measure(model, table, name) {
  const found = model.tables.find((t) => t.name === table)?.measures?.find((/** @type {any} */ m) => m.name === name);
  if (!found) throw new Error(`The model has no ${table}[${name}] measure.`);
  return found;
}

/**
 * Replaces one exact piece of a measure's DAX.
 * @param {any} m @param {string} from @param {string} to
 */
function replaceOnce(m, from, to) {
  const dax = text(m.expression);
  if (dax.includes(to)) return;
  if (dax.split(from).length !== 2) throw new Error(`The ${m.name} measure no longer reads the way the installer expects.`);
  m.expression = dax.replace(from, to).split('\n');
}

/**
 * @param {import('./model.js').ModelBim['model']} model
 * @param {ApiSources} sources  The optional API sources this install reads.
 */
export function explainApiEmptyStates(model, sources) {
  replaceOnce(measure(model, 'Cowork Tasks', 'Cowork Task Status Message'),
    '_supplied = 0, "Task categories not supplied",', `_supplied = 0, ${daxString(COWORK_TASKS_NO_SOURCE)},`);

  replaceOnce(measure(model, 'Settings', 'Studio Snapshot Note'),
    '& IF(UserRows = 0, "No matching user-detail rows. ", "")',
    `& IF(${noRows('Credit Consumption (User)')}, ${daxString(STUDIO_NO_USERS)}, IF(UserRows = 0, "No matching user-detail rows. ", ""))`);

  const github = githubReason(sources);
  for (const name of GITHUB_NOTES) {
    const m = measure(model, 'GitHub Usage', name);
    const dax = text(m.expression);
    if (dax.includes(github)) continue;
    m.expression = ['// API-only: when no GitHub rows have loaded, say why instead of describing empty figures.',
      'IF(', `    ${noRows('GitHub Usage')},`, `    ${daxString(github)},`, ...dax.split('\n').map((l) => `    ${l}`), ')'];
  }

  const azure = model.tables.find((t) => t.name === AZURE_NOTE_TABLE);
  if (!azure) throw new Error(`The model has no ${AZURE_NOTE_TABLE} table.`);
  azure.measures ??= [];
  azure.measures = azure.measures.filter((/** @type {any} */ m) => m.name !== AZURE_NOTE_MEASURE);
  azure.measures.push({
    name: AZURE_NOTE_MEASURE,
    expression: ['IF(', `    ${noRows(AZURE_NOTE_TABLE)},`, `    ${daxString(azureReason(sources))},`,
      '    "Deployments, capacity and health come from the optional Azure source."', ')'],
    displayFolder: 'Azure\\Narrative',
    description: 'Why the Capacity & Health page is empty in an API-only install, or where its rows come from.',
    lineageTag: '3c0f7a52-1d4e-5b8a-9e61-a2f4c7d80b13',
  });
}
