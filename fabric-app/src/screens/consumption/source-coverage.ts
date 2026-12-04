import type { DataTable } from "@microsoft/fabric-visuals-core";
import { readNumber, type SummaryRow } from "@/lib/summary-row";

/** Intentionally disabled delegated reports must not contribute stale Studio totals. */
export function withEnabledProducts(table: DataTable, studioReports: boolean, azure = true): DataTable {
    if (studioReports && azure) return table;
    const product = table.columns.findIndex((column) => column.name === "Product");
    return { ...table, rows: table.rows.filter((row) => {
        const name = String(row[product]);
        return (studioReports || !/studio/i.test(name)) && (azure || !/azure|foundry/i.test(name));
    }) };
}

/** Source counts are unfiltered: an absent source must not look like measured zero spend. */
export function withSourceCoverage(table: DataTable, sources: SummaryRow): DataTable {
    const index = (name: string) => table.columns.findIndex((column) => column.name === name);
    const product = index("Product");
    const countFor = (name: string) =>
        /cowork/i.test(name) ? "[Cowork Rows]" : /studio/i.test(name) ? "[Studio Rows]" : /azure|foundry/i.test(name) ? "[Azure Rows]" : undefined;
    return {
        ...table,
        rows: table.rows.map((row) => {
            const count = countFor(String(row[product]));
            if (!count || (readNumber(sources, count) ?? 0) > 0) return row;
            const next = [...row];
            for (const field of ["Credits", "Cost"]) {
                const at = index(field);
                if (at >= 0) next[at] = null;
            }
            const coverage = index("Coverage");
            if (coverage >= 0) next[coverage] = "Source not loaded; usage unknown";
            const basis = index("Cost Basis");
            if (basis >= 0) next[basis] = "Unavailable without a consumption source";
            return next;
        }),
    };
}
