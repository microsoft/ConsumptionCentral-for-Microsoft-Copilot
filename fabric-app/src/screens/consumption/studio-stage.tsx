//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useMemo, useState } from "react";
import { DataGrid, type GridColumnDef } from "@microsoft/fabric-datagrid";
import { ChoiceMenu } from "@/components/choice-menu";
import { ConcentrationPanel } from "@/components/concentration-panel";
import { stageAnchor } from "@/components/destinations";
import { NotFilteredHint } from "@/components/not-filtered-hint";
import { KpiCard, KpiStat } from "@/components/kpi-card";
import { Section } from "@/components/section";
import { SegmentedControl } from "@/components/segmented-control";
import { TruncationNote } from "@/components/truncation-note";
import { QueryEmpty, QueryError, QueryLoading } from "@/components/query-states";
import { useThemeContext } from "@/hooks/theme.context";
import { gridHeight, rowChartHeight } from "@/lib/chart-height";
import { readConcentration } from "@/lib/concentration";
import { listTotal } from "@/lib/list-total";
import { columnHeat, heatRenderer } from "@/lib/heat";
import { formatPeriod, readableDates } from "@/lib/format-period";
import { readNumber, readText, type SummaryRow } from "@/lib/summary-row";
import { azureEnabled, studioCreditsEnabled, studioReportsEnabled } from "@/lib/runtime-config";
import { formatCell } from "@/lib/tree-grid";
import {
    breakdownRows,
    orgFilterNote,
    groupByChoices,
    groupByFilter,
    offeredGroupBy,
    studioAgents,
    studioResources,
    studioResourceDates,
    isMissingStudioResourceDate,
    studioBreakdown,
    studioConcentration,
    studioCreditsSummary,
    studioDaily,
    studioPeriodFilter,
    studioUsers,
    studioSources,
    STUDIO_LABEL_COLUMN,
    toStudioUserTree,
    withTrendLineColor,
    type ConsumptionLens,
    type ConsumptionOptions,
} from "@/queries/consumption";
import { AzureBilledPanel } from "./azure-billed";
import { CREDIT_CURRENCY, LENSES, moneyCell, standalone, useConsumptionSummary, useConsumptionTable } from "./data";
import { StudioSnapshot } from "./studio-snapshot";
import { studioDailyEmpty, studioTotalsEmpty } from "./studio-empty";
import { BREAKDOWN_COST_HEADLINE, BREAKDOWN_CREDITS_HEADLINE, STUDIO_COST_HEADLINE, STUDIO_CREDITS_HEADLINE } from "./headlines";
import { ChartPanel, KpiRowState, NoteCard, Panel, RollupGrid, type TreeColumn } from "@/components/report-panels";

const KPI_GRID = "grid grid-cols-2 gap-300 xl:grid-cols-5 [&>*:first-child]:col-span-2 xl:[&>*:first-child]:col-span-1";
const money = moneyCell(CREDIT_CURRENCY);
// The headline adds 40px above this frame; each breakdown stays within 520px overall.
const BREAKDOWN_CHART = { perRow: 36, chrome: 130, min: 220, max: 480 };
// The plot alone: its bars plus the value axis and its title below them.
const BREAKDOWN_PLOT = { perRow: 36, chrome: 64, min: 136, max: 414 };
// A label on each of ~90 daily bars can't fit; the tooltip carries the numbers.
const NO_STACK_LABELS = { disableStackedDataLabels: true };

// Each width fits its header beside the sort arrow, and Billing policy fits a
// typical policy name on one line, so the agents and users tables both fit
// side by side from 1,536 px.
const CONSUMPTION_COLUMNS: readonly TreeColumn[] = [
    { id: "Credits Used", header: "Credits used", width: 120, format: formatCell("whole"), heat: true },
    { id: "Credit Share", header: "Share", width: 84, format: formatCell("percent") },
    { id: "Policy", header: "Billing policy", width: 160 },
];

