//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

// Deploys one variant of the app (ValueLens, Consumption Central, or both)
// into a Fabric workspace as its own item:
//
//   node scripts/deploy.mjs --variant both --workspace-uri https://app.fabric.microsoft.com/groups/<id>/list
//
// 1. Finds the products' semantic models in the workspace by name (or takes
//    --vl-model / --cc-model), asking which to use when several match, and
//    writes public/fabric.config.json naming only the models it found. The
//    joined app deploys with one product missing; its switcher then shows
//    the other.
// 2. Gives `rayfin up` the variant's own item id and deployment record, so the
//    three variants deploy side by side into one workspace without updating
//    each other's item. Records are kept in rayfin/.variants/<variant>/.
// 3. Runs `rayfin up`, whose build bakes the variant in (VITE_APP_VARIANT),
//    then puts rayfin.yml and public/fabric.config.json back as they were.
//
// See README.md, "Deploy", for every option.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FABRIC_API = "https://api.fabric.microsoft.com";
const FABRIC_APP_ITEM_TYPE = "AppBackend";

class DeploymentVerificationError extends Error {}

function verificationReason(error) {
    if (error instanceof DeploymentVerificationError) return error.message;
    // Error messages can contain private URLs or credentials; expose only machine error codes.
    const candidates = [error, error?.cause, ...(Array.isArray(error?.cause?.errors) ? error.cause.errors : [])];
    const codes = [...new Set(candidates.map((entry) => entry?.code).filter((code) =>
        typeof code === "string" && /^(?:UND_ERR_[A-Z_]+|ERR_[A-Z_]+|E[A-Z_]+|CERT_[A-Z_]+|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_[A-Z_]+)$/.test(code),
    ))].slice(0, 4);
    return `Readback failed${codes.length ? ` (${codes.join(", ")})` : ""}. Check API connectivity/proxy/DNS/TLS and the saved private deployment record.`;
}

