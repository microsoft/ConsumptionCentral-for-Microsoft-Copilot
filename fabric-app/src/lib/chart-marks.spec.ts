// @vitest-environment node
import { describe, expect, it } from "vitest";
import { compile, type TopLevelSpec } from "vega-lite";
import { parse, View } from "vega";
import breakdownRows from "@/queries/consumption/__fixtures__/studio-breakdown.rows.json";
import dailyRows from "@/queries/consumption/__fixtures__/studio-azure-daily.rows.json";
import breakdownSpec from "@/queries/consumption/studio-breakdown-cost.json";
import dailySpec from "@/queries/consumption/studio-azure-daily-cost.json";
import { hasChartMarks } from "./chart-marks";

async function hasMarks(spec: object, rows: Record<string, unknown>[]) {
    const { spec: compiled } = compile({ ...spec, width: 400, height: 240, data: { values: rows } } as TopLevelSpec);
    const view = new View(parse(compiled), { renderer: "none" });
    try {
        await view.runAsync();
        return hasChartMarks(view.scenegraph());
    } finally {
        view.finalize();
    }
}

const breakdown = breakdownRows.map((row) =>
    Object.fromEntries(Object.entries(row).map(([name, value]) => [name.replace(/[[\]]/g, ""), value])),
);
const daily = dailyRows.map((row) =>
    Object.fromEntries(Object.entries(row).map(([name, value]) => [name.replace(/[[\]]/g, ""), value])),
);

describe("hasChartMarks", () => {
    it("finds marks from captured Studio breakdown and daily results", async () => {
        expect(await hasMarks(breakdownSpec, breakdown)).toBe(true);
        expect(await hasMarks(dailySpec, daily)).toBe(true);
    });

    it("rejects axes and legends when Vega filters out every missing cost", async () => {
        expect(await hasMarks(breakdownSpec, breakdown.map((row) => ({ ...row, Cost: null })))).toBe(false);
    });

    it("keeps reported zero and mixed available/missing values", async () => {
        expect(await hasMarks(breakdownSpec, breakdown.map((row) => ({ ...row, Cost: 0 })))).toBe(true);
        expect(await hasMarks(breakdownSpec, breakdown.map((row, i) => ({ ...row, Cost: i ? null : row.Cost })))).toBe(true);
    });

    it("detects an undefined line after transforms without mistaking a reference rule for data", async () => {
        const spec = {
            ...dailySpec,
            layer: [{ mark: "line" }, { mark: "rule", encoding: { y: { datum: 0 } } }],
        };
        expect(await hasMarks(spec, daily.map((row) => ({ ...row, Cost: null })))).toBe(false);
        expect(await hasMarks(spec, daily.map((row) => ({ ...row, Cost: 0 })))).toBe(true);
    });
});
