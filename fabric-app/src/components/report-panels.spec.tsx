//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { forwardRef, useImperativeHandle, type ComponentProps } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DataTable, VisualTheme } from "@microsoft/fabric-visuals-core";
import { DataToContext } from "@/hooks/data-to.context";
import { ThemeContext } from "@/hooks/theme.context";
import { ChartPanel } from "./report-panels";

const { downloadTableCsv, captureChart, copyOrDownloadImage, visual } = vi.hoisted(() => ({
    downloadTableCsv: vi.fn(),
    captureChart: vi.fn(),
    copyOrDownloadImage: vi.fn(),
    visual: {
        onEvent: undefined as ((event: CustomEvent<{ type: string }>) => void) | undefined,
        root: {} as object,
    },
}));

vi.mock("@/components/vega-visual", () => ({
    VegaVisual: forwardRef<unknown, { data: DataTable; spec: { description?: string }; onEvent: typeof visual.onEvent }>(function VegaVisual({ data, spec, onEvent }, ref) {
        visual.onEvent = onEvent;
        useImperativeHandle(ref, () => ({ view: { scenegraph: () => ({ root: visual.root }) } }));
        return <div data-testid="vega" role="graphics-document" aria-label={spec.description}>{data.rows.length} rows</div>;
    }),
}));
vi.mock("@/lib/table-csv", () => ({ downloadTableCsv }));
vi.mock("@/lib/chart-image", () => ({
    captureChart,
    copyOrDownloadImage,
    backgroundOf: () => "#fff",
    viewToPng: vi.fn(),
}));

const table: DataTable = {
    columns: [{ name: "Month" }, { name: "Users", displayName: "Active users" }],
    rows: [
        ["2026-09-01", 10],
        ["2026-10-01", 12],
    ],
};
const shown: DataTable = { ...table, rows: table.rows.slice(1) };

beforeAll(() => {
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    } as unknown as typeof ResizeObserver;
});

afterEach(() => {
    vi.clearAllMocks();
});

function renderChart(dataTo?: string, props: Partial<ComponentProps<typeof ChartPanel>> = {}) {
    return render(
        <ThemeContext.Provider value={{ isDark: false, toggleTheme: () => undefined, theme: {} as VisualTheme }}>
            <DataToContext.Provider value={dataTo}>
                <ChartPanel
                    result={{ table, error: undefined, isLoading: false, refetch: () => {} }}
                    table={shown}
                    height={300}
                    spec={{ mark: "bar" }}
                    title="Monthly trend"
                    subtitle="Active users by month"
                    emptyTitle="No data"
                    emptyDescription="Nothing yet"
                    {...props}
                />
            </DataToContext.Provider>
        </ThemeContext.Provider>,
    );
}

async function choose(label: string) {
    const trigger = screen.getByRole("button", { name: "More actions" });
    await act(async () => {
        fireEvent.keyDown(trigger, { key: "Enter" });
    });
    await act(async () => {
        fireEvent.click(await screen.findByRole("menuitem", { name: label }));
    });
}

function rendered(root: object) {
    act(() => {
        visual.root = root;
        visual.onEvent?.(new CustomEvent("visual", { detail: { type: "render" } }));
    });
}

describe("ChartPanel headline placement", () => {
    it("puts the headline inside the chart's card when asked, as the card's slide title", () => {
        const { container } = renderChart(undefined, { headline: () => "Process Agent is the largest.", headlineInside: true });
        const card = container.querySelector('[data-export-title="Monthly trend"]');
        expect(card?.querySelector("[data-headline]")).toHaveTextContent("Process Agent is the largest.");
        expect(container.querySelectorAll("[data-headline]")).toHaveLength(1);
    });

    it("keeps the headline above the card by default", () => {
        const { container } = renderChart(undefined, { headline: () => "Usage grew." });
        const card = container.querySelector('[data-export-title="Monthly trend"]');
        expect(card?.querySelector("[data-headline]")).toBeNull();
        expect(container.querySelector("[data-headline]")).toHaveTextContent("Usage grew.");
    });
});

describe("ChartPanel sizing", () => {
    it("fixes the plot to plotHeight and lets the drawn card fit its content", () => {
        renderChart(undefined, { plotHeight: 180 });
        const plot = screen.getByTestId("vega").parentElement?.parentElement;
        expect(plot).toHaveStyle({ height: "180px" });
        expect(screen.getByTestId("vega").closest("[style*='height: 300px']")).toBeNull();
    });

    it("lets a stretched chart grow past its height once drawn", () => {
        const { container } = renderChart(undefined, { stretch: true });
        const panel = container.querySelector("[style*='min-height: 300px']");
        expect(panel).toHaveClass("h-full");
        expect(container.querySelector("[style*='height: 300px']:not([style*='min-height'])")).toBeNull();
    });

    it("keeps the fixed card height while loading", () => {
        const { container } = renderChart(undefined, {
            plotHeight: 180,
            result: { table: undefined, error: undefined, isLoading: true, refetch: () => {} },
        });
        expect(container.querySelector("[style*='height: 300px']")).not.toBeNull();
    });
});

