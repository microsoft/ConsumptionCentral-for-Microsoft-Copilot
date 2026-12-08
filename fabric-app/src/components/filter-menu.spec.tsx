import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FilterMenu } from "./filter-menu";

afterEach(() => vi.restoreAllMocks());

function menu(anchor: { top: number; bottom: number; left: number }, height = 300) {
    render(<FilterMenu label="Options" summary="All" active={false}>{() => <button>Choice</button>}</FilterMenu>);
    const trigger = screen.getByRole("button", { name: "Options All" });
    const panel = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Options"]')!;
    vi.spyOn(trigger, "getBoundingClientRect").mockImplementation(() => ({ ...anchor }) as DOMRect);
    vi.spyOn(panel, "offsetWidth", "get").mockReturnValue(Math.min(280, window.innerWidth - 16));
    vi.spyOn(panel, "offsetHeight", "get").mockImplementation(() => Math.min(height, parseFloat(panel.style.maxHeight) || height));
    vi.spyOn(panel, "matches").mockImplementation((selector) => selector === ":popover-open");
    const event = new Event("toggle");
    Object.defineProperty(event, "newState", { value: "open" });
    act(() => panel.dispatchEvent(event));
    return panel;
}

describe("FilterMenu placement", () => {
    it("flips above a low trigger and repositions on captured scroll", () => {
        const anchor = { top: window.innerHeight - 60, bottom: window.innerHeight - 28, left: window.innerWidth - 100 };
        const panel = menu(anchor);
        expect(parseFloat(panel.style.top)).toBe(anchor.top - 6 - 300);
        expect(parseFloat(panel.style.left) + 280).toBeLessThanOrEqual(window.innerWidth - 8);
        anchor.top = 20;
        anchor.bottom = 52;
        act(() => window.dispatchEvent(new Event("scroll")));
        expect(panel.style.top).toBe("58px");
    });

    it("limits a tall menu to the available space and responds to resizing", () => {
        const anchor = { top: 20, bottom: 52, left: -20 };
        const panel = menu(anchor, 2000);
        expect(panel.style.left).toBe("8px");
        expect(parseFloat(panel.style.maxHeight)).toBe(window.innerHeight - 52 - 6 - 8);
        anchor.top = window.innerHeight - 30;
        anchor.bottom = window.innerHeight;
        act(() => window.dispatchEvent(new Event("resize")));
        expect(panel.style.top).toBe("8px");
        expect(parseFloat(panel.style.maxHeight)).toBe(anchor.top - 6 - 8);
    });
});