const COST_COLUMNS: readonly TreeColumn[] = [
    { id: "Billable Credits", header: "Billable credits", width: 132, format: formatCell("whole") },
    { id: "Estimated Cost", header: "Estimated cost", width: 132, format: money, heat: true },
];

/** The model's own "all days" period, which is what the page shows before anyone picks one. */
function defaultStudioPeriod(periods: readonly string[]): string | undefined {
    return periods.find((period) => /^all\b/i.test(period)) ?? periods[periods.length - 1];
}

interface StudioStageProps {
    options: ConsumptionOptions | undefined;
    rates: string | undefined;
}

/**
 * Entitlement balances are independent of usage. Only mount dated consumption
 * queries when their source grains exist.
 */
export function StudioStage(props: StudioStageProps) {
    const reports = studioReportsEnabled();
    const credits = studioCreditsEnabled();
    const azure = azureEnabled();
    if (!reports && !credits && !azure) return null;
    return (
        <Section id={stageAnchor("studio-credits")} title="Copilot Studio" description="Only explicitly selected sources are shown. Azure billing, optional licensing balances and optional resource reports are separate sources.">
            {credits && <StudioSnapshot quietWhenEmpty />}
            {azure && <AzureBilledPanel lens="cost" extra={[]} compareReports={false} />}
            {reports && <StudioReports {...props} />}
        </Section>
    );
}

/** Explicitly enabled reports are independent of core billing and capacity. */
function StudioReports(props: StudioStageProps) {
    const sources = useConsumptionSummary(studioSources());
    return (
            <Section id="studio-optional-reports" title="Optional Studio reports" description="This install opted in to detailed Studio reports. Resource and user details appear only where their corresponding report source is loaded.">
                {sources.error !== undefined ? (
                    <QueryError message={sources.error} onRetry={sources.refetch} />
                ) : !sources.loaded ? (
                    <QueryLoading />
                ) : !sources.row || !["[Tenant Rows]", "[Agent Rows]", "[User Rows]"].some((key) => (readNumber(sources.row, key) ?? 0) > 0) ? (
                    <>
                        <QueryEmpty title="No optional Studio reports loaded" description="This optional report source has no consumption rows. Resource, user, model and feature usage are unavailable, not zero; core Azure billing is independent." />
                    </>
                ) : (
                    <StudioContent {...props} sources={sources.row} />
                )}
            </Section>
    );
}

