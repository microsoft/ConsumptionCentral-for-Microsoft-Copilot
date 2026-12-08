import { KpiCard } from "@/components/kpi-card";
import { NotFilteredHint } from "@/components/not-filtered-hint";
import { QueryEmpty, QueryError, QueryLoading } from "@/components/query-states";
import { parseMissingModelObject } from "@/lib/model-errors";
import { readNumber, readText } from "@/lib/summary-row";
import { studioEntitlementSnapshot } from "@/queries/consumption";
import { useConsumptionSummary } from "./data";
import { readableDateTime } from "@/lib/format-period";

export function StudioSnapshot({ quietWhenEmpty = false }: { quietWhenEmpty?: boolean }) {
    const result = useConsumptionSummary(studioEntitlementSnapshot());
    const missing = result.error ? parseMissingModelObject(result.error) : undefined;
    const notInstalled = missing?.kind === "table" && missing.name === "Studio Entitlement Snapshot";
    if (result.error !== undefined && !notInstalled) return <QueryError message={result.error} onRetry={result.refetch} />;
    if (!result.loaded && !notInstalled) return <QueryLoading />;
    const row = result.row;
    if (!row || notInstalled) {
        if (quietWhenEmpty) return null;
        return <QueryEmpty title="No Studio entitlement snapshot loaded" description="The tenant licensing API snapshot is optional. Its absence does not mean zero consumption. Load and refresh the native Studio entitlement snapshot to see capacity here." />;
    }
    return (
        <div className="flex flex-col gap-300">
            <h3 className="text-400 font-semibold">Tenant entitlement snapshot</h3>
            <p className="text-300 text-muted-foreground">
                As reported {readableDateTime(readText(row, "[Snapshot Date]")) ?? "by the licensing API"}. These are tenant entitlement balances,
                not daily usage, active users, or per-agent, model, or feature consumption. They are not added to reporting totals or budget runway.
            </p>
            <NotFilteredHint from={[result.notFilteredBy]} />
            <div className="grid gap-300 md:grid-cols-3">
                <KpiCard label="Entitled credits (snapshot)" value={readNumber(row, "[Entitled Credits]")} />
                <KpiCard label="Prepaid consumed (snapshot)" value={readNumber(row, "[Prepaid Consumed]")} />
                <KpiCard label="PAYG consumed (snapshot)" value={readNumber(row, "[PAYG Consumed]")} />
            </div>
            <p className="text-300 text-muted-foreground">
                {readText(row, "[Consumption Updated]") ? `Consumption updated: ${readableDateTime(readText(row, "[Consumption Updated]"))}. ` : ""}
                {readText(row, "[Status]") ? `Source status: ${readText(row, "[Status]")}.` : ""}
            </p>
        </div>
    );
}
