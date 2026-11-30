// @ts-check
/** Category editing keeps unapproved choices separate from deployed IDs and checkpoints. */
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { archiveConfig, emptyConfig, loadConfig, removeFile, saveConfig } from './config.js';
import { armErrors } from './clients/azure.js';
import { appNeeded, appWanted, permissionsFor, secretWanted } from './catalog.js';
import { describePrices } from './prices.js';
import { plan, preflight, confirmPlan } from './steps/plan.js';
import { flowsWanted } from './steps/flows.js';
import { isResumeLater } from './steps/identity.js';
import { checkStaged } from './staging.js';
import { askTarget, isPax, settledRoute } from './target.js';
import { confirmPaxPlan, paxPlan, paxPreflight } from './steps/pax/plan.js';
import { planAnswers, replaceConfig, rewindable } from './rewind.js';
import { describeSources } from './uploads.js';

/** @typedef {import('./install.js').Ctx} Ctx */
/** @typedef {import('./config.js').InstallConfig} InstallConfig */

export const SETUP_SECTIONS = ['data', 'placement', 'powerbi', 'access', 'identity', 'sources', 'governance', 'schedule'];
const draftFile = (/** @type {string} */ file) => `${file}.draft.json`;
const recordRevision = (/** @type {string} */ file) => existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : 'new';

/** @param {InstallConfig} config */
function identitySummary(config) {
  const ds = config.dataSources;
  if (!appNeeded(config) && !secretWanted(ds)) return 'No app registration or secret needed';
  const app = appNeeded(config) ? config.app.displayName ?? config.app.appId ?? 'App registration' : 'No app registration';
  if (!secretWanted(ds)) return app;
  return `${app}; ${config.keyVault.mode === 'notebook' ? 'secrets in the notebooks' : config.keyVault.name ?? 'Key Vault'}`;
}

/** @param {InstallConfig} config */
function sourcesSummary(config) {
  const ds = config.dataSources;
  const cc = config.consumption;
  return [
    ds.azureAi === 'api' ? `Azure AI: ${cc.azureSubscriptionName ?? cc.azureSubscriptionId ?? 'choose a subscription'}` : undefined,
    ds.coworkCredits === 'api' ? `Cowork: ${cc.vivaQuery ? `Viva Insights query ${cc.vivaQuery}` : 'choose the Viva Insights query'}` : undefined,
    ds.github === 'api' ? `GitHub: ${config.github?.enterprise ?? 'choose the enterprise'}${config.github?.host ? ` on ${config.github.host}` : ''}` : undefined,
    ds.commercialTerms === 'api' ? `Credit rate: ${config.commercialTerms?.scopeName ?? config.commercialTerms?.scope ?? 'choose a billing scope'}` : undefined,
    config.semanticModel.enabled === false ? undefined : `Prices: ${describePrices(config.prices)}`,
  ]
    .filter(Boolean)
    .join('; ') || 'Nothing to connect';
}

/** @param {InstallConfig} config */
export function setupCategories(config) {
  const done = new Set(config.setup?.completed ?? []);
  const entry = (/** @type {string} */ id, /** @type {string} */ title, /** @type {string} */ summary) => ({ id, title, summary, complete: done.has(id) });
  const flowEnvironment = config.uploads?.flowEnvironment;
  return [
    entry('data', 'Data sources', describeSources(config.dataSources).join('; ')),
    entry('placement', 'Fabric placement', `${config.fabric.workspaceName ?? 'Choose workspace'}; capacity: ${config.fabric.capacityId ?? 'not set'}`),
    entry('powerbi', 'Power BI', `Semantic model: ${config.semanticModel.enabled === false ? 'off' : 'on'}; reports: ${config.semanticModel.reports === false ? 'off' : 'on'}`),
    entry('access', 'Viewer access', config.access?.groupName ?? config.access?.groupId ?? 'Choose who can view'),
    entry('identity', 'Identity and secrets', identitySummary(config)),
    entry('sources', 'Data source connections', sourcesSummary(config)),
    entry('governance', 'Power Automate flow', `Flows: ${flowsWanted(config).length ? flowEnvironment?.name ?? flowEnvironment?.url ?? 'choose environment' : 'none'}`),
    entry('schedule', 'Schedule and first load', `${config.schedule.frequency}, ${config.schedule.time} ${config.schedule.timeZone}`),
  ];
}

/**
 * Retain error codes through explanatory wrappers; never require the browser to parse error prose.
 * The settings sections are the Fabric route's, so a PAX failure offers none.
 * @param {unknown} err
 * @param {InstallConfig} config
 */