function StudioContent({ options, rates, sources }: StudioStageProps & { sources: SummaryRow }) {
    const hasTenant = (readNumber(sources, "[Tenant Rows]") ?? 0) > 0;
    const hasResources = (readNumber(sources, "[Agent Rows]") ?? 0) > 0;
    const hasUsers = (readNumber(sources, "[User Rows]") ?? 0) > 0;
    const hasModels = (readNumber(sources, "[Model Rows]") ?? 0) > 0;
    const hasFeatures = (readNumber(sources, "[Feature Rows]") ?? 0) > 0;
    const { theme } = useThemeContext();
    const [lens, setLens] = useState<ConsumptionLens>("consumption");
    const [period, setPeriod] = useState<string>();
    const [chosenGroupBy, setGroupBy] = useState<string>();

    const periods = useMemo(() => options?.studioPeriods ?? [], [options?.studioPeriods]);
    const allPeriods = defaultStudioPeriod(periods);
    const groupChoices = useMemo(() => groupByChoices(options?.groupBy ?? [], "Studio"), [options?.groupBy]);
    const groupBy = offeredGroupBy(groupChoices, chosenGroupBy);

    const extra = useMemo(
        () => [groupByFilter(groupBy), ...(period ? [studioPeriodFilter(period)] : [])],
        [groupBy, period],
    );

    const resourceDatesSource = studioResourceDates();
    const resourceDates = useConsumptionSummary(hasResources ? resourceDatesSource : { ...resourceDatesSource, query: "" });
    const resourceDateError = hasResources && !isMissingStudioResourceDate(resourceDates.error) ? resourceDates.error : undefined;
    const checkingResourceDates = hasResources && !resourceDates.loaded && resourceDates.error === undefined;
    const resourcesReady = !checkingResourceDates && resourceDateError === undefined;
    const datedResources = hasResources && resourceDates.error === undefined && (readNumber(resourceDates.row, "[Dated Rows]") ?? 0) > 0;
    const resourceDateSpan = [
        readableDates(readText(resourceDates.row, "[First Date]")),
        readableDates(readText(resourceDates.row, "[Last Date]")),
    ].filter(Boolean).join(" to ");

    const summary = useConsumptionSummary(studioCreditsSummary(), extra);
    const dailySource = studioDaily(lens);
    const daily = useConsumptionTable(hasTenant ? dailySource : { ...dailySource, query: "" }, extra);
    const dailySpec = useMemo(
        () => withTrendLineColor(dailySource.vegaLiteSpec, theme.foreground),
        [dailySource.vegaLiteSpec, theme.foreground],
    );
    const breakdownSource = studioBreakdown(lens, datedResources);
    const breakdownResult = useConsumptionTable(resourcesReady && (hasModels || hasFeatures) ? breakdownSource : { ...breakdownSource, query: "" }, extra);
    const breakdown = {
        ...breakdownResult,
        error: resourceDateError ?? breakdownResult.error,
        refetch: resourceDateError !== undefined ? resourceDates.refetch : breakdownResult.refetch,
    };
    const agentsSource = hasResources ? studioResources(datedResources) : studioAgents();
    const usersSource = studioUsers();
    const spreadSource = studioConcentration();
    const agentsResult = useConsumptionTable(resourcesReady && (hasResources || hasUsers) ? agentsSource : { ...agentsSource, query: "" }, extra);
    const agents = {
        ...agentsResult,
        error: resourceDateError ?? agentsResult.error,
        refetch: resourceDateError !== undefined ? resourceDates.refetch : agentsResult.refetch,
    };
    const users = useConsumptionTable(hasUsers ? usersSource : { ...usersSource, query: "" }, extra);
    const spread = useConsumptionTable(hasUsers ? spreadSource : { ...spreadSource, query: "" }, extra);
    const spreadSummary = useMemo(() => readConcentration(spread.table), [spread.table]);
    const hasUserCredits = (spreadSummary?.people ?? 0) > 0;
    const totalsEmpty = studioTotalsEmpty(hasUserCredits);
    const dailyEmpty = studioDailyEmpty(hasUserCredits);

    const row = summary.row;
    const cost = lens === "cost";
    // Studio users only group once they can be matched to the org directory.
    const matchRate = readNumber(row, "[Org Match Rate]") ?? 0;
    const canGroup = matchRate > 0 && groupChoices.length > 0;
    const groupLabel = groupChoices.find((choice) => choice.value === groupBy)?.label;

    const models = useMemo(() => (breakdown.table ? breakdownRows(breakdown.table, "Model") : undefined), [breakdown.table]);
    const features = useMemo(() => (breakdown.table ? breakdownRows(breakdown.table, "Feature") : undefined), [breakdown.table]);

    const agentColumns: GridColumnDef[] = useMemo(() => {
        const table = agents.table;
        return cost
            ? [
                  { id: "Agent", header: hasResources ? "Reported resource" : "Reported agent", width: 232 },
                  ...(hasResources ? [{ id: "Resource ID", header: "Resource ID", width: 200 }] : []),
                  { id: "Billable Credits", header: "Billable credits", width: 132, numericStyling: true, cellRenderer: formatCell("whole") },
                  {
                      id: "Estimated Cost",
                      header: "Estimated cost",
                      width: 132,
                      numericStyling: true,
                      cellRenderer: heatRenderer({ domain: columnHeat(table, "Estimated Cost"), format: money }),
                  },
              ]
            : [
                  { id: "Agent", header: hasResources ? "Reported resource" : "Reported agent", width: 232 },
                  ...(hasResources ? [{ id: "Resource ID", header: "Resource ID", width: 200 }] : []),
                  {
                      id: "Credits Used",
                      header: "Credits used",
                      width: 120,
                      numericStyling: true,
                      cellRenderer: heatRenderer({ domain: columnHeat(table, "Credits Used"), format: formatCell("whole") }),
                  },
                  { id: "Credit Share", header: "Share", width: 84, numericStyling: true, cellRenderer: formatCell("percent") },
              ];
    }, [agents.table, cost, hasResources]);

    return (
        <Section
            id="studio-dated-consumption"
            title="Reported consumption"
            description={
                cost
                    ? "Estimated cost of reported credits at the configured rates; not an Azure invoice."
                    : "Dated tenant credits, with resource and user details only where those sources are loaded."
            }
            actions={
                <div className="flex flex-wrap items-center gap-200">
                    {periods.length > 1 && allPeriods && (
                        <ChoiceMenu
                            label="Tenant billing period"
                            allLabel={formatPeriod(allPeriods)}
                            choices={periods.filter((value) => value !== allPeriods).map((value) => ({ value, label: formatPeriod(value) }))}
                            value={period}
                            onChange={setPeriod}
                        />
                    )}
                    {canGroup && (
                        <ChoiceMenu
                            label="Breakdown by"
                            allLabel="All users"
                            choices={groupChoices}
                            value={groupBy}
                            onChange={setGroupBy}
                        />
                    )}
                    <SegmentedControl label="Copilot Studio view" options={LENSES} value={lens} onChange={setLens} />
                </div>
            }
        >
            <NotFilteredHint from={[summary.notFilteredBy, daily.notFilteredBy, breakdown.notFilteredBy, agents.notFilteredBy, users.notFilteredBy]} />
            {!hasTenant && summary.error !== undefined && <QueryError message={summary.error} onRetry={summary.refetch} />}
            {!hasTenant ? <QueryEmpty title="No dated tenant totals loaded" description="Detailed resource or user rows do not establish daily tenant usage. Tenant consumption, cost and daily trends are unavailable until a dated source is loaded." /> : <KpiRowState
                summary={summary}
                count={5}
                className={KPI_GRID}
                emptyTitle={totalsEmpty.title}
                emptyDescription={totalsEmpty.description}
            >
                {cost ? (
                    <>
                        <KpiCard
                            label="Total cost"
                            value={readNumber(row, "[Total Cost]")}
                            format="money"
                            prefix={CREDIT_CURRENCY}
                            emphasis
                            detail={
                                <div className="flex flex-col gap-100">
                                    <KpiStat label="Prepaid" value={readNumber(row, "[Prepaid Cost]")} format="money" prefix={CREDIT_CURRENCY} />
                                    <KpiStat label="Pay-as-you-go" value={readNumber(row, "[PAYG Cost]")} format="money" prefix={CREDIT_CURRENCY} />
                                </div>
                            }
                        />
                        <KpiCard label="Pay-as-you-go share" value={readNumber(row, "[PAYG Share]")} format="percent" />
                        <KpiCard
                            label="Effective rate"
                            value={readNumber(row, "[Effective Rate]")}
                            format="price"
                            prefix={CREDIT_CURRENCY}
                            detail="Per credit, prepaid and pay-as-you-go together"
                        />
                        <KpiCard
                            label="Cost per user"
                            value={hasUsers ? readNumber(row, "[Avg Cost Per User]") : undefined}
                            emptyValue="Not reported"
                            format="money"
                            prefix={CREDIT_CURRENCY}
                        />
                        <KpiCard label="Credits consumed" value={readNumber(row, "[Credits Consumed]")} />
                    </>
                ) : (
                    <>
                        <KpiCard
                            label="Credits consumed"
                            value={readNumber(row, "[Credits Consumed]")}
                            emphasis
                            detail={standalone(readText(row, "[Period Label]"))}
                        />
                        <KpiCard label="Active users" value={hasUsers ? readNumber(row, "[Active Users]") : undefined} emptyValue="Not reported" />
                        <KpiCard label="Resource names with credits" value={hasResources || hasUsers ? readNumber(row, "[Agents With Credits]") : undefined} emptyValue="Not reported" />
                        <KpiCard label="Credits per user" value={hasUsers ? readNumber(row, "[Avg Credits Per User]") : undefined} emptyValue="Not reported" />
                        <KpiCard label="Agents per user" value={hasUsers ? readNumber(row, "[Avg Agents Per User]") : undefined} emptyValue="Not reported" format="rate" />
                    </>
                )}
            </KpiRowState>}

            <div className="grid grid-cols-1 items-start gap-500 xl:grid-cols-[minmax(0,1fr)_320px]">
                {hasTenant && <ChartPanel
                    result={daily}
                    spec={dailySpec}
                    capabilities={NO_STACK_LABELS}
                    height={340}
                    title={cost ? "Cost over time" : "Consumption over time"}
                    headline={cost ? STUDIO_COST_HEADLINE : STUDIO_CREDITS_HEADLINE}
                    subtitle={
                        cost
                            ? "Tenant cost each day, prepaid then pay-as-you-go. The line is the 7-day average."
                            : "Tenant credits each day, prepaid then pay-as-you-go. The line is the 7-day average."
                    }
                    emptyTitle={dailyEmpty.title}
                    emptyDescription={dailyEmpty.description}
                />}
                <NoteCard
                    title="About these figures"
                    notes={[
                        { term: "Tenant billing period", text: readableDates(readText(row, "[Billing Period]")) },
                        { term: "Concentration", text: readText(row, "[Concentration]") },
                        { term: "User snapshot", text: readText(row, "[Snapshot Note]") },
                        { term: "Breakdown by", text: canGroup ? undefined : orgFilterNote(readText(row, "[Org Filter Status]")) },
                        { term: "Rates in use", text: rates },
                    ]}
                />
            </div>

            <p className="text-300 text-muted-foreground">
                The Copilot Studio resource feature report lists resources and billable features, not verified agent identities.
                These resource rows are restricted to Product = Copilot Studio; Power Automate and Dataverse are not included.
                Resource feature rows do not establish active users, tasks, or sessions.
            </p>
            {hasResources && resourcesReady && (
                <p className="text-300 text-muted-foreground">
                    {datedResources
                        ? `Loaded resource dates: ${resourceDateSpan}. Resource and feature views follow the date bar, not the Tenant billing period control.`
                        : "These resource rows have no usable usage date in this model; the date bar and Tenant billing period control cannot narrow this resource snapshot."}
                </p>
            )}

            <div className="grid grid-cols-1 gap-500 lg:grid-cols-2">
                {!hasModels ? <QueryEmpty title="Model consumption unavailable" description="No model-level Studio consumption source is loaded. A tenant entitlement snapshot does not identify models." /> : <ChartPanel
                    result={breakdown}
                    table={models}
                    spec={breakdownSource.vegaLiteSpec}
                    height={rowChartHeight(models?.rows.length ?? 3, BREAKDOWN_CHART)}
                    plotHeight={rowChartHeight(models?.rows.length ?? 3, BREAKDOWN_PLOT)}
                    title={cost ? "Cost by model" : "Consumption by model"}
                    headline={cost ? BREAKDOWN_COST_HEADLINE : BREAKDOWN_CREDITS_HEADLINE}
                    headlineInside
                    subtitle="Reported models for Copilot Studio resource credits"
                    emptyTitle="No matching model consumption"
                    emptyDescription="No model-level consumption rows matched this selection. A detailed API report or optional PPAC export must supply model metadata; tenant entitlement balances cannot."
                />}
                {!hasFeatures ? <QueryEmpty title="Feature consumption unavailable" description="No feature-level Studio consumption source is loaded. A tenant entitlement snapshot does not identify features." /> : <ChartPanel
                    result={breakdown}
                    table={features}
                    spec={breakdownSource.vegaLiteSpec}
                    height={rowChartHeight(features?.rows.length ?? 3, BREAKDOWN_CHART)}
                    plotHeight={rowChartHeight(features?.rows.length ?? 3, BREAKDOWN_PLOT)}
                    title={cost ? "Cost by feature" : "Consumption by feature"}
                    headline={cost ? BREAKDOWN_COST_HEADLINE : BREAKDOWN_CREDITS_HEADLINE}
                    headlineInside
                    subtitle="The billable feature each credit was spent on"
                    emptyTitle="No matching feature consumption"
                    emptyDescription="No feature-level consumption rows matched this selection. A detailed API report or optional PPAC export must supply feature metadata; tenant entitlement balances cannot."
                />}
            </div>

            {/* The users table is the wider of the two, so it takes a little more of the row. */}
            <div className="grid grid-cols-1 items-start gap-500 2xl:grid-cols-[minmax(0,6fr)_minmax(0,7fr)]">
                <div className="flex flex-col gap-200">
                    {!hasResources && !hasUsers ? <QueryEmpty title="Resource consumption unavailable" description="No detailed Studio resource or user source is loaded. Tenant entitlement balances cannot be attributed to resources or agents." /> : <Panel
                        result={agents}
                        height={gridHeight(agents.table?.rows.length ?? 6)}
                        emptyTitle="No matching reported resources"
                        emptyDescription="No detailed resource consumption matched this selection."
                    >
                        {(table) => (
                            <DataGrid
                                key={lens}
                                columns={agentColumns}
                                data={table}
                                theme={theme}
                                header={{
                                    title: cost ? "Reported resources — estimated cost" : "Reported resources",
                                    subtitle: hasResources ? "Copilot Studio resource feature report; resource type is not inferred" : "Named agents from the per-user report, not from tenant entitlement",
                                }}
                            />
                        )}
                    </Panel>}
                    {agents.table && !agents.isLoading && agents.error === undefined && (
                        <TruncationNote shown={agents.table.rows.length} total={listTotal(agents.table)} noun="resources" by="by credits" />
                    )}
                </div>
                {!hasUsers ? <QueryEmpty title="User consumption unavailable" description="No per-user Studio consumption source is loaded. Per-user detail comes only from the Power Platform admin center Users export; tenant entitlement balances and the usage reports (preview) do not report users." /> : <RollupGrid
                    result={users}
                    toTree={toStudioUserTree}
                    labelColumn={STUDIO_LABEL_COLUMN}
                    labelHeader={`${groupLabel ?? "Group"} / user`}
                    labelWidth={216}
                    columns={cost ? COST_COLUMNS : CONSUMPTION_COLUMNS}
                    variant={lens}
                    title={cost ? "Users — estimated cost" : "Top users by consumption"}
                    subtitle="From the user snapshot, largest first"
                    emptyTitle="No users in the snapshot"
                    emptyDescription="The user snapshot has no one with Copilot Studio credits."
                    truncation={{ noun: "user", by: "by credits" }}
                />}
            </div>

            <div className="max-w-[960px]">
                {hasUsers && <ConcentrationPanel
                    result={spread}
                    summary={spreadSummary}
                    noun="credits"
                    title="How concentrated credits are"
                    subtitle="Each user's share of credits, busiest first, from the month-to-date user snapshot"
                    emptyTitle="No users in the snapshot"
                    emptyDescription="The user snapshot has no one with Copilot Studio credits."
                />}
            </div>
        </Section>
    );
}
