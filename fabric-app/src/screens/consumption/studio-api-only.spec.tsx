import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { studioEntitlementSnapshot, studioSources, studioCreditsSummary, studioDaily, studioResourceDates, studioResources, studioAgents, studioUsers, studioBreakdown } from "@/queries/consumption";
import type { DataTable } from "@microsoft/fabric-visuals-core";
import { CONSUMPTION_STUDIO_DATED_RESOURCE, CONSUMPTION_STUDIO_RESOURCE } from "@/lib/filter-profiles";
import dailyRows from "@/queries/consumption/__fixtures__/studio-daily.rows.json";
import breakdownRows from "@/queries/consumption/__fixtures__/studio-breakdown.rows.json";
import { StudioStage } from "./studio-stage";
import { StudioSnapshot } from "./studio-snapshot";
import { AzureBilledPanel } from "./azure-billed";

const state = vi.hoisted(() => ({
    reportsEnabled: false,
    creditsEnabled: false,
    azureEnabled: false,
    sources: {} as Record<string, unknown>,
    snapshotError: undefined as string | undefined,
    billingError: undefined as string | undefined,
    billingRow: undefined as Record<string, unknown> | undefined,
    sourceError: undefined as string | undefined,
    resourceDates: undefined as Record<string, unknown> | undefined,
    resourceDateError: undefined as string | undefined,
    resourceDatesLoading: false,
    breakdownTable: undefined as DataTable | undefined,
    tableSources: [] as { query: string; filters?: unknown }[],
    asked: [] as string[],
    refetch: vi.fn(),
}));

vi.mock("@/lib/runtime-config", () => ({
    studioReportsEnabled: () => state.reportsEnabled,
    studioCreditsEnabled: () => state.creditsEnabled,
    azureEnabled: () => state.azureEnabled,
}));
vi.mock("./data", async (original) => ({
    ...(await original<typeof import("./data")>()),
    useConsumptionSummary: (source: { query: string }) => {
        state.asked.push(source.query);
        const isSources = source.query === studioSources().query;
        const isSnapshot = source.query === studioEntitlementSnapshot().query;
        const isResourceDates = source.query === studioResourceDates().query;
        return {
            loaded: !isResourceDates || (!state.resourceDatesLoading && state.resourceDateError === undefined),
            row: isSources ? state.sources : isSnapshot ? undefined : isResourceDates ? state.resourceDates : state.billingRow,
            error: isSources ? state.sourceError : isSnapshot ? state.snapshotError : isResourceDates ? state.resourceDateError : state.billingError,
            refetch: state.refetch,
        };
    },
    useConsumptionTable: (source: { query: string; filters?: unknown }) => {
        state.asked.push(source.query);
        state.tableSources.push(source);
        const table = source.query === studioBreakdown().query ? state.breakdownTable : undefined;
        return { table, error: undefined, isLoading: !table, refetch: state.refetch };
    },
}));
vi.mock("@/hooks/theme.context", () => ({ useThemeContext: () => ({ theme: { foreground: "#000000" } }) }));
vi.mock("@/components/vega-visual", () => ({ VegaVisual: () => <div data-testid="studio-chart" /> }));

beforeEach(() => {
    state.sources = {};
    state.reportsEnabled = false;
    state.creditsEnabled = false;
    state.azureEnabled = false;
    state.asked.length = 0;
    state.snapshotError = undefined;
    state.billingError = undefined;
    state.billingRow = undefined;
    state.sourceError = undefined;
    state.resourceDates = undefined;
    state.resourceDateError = undefined;
    state.resourceDatesLoading = false;
    state.breakdownTable = undefined;
    state.tableSources.length = 0;
    state.refetch.mockClear();
});