export function setupRecovery(err, config) {
  const e = /** @type {{ body?: unknown, cause?: unknown, message?: string, operations?: unknown }} */ (err ?? {});
  const source = e.cause ?? e;
  const cause = /** @type {{ body?: unknown, message?: string, operations?: unknown }} */ (source);
  const errors = armErrors(cause.body ?? source);
  const codes = errors.map((x) => x.code).filter(Boolean).join(', ');
  const text = `${codes} ${e.message ?? ''} ${cause.message ?? ''} ${JSON.stringify(cause.operations ?? [])}`;
  let section;
  let label;
  if (isPax(config)) {
    // No section to reopen.
  } else if (/RequestDisallowedByPolicy|DenyPublicEndpointEnabled|public network|private.?dns|networking/i.test(text)) {
    section = 'identity';
    label = 'Review policy and networking';
  } else if (/region|location|capacity|quota|SkuNotAvailable|NotAvailableForSubscription|SubscriptionIsOverQuota/i.test(text)) {
    section = 'placement';
    label = 'Change region or capacity';
  }
  return { section, label, code: codes || undefined };
}

/** @param {Ctx} ctx */
export function restoreSetupDraft(ctx) {
  const file = draftFile(ctx.file);
  if (!existsSync(file)) return true;
  const { config } = loadConfig(file);
  // An approved draft that a synced folder kept locked last time: the record already has its choices.
  if (config.setup?.approved) {
    removeFile(file);
    return true;
  }
  if (config.tenantId && config.tenantId !== ctx.user.tenantId) throw new Error('The saved setup draft belongs to a different tenant. Sign in to that tenant to resume it.');
  const settled = settledRoute(ctx.config);
  if (settled && config.target !== settled) return false;
  if (config.setup?.baseRevision !== recordRevision(ctx.file)) return false;
  replaceConfig(ctx.config, config);
  ctx.runFirstLoad = config.setup?.runFirstLoad;
  return true;
}

/**
 * What the identity section's questions depend on. When the data or Power BI choices change it, the
 * section is asked again.
 * @param {InstallConfig} config
 */
const identityNeeds = (config) => JSON.stringify([appNeeded(config), appWanted(config.dataSources), secretWanted(config.dataSources), permissionsFor(config.dataSources)]);

/** @param {InstallConfig} before @param {InstallConfig} after */
function changedCategories(before, after) {
  const old = setupCategories(before);
  const values = (/** @type {InstallConfig} */ config) => ({
    data: [config.dataSources],
    placement: [config.fabric.capacityId, config.fabric.workspaceName, config.fabric.lakehouseName],
    powerbi: [config.semanticModel.enabled, config.semanticModel.reports],
    access: config.access,
    identity: [config.app, config.keyVault],
    sources: [config.consumption, config.github, config.commercialTerms, config.prices],
    governance: [config.uploads],
    schedule: [config.schedule, config.setup?.runFirstLoad],
  });
  const previousValues = values(before);
  const nextValues = values(after);
  return setupCategories(after).flatMap((cat) => {
    const previous = old.find((x) => x.id === cat.id);
    if (JSON.stringify(Reflect.get(previousValues, cat.id)) === JSON.stringify(Reflect.get(nextValues, cat.id))) return [];
    return [previous?.summary !== cat.summary
      ? `${cat.title}: ${previous?.summary ?? 'not set'} -> ${cat.summary}`
      : `${cat.title}: settings updated; review the deployment plan before approving.`];
  });
}

/**
 * The deployment record (not a half-filled draft) decides whether the route is locked.
 * Only an approved plan crosses from this navigation loop into deployment.
 * @param {Ctx} ctx
 * @returns {Promise<false | {target:'fabric', pre:import('./steps/plan.js').Preflight} | {target:'pax', pre:import('./steps/pax/plan.js').PaxPreflight}>}
 */
