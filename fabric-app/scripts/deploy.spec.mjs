//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildFabricConfig, checkDeploymentTarget, choiceFromAnswer, deployApp, deploymentIdentity, parseArgs, pickModel, rayfinUpInvocation, VARIANTS, variantRayfinYml, workspaceIdFromUri } from "./deploy.mjs";

const model = (displayName, id = displayName) => ({ id, displayName });

describe("parseArgs", () => {
    it("reads values, inline values and flags", () => {
        expect(parseArgs(["--variant", "cc", "--workspace-id=abc", "-n", "--yes"])).toEqual({
            variant: "cc",
            workspaceId: "abc",
            dryRun: true,
            yes: true,
        });
    });

    it("rejects unknown options and missing values", () => {
        expect(() => parseArgs(["--nope"])).toThrow(/Unknown option/);
        expect(() => parseArgs(["--variant"])).toThrow(/needs a value/);
        expect(() => parseArgs(["--variant", "--dry-run"])).toThrow(/needs a value/);
    });

    it("reads isolated app names and a machine-readable result path", () => {
        expect(parseArgs(["--app-name", "CC acceptance", "--app-id", "saved-id", "--output-json=results.json"])).toMatchObject({
            appName: "CC acceptance", appId: "saved-id", outputJson: "results.json",
        });

    });

    it("requires explicit optional-source flags rather than assuming them from a model binding", () => {
        expect(parseArgs(["--studio-reports", "--studio-credits", "--azure"])).toMatchObject({
            studioReports: true, studioCredits: true, azure: true,
        });
        expect(parseArgs(["--cc-model", "model-id"]).studioReports).toBeUndefined();
    });
});

describe("workspaceIdFromUri", () => {
    const id = "0A1B2C3D-0000-4000-8000-123456789ABC";

    it("finds the workspace in portal URLs", () => {
        expect(workspaceIdFromUri(`https://app.fabric.microsoft.com/groups/${id}/list?experience=fabric`)).toBe(id.toLowerCase());
        expect(workspaceIdFromUri(`https://app.powerbi.com/groups/${id}`)).toBe(id.toLowerCase());
    });

    it("is undefined without one", () => {
        expect(workspaceIdFromUri("https://app.fabric.microsoft.com/groups/me/list")).toBeUndefined();
        expect(workspaceIdFromUri(undefined)).toBeUndefined();
    });
});

describe("pickModel", () => {
    const names = (result) => result.ambiguous?.map((candidate) => candidate.displayName);

    it("takes each product's only default-named model", () => {
        const models = [model("Analytics Hub Model"), model("Analytics Hub Consumption Model")];
        expect(pickModel(models, "vl").model.displayName).toBe("Analytics Hub Model");
        expect(pickModel(models, "cc").model.displayName).toBe("Analytics Hub Consumption Model");
    });

    it("never picks one of several matches silently, and lists default names first", () => {
        const models = [model("ValueLens - Fabric"), model("Analytics Hub Model"), model("Analytics Hub Consumption Model")];
        expect(pickModel(models, "vl").model).toBeUndefined();
        expect(names(pickModel(models, "vl"))).toEqual(["Analytics Hub Model", "ValueLens - Fabric"]);
        expect(pickModel(models, "cc").model.displayName).toBe("Analytics Hub Consumption Model");
    });

    it("matches an installer's `<owner> - <Product> (<suffix>)` names", () => {
        const models = [model("someone - ValueLens (sample)"), model("someone - Consumption Central (sample)"), model("Unrelated report model")];
        expect(pickModel(models, "vl").model.displayName).toBe("someone - ValueLens (sample)");
        expect(pickModel(models, "cc").model.displayName).toBe("someone - Consumption Central (sample)");
    });

    it("lists several `<owner> - <Product>` models for the person deploying to choose", () => {
        const models = [
            model("someone - ValueLens (sample)"),
            model("someone - ValueLens (large data)"),
            model("someone - Consumption Central (sample)"),
            model("someone - Consumption Central (large data)"),
        ];
        expect(names(pickModel(models, "vl"))).toEqual(["someone - ValueLens (large data)", "someone - ValueLens (sample)"]);
        expect(names(pickModel(models, "cc"))).toEqual(["someone - Consumption Central (large data)", "someone - Consumption Central (sample)"]);
    });

    it("matches names case-insensitively", () => {
        expect(pickModel([model("consumption central - fabric")], "cc").model.displayName).toBe("consumption central - fabric");
    });

    it("takes a single model with a product prefix, such as an installer's renamed copy", () => {
        expect(pickModel([model("Analytics Hub Model 2")], "vl").model.displayName).toBe("Analytics Hub Model 2");
        expect(pickModel([model("Consumption Central (Contoso)")], "cc").model.displayName).toBe("Consumption Central (Contoso)");
    });

    it("doesn't take the consumption model for ValueLens", () => {
        expect(pickModel([model("ValueLens Consumption Model 2")], "vl")).toEqual({});
        expect(pickModel([model("ValueLens Consumption Model 2")], "cc").model.displayName).toBe("ValueLens Consumption Model 2");
    });

    it("reports two prefixed models as ambiguous", () => {
        expect(names(pickModel([model("ValueLens A"), model("ValueLens B")], "vl"))).toEqual(["ValueLens A", "ValueLens B"]);
    });

    it("finds nothing in an unrelated workspace", () => {
        expect(pickModel([model("Sales")], "vl")).toEqual({});
        expect(pickModel([], "cc")).toEqual({});
    });
});