describe("default app-only Studio view", () => {
    it.each([false, true])("never queries disabled optional reports even when stale report data exists=%s", (staleData) => {
        if (staleData) state.sources = { "[Tenant Rows]": 77, "[Agent Rows]": 77, "[User Rows]": 77, "[Feature Rows]": 77 };
        state.sourceError = "403: optional delegated report unavailable";
        render(<StudioStage options={undefined} rates={undefined} />);
        expect(state.asked).not.toContain(studioSources().query);
        expect(state.asked).not.toContain(studioEntitlementSnapshot().query);
        expect(state.asked).not.toContain(studioDaily().query);
        expect(state.asked).not.toContain(studioResources().query);
        expect(state.asked).not.toContain(studioUsers().query);
        expect(screen.queryByText(state.sourceError)).toBeNull();
        for (const label of ["Optional Studio reports", "Model consumption unavailable", "Feature consumption unavailable", "User consumption unavailable", "No Studio entitlement snapshot loaded", "No dated tenant totals loaded"]) {
            expect(screen.queryByText(label)).toBeNull();
        }
        expect(state.asked).toHaveLength(0);
        expect(screen.queryByText("Copilot Studio")).toBeNull();
    });

    it("preserves core billing errors without asking for optional report setup", () => {
        state.azureEnabled = true;
        state.billingError = "403 Forbidden: Azure billing unavailable";
        render(<StudioStage options={undefined} rates={undefined} />);
        expect(screen.getByText(state.billingError)).toBeTruthy();
        expect(screen.queryByText("Optional Studio reports")).toBeNull();
    });

    it("enables snapshot independently without querying delegated reports or unselected Azure", () => {
        state.creditsEnabled = true;
        state.snapshotError = "503 snapshot source unavailable";
        render(<StudioStage options={undefined} rates={undefined} />);
        expect(state.asked).toEqual([studioEntitlementSnapshot().query]);
        expect(screen.getByText(state.snapshotError)).toBeTruthy();
        expect(screen.queryByText("Optional Studio reports")).toBeNull();
    });
});

