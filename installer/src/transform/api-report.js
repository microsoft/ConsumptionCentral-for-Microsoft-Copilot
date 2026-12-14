// @ts-check
import { AZURE_NOTE_MEASURE, AZURE_NOTE_TABLE } from './api-empty-states.js';
import { STUDIO_SNAPSHOT_COLUMNS, STUDIO_SNAPSHOT_TABLE } from './studio-snapshot.js';

export const API_PAGE = 'api-source-data';
export const API_DETAIL_PAGE = 'api-resource-billing';
/** The API pages go just before this template page, or last when the template has none. */
export const API_PAGES_BEFORE = 'how-to-read';
/** The card on the Azure Capacity & Health page that says why it's empty. */
export const AZURE_NOTE_PATH = 'definition/pages/azure-capacity-health/visuals/api_azure_source_note/visual.json';

/**
 * A note card bound to AzureDeploymentHealth[Azure Health Source Note], styled like the template's
 * GitHub basis note when the template has it.
 * @param {import('./report.js').ReportParts} parts
 * @param {string} schema
 */
function azureNoteCard(parts, schema) {
  const style = parts.find((p) => p.path === 'definition/pages/ghcp-consumption/visuals/gc_basis/visual.json');
  const base = style ? JSON.parse(style.data.toString('utf8')) : { $schema: schema, visual: { visualType: 'cardVisual' } };
  const visual = {
    ...base,
    name: 'api_azure_source_note',
    position: { x: 1040, y: 646, z: 9000, width: 226, height: 68, tabOrder: 9000 },
    visual: {
      ...base.visual,
      query: { queryState: { Data: { projections: [{
        field: { Measure: { Expression: { SourceRef: { Entity: AZURE_NOTE_TABLE } }, Property: AZURE_NOTE_MEASURE } },
        queryRef: `${AZURE_NOTE_TABLE}.${AZURE_NOTE_MEASURE}`, nativeQueryRef: AZURE_NOTE_MEASURE, displayName: 'Source',
      }] } } },
    },
  };
  return { path: AZURE_NOTE_PATH, data: Buffer.from(JSON.stringify(visual), 'utf8') };
}

/**
 * The full template report plus the API pages, which expose only explicitly selected sources,
 * never stale optional-source tables. The report opens on its first page.
 * @param {import('./report.js').ReportParts} parts
 * @param {{studioReports?: boolean, studioSnapshot?: boolean, azure?: boolean}} [options]
 */