describe("choiceFromAnswer", () => {
    const candidates = [model("someone - ValueLens (large data)", "aa"), model("someone - ValueLens (sample)", "bb")];

    it("takes a list number, an id or an exact name", () => {
        expect(choiceFromAnswer("2", candidates).id).toBe("bb");
        expect(choiceFromAnswer(" AA ", candidates).id).toBe("aa");
        expect(choiceFromAnswer("someone - ValueLens (sample)", candidates).id).toBe("bb");
    });

    it("takes nothing from a blank, out-of-range or unknown answer", () => {
        for (const answer of ["", "0", "3", "large", undefined]) expect(choiceFromAnswer(answer, candidates)).toBeUndefined();
    });
});

describe("buildFabricConfig", () => {
    const vl = { workspaceId: "w", itemId: "m" };

    it("keeps other keys, sets the variant and replaces the models", () => {
        const existing = { modules: { m365: true }, semanticModels: { cc: { workspaceId: "old", itemId: "old" } }, app: { other: 1 } };
        expect(buildFabricConfig(existing, "vl", { vl })).toEqual({
            modules: { m365: true },
            app: { other: 1, variant: "vl", features: { studioReports: false, studioCredits: false, azure: false } },
            semanticModels: { vl },
        });
    });

    it("sets Ask only when a data agent is named", () => {
        const withAgent = buildFabricConfig({ ask: { workspaceId: "x", itemId: "y" } }, "both", { vl }, { workspaceId: "w", itemId: "a" });
        expect(withAgent.ask).toEqual({ workspaceId: "w", itemId: "a" });
        expect(buildFabricConfig({ ask: { workspaceId: "x", itemId: "y" } }, "both", { vl }).ask).toBeUndefined();
    });

    it("starts afresh from a missing or malformed config", () => {
        expect(buildFabricConfig(undefined, "cc", {})).toEqual({ app: { variant: "cc", features: { studioReports: false, studioCredits: false, azure: false } }, semanticModels: {} });
        expect(buildFabricConfig([1], "cc", {})).toEqual({ app: { variant: "cc", features: { studioReports: false, studioCredits: false, azure: false } }, semanticModels: {} });
    });

    it("resets stale report opt-in on a default deployment while preserving other feature config", () => {
        const existing = { app: { features: { studioReports: true, studioCredits: true, azure: true, other: true } } };
        expect(buildFabricConfig(existing, "cc", {}).app.features).toEqual({ studioReports: false, studioCredits: false, azure: false, other: true });
        expect(buildFabricConfig(existing, "cc", {}, undefined, { studioReports: true }).app.features).toEqual({ studioReports: true, studioCredits: false, azure: false, other: true });
        expect(existing.app.features.studioReports).toBe(true);
    });
});