describe("explicitly opted-in Studio report source grains", () => {
    beforeEach(() => { state.reportsEnabled = true; state.azureEnabled = true; });
    it("waits for resource date capability before querying potentially unfiltered resource totals", () => {
        state.sources = { "[Agent Rows]": dailyRows.length };
        state.resourceDatesLoading = true;
        render(<StudioStage options={undefined} rates={undefined} />);
        expect(state.asked).toContain(studioResourceDates().query);
        expect(state.asked).not.toContain(studioResources().query);
        expect(screen.queryByText(/no usable usage date in this model/)).toBeNull();
    });

    it("uses the related Date filter for dated resource reports without forcing the latest month", () => {
        state.sources = { "[Agent Rows]": dailyRows.length, "[Feature Rows]": dailyRows.length };
        state.resourceDates = { "[Dated Rows]": dailyRows.length, "[First Date]": "2026-11-26T00:00:00", "[Last Date]": "2026-12-02T00:00:00" };
        render(<StudioStage options={undefined} rates={undefined} />);
        expect(screen.getByText(/Loaded resource dates: 26 Nov 2026 to 2 Dec 2026/)).toBeTruthy();
        expect(screen.getByText(/Resource and feature views follow the date bar, not the Tenant billing period control/)).toBeTruthy();
        expect(state.tableSources.find((source) => source.query === studioResources(true).query)?.filters).toBe(CONSUMPTION_STUDIO_DATED_RESOURCE);
        expect(state.asked).not.toContain(studioUsers().query);
    });

    it.each(["absent", "undated"])("keeps legacy resource snapshots working with %s usage-date metadata", (dateState) => {
        state.sources = { "[Agent Rows]": dailyRows.length };
        state.resourceDateError = dateState === "absent" ? "Column 'Usage_Date' in table 'Credit Consumption (Agent)' cannot be found." : undefined;
        state.resourceDates = dateState === "undated" ? { "[Dated Rows]": 0 } : undefined;
        render(<StudioStage options={undefined} rates={undefined} />);
        expect(screen.getByText(/the date bar and Tenant billing period control cannot narrow this resource snapshot/)).toBeTruthy();
        if (state.resourceDateError) expect(screen.queryByText(state.resourceDateError)).toBeNull();
        expect(state.tableSources.find((source) => source.query === studioResources().query)?.filters).toBe(CONSUMPTION_STUDIO_RESOURCE);
    });

    it("preserves resource date probe failures instead of silently displaying an unfiltered resource total", () => {
        state.sources = { "[Agent Rows]": dailyRows.length };
        state.resourceDateError = "403 Forbidden: resource date access denied";
        render(<StudioStage options={undefined} rates={undefined} />);
        expect(screen.getByText(state.resourceDateError)).toBeTruthy();
        expect(state.asked).not.toContain(studioResources().query);
        expect(screen.queryByText(/no usable usage date in this model/)).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
        expect(state.refetch).toHaveBeenCalledOnce();
    });

    it("never queries daily/agent usage for an empty consumption source or treats it as zero", () => {
        render(<StudioStage options={undefined} rates={undefined} />);
        expect(screen.getByText("No optional Studio reports loaded")).toBeTruthy();
        expect(screen.getByText(/Resource, user, model and feature usage are unavailable/)).toBeTruthy();
        expect(state.asked).not.toContain(studioEntitlementSnapshot().query);
        expect(state.asked).not.toContain(studioCreditsSummary().query);
        expect(state.asked).not.toContain(studioDaily().query);
        expect(screen.queryByText("Active users")).toBeNull();
        expect(screen.queryByText("Agents with credits")).toBeNull();
    });

    it("preserves source probe failures instead of calling them no usage", () => {
        state.sourceError = "403 Forbidden: Studio source access denied";
        render(<StudioStage options={undefined} rates={undefined} />);
        expect(screen.getByText(state.sourceError)).toBeTruthy();
        expect(screen.queryByText("No optional Studio reports loaded")).toBeNull();
    });

    it("allows tenant daily reports without fabricating agent/model/feature or user metrics", () => {
        state.sources = { "[Tenant Rows]": dailyRows.length };
        render(<StudioStage options={undefined} rates={undefined} />);
        expect(state.asked).toContain(studioDaily().query);
        expect(screen.getByText("Model consumption unavailable")).toBeTruthy();
        expect(screen.getByText("Feature consumption unavailable")).toBeTruthy();
        expect(screen.getByText("Resource consumption unavailable")).toBeTruthy();
        expect(screen.getByText("User consumption unavailable")).toBeTruthy();
    });

    it("uses resource features without querying per-user agents or inventing active users", () => {
        state.sources = { "[Agent Rows]": dailyRows.length, "[Feature Rows]": dailyRows.length };
        render(<StudioStage options={undefined} rates={undefined} />);
        expect(state.asked).toContain(studioResources().query);
        expect(state.asked).not.toContain(studioAgents().query);
        expect(state.asked).not.toContain(studioUsers().query);
        expect(screen.getByText(/Resource feature rows do not establish active users, tasks, or sessions/)).toBeTruthy();
        expect(screen.getByText("User consumption unavailable")).toBeTruthy();
        expect(screen.getByText("No dated tenant totals loaded")).toBeTruthy();
    });
});

describe("native Studio snapshot compatibility", () => {
    it("explains an older model's absent optional table without blocking consumption", () => {
        state.snapshotError = "Cannot find table 'Studio Entitlement Snapshot'.";
        render(<StudioSnapshot />);
        expect(screen.getByText("No Studio entitlement snapshot loaded")).toBeTruthy();
        expect(screen.queryByText("Update your install")).toBeNull();
    });

    it("does not hide permissions or network errors behind the optional-table state", () => {
        state.snapshotError = "Network connection failed";
        render(<StudioSnapshot />);
        expect(screen.getByText(state.snapshotError)).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
        expect(state.refetch).toHaveBeenCalledOnce();
    });
});

