// @ts-check
const TABLE = 'Credit Consumption (Agent)';
const COLUMNS = [
  ['agent_name', 'Agent_Name'], ['agent_id', 'Agent_Id'], ['product', 'Product'],
  ['billable_feature', 'Billable_Feature'], ['billed_credit', 'Billed_credit'],
  ['non_billed_credit', 'Non_billed_credit'], ['channel', 'Channel'],
  ['knowledge_sources', 'Knowledge_Sources'], ['tool_used', 'Tool_Used'],
  ['llm_model', 'LLM_Model'], ['scenario_name', 'Scenario_Name'],
  ['environment_id', 'Environment_Id'], ['environment_name', 'Environment_Name'],
  ['usage_date', 'Usage_Date'],
];

/** @param {import('./model.js').ModelBim['model']} model */
export function useStudioReportDaily(model) {
  const table = model.tables.find((t) => t.name === TABLE);
  if (!table || table.partitions?.length !== 1) throw new Error('The Studio reports model needs its single resource fact partition.');
  const names = COLUMNS.map(([source]) => `"${source}"`).join(', ');
  const renames = COLUMNS.map(([source, target]) => `{"${source}", "${target}"}`).join(', ');
  const types = COLUMNS.map(([, target]) =>
    `{"${target}", ${target === 'Usage_Date' ? 'type date' : ['Billed_credit', 'Non_billed_credit'].includes(target) ? 'type number' : 'type text'}}`).join(', ');
  table.partitions[0].source = { type: 'm', expression: [
    'let',
    '    Detail = GetTable("studio_report_agent_daily"),',
    '    Daily = GetTable("studio_agent_daily"),',
    '    Source = if Detail = null and Daily = null then null',
    '        else if Detail = null or Daily = null then error "The Studio report detail and current daily versions must both be loaded."',
    '        else Table.Join(Detail, {"usage_date", "source_file"},',
    '            Table.Distinct(Table.SelectColumns(Daily, {"usage_date", "source_file"})),',
    '            {"usage_date", "source_file"}, JoinKind.Inner),',
    `    Kept = if Source = null then #table({${names}}, {}) else Table.SelectColumns(Source, {${names}}),`,
    `    Renamed = Table.RenameColumns(Kept, {${renames}}),`,
    `    Typed = Table.TransformColumnTypes(Renamed, {${types}}),`,
    '    Invalid = Table.SelectRows(Typed, each [Usage_Date] = null or',
    '        (([Agent_Id] = null or Text.Trim([Agent_Id]) = "") and ([Agent_Name] = null or Text.Trim([Agent_Name]) = ""))),',
    '    Checked = if Table.IsEmpty(Invalid) then Typed else error "A Studio report row is missing its date or resource identity."',
    'in',
    '    Checked',
  ] };
  if (!table.columns.some((/** @type {any} */ c) => c.name === 'Usage_Date')) table.columns.push({
    name: 'Usage_Date', sourceColumn: 'Usage_Date', dataType: 'dateTime',
    formatString: 'yyyy-mm-dd', summarizeBy: 'none',
    lineageTag: 'f98152b2-0aef-5131-a849-f86604a3f603',
    annotations: [{ name: 'UnderlyingDateTimeDataType', value: 'Date' }],
  });
  if (!model.tables.some((t) => t.name === 'Date')) throw new Error('The Studio daily fact needs the Date table.');
  model.relationships ??= [];
  if (!model.relationships.some((/** @type {any} */ r) => r.fromTable === TABLE && r.fromColumn === 'Usage_Date')) model.relationships.push({
    name: 'b6f153bd-3424-51eb-a7c2-dfe1f504f7f0',
    fromTable: TABLE, fromColumn: 'Usage_Date', toTable: 'Date', toColumn: 'Date',
  });
}