function postDeploymentFailure(error, { workspaceId, appName, stateDirectory, expected, deployed }) {
    const appId = expected?.itemId ?? deployed?.itemId;
    const target = appId
        ? `Core GET ${FABRIC_API}/v1/workspaces/${workspaceId}/items/${appId}; verify displayName ${JSON.stringify(appName)} and type ${FABRIC_APP_ITEM_TYPE}.`
        : "Read the saved private deployment registry to recover the app ID, then Core GET that exact ID and verify its name and type.";
    const retry = appId ? ` If further deployment is genuinely needed, use --app-id ${appId}, not a fresh create.` : "";
    return new Error(
        `Rayfin completed, but post-deployment verification failed. App deployment remains pending; no completed result was written. ` +
        `${verificationReason(error)} Workspace: ${workspaceId}; recorded app ID: ${appId ?? "unconfirmed"}. ` +
        `Recovery record: ${join(stateDirectory, ".deployments.json")} (private; may contain credentials). ` +
        `${target} Do not retry creation or delete any item.${retry}`,
        { cause: error },
    );
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Each variant's item: never the id `valuelens`, which an older app uses. */
export const VARIANTS = {
    vl: { id: "valuelens-fabric-app", name: "ValueLens", products: ["vl"] },
    cc: { id: "consumption-central-fabric-app", name: "Consumption Central", products: ["cc"] },
    both: { id: "valuelens-consumption-central", name: "ValueLens + Consumption Central", products: ["vl", "cc"] },
};

/**
 * How each product's model is recognised: one of its default `names`, a name
 * starting with one of `prefixes` (an installer adds " 2" when the name is
 * taken), or a name containing one of `contains`, as in an installer's
 * `<owner> - <Product> (<suffix>)`. Names matching `exclude` never count.
 */
export const MODEL_NAMES = {
    vl: {
        label: "ValueLens",
        names: ["Analytics Hub Model", "ValueLens Model", "ValueLens - Fabric", "ValueLens - Fabric OneLake"],
        prefixes: ["Analytics Hub Model", "ValueLens"],
        contains: [" - ValueLens"],
        exclude: /consumption/i,
    },
    cc: {
        label: "Consumption Central",
        names: ["Analytics Hub Consumption Model", "ValueLens Consumption Model", "Consumption Central - Fabric"],
        prefixes: ["Analytics Hub Consumption Model", "ValueLens Consumption Model", "Consumption Central"],
        contains: [" - Consumption Central"],
    },
};

/** The per-variant files `rayfin up` keeps in rayfin/. */
const STATE_FILES = [".deployments.json", ".env"];

export function parseArgs(argv) {
    const options = { dryRun: false, yes: false };
    const value = (index, flag) => {
        const next = argv[index + 1];
        if (next === undefined || next.startsWith("--")) throw new Error(`${flag} needs a value.`);
        return next;
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const [flag, inline] = arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
        const take = () => inline ?? value(i++, flag);
        switch (flag) {
            case "--variant": options.variant = take(); break;
            case "--workspace-uri": options.workspaceUri = take(); break;
            case "--workspace-id": options.workspaceId = take(); break;
            case "--vl-model": options.vlModel = take(); break;
            case "--cc-model": options.ccModel = take(); break;
            case "--model-workspace-id": options.modelWorkspaceId = take(); break;
            case "--data-agent": options.dataAgent = take(); break;
            case "--tenant": options.tenant = take(); break;
            case "--token": options.token = take(); break;
            case "--app-name": options.appName = take(); break;
            case "--app-id": options.appId = take(); break;
            case "--studio-reports": options.studioReports = true; break;
            case "--studio-credits": options.studioCredits = true; break;
            case "--azure": options.azure = true; break;
            case "--output-json": options.outputJson = take(); break;
            case "--dry-run": case "-n": options.dryRun = true; break;
            case "--yes": case "-y": options.yes = true; break;
            case "--help": case "-h": options.help = true; break;
            default: throw new Error(`Unknown option ${arg}. Run with --help for the options.`);
        }
    }
    return options;
}

/** The workspace GUID in a Fabric or Power BI workspace URL. */
export function workspaceIdFromUri(uri) {
    const match = /\/groups\/([0-9a-f-]{36})(?:[/?#]|$)/i.exec(uri ?? "");
    return match && GUID.test(match[1]) ? match[1].toLowerCase() : undefined;
}

/**
 * The model for one product among a workspace's semantic models: the only
 * one that matches its `MODEL_NAMES`. When several match, none is picked:
 * they come back as `ambiguous`, default names first, for the person
 * deploying to choose from.
 */
export function pickModel(models, product) {
    const { names, prefixes, contains, exclude } = MODEL_NAMES[product];
    const lower = (text) => text.trim().toLowerCase();
    const rank = (model) => {
        const name = lower(model.displayName);
        const index = names.findIndex((candidate) => lower(candidate) === name);
        return index === -1 ? names.length : index;
    };
    const matches = models
        .filter((model) => {
            const name = lower(model.displayName);
            if (exclude?.test(name)) return false;
            return (
                names.some((candidate) => lower(candidate) === name) ||
                prefixes.some((prefix) => name.startsWith(lower(prefix))) ||
                contains.some((part) => name.includes(lower(part)))
            );
        })
        .sort((a, b) => rank(a) - rank(b) || a.displayName.localeCompare(b.displayName));
    if (matches.length === 1) return { model: matches[0] };
    return matches.length > 1 ? { ambiguous: matches } : {};
}

/** The model a typed answer picks from a numbered list: its number, id or exact name. */
export function choiceFromAnswer(answer, candidates) {
    const text = (answer ?? "").trim();
    if (!text) return undefined;
    if (/^\d+$/.test(text)) return candidates[Number(text) - 1];
    return candidates.find((model) => model.id.toLowerCase() === text.toLowerCase() || model.displayName.trim() === text);
}

async function askWhichModel(label, candidates) {
    const { createInterface } = await import("node:readline/promises");
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
        console.log(`  ${label}: several models match:`);
        candidates.forEach((model, i) => console.log(`    ${i + 1}) ${model.displayName} (${model.id})`));
        for (;;) {
            const choice = choiceFromAnswer(await prompt.question(`  Which is the ${label} model? [1-${candidates.length}] `), candidates);
            if (choice) return choice;
            console.log(`  Type a number from 1 to ${candidates.length}, or the model's id.`);
        }
    } finally {
        prompt.close();
    }
}

/**
 * The config the app reads at run time: the variant, the models found, and
 * a data agent for Ask if one was named. Other keys of an existing config,
 * such as `modules`, `reporting` or `access`, are kept.
 */
export function buildFabricConfig(existing, variant, models, dataAgent, features = {}) {
    const base = existing && typeof existing === "object" && !Array.isArray(existing) ? { ...existing } : {};
    delete base.ask;
    return {
        ...base,
        app: {
            ...(base.app ?? {}), variant,
            features: {
                ...(base.app?.features ?? {}),
                studioReports: features.studioReports === true,
                studioCredits: features.studioCredits === true,
                azure: features.azure === true,
            },
        },
        semanticModels: models,
        ...(dataAgent ? { ask: { workspaceId: dataAgent.workspaceId, itemId: dataAgent.itemId } } : {}),
    };
}

/** rayfin.yml with the variant's item id and name. */
export function deploymentIdentity(variant, appName, workspaceId) {
    if (appName === undefined) return { ...VARIANTS[variant], remoteName: VARIANTS[variant].id, stateKey: variant };
    const name = appName.trim();
    if (!name || name.length > 128 || /[\u0000-\u001f\u007f]/.test(name) || name.includes("${")) {
        throw new Error("--app-name must be a non-empty display name of at most 128 characters, without control characters.");
    }
    const reserved = ["valuelens", ...Object.values(VARIANTS).flatMap((entry) => [entry.name.toLowerCase(), entry.id])];
    if (reserved.includes(name.toLowerCase())) {
        throw new Error("--app-name must differ from the original apps' display names.");
    }
    const key = createHash("sha256").update(`${variant}\0${workspaceId.toLowerCase()}\0${name.toLowerCase()}`).digest("hex").slice(0, 24);
    // Rayfin uses config.id (not config.name) as the Fabric item's display name.
    return { id: name, name, remoteName: name, products: VARIANTS[variant].products, stateKey: join(variant, "named", key) };
}

export function variantRayfinYml(yml, variant, identity = VARIANTS[variant]) {
    const { id, name } = identity;
    const named = identity.stateKey?.includes("named");
    return yml.replace(/^id:.*$/m, () => `id: ${named ? JSON.stringify(id) : id}`)
        .replace(/^name:.*$/m, () => `name: ${named ? JSON.stringify(name) : name}`);
}

const HELP = `Deploys the app into a Fabric workspace.

  node scripts/deploy.mjs --variant <vl|cc|both> --workspace-uri <url> [options]

  --variant <vl|cc|both>     ValueLens, Consumption Central, or both with a switcher.
  --workspace-uri <url>      The workspace to deploy into, as its portal URL...
  --workspace-id <guid>      ...or its id.
  --vl-model <guid>          The ValueLens semantic model, instead of finding it by name.
                             Needed when several models match and there is no prompt.
  --cc-model <guid>          The Consumption Central semantic model, instead of finding it by name.
  --model-workspace-id <guid>  Where --vl-model / --cc-model live, when not the target workspace.
  --data-agent <guid>        A Fabric data agent in the target workspace for the Ask page.
  --tenant <guid>            Entra tenant, when your account spans several.
  --token <token>            A Fabric API token for model discovery and app safety checks (else FABRIC_TOKEN,
                             your rayfin login, then the Azure CLI).
  --app-name <name>          A distinct isolated app name, with separate deployment state.
                             Never adopts an existing item by name.
  --app-id <guid>            Explicit saved app ID to update; its workspace/name/type must match.
  --studio-reports           Opt in to delegated Studio report views (default off, even with old report data).
  --studio-credits           Opt in to optional Studio entitlement snapshot views (default off).
  --azure                    Enable selected Azure billing/inventory sources (default off).
  --output-json <path>       Write a credential-free result only after confirmed deployment.
                             The path must not exist. Dry runs never write a result.
  --dry-run, -n              Find the models and preview \`rayfin up\` without deploying.
  --yes, -y                  Accept prompts only for a verified saved app ID. Fresh creations
                             cannot accept name-based reuse. Ambiguous model selection stops.
`;

async function rayfinToken(tenant, interactive = false) {
    const helper = join(ROOT, "node_modules", "@microsoft", "rayfin-cli", "dist", "utils", "resolve-workspace-name.js");
    if (!existsSync(helper)) return undefined;
    try {
        const { acquireFabricTokenForLookup } = await import(pathToFileURL(helper).href);
        return (await acquireFabricTokenForLookup({ tenantId: tenant, interactive })) || undefined;
    } catch {
        return undefined;
    }
}

function azureCliToken(tenant) {
    const args = ["account", "get-access-token", "--resource", FABRIC_API, "--query", "accessToken", "-o", "tsv"];
    if (tenant) args.push("--tenant", tenant);
    const result = spawnSync("az", args, { encoding: "utf8", shell: process.platform === "win32" });
    const token = result.status === 0 ? result.stdout.trim() : "";
    return token || undefined;
}

async function fabricToken(options, interactive = false) {
    const token = options.token ?? process.env.FABRIC_TOKEN ?? (await rayfinToken(options.tenant)) ?? azureCliToken(options.tenant);
    return token ?? (interactive ? rayfinToken(options.tenant, true) : undefined);
}

async function listSemanticModels(workspaceId, token) {
    const models = [];
    let url = `${FABRIC_API}/v1/workspaces/${workspaceId}/semanticModels`;
    while (url) {
        const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
        if (!response.ok) throw new Error(`Listing the workspace's semantic models failed: ${response.status} ${response.statusText}.`);
        const body = await response.json();
        models.push(...(body.value ?? []));
        url = body.continuationUri ?? undefined;
    }
    return models;
}

async function findModels(options, workspaceId, products) {
    const overrides = { vl: options.vlModel, cc: options.ccModel };
    const modelWorkspace = options.modelWorkspaceId ?? workspaceId;
    const found = {};
    const missing = [];
    const toFind = [];
    for (const product of products) {
        if (overrides[product]) found[product] = { workspaceId: modelWorkspace, itemId: overrides[product] };
        else toFind.push(product);
    }
    if (toFind.length === 0) return { found, missing };

    const token = await fabricToken(options);
    if (!token) {
        throw new Error(
            "Couldn't get a Fabric API token to find the models. Run `npx rayfin login` or `az login`, " +
                `or pass ${toFind.map((product) => `--${product}-model <id>`).join(" and ")}.`,
        );
    }
    const models = await listSemanticModels(workspaceId, token);
    for (const product of toFind) {
        const { model: only, ambiguous } = pickModel(models, product);
        const { label } = MODEL_NAMES[product];
        let model = only;
        if (ambiguous) {
            if (options.yes || !process.stdin.isTTY) {
                throw new Error(
                    `Several ${label} models are in this workspace, so pass --${product}-model <id> to say which:\n` +
                        ambiguous.map((candidate) => `  ${candidate.displayName} (${candidate.id})`).join("\n"),
                );
            }
            model = await askWhichModel(label, ambiguous);
        }
        if (model) {
            found[product] = { workspaceId, itemId: model.id };
            console.log(`  ${label}: "${model.displayName}" (${model.id})`);
        } else {
            missing.push(product);
            console.log(`  ${label}: not in this workspace.`);
        }
    }
    return { found, missing };
}

function readJson(path) {
    try {
        return JSON.parse(readFileSync(path, "utf8"));
    } catch {
        return undefined;
    }
}

export function recordedDeployment(path, workspaceId) {
    if (!existsSync(path)) return undefined;
    let registry;
    try {
        registry = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
        throw new DeploymentVerificationError("The private deployment registry could not be read as valid JSON; preserve it for inspection.", { cause: error });
    }
    if (!registry?.deployments || typeof registry.deployments !== "object" || Array.isArray(registry.deployments)) {
        throw new DeploymentVerificationError("Invalid deployment registry; restore its original record before deploying.");
    }
    const records = Object.values(registry.deployments).map((entry) => ({
        itemId: entry?.fabricItemId ?? entry?.itemId,
        workspaceId: entry?.fabricWorkspaceId ?? entry?.workspaceId,
        tenantId: entry?.fabricTenantId ?? entry?.tenantId,
        appUrl: entry?.fabricDeepLink,
    }));
    if (records.some((record) => !GUID.test(record.workspaceId ?? "") || !GUID.test(record.itemId ?? "")
        || (record.tenantId != null && !GUID.test(record.tenantId)))) {
        throw new DeploymentVerificationError("Invalid deployment identity in registry; refusing to create a replacement.");
    }
    const matches = records.filter((record) => record.workspaceId.toLowerCase() === workspaceId.toLowerCase());
    if (new Set(matches.map((record) => record.itemId.toLowerCase())).size > 1
        || new Set(matches.map((record) => record.tenantId?.toLowerCase()).filter(Boolean)).size > 1) {
        throw new DeploymentVerificationError("Conflicting deployment records target this workspace; refusing to guess.");
    }
    return matches.find((record) => record.appUrl) ?? matches[0];
}

/** Never adopt by name, or let Rayfin replace an item whose recorded identity has gone stale. */
export function checkDeploymentTarget(items, name, record) {
    const matches = items.filter((item) => item.type === FABRIC_APP_ITEM_TYPE && item.displayName?.trim().toLowerCase() === name.toLowerCase());
    if (matches.length > 1) throw new DeploymentVerificationError("Several code-first apps have this app name; refusing to choose an identity.");
    if (!record) {
        if (matches.length) throw new DeploymentVerificationError("An item already has this app name, but no matching deployment record exists. Choose a distinct --app-name; the original is untouched.");
        return "create";
    }
    const item = items.find((candidate) => candidate.id?.toLowerCase() === record.itemId.toLowerCase());
    if (!item || item.type !== FABRIC_APP_ITEM_TYPE || matches[0]?.id !== item.id) {
        throw new DeploymentVerificationError("The recorded app no longer matches this name, type, or workspace. Refusing to replace or adopt an item.");
    }
    return "update";
}

async function listWorkspaceItems(workspaceId, token) {
    const items = [];
    let url = `${FABRIC_API}/v1/workspaces/${workspaceId}/items`;
    const visited = new Set();
    while (url) {
        const next = new URL(url);
        if (next.origin !== FABRIC_API || !next.pathname.startsWith(`/v1/workspaces/${workspaceId}/items`) || visited.has(next.href)) {
            throw new DeploymentVerificationError("Unsafe or repeated workspace-item continuation URL.");
        }
        visited.add(next.href);
        let response;
        for (let attempt = 1; !response; attempt += 1) {
            try {
                response = await fetch(next, { headers: {
                    Authorization: `Bearer ${token}`,
                    "x-ms-fabric-skill": "semantic-model-authoring",
                } });
            } catch (error) {
                // Rayfin runs synchronously, so the preflight keep-alive socket can be closed by the server
                // before the readback reuses it. A GET is safe to retry once on a fresh connection.
                if (attempt < 2) continue;
                throw new DeploymentVerificationError(`Fabric workspace-item GET failed. ${verificationReason(error)}`, { cause: error });
            }
        }
        if (!response.ok) {
            const advice = [401, 403].includes(response.status) ? " Check token validity, tenant identity and workspace permissions." : "";
            throw new DeploymentVerificationError(`Fabric workspace-item GET failed: HTTP ${response.status}.${advice}`);
        }
        let body;
        try {
            body = await response.json();
        } catch (error) {
            throw new DeploymentVerificationError("Fabric workspace-item GET returned invalid JSON.", { cause: error });
        }
        if (!Array.isArray(body?.value)) throw new DeploymentVerificationError("Workspace item listing returned an invalid response.");
        items.push(...body.value);
        url = body.continuationUri;
    }
    return items;
}

function safeAppUrl(record) {
    if (!record?.appUrl) return null;
    let url;
    try {
        url = new URL(record.appUrl);
    } catch (error) {
        throw new DeploymentVerificationError("Deployment record contains an invalid app URL.", { cause: error });
    }
    if (url.protocol !== "https:" || !["app.fabric.microsoft.com", "msit.fabric.microsoft.com", "app.powerbi.com"].includes(url.hostname)
        || url.username || url.password || url.port
        || url.pathname.toLowerCase() !== `/groups/${record.workspaceId}/appbackends/${record.itemId}`.toLowerCase()) {
        throw new DeploymentVerificationError("Deployment record contains an untrusted app URL.");
    }
    url.search = "";
    url.hash = "";
    if (GUID.test(record.tenantId ?? "")) url.searchParams.set("ctid", record.tenantId);
    return url.href;
}

/** Puts `variant`'s deployment record in rayfin/ and returns a function that files it away again. */
function swapInState(variant, dryRun, identity, root) {
    const rayfinDir = join(root, "rayfin");
    const store = join(rayfinDir, ".variants", identity.stateKey);
    const saved = new Map(STATE_FILES.map((file) => [file, existsSync(join(rayfinDir, file)) ? readFileSync(join(rayfinDir, file)) : undefined]));
    // `rayfin up` refreshes .env.local from the variant's record; local dev keeps its own.
    const envLocal = join(root, ".env.local");
    const envLocalBefore = existsSync(envLocal) ? readFileSync(envLocal) : undefined;
    const ymlPath = join(rayfinDir, "rayfin.yml");
    const yml = readFileSync(ymlPath, "utf8");

    const restore = (persist = true) => {
        try {
            if (!dryRun && persist) {
                mkdirSync(store, { recursive: true });
                for (const file of STATE_FILES) {
                    if (existsSync(join(rayfinDir, file))) copyFileSync(join(rayfinDir, file), join(store, file));
                }
            }
        } finally {
            for (const [file, content] of saved) {
                if (content === undefined) rmSync(join(rayfinDir, file), { force: true });
                else writeFileSync(join(rayfinDir, file), content);
            }
            writeFileSync(ymlPath, yml);
            if (envLocalBefore === undefined) rmSync(envLocal, { force: true });
            else writeFileSync(envLocal, envLocalBefore);
        }
    };
    try {
        for (const file of STATE_FILES) {
            const kept = join(store, file);
            if (existsSync(kept)) copyFileSync(kept, join(rayfinDir, file));
            else rmSync(join(rayfinDir, file), { force: true });
        }
        writeFileSync(ymlPath, variantRayfinYml(yml, variant, identity));
    } catch (error) {
        restore(false);
        throw error;
    }
    return restore;
}

/** Writes public/fabric.config.json and returns a function that puts back what was there. */
function writeConfig(config, root) {
    const path = join(root, "public", "fabric.config.json");
    const before = existsSync(path) ? readFileSync(path) : undefined;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(config, null, 4)}\n`);
    return () => {
        if (before === undefined) rmSync(path, { force: true });
        else writeFileSync(path, before);
    };
}

export function rayfinUpInvocation(options, workspaceId, savedItemId) {
    const args = ["rayfin", "up", "--workspace-id", workspaceId];
    if (options.tenant) args.push("--tenant", options.tenant);
    if (options.dryRun) args.push("--dry-run");
    // --yes also accepts name-based adoption. Only a verified saved ID may be reused.
    if (options.yes && savedItemId) args.push("--yes");
    const stdio = !options.dryRun && !savedItemId ? ["ignore", "inherit", "inherit"] : "inherit";
    return { args, stdio };
}

function runRayfinUp(options, workspaceId, variant, root, savedItemId) {
    const { args, stdio } = rayfinUpInvocation(options, workspaceId, savedItemId);
    console.log(`\n> npx ${args.join(" ")}`);
    const result = spawnSync("npx", args, {
        cwd: root,
        stdio,
        shell: process.platform === "win32",
        env: { ...process.env, VITE_APP_VARIANT: variant },
    });
    return result.status ?? 1;
}

export async function deployApp(options, dependencies = {}) {
    const root = dependencies.root ?? ROOT;
    if (options.help) {
        console.log(HELP);
        return 0;
    }
    const variant = options.variant?.trim().toLowerCase();
    if (!VARIANTS[variant]) throw new Error(`--variant must be vl, cc or both.\n\n${HELP}`);
    const workspaceId = options.workspaceId ?? workspaceIdFromUri(options.workspaceUri);
    if (!workspaceId || !GUID.test(workspaceId)) throw new Error("Pass the target workspace as --workspace-uri <url> or --workspace-id <guid>.");
    for (const [flag, id] of [["--vl-model", options.vlModel], ["--cc-model", options.ccModel], ["--model-workspace-id", options.modelWorkspaceId], ["--data-agent", options.dataAgent], ["--tenant", options.tenant], ["--app-id", options.appId]]) {
        if (id !== undefined && !GUID.test(id)) throw new Error(`${flag} must be a GUID.`);
    }

    const identity = deploymentIdentity(variant, options.appName, workspaceId);
    const { name, products } = identity;
    console.log(`Deploying ${name} to workspace ${workspaceId}${options.dryRun ? " (dry run)" : ""}.\nFinding the semantic models:`);
    const { found, missing } = await findModels(options, workspaceId, products);
    if (Object.keys(found).length === 0 || (variant !== "both" && missing.length > 0)) {
        throw new Error(`${name} needs ${products.map((product) => MODEL_NAMES[product].label).join(" or ")} in the workspace, or its id.`);
    }
    if (missing.length > 0) {
        console.log(`  The app will show ${MODEL_NAMES[Object.keys(found)[0]].label} only until it is redeployed with both.`);
    }

    const existingPath = join(root, "public", "fabric.config.json");
    const dataAgent = options.dataAgent ? { workspaceId, itemId: options.dataAgent } : undefined;
    const stateDirectory = join(root, "rayfin", ".variants", identity.stateKey);
    const output = options.outputJson ? resolve(options.outputJson) : undefined;
    let result;
    const lockPath = join(root, "rayfin", ".deploy.lock");
    const lock = openSync(lockPath, "wx");
    let restoreConfig;
    let restoreState;
    try {
        if (output) {
            if (existsSync(output)) throw new Error("The --output-json path already exists. Choose a fresh result path.");
            mkdirSync(dirname(output), { recursive: true });
        }
        const storedRecord = recordedDeployment(join(stateDirectory, ".deployments.json"), workspaceId);
        if (options.appId && storedRecord && options.appId.toLowerCase() !== storedRecord.itemId.toLowerCase()) {
            throw new Error("--app-id conflicts with this named app's saved deployment record. Nothing was deployed.");
        }
        const record = storedRecord ?? (options.appId ? { itemId: options.appId, workspaceId, tenantId: options.tenant } : undefined);
        if (record?.tenantId && options.tenant && record.tenantId.toLowerCase() !== options.tenant.toLowerCase()) {
            throw new Error("The recorded app belongs to a different tenant; nothing was deployed.");
        }
        let token;
        const listItems = dependencies.listItems ?? listWorkspaceItems;
        if (!options.dryRun) {
            token = await (dependencies.getToken ?? ((opts) => fabricToken(opts, !opts.yes && process.stdin.isTTY && process.stdout.isTTY)))(options);
            if (!token) throw new Error("A Fabric token is required to check for existing apps. Sign in with Rayfin or Azure CLI before deploying.");
            try {
                checkDeploymentTarget(await listItems(workspaceId, token), identity.remoteName, record);
            } catch (error) {
                throw new Error(`Preflight app verification failed before Rayfin was invoked; no app deployment was attempted. ${verificationReason(error)}`, { cause: error });
            }
        }
        const config = buildFabricConfig(readJson(existingPath), variant, found, dataAgent, options);
        console.log(`\npublic/fabric.config.json:\n${JSON.stringify(config, null, 4)}`);
        restoreConfig = writeConfig(config, root);
        restoreState = swapInState(variant, options.dryRun, identity, root);
        if (!options.dryRun && options.appId && !storedRecord) {
            writeFileSync(join(root, "rayfin", ".deployments.json"), JSON.stringify({
                active: "installer-explicit-id",
                deployments: { "installer-explicit-id": {
                    fabricItemId: record.itemId, fabricWorkspaceId: workspaceId, fabricTenantId: options.tenant,
                } },
            }));
        }
        const code = (dependencies.runRayfin ?? runRayfinUp)(options, workspaceId, variant, root, record?.itemId);
        if (code !== 0) throw new Error("Rayfin did not complete successfully. Inspect the saved deployment state before retrying; no automatic retry was made.");
        if (!options.dryRun) {
            let deployed;
            try {
                deployed = recordedDeployment(join(root, "rayfin", ".deployments.json"), workspaceId);
                if (!deployed || (record && deployed.itemId.toLowerCase() !== record.itemId.toLowerCase())) {
                    throw new DeploymentVerificationError("Rayfin's resulting app identity could not be confirmed. Inspect saved state before retrying.");
                }
                if (options.tenant && deployed.tenantId?.toLowerCase() !== options.tenant.toLowerCase()) {
                    throw new DeploymentVerificationError("Rayfin returned a different tenant. Inspect saved state before retrying.");
                }
                checkDeploymentTarget(await listItems(workspaceId, token), identity.remoteName, deployed);
                const url = safeAppUrl(deployed);
                if (!url) throw new DeploymentVerificationError("Rayfin did not return a confirmed app URL. Inspect saved state before retrying.");
                result = {
                    workspaceId,
                    modelId: (found.cc ?? found.vl).itemId,
                    tenantId: deployed.tenantId ?? options.tenant ?? null,
                    appId: deployed.itemId,
                    appName: identity.remoteName,
                    url,
                    status: "completed",
                };
            } catch (error) {
                throw postDeploymentFailure(error, { workspaceId, appName: identity.remoteName, stateDirectory, expected: record, deployed });
            }
        }
    } finally {
        try {
            restoreState?.();
        } finally {
            try {
                restoreConfig?.();
            } finally {
                closeSync(lock);
                rmSync(lockPath);
            }
        }
    }
    if (output && result) writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    Promise.resolve().then(() => deployApp(parseArgs(process.argv.slice(2)))).then(
        (code) => process.exit(code),
        (error) => {
            console.error(`\n${error instanceof Error ? error.message : String(error)}`);
            process.exit(1);
        },
    );
}
