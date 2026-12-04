import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BudgetRunwayStage } from "./budget-runway-stage";
import { studioDaily, azureSolutionDaily, foundryDaily } from "@/queries/consumption";

const state = vi.hoisted(() => ({ reports: false, azure: true, asked: [] as string[] }));
vi.mock("@/lib/runtime-config", () => ({ studioReportsEnabled: () => state.reports, azureEnabled: () => state.azure }));

vi.mock("@/hooks/commercial-terms.context", () => ({ useCommercialTerms: () => ({ saved: undefined }) }));
vi.mock("./data", async (original) => ({
    ...(await original<typeof import("./data")>()),
    useConsumptionTable: (source: { query: string }) => {
        state.asked.push(source.query);
        return { table: undefined, error: undefined, isLoading: true, refetch: vi.fn() };
    },
}));

describe("budget runway with unavailable Azure sources", () => {
    it("does not query or show unselected Azure even with a stale loaded source and source error", () => {
        state.azure = false;
        state.asked.length = 0;
        render(<BudgetRunwayStage options={undefined} azure={{ kind: "foundry", currency: "USD" }}
            sources={{ "[Azure Rows]": 100 }}
            azureSource={{ row: undefined, loaded: false, error: "403 stale Azure error", refetch: vi.fn() }} />);
        expect(state.asked).not.toContain(azureSolutionDaily().query);
        expect(state.asked).not.toContain(foundryDaily().query);
        expect(screen.queryByRole("article", { name: /Azure.*budget runway/ })).toBeNull();
        expect(screen.queryByText("403 stale Azure error")).toBeNull();
        state.azure = true;
    });
    it.each([false, true])("requires explicit opt-in=%s for report-based Studio runway even with stale rows", (reports) => {
        state.reports = reports;
        state.asked.length = 0;
        render(<BudgetRunwayStage options={undefined} azure={{ kind: "none" }} sources={{ "[Studio Rows]": 77 }} />);
        expect(state.asked.includes(studioDaily("cost").query)).toBe(reports);
        expect(Boolean(screen.queryByRole("article", { name: "Copilot Studio budget runway" }))).toBe(reports);
        state.reports = false;
    });
    it("preserves the source error and retry even when row counts are empty", () => {
        const refetch = vi.fn();
        render(<BudgetRunwayStage
            options={undefined}
            azure={{ kind: "none" }}
            sources={{ "[Azure Rows]": null }}
            azureSource={{ row: undefined, loaded: false, error: "403 Forbidden: Azure cost access denied", refetch }}
        />);
        const azure = within(screen.getByRole("article", { name: "Azure budget runway" }));
        expect(azure.getByText("403 Forbidden: Azure cost access denied")).toBeTruthy();
        expect(azure.queryByText("No data")).toBeNull();
        expect(azure.queryByText("$0")).toBeNull();
        fireEvent.click(azure.getByRole("button", { name: "Try again" }));
        expect(refetch).toHaveBeenCalledOnce();
    });

    it("keeps checking instead of announcing no data before the source probe answers", () => {
        render(<BudgetRunwayStage
            options={undefined}
            azure={{ kind: "none" }}
            sources={undefined}
            azureSource={{ row: undefined, loaded: false, error: undefined, refetch: vi.fn() }}
        />);
        const azure = within(screen.getByRole("article", { name: "Azure budget runway" }));
        expect(azure.getByText("Loading")).toBeTruthy();
        expect(azure.queryByText("No data")).toBeNull();
    });
});