describe("Azure PAYG visibility", () => {
    it("labels the verified untagged amount separately rather than adding it to Studio", () => {
        state.billingRow = {
            "[Rows]": dailyRows.length,
            "[Studio Cost]": 13.478763,
            "[Unattributed Cost]": 33.79,
            "[Currency]": "USD",
        };
        render(<AzureBilledPanel lens="cost" extra={[]} />);
        expect(screen.getByText("Unattributed")).toBeTruthy();
        expect(screen.getByText("$33.79")).toBeTruthy();
        expect(screen.getByText("$13.48")).toBeTruthy();
        expect(screen.getByText(/shared Copilot Credit meter does not identify Studio usage/)).toBeTruthy();
        expect(screen.queryByText("$47.27")).toBeNull();
    });

    it("preserves explicit billing failures even when there are no billing rows", () => {
        state.billingError = "Azure billing API unavailable";
        render(<AzureBilledPanel lens="cost" extra={[]} />);
        expect(screen.getByText(state.billingError)).toBeTruthy();
    });

    it("says unknown rather than successful zero when no Azure billing has loaded", () => {
        render(<AzureBilledPanel lens="cost" extra={[]} />);
        expect(screen.getByText("No Azure PAYG billing source loaded")).toBeTruthy();
        expect(screen.getByText(/does not establish zero usage or zero charges/)).toBeTruthy();
    });
});

function plotFrame(title: string): HTMLElement {
    let card = screen.getByRole("heading", { name: title }).parentElement!;
    while (!card.querySelector("[data-testid=studio-chart]")) card = card.parentElement!;
    return card.querySelector<HTMLElement>("[data-testid=studio-chart]")!.parentElement!.parentElement!;
}

describe("Studio breakdown layout", () => {
    beforeEach(() => {
        state.reportsEnabled = true;
        state.sources = {
            "[Tenant Rows]": dailyRows.length,
            "[Agent Rows]": breakdownRows.length,
            "[Model Rows]": breakdownRows.filter((row) => row["[Breakdown]"] === "Model").length,
            "[Feature Rows]": breakdownRows.filter((row) => row["[Breakdown]"] === "Feature").length,
        };
        state.breakdownTable = {
            columns: ["Breakdown", "Item", "Credits", "Cost"].map((name) => ({ name })),
            rows: breakdownRows.map((row) => [row["[Breakdown]"], row["[Item]"], row["[Credits]"], row["[Cost]"]]),
        };
    });

    it("sizes each breakdown plot to its own rows while the cards share a stretched row", () => {
        render(<StudioStage options={undefined} rates={undefined} />);
        expect(plotFrame("Consumption by model")).toHaveStyle({ height: "136px" });
        expect(plotFrame("Consumption by feature")).toHaveStyle({ height: "244px" });
        const grid = screen.getByRole("heading", { name: "Consumption by model" }).closest(".grid")!;
        expect(grid).toHaveClass("lg:grid-cols-2");
        expect(grid).not.toHaveClass("items-start");
    });

    it("bounds a dense breakdown and does not inflate its shorter sibling", () => {
        const table = state.breakdownTable!;
        const models = table.rows.filter((row) => row[0] === "Model");
        const features = table.rows.filter((row) => row[0] === "Feature");
        state.breakdownTable = { ...table, rows: [...models, ...Array.from({ length: 20 }, () => features).flat()] };
        render(<StudioStage options={undefined} rates={undefined} />);
        expect(plotFrame("Consumption by model")).toHaveStyle({ height: "136px" });
        expect(plotFrame("Consumption by feature")).toHaveStyle({ height: "414px" });
    });

    it("names the local controls without changing the report's source-grain controls", () => {
        state.billingRow = { "[Org Match Rate]": 1 };
        render(<StudioStage
            options={{
                coworkPeriods: [],
                studioPeriods: ["All days", "2026-11"],
                groupBy: ["Department"],
                services: [],
                costBases: [],
            }}
            rates={undefined}
        />);
        expect(screen.getByRole("button", { name: /Tenant billing period/ })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: /Breakdown by/ })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /^Group by/ })).toBeNull();
        expect(screen.getByText("Credits consumed").closest(".grid")).toHaveClass("grid-cols-2", "xl:grid-cols-5");
    });
});