export async function reviewSetup(ctx) {
  const settled = settledRoute(ctx.config) ?? null;
  const canChangeRoute = !settled && !ctx.targetChosen;
  const baseRevision = recordRevision(ctx.file);
  const initialAnswers = planAnswers(ctx);
  if (!restoreSetupDraft(ctx)) {
    ctx.ui.heading('Setup draft conflict');
    const choice = await ctx.ui.select('The install record changed after this draft was saved. Keep the newer deployed IDs and archive the older draft?', [
      { name: 'Use the latest install record and archive the older draft', value: 'record' },
      { name: 'Keep both files and stop', value: 'stop' },
    ], 'record');
    if (choice === 'stop') return false;
    try {
      archiveConfig(draftFile(ctx.file));
    } catch (err) {
      // The next checkpoint replaces it with the latest record, so a locked draft can't block setup.
      ctx.ui.warn(`Couldn't archive the older draft (${/** @type {Error} */ (err).message}). It will be replaced by a draft of the latest install record.`);
    }
  }
  const checkRevision = () => {
    if (recordRevision(ctx.file) !== baseRevision) throw new Error('The install record changed while you edited this draft. Reopen setup to keep the latest deployed IDs and resolve the draft conflict.');
  };
  const realUi = ctx.ui;
  const realSave = ctx.save;
  const checkpoint = () => {
    ctx.config.setup = {
      completed: ctx.config.setup?.completed ?? [], runFirstLoad: ctx.runFirstLoad, baseRevision,
      uploads: (ctx.pendingUploads ?? []).map(({ token, name }) => ({ token, name })),
    };
    saveConfig(draftFile(ctx.file), ctx.config);
  };
  const draftUi = new Proxy(realUi, {
    get(target, name, receiver) {
      const value = Reflect.get(target, name, receiver);
      if (typeof value !== 'function' || !['input', 'select', 'confirm', 'checkbox', 'sources', 'secret', 'form'].includes(String(name))) return value;
      return (...args) => { checkpoint(); return value.apply(target, args); };
    },
  });
  for (;;) {
    const previous = ctx.config.target;
    if (canChangeRoute && existsSync(draftFile(ctx.file))) {
      realUi.note('Choose the same route to continue your draft. Choosing the other route archives the draft and starts with its defaults.');
    }
    const target = await askTarget(ctx, settled);
    checkRevision();
    if (!settled && target !== previous) {
      if (existsSync(draftFile(ctx.file))) archiveConfig(draftFile(ctx.file));
      replaceConfig(ctx.config, { ...emptyConfig(), target, tenantId: ctx.user.tenantId });
      Object.assign(ctx, initialAnswers);
      ctx.setupSection = undefined;
      ctx.setupRetry = false;
    }
    ctx.ui = draftUi;
    ctx.save = checkpoint;
    realUi.routeBack(canChangeRoute);
    try {
      let approval;
      if (isPax(ctx.config)) {
        try {
          const checked = await paxPreflight(ctx);
          const go = await rewindable(ctx, async () => {
            await paxPlan(ctx, checked);
            return confirmPaxPlan(ctx, checked);
          });
          if (go) approval = { target: /** @type {const} */ ('pax'), pre: checked };
        } catch (err) {
          if (!canChangeRoute || isResumeLater(err) || ['BackToRoute', 'ExitPromptError'].includes(/** @type {Error} */ (err)?.name)) throw err;
          ctx.ui.warn(/** @type {Error} */ (err).message);
          if (await ctx.ui.confirm('Return to the deployment route to review setup?', true)) continue;
          throw err;
        }
      } else {
        const pre = await reviewFabricSettings(ctx);
        if (pre) approval = { target: /** @type {const} */ ('fabric'), pre };
      }
      if (!approval) { checkpoint(); return false; }
      checkRevision();
      // Marked first so a draft a synced folder keeps locked is cleaned up next run.
      ctx.config.setup = { completed: ctx.config.setup?.completed ?? [], approved: true };
      saveConfig(draftFile(ctx.file), ctx.config);
      realSave();
      if (!removeFile(draftFile(ctx.file))) realUi.note('The approved setup draft is locked by another program; it will be cleaned up next time.');
      return approval;
    } catch (err) {
      checkpoint();
      if (/** @type {Error} */ (err)?.name !== 'BackToRoute') throw err;
      ctx.setupSection = undefined;
      ctx.setupRetry = false;
    } finally {
      realUi.routeBack(false);
      ctx.save = realSave;
      ctx.ui = realUi;
    }
  }
}

/**
 * Each category uses the same planner as terminal setup, without replaying unrelated answers.
 * @param {Ctx} ctx
 * @returns {Promise<false | import('./steps/plan.js').Preflight>}
 */