describe("ChartPanel drawable data", () => {
    it("names a chart even though its title is owned by the outer frame", () => {
        renderChart();
        expect(screen.getByRole("graphics-document", { name: "Monthly trend" })).toBeInTheDocument();
    });

    it("preserves a meaningful spec description and replaces an empty one", () => {
        const view = renderChart(undefined, { spec: { mark: "bar", description: "Users active each month" } });
        expect(screen.getByRole("graphics-document")).toHaveAccessibleName("Users active each month");
        view.unmount();
        renderChart(undefined, { spec: { mark: "bar", description: " " } });
        expect(screen.getByRole("graphics-document")).toHaveAccessibleName("Monthly trend");
    });

    it("explains an axes-only render without claiming missing values are zero", () => {
        renderChart();
        rendered({ role: "axis", items: [] });
        expect(screen.getByText("No values to chart")).toBeInTheDocument();
        expect(screen.getByText(/Missing values are unavailable, not zero/)).toBeInTheDocument();
        expect(screen.queryByRole("graphics-document")).toBeNull();
        expect(screen.getByRole("heading", { name: "Monthly trend" })).toBeInTheDocument();
    });

    it("recovers after the visual renders data, including a zero-size mark", () => {
        renderChart();
        rendered({ items: [] });
        rendered({ role: "mark", marktype: "rect", items: [{ bounds: { x1: 0, x2: 0, y1: 0, y2: 10 } }] });
        expect(screen.queryByText("No values to chart")).toBeNull();
        expect(screen.getByRole("graphics-document")).toBeInTheDocument();
    });

    it("does not cover chart rendering errors with the empty overlay", () => {
        renderChart();
        rendered({ items: [] });
        act(() => visual.onEvent?.(new CustomEvent("visual", { detail: { type: "error" } })));
        expect(screen.queryByText("No values to chart")).toBeNull();
        expect(screen.getByRole("graphics-document")).toBeInTheDocument();
    });

    it("preserves query errors, empty results and loading ahead of chart inspection", () => {
        const refetch = vi.fn();
        const view = renderChart(undefined, { result: { table, error: "Source unavailable", isLoading: false, refetch } });
        expect(screen.getByText("Source unavailable")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
        expect(refetch).toHaveBeenCalledOnce();
        expect(screen.queryByTestId("vega")).toBeNull();
        view.unmount();
        const empty = renderChart(undefined, { table: { ...table, rows: [] } });
        expect(screen.getByText("No data")).toBeInTheDocument();
        expect(screen.queryByTestId("vega")).toBeNull();
        empty.unmount();
        renderChart(undefined, { result: { table, error: undefined, isLoading: true, refetch } });
        expect(screen.getByText("Loading")).toBeInTheDocument();
        expect(screen.queryByTestId("vega")).toBeNull();
    });
});

describe("ChartPanel actions", () => {
    it("keeps the chart's title and puts its actions in a named toolbar", () => {
        renderChart();
        expect(screen.getByRole("heading", { name: "Monthly trend" })).toBeInTheDocument();
        expect(screen.getByRole("toolbar", { name: "Chart actions for Monthly trend" })).toBeInTheDocument();
        expect(screen.getByTestId("vega")).toHaveTextContent("1 rows");
    });

    it("downloads the rows the chart shows as CSV", async () => {
        renderChart();
        await choose("Download CSV");
        expect(downloadTableCsv).toHaveBeenCalledWith(shown, "Monthly trend", undefined);
        expect(screen.getByRole("status")).toHaveTextContent("Downloaded");
    });

    it("names the CSV for the date the page's data runs to", async () => {
        renderChart("2026-10-05");
        await choose("Download CSV");
        expect(downloadTableCsv).toHaveBeenCalledWith(shown, "Monthly trend", "2026-10-05");
    });

    it("copies the chart as a picture, saying so", async () => {
        const png = new Blob(["png"]);
        captureChart.mockResolvedValue(png);
        copyOrDownloadImage.mockResolvedValue("copied");
        renderChart();
        await choose("Copy as image");
        expect(captureChart).toHaveBeenCalledTimes(1);
        expect(copyOrDownloadImage).toHaveBeenCalledWith(png, "Monthly trend", "monthly-trend.png");
        expect(screen.getByRole("status")).toHaveTextContent("Copied");
    });

    it("says the picture was saved when the clipboard turned it down", async () => {
        captureChart.mockResolvedValue(new Blob(["png"]));
        copyOrDownloadImage.mockResolvedValue("downloaded");
        renderChart();
        await choose("Copy as image");
        expect(screen.getByRole("status")).toHaveTextContent("Downloaded");
    });
});
