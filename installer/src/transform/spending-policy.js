// @ts-check
/**
 * Spending policies from Viva Insights, then from the Graph Cost Management API, as DataHub's
 * Update-Cowork-Api-Fallback.py does. VivaPolicyLookup (the seat roster's policy limits) and
 * SpendingPolicy read Viva's policy file and the copilot_cost_policy snapshot the Copilot Cost
 * Management notebook writes; where both list a policy, Viva's row wins. Both tables use the same
 * column names, so the rest of each query, and every measure, stay as the template wrote them.
 */
export const VIVA_POLICY_SOURCE = 'viva_spending_policy';
export const API_POLICY_SOURCE = 'copilot_cost_policy';
export const API_MEMBERS_SOURCE = 'cowork_policy_members';

const ORIGINAL = `Tbl = GetTable("${VIVA_POLICY_SOURCE}"),`;
const POLICY_COLUMNS = ['spending_policy_id', 'name', 'plan_limit', 'user_limit', 'included_services'];
const BILLING_COLUMNS = ['cost_centre', 'department', 'billing_owner', 'charge_code'];

/**
 * The steps that replace the template's single read of the Viva table. Tbl stays null when
 * neither table has landed, so the template's own empty result still applies.
 * @param {string[]} columns
 */
export function policySourceSteps(columns) {
  return [
    "// Viva's policy file, then the Cost Management API's policy snapshot; where both list a",
    "// policy, Viva's row wins. SpendingPolicy is the one side of relationships, so ids must be",
    '// unique as the engine compares them (case-insensitive) and not blank.',
    `PolicyColumns = {${columns.map((c) => `"${c}"`).join(', ')}},`,
    'ReadPolicies = (name as text) as nullable table =>',
    '\tlet Source = GetTable(name)',
    '\tin if Source = null then null else Table.SelectColumns(Source, PolicyColumns, MissingField.UseNull),',
    `PolicySources = List.RemoveNulls({ReadPolicies("${VIVA_POLICY_SOURCE}"), ReadPolicies("${API_POLICY_SOURCE}")}),`,
    'PolicyKeyed = Table.SelectRows(Table.AddColumn(Table.Combine(PolicySources), "__Key", each',
    '\tif [spending_policy_id] = null then null else Text.Lower(Text.Trim(Text.From([spending_policy_id]))),',
    '\ttype nullable text), each [__Key] <> null and [__Key] <> ""),',
    '// Buffered so Table.Distinct keeps the first (Viva) row.',
    'Tbl = if List.IsEmpty(PolicySources) then null',
    '\telse Table.RemoveColumns(Table.Distinct(Table.Buffer(PolicyKeyed), {"__Key"}), {"__Key"}),',
  ];
}

/**
 * @param {{ expression: string | string[] }} holder
 * @param {string[]} columns
 * @param {string} label
 */
function patch(holder, columns, label) {
  const lines = Array.isArray(holder.expression) ? [...holder.expression] : String(holder.expression).split('\n');
  if (lines.some((l) => l.includes(`"${API_POLICY_SOURCE}"`))) return;
  const at = lines.flatMap((l, i) => (l.trim() === ORIGINAL ? [i] : []));
  if (at.length !== 1) throw new Error(`${label} no longer reads ${VIVA_POLICY_SOURCE} the way the installer expects.`);
  const indent = /** @type {string} */ (/^\s*/.exec(lines[at[0]])?.[0]);
  lines.splice(at[0], 1, ...policySourceSteps(columns).map((l) => indent + l));
  holder.expression = lines;
}

/**
 * Lets the policy queries fall back to the Graph policy snapshot. Applying it twice changes nothing.
 * @param {import('./model.js').ModelBim['model']} model
 */
export function useApiSpendingPolicies(model) {
  const lookup = model.expressions?.find((e) => e.name === 'VivaPolicyLookup');
  if (lookup) patch(lookup, POLICY_COLUMNS, 'VivaPolicyLookup');
  const table = model.tables.find((t) => t.name === 'SpendingPolicy');
  if (!table) return;
  if (table.partitions?.length !== 1) throw new Error('The SpendingPolicy table needs its single partition.');
  patch(table.partitions[0].source, [...POLICY_COLUMNS, ...BILLING_COLUMNS], 'The SpendingPolicy query');
}

const RECORDS_STEP = '            Records = if LastWeek = null then {} else List.Buffer(List.Transform(Table.ToRecords(Weekly), (w) =>';
const CREDITS_FIELD = '                        CreditsUsed = w[CreditsUsed]';

/** The VivaCreditMetrics step that reads each user's primary Cowork policy from cowork_policy_members. */
export const POLICY_MEMBER_STEPS = [
  "            // A Cowork week from the Graph API with no Viva policy takes the user's primary Cowork",
  `            // policy from ${API_MEMBERS_SOURCE}. The seat roster then gets the policy's per-user limit.`,
  '            PolicyMembers =',
  '                let',
  `                    Source = GetTable("${API_MEMBERS_SOURCE}"),`,
  '                    Primary = if Source = null then null else Table.SelectRows(Table.AddColumn(Table.SelectColumns(Source,',
  '                        {"user_id", "spending_policy_id", "is_primary", "is_current"}, MissingField.UseNull),',
  '                        "__User", each Fold([user_id]), type text),',
  '                        each [is_primary] = true and [is_current] <> false and [__User] <> null and Fold([spending_policy_id]) <> null),',
  '                    ByUser = if Primary = null then null else Table.Group(Primary, {"__User"}, {',
  '                        {"__Policy", each List.Min(List.Transform([spending_policy_id], each Text.Trim(Text.From(_)))), type text}})',
  '                in',
  '                    if ByUser = null or Table.IsEmpty(ByUser) then [] else Record.FromList(ByUser[__Policy], ByUser[__User]),',
];

const POLICY_FIELD = [
  '                        CreditsUsed = w[CreditsUsed],',
  '                        SpendingPolicyId =',
  '                            if Fold(Record.FieldOrDefault(Base, "SpendingPolicyId", null)) <> null then Base[SpendingPolicyId]',
  '                            else if Fold(w[ServiceId]) = "cowork" then Record.FieldOrDefault(PolicyMembers, w[__User], null)',
  '                            else null',
];

/**
 * Lets Graph-backed Cowork weeks take their policy from cowork_policy_members when Viva gives none,
 * so the seat roster has each user's policy and per-user limit. Viva's policy, where present, wins.
 * Applying it twice changes nothing.
 * @param {import('./model.js').ModelBim['model']} model
 */
export function useApiPolicyMembers(model) {
  const metrics = model.expressions?.find((e) => e.name === 'VivaCreditMetrics');
  if (!metrics) return;
  const text = Array.isArray(metrics.expression) ? metrics.expression.join('\n') : String(metrics.expression);
  if (text.includes(`"${API_MEMBERS_SOURCE}"`)) return;
  if (text.split(RECORDS_STEP).length !== 2 || text.split(CREDITS_FIELD).length !== 2) {
    throw new Error('VivaCreditMetrics no longer reads the Graph Cowork weeks the way the installer expects.');
  }
  metrics.expression = text
    .replace(RECORDS_STEP, [...POLICY_MEMBER_STEPS, RECORDS_STEP].join('\n'))
    .replace(CREDITS_FIELD, POLICY_FIELD.join('\n'))
    .split('\n');
}
