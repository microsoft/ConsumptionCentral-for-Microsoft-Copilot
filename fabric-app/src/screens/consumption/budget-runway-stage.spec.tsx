import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BudgetRunwayStage } from "./budget-runway-stage";

vi.mock("@/hooks/commercial-terms.context", () => ({ useCommercialTerms: () => ({ saved: undefined }) }));
vi.mock("./data", async (original) => ({
    ...(await original<typeof import("./data")>()),
    useConsumptionTable: () => ({ table: undefined, error: undefined, isLoading: true, refetch: vi.fn() }),
}));

describe("budget runway with unavailable Azure sources", () => {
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
