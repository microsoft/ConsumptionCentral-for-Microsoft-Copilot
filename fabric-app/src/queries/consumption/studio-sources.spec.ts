import { describe, expect, it } from "vitest";
import { CONSUMPTION_METADATA, CONSUMPTION_STUDIO_DATED_RESOURCE, CONSUMPTION_STUDIO_RESOURCE } from "@/lib/filter-profiles";
import { breakdownRows, isMissingStudioResourceDate, orgFilterNote, studioBreakdown, studioEntitlementSnapshot, studioResourceDates, studioResources, studioSources } from "./studio";

describe("native Studio source contracts", () => {
    it("dates resources and both feature/model breakdowns only after the optional date capability is confirmed", () => {
        for (const dated of [false, true]) {
            for (const source of [studioResources(dated), studioBreakdown("consumption", dated), studioBreakdown("cost", dated)]) {
                expect(source.filters).toBe(dated ? CONSUMPTION_STUDIO_DATED_RESOURCE : CONSUMPTION_STUDIO_RESOURCE);
                expect(source.query).not.toMatch(/LatestSnapshot|MAX\(.+Usage_Date/);
                expect(source.query).not.toContain("[Usage_Date]");
            }
        }
        const source = studioResourceDates();
        expect(source.filters).toBe(CONSUMPTION_METADATA);
        expect(source.query).toContain("'Credit Consumption (Agent)'[Usage_Date]");
        expect(source.query).toContain('\'Credit Consumption (Agent)\'[Product] = "Copilot Studio"');
        expect(source.query).toContain('"Dated Rows"');
        expect(source.query).toContain('"First Date", MIN(');
        expect(source.query).toContain('"Last Date", MAX(');
        expect(source.query).not.toMatch(/LatestSnapshot|Studio Period|Reporting Date/);
    });

    it("does not mistake network or authorization errors for an older undated resource model", () => {
        expect(isMissingStudioResourceDate("Column 'Usage_Date' in table 'Credit Consumption (Agent)' cannot be found or may not be used in this expression.")).toBe(true);
        expect(isMissingStudioResourceDate("Cannot find column 'Usage_Date'.")).toBe(true);
        for (const error of [undefined, "Network connection failed", "403 Forbidden", "Access denied to Usage_Date", "Cannot find column 'Product'.", "Cannot find column 'Product'. Query: MAX('Credit Consumption (Agent)'[Usage_Date])"]) {
            expect(isMissingStudioResourceDate(error)).toBe(false);
        }
    });

    it("uses only Copilot Studio resource features, without inferring agents or user activity", () => {
        const source = studioResources();
        expect(source.query).toContain('TREATAS({"Copilot Studio"}, \'Credit Consumption (Agent)\'[Product])');
        expect(source.query).toContain("'Credit Consumption (Agent)'[Agent_Id]");
        expect(source.query).not.toContain("Credit Consumption (User)");
        expect(source.query).not.toContain("Agent Bridge");
        expect(source.columnMetadata["[Agent]"].displayName).toBe("Reported resource");
        expect(studioBreakdown().query.match(/TREATAS\(\{"Copilot Studio"\}/g)).toHaveLength(2);
    });
    it("checks source grains independently of slicers and never derives agent details from tenant credits", () => {
        const source = studioSources();
        expect(source.filters).toBe(CONSUMPTION_METADATA);
        for (const table of ["Credit Consumption (Tenant)", "Credit Consumption (Agent)", "Credit Consumption (User)"]) {
            expect(source.query).toContain(`COUNTROWS('${table}')`);
        }
        expect(source.query).toContain("[LLM_Model]");
        expect(source.query).toContain("[Billable_Feature]");
        expect(source.query).not.toContain("Studio Entitlement Snapshot");
    });

    it("reads only the latest native snapshot, with no usage measure or daily allocation", () => {
        const source = studioEntitlementSnapshot();
        expect(source.filters).toBe(CONSUMPTION_METADATA);
        expect(source.query).toContain("MAX('Studio Entitlement Snapshot'[Snapshot Date])");
        for (const name of ["Entitled Credits", "Prepaid Consumed", "PAYG Consumed", "Consumption Updated", "Status"]) {
            expect(source.query).toContain(`'Studio Entitlement Snapshot'[${name}]`);
        }
        expect(source.query).not.toMatch(/SUM|Credit Consumption|Reporting Date|Agent|User/);
    });
});

describe("breakdownRows labels", () => {
    const columns = [{ name: "Breakdown" }, { name: "Item" }, { name: "Credits" }];
    it("names unreported models and ID-only features without changing their figures", () => {
        const table = {
            columns,
            rows: [
                ["Model", "", 3252],
                ["Model", "default", 10],
                ["Feature", "11111111-2222-4333-8444-555555555555", 7],
                ["Feature", "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", 5],
                ["Feature", "Process Agent", 40],
            ],
        };
        expect(breakdownRows(table, "Model").rows).toEqual([
            ["Model", "Model not reported", 3252],
            ["Model", "default", 10],
        ]);
        expect(breakdownRows(table, "Feature").rows).toEqual([
            ["Feature", "Unnamed feature 1", 7],
            ["Feature", "Unnamed feature 2", 5],
            ["Feature", "Process Agent", 40],
        ]);
        expect(table.rows[0][1]).toBe("");
    });

    it("does not number a single unnamed feature", () => {
        const table = { columns, rows: [["Feature", "11111111-2222-4333-8444-555555555555", 7]] };
        expect(breakdownRows(table, "Feature").rows).toEqual([["Feature", "Unnamed feature", 7]]);
    });
});

describe("orgFilterNote", () => {
    it("names the app's controls rather than the report's Group By slicer", () => {
        expect(orgFilterNote("Studio users do not match the org directory, so Group By does not apply on this page.")).toBe(
            "Studio users do not match the org directory, so Filter people by and Breakdown by do not apply on this page.",
        );
        expect(orgFilterNote("40% of Studio users match the org directory - Group By covers only those.")).toBe(
            "40% of Studio users match the org directory - Filter people by covers only those.",
        );
        expect(orgFilterNote(undefined)).toBeUndefined();
    });
});
