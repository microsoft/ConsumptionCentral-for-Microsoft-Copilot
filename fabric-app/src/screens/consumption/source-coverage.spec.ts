import { describe, expect, it } from "vitest";
import { consumptionByProduct } from "@/queries/consumption";
import rows from "@/queries/consumption/__fixtures__/consumption-by-product.rows.json";
import { toDataTable } from "@/lib/to-data-table";
import { withEnabledProducts, withSourceCoverage } from "./source-coverage";

const columns = Object.keys(rows[0]);
const table = toDataTable(
    { columns: columns.map((name) => ({ name })), rows: rows.map((row) => columns.map((name) => row[name as keyof typeof row])) } as never,
    consumptionByProduct().columnMetadata,
);

describe("API-only product coverage", () => {
    it("excludes stale Studio report totals from default overview data without affecting core sources", () => {
        const product = table.columns.findIndex((column) => column.name === "Product");
        const core = withEnabledProducts(table, false);
        expect(core.rows).toEqual(table.rows.filter((row) => !String(row[product]).includes("Studio")));
        expect(core.rows).toHaveLength(table.rows.length - 1);
        expect(withEnabledProducts(table, true)).toBe(table);
        expect(table.rows).toHaveLength(rows.length);
    });

    it("also excludes stale Azure rows unless Azure was explicitly selected", () => {
        const product = table.columns.findIndex((column) => column.name === "Product");
        const core = withEnabledProducts(table, false, false);
        expect(core.rows.every((row) => !/studio|azure|foundry/i.test(String(row[product])))).toBe(true);
        expect(core.rows.some((row) => /cowork/i.test(String(row[product])))).toBe(true);
    });
    it("keeps loaded Graph Cowork figures but blanks missing Studio and Azure figures", () => {
        const result = withSourceCoverage(table, { "[Cowork Rows]": rows.length, "[Studio Rows]": null, "[Azure Rows]": 0 });
        expect(result.rows[0]).toEqual(table.rows[0]);
        const at = (name: string) => result.columns.findIndex((column) => column.name === name);
        for (const row of result.rows.slice(1)) {
            expect(row[at("Credits")]).toBeNull();
            expect(row[at("Cost")]).toBeNull();
            expect(row[at("Coverage")]).toMatch(/not loaded; usage unknown/);
        }
        expect(table.rows).toEqual(rows.map((row) => columns.map((name) => row[name as keyof typeof row])));
    });

    it("does not erase measured zero when the source actually has rows", () => {
        const cost = table.columns.findIndex((column) => column.name === "Cost");
        const measuredZero = { ...table, rows: table.rows.map((row) => row.map((value, i) => i === cost ? 0 : value)) };
        expect(withSourceCoverage(measuredZero, { "[Cowork Rows]": 1, "[Studio Rows]": 1, "[Azure Rows]": 1 }).rows)
            .toEqual(measuredZero.rows);
    });
});