export function withApiSourcePage(parts, options = {}) {
  const json = (/** @type {string} */ path) => {
    const part = parts.find((p) => p.path === path);
    if (!part) throw new Error(`The report template is missing ${path}.`);
    return JSON.parse(part.data.toString('utf8'));
  };
  const page = json(parts.some((p) => p.path === 'definition/pages/exec-overview/page.json')
    ? 'definition/pages/exec-overview/page.json' : `definition/pages/${API_PAGE}/page.json`);
  const schemaPart = parts.find((p) => p.path.endsWith('/visual.json'));
  if (!schemaPart) throw new Error('The report template has no visual schema to reuse.');
  const schema = JSON.parse(schemaPart.data.toString('utf8')).$schema;
  const pages = json('definition/pages/pages.json');
  const root = `definition/pages/${API_PAGE}`;
  const encode = (/** @type {string} */ path, /** @type {any} */ value) => ({ path, data: Buffer.from(JSON.stringify(value), 'utf8') });
  const literal = (/** @type {string} */ value) => ({ expr: { Literal: { Value: value } } });
  /** @param {string} name @param {number} y @param {string} text @param {number} [size] @param {string} [pageName] @param {number} [width] */
  const text = (name, y, text, size = 16, pageName = API_PAGE, width = 1232) => encode(`definition/pages/${pageName}/visuals/${name}/visual.json`, {
    $schema: schema, name, position: { x: 24, y, z: y, width, height: size > 20 ? 60 : 64, tabOrder: y },
    visual: {
      visualType: 'textbox',
      objects: { general: [{ properties: { paragraphs: [{ textRuns: [{ value: text, textStyle: { fontSize: `${size}px`, color: '#242424' } }] }] } }] },
    },
  });
  /** @param {string} name @param {number} y @param {string} title @param {string} table @param {string[]} columns @param {{page?: string,height?: number,labels?: Record<string,string>}} [opts] */
  const table = (name, y, title, table, columns, opts = {}) => encode(`definition/pages/${opts.page ?? API_PAGE}/visuals/${name}/visual.json`, {
    $schema: schema, name, position: { x: 24, y, z: y, width: 1232, height: opts.height ?? 190, tabOrder: y },
    visual: {
      visualType: 'tableEx',
      query: { queryState: { Values: { projections: columns.map((column) => ({
        field: { Column: { Expression: { SourceRef: { Entity: table } }, Property: column } },
        queryRef: `${table}.${column}`, nativeQueryRef: column, displayName: opts.labels?.[column] ?? column,
      })) } } },
      objects: {
        columnHeaders: [{ properties: { fontSize: literal('14D'), autoSizeColumnWidth: literal('true'), columnAdjustment: literal("'growToFit'") } }],
        values: [{ properties: { fontSize: literal('14D') } }],
      },
      visualContainerObjects: { title: [{ properties: { show: literal('true'), fontSize: literal('16D'), text: literal(`'${title.replaceAll("'", "''")}'`) } }] },
    },
  });
  const detailRoot = `definition/pages/${API_DETAIL_PAGE}`;
  const detailCount = Number(!!options.studioReports) + (options.azure ? 2 : 0);
  const detailDate = detailCount ? json(parts.some((p) => p.path === 'definition/pages/all-products/visuals/ap_period/visual.json')
    ? 'definition/pages/all-products/visuals/ap_period/visual.json' : `${detailRoot}/visuals/api_daily_date/visual.json`) : undefined;
  if (detailDate) {
    detailDate.name = 'api_daily_date';
    detailDate.position = { x: 920, y: 20, z: 145, width: 336, height: 110, tabOrder: 145 };
    const projection = detailDate.visual.query.queryState.Values.projections[0];
    projection.field.Column.Expression.SourceRef.Entity = 'Date';
    projection.queryRef = 'Date.Date';
    detailDate.visual.objects.header[0].properties.text = literal("'DAILY DATE WINDOW'");
    detailDate.visual.visualContainerObjects = {
      padding: [{ properties: { top: literal('8D'), bottom: literal('8D'), left: literal('8D'), right: literal('8D') } }],
    };
  }
  const detailHeight = detailCount === 3 ? 240 : detailCount === 2 ? 280 : 400;
  let detailY = 150;
  const detailTables = [];
  if (options.studioReports) {
    detailTables.push(table('api_daily_resources', detailY, 'Power Platform: daily resources by product, in credits',
      'Credit Consumption (Agent)', ['Usage_Date', 'Product', 'Agent_Name', 'Billable_Feature', 'Billed_credit', 'Non_billed_credit'],
      { page: API_DETAIL_PAGE, height: detailHeight, labels: { Agent_Name: 'Resource', Usage_Date: 'Date', Billable_Feature: 'Feature', Billed_credit: 'Billed credits', Non_billed_credit: 'Nonbilled credits' } }));
    detailY += detailHeight + 20;
  }
  if (options.azure) {
    detailTables.push(table('api_azure_solution', detailY, 'Azure: actual billed AI and supporting services (Not filtered by Date)',
      'AzureSolutionSpend', ['UsageDate', 'ServiceName', 'ServiceCategory', 'ActualCost', 'Currency'],
      { page: API_DETAIL_PAGE, height: detailHeight }));
    detailY += detailHeight + 20;
    detailTables.push(table('api_azure_products', detailY, 'Azure Copilot billing: product attribution, with untagged charges kept separate',
      'CopilotPaygSpend', ['UsageDate', 'Product', 'ServiceTag', 'Cost', 'Currency'],
      { page: API_DETAIL_PAGE, height: detailHeight }));
    detailY += detailHeight + 20;
  }
  const isApiPart = (/** @type {string} */ path) => path.startsWith(`${root}/`) || path.startsWith(`${detailRoot}/`)
    || path === AZURE_NOTE_PATH;
  const azureNote = parts.some((p) => p.path === 'definition/pages/azure-capacity-health/page.json') ? [azureNoteCard(parts, schema)] : [];
  const sourceY = options.studioSnapshot ? 990 : 780;
  /** @type {string[]} */
  const pageOrder = pages.pageOrder.filter((/** @type {string} */ name) => name !== API_PAGE && name !== API_DETAIL_PAGE);
  const before = pageOrder.indexOf(API_PAGES_BEFORE);
  pageOrder.splice(before < 0 ? pageOrder.length : before, 0, API_PAGE, ...(detailCount ? [API_DETAIL_PAGE] : []));
  return [
    ...parts.filter((p) => p.path !== 'definition/pages/pages.json' && !isApiPart(p.path)),
    encode('definition/pages/pages.json', { ...pages, pageOrder, activePageName: pageOrder[0] }),
    encode(`${root}/page.json`, { ...page, name: API_PAGE, displayName: 'API source data', width: 1280, height: sourceY + 310 }),
    text('api_heading', 12, 'API source data | app-registration core', 28),
    text('api_contract', 74, 'Daily service usage, monthly funding and current balances are separate, overlapping Graph API views in credits, not currency. Never add them together. Empty tables mean no data was loaded, not zero usage.'),
    table('api_services', 150, 'Graph: completed daily service usage (beta)', 'Copilot Credit Service', ['Date', 'ServiceId', 'ConsumedQuantity', 'Unit']),
    table('api_funding', 360, 'Graph: monthly funding, not additional usage (beta)', 'Copilot Credit Funding', ['Month', 'FundingClass', 'ConsumedQuantity', 'Unit', 'LatestSourceDateTime']),
    table('api_balance', 570, 'Graph: current tenant balance, not a daily total (beta)', 'Copilot Credit Balance', ['AsOfUTC', 'BillingMethod', 'PurchasedQuantity', 'ConsumedQuantity', 'RemainingQuantity', 'Unit']),
    ...(options.studioSnapshot ? [table('api_studio_snapshot', 780, 'Optional delegated Power Platform: tenant entitlement snapshot, not daily or resource usage', STUDIO_SNAPSHOT_TABLE, STUDIO_SNAPSHOT_COLUMNS.map((c) => c.name))] : []),
    table('api_policies', sourceY, 'Graph: spending policies, monthly limits in credits; a blank limit is unlimited (beta)', 'SpendingPolicy',
      ['SpendingPolicyId', 'Policy Name', 'PlanLimit', 'UserLimit', 'IncludedServices'],
      { labels: { SpendingPolicyId: 'Policy ID', PlanLimit: 'Policy limit', UserLimit: 'Per-user limit', IncludedServices: 'Services' } }),
    text('api_coverage', sourceY + 210, 'Graph credit APIs do not supply task categories or task outcomes. Spending-policy limits come from the Graph policy snapshot and need CopilotCostManagement.Read.All or CopilotCostManagement-Policy.Read.All. Delegated Studio detail is a separate opt-in, not required for this dashboard. Azure costs require separately authorised billing-scope access.'),
    ...azureNote,
    ...(detailCount ? [
      encode(`${detailRoot}/page.json`, { ...page, name: API_DETAIL_PAGE, displayName: 'API resources and billed costs', width: 1280, height: detailY + 110 }),
      text('api_detail_heading', 12, 'API resources and billed costs', 28, API_DETAIL_PAGE, 860),
      text('api_detail_contract', 74, 'Power Platform reports include products beyond Copilot Studio. Resource names do not establish agent type. Credits and currency are different units; these tables are separate views, not values to add together.', 16, API_DETAIL_PAGE, 860),
      encode(`${detailRoot}/visuals/api_daily_date/visual.json`, detailDate),
      ...detailTables,
      text('api_detail_coverage', detailY, 'Azure product charges overlap the service-level billing fact. Missing product tags remain Unattributed. Missing model-token telemetry is not proof of zero traffic. No Viva Insights input is used.', 16, API_DETAIL_PAGE),
    ] : []),
  ].sort((a, b) => a.path.localeCompare(b.path));
}