describe("variantRayfinYml", () => {
    const yml = "# A comment naming id: nothing\nid: valuelens-consumption-central\nname: ValueLens + Consumption Central\nversion: 1.0.0\n";

    it("swaps in each variant's item id and name, leaving the rest", () => {
        const out = variantRayfinYml(yml, "cc");
        expect(out).toContain("\nid: consumption-central-fabric-app\n");
        expect(out).toContain("\nname: Consumption Central\n");
        expect(out).toContain("# A comment naming id: nothing\n");
        expect(out).toContain("version: 1.0.0");
    });

    const WORKSPACE = "00000000-0000-4000-8000-000000000001";
    const MODEL = "00000000-0000-4000-8000-000000000002";
    const ITEM = "00000000-0000-4000-8000-000000000003";
    const TENANT = "00000000-0000-4000-8000-000000000004";
    const APP_NAME = "CC API acceptance";
    const app = { id: ITEM, displayName: APP_NAME, type: "AppBackend" };
    const roots = [];
    const read = (path) => readFileSync(path, "utf8");
    const json = (path) => JSON.parse(read(path));

    afterEach(() => {
        vi.restoreAllMocks();
        for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
    });

    function fixture() {
        const root = resolve(dirname(fileURLToPath(import.meta.url)), `.deploy-test-${randomUUID()}`);
        roots.push(root);
        mkdirSync(join(root, "rayfin", ".variants", "cc"), { recursive: true });
        mkdirSync(join(root, "public"));
        const originals = {
            "rayfin/rayfin.yml": "id: valuelens-consumption-central\nname: ValueLens + Consumption Central\nversion: 1.0.0\n",
            "rayfin/.deployments.json": '{"original":"root deployment"}',
            "rayfin/.env": "original root environment",
            "rayfin/.variants/cc/.deployments.json": '{"original":"default CC deployment"}',
            ".env.local": "original local environment",
            "public/fabric.config.json": '{"modules":{"m365":true},"app":{"variant":"both"}}',
        };
        for (const [file, content] of Object.entries(originals)) writeFileSync(join(root, ...file.split("/")), content);
        const output = join(root, "result.json");
        const options = { variant: "cc", workspaceId: WORKSPACE, ccModel: MODEL, tenant: TENANT, appName: APP_NAME, outputJson: output, yes: true };
        const registry = {
            deployments: { workspace: {
                fabricItemId: ITEM, fabricWorkspaceId: WORKSPACE, fabricTenantId: TENANT,
                fabricDeepLink: `https://app.fabric.microsoft.com/groups/${WORKSPACE}/appbackends/${ITEM}?access_token=secret-link#secret-fragment`,
                publishableKey: "secret-publishable-key", fabricApiUrl: "secret-api-url",
            } },
        };
        const dependencies = {
            root,
            getToken: vi.fn().mockResolvedValue("secret-token"),
            listItems: vi.fn().mockResolvedValueOnce([]).mockResolvedValue([app]),
            runRayfin: vi.fn(() => {
                expect(read(join(root, "rayfin", "rayfin.yml"))).toContain(`id: "${APP_NAME}"`);
                expect(json(join(root, "public", "fabric.config.json")).semanticModels).toEqual({ cc: { workspaceId: WORKSPACE, itemId: MODEL } });
                writeFileSync(join(root, "rayfin", ".deployments.json"), JSON.stringify(registry));
                writeFileSync(join(root, "rayfin", ".env"), "new private environment");
                writeFileSync(join(root, ".env.local"), "new generated environment");
                return 0;
            }),
        };
        vi.spyOn(console, "log").mockImplementation(() => {});
        const expectRestored = () => {
            for (const [file, content] of Object.entries(originals)) expect(read(join(root, ...file.split("/")))).toBe(content);
            expect(existsSync(join(root, "rayfin", ".deploy.lock"))).toBe(false);
        };
        return { root, output, options, dependencies, registry, expectRestored };
    }

    describe("isolated deployment safety", () => {
        it("isolates named state by workspace, product, and case-insensitive name, quoting YAML literally", () => {
            const identity = deploymentIdentity("cc", "CC: # \"$&\"", WORKSPACE);
            expect(identity.stateKey).not.toBe("cc");
            expect(identity.stateKey).toBe(deploymentIdentity("cc", "cc: # \"$&\"", WORKSPACE.toUpperCase()).stateKey);
            expect(identity.stateKey).not.toBe(deploymentIdentity("cc", identity.name, MODEL).stateKey);
            expect(identity.stateKey).not.toBe(deploymentIdentity("vl", identity.name, WORKSPACE).stateKey);
            expect(variantRayfinYml("id: old\nname: old\n", "cc", identity)).toBe(`id: ${JSON.stringify(identity.name)}\nname: ${JSON.stringify(identity.name)}\n`);
            for (const name of ["", " ", "CC\nid: valuelens", "${SECRET}", "valuelens", "Consumption Central", VARIANTS.cc.id]) {
                expect(() => deploymentIdentity("cc", name, WORKSPACE)).toThrow(/app-name/);
            }
        });

        it("never adopts by name or replaces a stale, renamed, duplicate, or different-type record", () => {
            expect(checkDeploymentTarget([], APP_NAME)).toBe("create");
            expect(checkDeploymentTarget([app], APP_NAME, { itemId: ITEM })).toBe("update");
            expect(() => checkDeploymentTarget([app], APP_NAME)).toThrow(/already has/);
            for (const items of [[], [{ ...app, displayName: "Renamed" }], [{ ...app, type: "Report" }], [app, { ...app, id: MODEL }]]) {
                expect(() => checkDeploymentTarget(items, APP_NAME, { itemId: ITEM })).toThrow();
            }
        });

        it("allows same-named models and reports without adopting an untracked AppBackend", () => {
            const nonApps = [
                { id: MODEL, displayName: APP_NAME, type: "SemanticModel" },
                { id: TENANT, displayName: APP_NAME, type: "Report" },
            ];
            expect(checkDeploymentTarget(nonApps, APP_NAME)).toBe("create");
            expect(checkDeploymentTarget([...nonApps, app], APP_NAME, { itemId: ITEM })).toBe("update");
            expect(() => checkDeploymentTarget([...nonApps, app], APP_NAME)).toThrow(/already has/);
            expect(() => checkDeploymentTarget([...nonApps, app, { ...app, id: WORKSPACE }], APP_NAME, { itemId: ITEM })).toThrow(/Several/);
            expect(() => checkDeploymentTarget([...nonApps, app], APP_NAME, { itemId: MODEL })).toThrow(/type/);
        });

        it("completes creation when only a semantic model and report already share the isolated app name", async () => {
            const f = fixture();
            const nonApps = [
                { id: MODEL, displayName: APP_NAME, type: "SemanticModel" },
                { id: TENANT, displayName: APP_NAME, type: "Report" },
            ];
            f.dependencies.listItems = vi.fn().mockResolvedValueOnce(nonApps).mockResolvedValue([...nonApps, app]);
            expect(await deployApp(f.options, f.dependencies)).toBe(0);
            expect(f.dependencies.runRayfin).toHaveBeenCalledOnce();
            expect(json(f.output)).toMatchObject({ status: "completed", appId: ITEM });
            f.expectRestored();
        });

        it("refuses an untracked same-named app before invoking Rayfin or changing any original config", async () => {
            const f = fixture();
            f.dependencies.listItems = vi.fn().mockResolvedValue([
                { id: MODEL, displayName: APP_NAME, type: "SemanticModel" },
                { id: TENANT, displayName: APP_NAME, type: "Report" },
                app,
            ]);
            await expect(deployApp(f.options, f.dependencies)).rejects.toThrow(/already has.*no matching deployment record/);
            expect(f.dependencies.runRayfin).not.toHaveBeenCalled();
            expect(f.dependencies.listItems).toHaveBeenCalledOnce();
            expect(existsSync(f.output)).toBe(false);
            expect(existsSync(join(f.root, "rayfin", ".variants", deploymentIdentity("cc", APP_NAME, WORKSPACE).stateKey))).toBe(false);
            f.expectRestored();
        });

        it("returns only safe verified fields, preserves originals, and resumes only its own recorded app", async () => {
            const f = fixture();
            expect(await deployApp(f.options, f.dependencies)).toBe(0);
            const result = json(f.output);
            expect(result).toEqual({
                status: "completed", appName: APP_NAME, workspaceId: WORKSPACE, tenantId: TENANT, modelId: MODEL,
                appId: ITEM, url: `https://app.fabric.microsoft.com/groups/${WORKSPACE}/appbackends/${ITEM}?ctid=${TENANT}`,
            });

            expect(read(f.output)).not.toContain("secret");
            const store = join(f.root, "rayfin", ".variants", deploymentIdentity("cc", APP_NAME, WORKSPACE).stateKey);
            expect(json(join(store, ".deployments.json"))).toEqual(f.registry);
            f.expectRestored();
            f.options.outputJson = join(f.root, "second-result.json");
            expect(await deployApp(f.options, f.dependencies)).toBe(0);
            expect(json(f.options.outputJson)).toMatchObject({ status: "completed", appId: ITEM });
            expect(f.dependencies.runRayfin).toHaveBeenLastCalledWith(f.options, WORKSPACE, "cc", f.root, ITEM);
            f.expectRestored();
        });

        it.each([false, true])("passes explicit optional-source flags=%s into the built runtime config", async (enabled) => {
            const f = fixture();
            Object.assign(f.options, { studioReports: enabled, studioCredits: enabled, azure: enabled });
            const run = f.dependencies.runRayfin.getMockImplementation();
            f.dependencies.runRayfin.mockImplementation(() => {
                expect(json(join(f.root, "public", "fabric.config.json")).app.features).toEqual({
                    studioReports: enabled, studioCredits: enabled, azure: enabled,
                });
                return run();
            });
            expect(await deployApp(f.options, f.dependencies)).toBe(0);
            f.expectRestored();
        });

        it("reuses an explicit installer-saved ID after verification, even without local Rayfin state", async () => {
            const f = fixture();
            f.options.appId = ITEM;
            f.dependencies.listItems = vi.fn().mockResolvedValue([app]);
            const run = f.dependencies.runRayfin.getMockImplementation();
            f.dependencies.runRayfin.mockImplementation(() => {
                const seeded = json(join(f.root, "rayfin", ".deployments.json"));
                expect(seeded.deployments["installer-explicit-id"].fabricItemId).toBe(ITEM);
                expect(existsSync(f.output)).toBe(false);
                run();
                writeFileSync(join(f.root, "rayfin", ".deployments.json"), JSON.stringify({
                    deployments: { ...seeded.deployments, ...f.registry.deployments },
                }));
                return 0;
            });
            expect(await deployApp(f.options, f.dependencies)).toBe(0);
            expect(json(f.output)).toMatchObject({ status: "completed", appId: ITEM });
            expect(f.dependencies.runRayfin).toHaveBeenCalledWith(f.options, WORKSPACE, "cc", f.root, ITEM);
            f.expectRestored();

            f.options.outputJson = join(f.root, "second.json");
            f.options.appId = MODEL;
            f.dependencies.runRayfin.mockClear();
            await expect(deployApp(f.options, f.dependencies)).rejects.toThrow(/conflicts/);
            expect(f.dependencies.runRayfin).not.toHaveBeenCalled();
            expect(existsSync(f.options.outputJson)).toBe(false);
            f.expectRestored();
        });

        it("cannot accept name-based adoption through Rayfin's --yes or interactive prompts on first creation", () => {
            expect(rayfinUpInvocation({ yes: true, tenant: TENANT }, WORKSPACE)).toEqual({
                args: ["rayfin", "up", "--workspace-id", WORKSPACE, "--tenant", TENANT],
                stdio: ["ignore", "inherit", "inherit"],
            });
            expect(rayfinUpInvocation({ yes: true }, WORKSPACE, ITEM)).toEqual({
                args: ["rayfin", "up", "--workspace-id", WORKSPACE, "--yes"], stdio: "inherit",
            });
        });

        it.each(["collision", "lookup failure", "corrupt state", "missing auth"])("fails closed before Rayfin on %s", async (failure) => {
            const f = fixture();
            if (failure === "collision") f.dependencies.listItems = vi.fn().mockResolvedValue([app]);
            if (failure === "lookup failure") f.dependencies.listItems = vi.fn().mockRejectedValue(new Error("secret lookup detail"));
            if (failure === "missing auth") f.dependencies.getToken.mockResolvedValue(undefined);
            if (failure === "corrupt state") {
                const store = join(f.root, "rayfin", ".variants", deploymentIdentity("cc", APP_NAME, WORKSPACE).stateKey);
                mkdirSync(store, { recursive: true });
                writeFileSync(join(store, ".deployments.json"), "corrupt");
            }
            await expect(deployApp(f.options, f.dependencies)).rejects.toThrow();
            expect(f.dependencies.runRayfin).not.toHaveBeenCalled();
            expect(existsSync(f.output)).toBe(false);
            f.expectRestored();
        });

        it.each(["CLI failure", "unconfirmed item", "unsafe URL", "missing app URL"])("preserves recoverable state and reports uncertainty after %s", async (failure) => {
            const f = fixture();
            const run = f.dependencies.runRayfin.getMockImplementation();
            if (failure === "CLI failure") f.dependencies.runRayfin.mockImplementation(() => { run(); return 1; });
            if (failure === "unconfirmed item") f.dependencies.listItems = vi.fn().mockResolvedValue([]);
            if (failure === "unsafe URL") f.registry.deployments.workspace.fabricDeepLink = "https://untrusted.invalid/?access_token=secret";
            if (failure === "missing app URL") delete f.registry.deployments.workspace.fabricDeepLink;
            await expect(deployApp(f.options, f.dependencies)).rejects.toThrow();
            expect(existsSync(f.output)).toBe(false);
            const store = join(f.root, "rayfin", ".variants", deploymentIdentity("cc", APP_NAME, WORKSPACE).stateKey);
            expect(existsSync(join(store, ".deployments.json"))).toBe(true);
            f.expectRestored();
        });

        it.each(["network", 401, 403, 503, "invalid JSON", "invalid response"])("reports actionable post-Rayfin readback failure for %s without retrying deployment", async (failure) => {
            const f = fixture();
            delete f.dependencies.listItems;
            const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({ ok: true, json: async () => ({ value: [] }) });
            if (failure === "network") {
                const error = new TypeError("fetch failed: private-token-and-url");
                error.cause = { code: "UND_ERR_CONNECT_TIMEOUT", message: "private-token-and-url" };
                fetch.mockRejectedValueOnce(error).mockRejectedValueOnce(error);
            } else if (typeof failure === "number") {
                fetch.mockResolvedValueOnce({ ok: false, status: failure });
            } else {
                fetch.mockResolvedValueOnce({
                    ok: true,
                    json: async () => {
                        if (failure === "invalid JSON") throw new SyntaxError("private-token-and-url");
                        return { value: null };
                    },
                });
            }
            const error = await deployApp(f.options, f.dependencies).catch((error) => error);
            expect(error).toBeInstanceOf(Error);
            expect(error.message).toContain("Rayfin completed, but post-deployment verification failed");
            expect(error.message).toContain(`recorded app ID: ${ITEM}`);
            expect(error.message).toContain(`/v1/workspaces/${WORKSPACE}/items/${ITEM}`);
            expect(error.message).toContain(`verify displayName "${APP_NAME}" and type AppBackend`);
            expect(error.message).toContain(`--app-id ${ITEM}`);
            expect(error.message).toContain("Do not retry creation or delete any item");
            expect(error.message).toContain("no completed result was written");
            expect(error.message).not.toContain("private-token-and-url");
            expect(error.message).not.toContain("Nothing was deployed");
            if (failure === "network") expect(error.message).toContain("UND_ERR_CONNECT_TIMEOUT");
            if (typeof failure === "number") expect(error.message).toContain(`HTTP ${failure}`);
            expect(fetch).toHaveBeenCalledTimes(failure === "network" ? 3 : 2);
            expect(f.dependencies.runRayfin).toHaveBeenCalledOnce();
            expect(existsSync(f.output)).toBe(false);
            const store = join(f.root, "rayfin", ".variants", deploymentIdentity("cc", APP_NAME, WORKSPACE).stateKey);
            expect(error.message).toContain(join(store, ".deployments.json"));
            expect(json(join(store, ".deployments.json"))).toEqual(f.registry);
            expect(read(join(store, ".env"))).toBe("new private environment");
            f.expectRestored();
        });

        it("retries a reset readback once on a fresh connection and completes", async () => {
            const f = fixture();
            delete f.dependencies.listItems;
            const reset = new TypeError("fetch failed: private-token-and-url");
            reset.cause = { code: "ECONNRESET" };
            const fetch = vi.spyOn(globalThis, "fetch")
                .mockResolvedValueOnce({ ok: true, json: async () => ({ value: [] }) })
                .mockRejectedValueOnce(reset)
                .mockResolvedValueOnce({ ok: true, json: async () => ({ value: [app] }) });
            expect(await deployApp(f.options, f.dependencies)).toBe(0);
            expect(fetch).toHaveBeenCalledTimes(3);
            expect(f.dependencies.runRayfin).toHaveBeenCalledOnce();
            expect(json(f.output)).toMatchObject({ status: "completed", appId: ITEM });
            f.expectRestored();
        });

        it("distinguishes a preflight network failure from a potentially completed deployment", async () => {
            const f = fixture();
            delete f.dependencies.listItems;
            vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed: private-token-and-url"));
            const error = await deployApp(f.options, f.dependencies).catch((error) => error);
            expect(error.message).toContain("Preflight app verification failed before Rayfin was invoked");
            expect(error.message).toContain("no app deployment was attempted");
            expect(error.message).not.toContain("private-token-and-url");
            expect(f.dependencies.runRayfin).not.toHaveBeenCalled();
            expect(existsSync(f.output)).toBe(false);
            f.expectRestored();
        });

        it("does not print private registry contents when post-deployment record parsing fails", async () => {
            const f = fixture();
            const run = f.dependencies.runRayfin.getMockImplementation();
            f.dependencies.runRayfin.mockImplementation(() => {
                run();
                writeFileSync(join(f.root, "rayfin", ".deployments.json"), '{"private-token-and-url":');
                return 0;
            });
            const error = await deployApp(f.options, f.dependencies).catch((error) => error);
            expect(error.message).toContain("Rayfin completed, but post-deployment verification failed");
            expect(error.message).toContain("registry could not be read as valid JSON");
            expect(error.message).not.toContain("private-token-and-url");
            expect(f.dependencies.runRayfin).toHaveBeenCalledOnce();
            expect(existsSync(f.output)).toBe(false);
            f.expectRestored();
        });

        it("does not overwrite an existing output or invoke Rayfin when another deployment holds the lock", async () => {
            const f = fixture();
            writeFileSync(f.output, "existing output");
            await expect(deployApp(f.options, f.dependencies)).rejects.toThrow(/exist/i);
            expect(read(f.output)).toBe("existing output");
            expect(f.dependencies.runRayfin).not.toHaveBeenCalled();
            f.expectRestored();
            writeFileSync(join(f.root, "rayfin", ".deploy.lock"), "another deployment");
            await expect(deployApp(f.options, f.dependencies)).rejects.toThrow(/exist/i);
            expect(read(join(f.root, "rayfin", ".deploy.lock"))).toBe("another deployment");
            expect(f.dependencies.runRayfin).not.toHaveBeenCalled();
        });

        it("dry-runs without item lookup or deployment persistence, restoring all original files", async () => {
            const f = fixture();
            f.options.dryRun = true;
            expect(await deployApp(f.options, f.dependencies)).toBe(0);
            expect(f.dependencies.getToken).not.toHaveBeenCalled();
            expect(f.dependencies.listItems).not.toHaveBeenCalled();
            expect(existsSync(f.output)).toBe(false);
            expect(existsSync(join(f.root, "rayfin", ".variants", deploymentIdentity("cc", APP_NAME, WORKSPACE).stateKey))).toBe(false);
            f.expectRestored();
        });
    });

    it("never uses the id an older app deploys under", () => {
        expect(Object.values(VARIANTS).map((variant) => variant.id)).not.toContain("valuelens");
        expect(new Set(Object.values(VARIANTS).map((variant) => variant.id)).size).toBe(3);
    });
});
