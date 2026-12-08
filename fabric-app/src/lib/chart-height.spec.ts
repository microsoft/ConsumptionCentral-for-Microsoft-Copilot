import { describe, expect, it } from "vitest";
import { gridHeight, rowChartHeight } from "./chart-height";

describe("bounded row chart sizing", () => {
    it("caps a dense breakdown without stretching its shorter sibling", () => {
        const sizing = { perRow: 36, chrome: 130, min: 220, max: 480 };
        expect(rowChartHeight(1, sizing)).toBe(220);
        expect(rowChartHeight(5, sizing)).toBe(310);
        expect(rowChartHeight(100, sizing)).toBe(480);
        expect(rowChartHeight(0, sizing)).toBe(220);
    });

    it("preserves uncapped callers and the existing grid limit", () => {
        expect(rowChartHeight(100)).toBe(4560);
        expect(gridHeight(100)).toBe(560);
        expect(gridHeight(0)).toBe(240);
    });
});
