//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { useStageFilter } from "@/hooks/stage-filter.context";
import { useMemo } from "react";
import { CommercialTermsProvider } from "@/components/commercial-terms-provider";
import { stageAnchor } from "@/components/destinations";
import { QueryError } from "@/components/query-states";
import { SourceError } from "@/components/source-states";
import { isBusyMessage } from "@/lib/query-scheduler";
import { readText } from "@/lib/summary-row";
import { azureEnabled, studioCreditsEnabled, studioReportsEnabled } from "@/lib/runtime-config";
import {
    azureMode,
    azureSource,
    consumptionNotes,
    consumptionOptions,
    consumptionSources,
    readConsumptionOptions,
} from "@/queries/consumption";
import { consumptionConnection } from "@/queries/shared";
import { AzureStage } from "./azure-stage";
import { BudgetRunwayStage } from "./budget-runway-stage";
import { ChargebackStage } from "./chargeback-stage";
import { CoworkStage } from "./cowork-stage";
import { OverviewStage } from "./overview-stage";
import { useConsumptionSummary, useConsumptionTable } from "./data";
import { RatesBar } from "./rates-bar";
import { StudioStage } from "./studio-stage";

const SOURCE = { anchor: stageAnchor("consumption-overview"), page: "Consumption", model: "Consumption Central" };

/**
 * Consumption Central's consumption and cost pages: every product side by
 * side, then Cowork / Work IQ, Copilot Studio and Azure in turn. The slicer
 * choices and credit rates are read once here and shared by every stage, and
 * every cost is priced at the rates and pack balance saved in the app.
 */
export function ConsumptionScreen() {
    return (
        <CommercialTermsProvider>
            <ConsumptionPage />
        </CommercialTermsProvider>
    );
}

function ConsumptionPage() {
    const reports = studioReportsEnabled();
    const azureSelected = azureEnabled();
    const optionsResult = useConsumptionTable(consumptionOptions(reports, azureSelected));
    const options = useMemo(
        () => (optionsResult.table ? readConsumptionOptions(optionsResult.table) : undefined),
        [optionsResult.table],
    );
    const notes = useConsumptionSummary(consumptionNotes(azureSelected, reports));
    const rates = readText(notes.row, "[Rates In Use]");
    const sources = useConsumptionSummary(consumptionSources(reports, azureSelected));
    const azureProbe = azureSource();
    const azureResult = useConsumptionSummary(azureSelected ? azureProbe : { ...azureProbe, query: "" });
    const azure = useMemo(() => azureMode(azureResult.row), [azureResult.row]);
    const { show, inPack } = useStageFilter();
    const azureCurrency =
        azure.kind === "solution" ? azure.currencies[0] : azure.kind === "foundry" ? azure.currency : undefined;

    const optionsBusy = isBusyMessage(optionsResult.error);
    if (optionsResult.error !== undefined && !optionsBusy) {
        return (
            <SourceError
                {...SOURCE}
                alias={consumptionConnection}
                message={optionsResult.error}
                onRetry={optionsResult.refetch}
            />
        );
    }

    return (
        <div className="flex flex-col gap-800">
            {/* Throttled slicer choices only cost the slicers: each stage still loads, or fails, on its own. */}
            {optionsBusy && optionsResult.error && <QueryError message={optionsResult.error} onRetry={optionsResult.refetch} />}
            {sources.error !== undefined && <QueryError message={sources.error} onRetry={sources.refetch} />}
            {!inPack && <RatesBar azureCurrency={azureCurrency} />}
            {show("consumption-overview") && <OverviewStage />}
            {show("budget-runway") && <BudgetRunwayStage options={options} azure={azure} azureSource={azureResult} sources={sources.row} />}
            {show("cowork-credits") && <CoworkStage options={options} rates={rates} sources={sources} />}
            {show("chargeback") && <ChargebackStage options={options} rates={rates} />}
            {(reports || studioCreditsEnabled() || azureSelected) && show("studio-credits") && <StudioStage options={options} rates={rates} />}
            {azureSelected && show("azure-spend") && <AzureStage options={options} />}
        </div>
    );
}