async function reviewFabricSettings(ctx) {
  const baseline = structuredClone(ctx.config);
  const deployed = !!ctx.config.fabric.lakehouseId;
  ctx.config.setup ??= { completed: deployed ? setupCategories(ctx.config).map((cat) => cat.id) : [] };
  // One-off answers: a restored draft carries them for this session; the install record never does.
  delete ctx.config.setup.runFirstLoad;
  ctx.runFirstLoad ??= ctx.config.firstRun?.status !== 'Completed';
  baseline.setup = { ...(baseline.setup ?? { completed: [] }), runFirstLoad: ctx.runFirstLoad };
  if (ctx.config.app.existing && !ctx.config.keyVault.secretSetAt && !ctx.pendingSecret) {
    ctx.config.setup.completed = ctx.config.setup.completed.filter((id) => id !== 'identity');
  }
  let notice = deployed ? 'Existing resources are reused where safe. Placement changes are checked against live resources; editing never deletes them.' : '';
  if (!ctx.pendingUploads?.length && ctx.config.setup.uploads?.length) {
    const missing = [];
    ctx.pendingUploads = [];
    for (const file of ctx.config.setup.uploads) {
      const staged = file.token ? checkStaged(file.token, ctx.config.dataSources) : null;
      if (staged?.ok && existsSync(staged.file.path)) ctx.pendingUploads.push(staged.file);
      else missing.push(file.name);
    }
    if (missing.length) {
      ctx.config.setup.completed = ctx.config.setup.completed.filter((id) => id !== 'data');
      notice = `These selected uploads are no longer available: ${missing.join(', ')}. Open Data sources and select them again before deployment.`;
      ctx.setupRetry = false;
      ctx.setupSection = undefined;
    }
  }
  let selected = ctx.setupSection;
  let retry = ctx.setupRetry;
  const checkCapacity = (/** @type {import('./steps/plan.js').Preflight} */ pre) => {
    if (!pre.capacities.some((cap) => cap.id === ctx.config.fabric.capacityId)) {
      throw new Error('Review Fabric placement: the selected capacity is no longer active or accessible.');
    }
    return pre;
  };
  for (;;) {
    ctx.save();
    ctx.ui.heading('Setup settings');
    const categories = setupCategories(ctx.config);
    const choice = selected ?? (retry ? 'deploy' : await ctx.ui.settings(categories, { notice, changes: changedCategories(baseline, ctx.config) }));
    selected = undefined;
    retry = false;
    notice = '';
    if (choice === 'close') {
      ctx.ui.note('Setup choices are saved as a draft. Open setup again to continue; deployed resources have not been removed.');
      return false;
    }
    if (choice !== 'deploy' && !categories.some((cat) => cat.id === choice)) {
      notice = 'That category is not available for this deployment target.';
      continue;
    }
    const before = structuredClone(ctx.config);
    const answers = planAnswers(ctx);
    try {
      // Refresh before every edit and retry, never use the rewind API cache for live availability.
      const pre = await preflight(ctx);
      if (choice !== 'deploy') {
        ctx.advanced = true;
        ctx.ui.beginSection();
        await rewindable(ctx, () => plan(ctx, pre, choice));
        const completed = new Set(ctx.config.setup?.completed);
        completed.add(choice);
        // Data sources decide which connections and flows are asked for.
        if (choice === 'data' && JSON.stringify(before.dataSources) !== JSON.stringify(ctx.config.dataSources)) {
          for (const dependent of ['sources', 'governance']) completed.delete(dependent);
        }
        if (choice === 'powerbi' && before.semanticModel.enabled !== ctx.config.semanticModel.enabled) {
          for (const dependent of ['access', 'sources']) completed.delete(dependent);
        }
        // e.g. an API source that needs the app, or a model that needs its connection.
        if (choice !== 'identity' && identityNeeds(before) !== identityNeeds(ctx.config)) completed.delete('identity');
        ctx.config.setup = { completed: [...completed] };
        continue;
      }
      const missing = categories.filter((cat) => !cat.complete);
      if (missing.length) throw new Error(`Review these categories first: ${missing.map((cat) => cat.title).join(', ')}.`);
      checkCapacity(pre);
      ctx.ui.beginSection();
      const go = await confirmPlan(ctx, pre);
      if (!go) continue;
      // Recheck after approval before recording it: the plan may have been open for a while.
      return checkCapacity(await preflight(ctx));
    } catch (err) {
      if (/** @type {Error} */ (err)?.name === 'ExitPromptError' || isResumeLater(err)) throw err;
      const cancelled = /** @type {Error} */ (err)?.name === 'SettingsCancelled';
      if (cancelled) {
        replaceConfig(ctx.config, before);
        Object.assign(ctx, answers);
      }
      notice = cancelled ? 'Changes cancelled. Your previous choices are unchanged.' : String(/** @type {Error} */ (err)?.message ?? err);
      ctx.ui.warn(notice);
    } finally {
      ctx.ui.endSection();
    }
  }
}
