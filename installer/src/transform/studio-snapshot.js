// @ts-check
/** Tenant snapshots are balances, not daily usage or per-resource funding allocations. */
export const STUDIO_SNAPSHOT_TABLE = 'Studio Entitlement Snapshot';
export const STUDIO_SNAPSHOT_COLUMNS = [
  { name: 'Snapshot Date', source: 'snapshot_date', type: 'dateTime', m: 'type date' },
  { name: 'Entitled Credits', source: 'entitled_credits', type: 'double', m: 'type number' },
  { name: 'Prepaid Consumed', source: 'prepaid_consumed', type: 'double', m: 'type number' },
  { name: 'PAYG Consumed', source: 'payg_consumed', type: 'double', m: 'type number' },
  { name: 'Consumption Updated', source: 'consumption_updated', type: 'dateTime', m: 'type datetime' },
  { name: 'Status', source: 'status', type: 'string', m: 'type text' },
];

/** @param {import('./model.js').ModelBim['model']} model */
export function addStudioSnapshot(model) {
  if (model.tables.some((t) => t.name === STUDIO_SNAPSHOT_TABLE)) return;
  const c = STUDIO_SNAPSHOT_COLUMNS;
  model.tables.push({
    name: STUDIO_SNAPSHOT_TABLE,
    description: 'One tenant-wide licensing snapshot per UTC snapshot date. Cumulative consumed credits and entitlement; never sum across dates or add to daily usage, resource feature credits, or Graph billing totals. Not filtered by product or environment.',
    columns: c.map((v) => ({
      name: v.name, sourceColumn: v.name, dataType: v.type, summarizeBy: 'none',
      ...(v.type === 'double' ? { formatString: '#,0.00' } : {}),
      ...(v.type === 'dateTime' ? { formatString: v.name === 'Snapshot Date' ? 'yyyy-mm-dd' : 'yyyy-mm-dd hh:mm:ss' } : {}),
    })),
    partitions: [{
      name: STUDIO_SNAPSHOT_TABLE, mode: 'import',
      source: { type: 'm', expression: [
        'let',
        '    Raw = GetTable("studio_entitlement_snapshot"),',
        `    Columns = {${c.map((v) => `"${v.source}"`).join(', ')}},`,
        '    Source = if Raw = null then #table(Columns, {}) else Table.SelectColumns(Raw, Columns),',
        `    Renamed = Table.RenameColumns(Source, {${c.map((v) => `{"${v.source}", "${v.name}"}`).join(', ')}}),`,
        `    Typed = Table.TransformColumnTypes(Renamed, {${c.map((v) => `{"${v.name}", ${v.m}}`).join(', ')}})`,
        'in',
        '    Typed',
      ] },
    }],
  });
}
