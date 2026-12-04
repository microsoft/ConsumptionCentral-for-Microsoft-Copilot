import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RatesBar } from "./rates-bar";

const state = vi.hoisted(() => ({ reports: false, azure: false }));
vi.mock("@/lib/runtime-config", () => ({
    studioReportsEnabled: () => state.reports,
    azureEnabled: () => state.azure,
}));
vi.mock("@/hooks/commercial-terms.context", () => ({
    useCommercialTerms: () => ({
        status: "ready",
        saved: { budgetStudio: 500, budgetAzure: 1000 },
        model: undefined,
        save: vi.fn(),
    }),
}));

beforeEach(() => {
    state.reports = false;
    state.azure = false;
});

describe("source-aware commercial controls", () => {
    it("ignores stale optional budgets and hides optional fields in the default profile", () => {
        render(<RatesBar />);
        fireEvent.click(screen.getByRole("button", { name: /Monthly budgets/ }));
        expect(screen.getByLabelText("Cowork / Work IQ")).toBeTruthy();
        expect(screen.queryByLabelText("Copilot Studio")).toBeNull();
        expect(screen.queryByLabelText("Azure")).toBeNull();
    });

    it("retains saved budget controls only for explicitly selected consumption sources", () => {
        state.reports = true;
        state.azure = true;
        render(<RatesBar azureCurrency="USD" />);
        fireEvent.click(screen.getByRole("button", { name: /Monthly budgets/ }));
        expect(screen.getByLabelText("Copilot Studio")).toBeTruthy();
        expect(screen.getByLabelText("Azure")).toBeTruthy();
    });
});
