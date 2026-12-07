interface SceneNode {
    root?: SceneNode;
    role?: string;
    marktype?: string;
    defined?: boolean;
    bounds?: { x1: number; y1: number; x2: number; y2: number };
    items?: SceneNode[];
}

const DATA_MARKS = new Set(["rect", "symbol", "arc", "line", "area", "path", "trail"]);

/**
 * Inspect the rendered scene, after Vega's filters, folds and calculations.
 * Axes, legends, reference rules and labels do not establish drawable data.
 * Zero-size marks still count: reported zero must not become unavailable.
 */
export function hasChartMarks(scene: unknown): boolean {
    if (!scene || typeof scene !== "object") return false;
    const node = scene as SceneNode;
    if (node.root) return hasChartMarks(node.root);
    if (node.role === "mark" && DATA_MARKS.has(node.marktype ?? "")) {
        return (node.items ?? []).some(({ bounds, defined }) =>
            defined !== false && bounds !== undefined &&
            [bounds.x1, bounds.y1, bounds.x2, bounds.y2].every(Number.isFinite) &&
            bounds.x1 <= bounds.x2 && bounds.y1 <= bounds.y2,
        );
    }
    return (node.items ?? []).some(hasChartMarks);
}
