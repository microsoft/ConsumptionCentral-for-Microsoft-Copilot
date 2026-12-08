//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { NotFilteredHint } from "@/components/not-filtered-hint";
import { ChartPanel, NoteCard } from "@/components/report-panels";
import { QueryEmpty, QueryError, QueryLoading } from "@/components/query-states";
import { studioAzureBilling, studioAzureDaily, type ConsumptionLens } from "@/queries/consumption";
import { billedText, readAzureBilling, subscriptionText } from "./azure-billing";
import { useConsumptionSummary, useConsumptionTable } from "./data";
import { AZURE_BILLED_COST_HEADLINE, AZURE_BILLED_CREDITS_HEADLINE } from "./headlines";

// A label on each daily bar can't fit; the tooltip carries the numbers.
const NO_STACK_LABELS = { disableStackedDataLabels: true };

interface AzureBilledPanelProps {
    lens: ConsumptionLens;
    extra: readonly string[];
    compareReports?: boolean;
}

/**
 * Copilot pay-as-you-go by explicit product attribution. Unknown product
 * charges remain separate, and missing/error sources remain visible.
 */
export function AzureBilledPanel({ lens, extra, compareReports = false }: AzureBilledPanelProps) {
    const summary = useConsumptionSummary(studioAzureBilling(), extra);
    const source = studioAzureDaily(lens);
    const daily = useConsumptionTable(source, extra);
    const billing = readAzureBilling(summary);
    if (summary.error !== undefined) return <QueryError message={summary.error} onRetry={summary.refetch} />;
    if (!summary.loaded) return <QueryLoading />;
    if (!billing) return <QueryEmpty title="No Azure PAYG billing source loaded" description="No Azure Cost Management rows are available for this period. This does not establish zero usage or zero charges." />;

    const cost = lens === "cost";
    // Several currencies are added up as billed, unconverted, so no share of their cost is given.
    const headline = cost ? (billing.currency ? AZURE_BILLED_COST_HEADLINE : undefined) : AZURE_BILLED_CREDITS_HEADLINE;
    const subtitle = [billing.window, subscriptionText(billing.subscriptions), billing.currency ?? billing.currencies]
        .filter(Boolean)
        .join(" · ");

    return (
        <div className="flex flex-col gap-300">
            <NotFilteredHint from={[summary.notFilteredBy]} />
            <div className="grid grid-cols-1 gap-500 xl:grid-cols-[minmax(0,1fr)_320px]">
                <ChartPanel
                    result={daily}
                    spec={source.vegaLiteSpec}
                    capabilities={NO_STACK_LABELS}
                    height={300}
                    stretch
                    title={cost ? "Pay-as-you-go billed in Azure" : "Pay-as-you-go credits billed in Azure"}
                    headline={headline}
                    subtitle={subtitle}
                    emptyTitle="Nothing billed in Azure"
                    emptyDescription="Azure Cost Management has no Copilot pay-as-you-go charges in this period."
                />
                <NoteCard
                    title="What Azure billed"
                    notes={[
                        { term: "Copilot Studio", text: billedText(billing, billing.studioCost, billing.studioCredits) },
                        { term: "Cowork", text: billedText(billing, billing.coworkCost, billing.coworkCredits) },
                        { term: "Unattributed", text: billedText(billing, billing.unattributedCost, billing.unattributedCredits) },
                        { term: "Other Copilot meters", text: billing.otherCost ? billedText(billing, billing.otherCost) : undefined },
                        {
                            term: "Attribution",
                            text: "Studio totals require an explicit Copilot Studio product. Blank or Unattributed product rows stay separate; the shared Copilot Credit meter does not identify Studio usage.",
                        },
                        {
                            term: "Total",
                            text: billing.totalCost === undefined ? undefined : `${billedText(billing, billing.totalCost)} across ${subscriptionText(billing.subscriptions)}`,
                        },
                        {
                            term: "Currencies",
                            text: billing.currency ? undefined : `Billed in ${billing.currencies}. The totals add them as billed, unconverted.`,
                        },
                        {
                            term: "Versus the export",
                            text: compareReports ? "Report-based estimates price the export's credits at the app's rate. These are the charges Azure Cost Management recorded, so timing and rates can differ." : undefined,
                        },
                    ]}
                />
            </div>
        </div>
    );
}
