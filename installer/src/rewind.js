// @ts-check
/** @typedef {import('./install.js').Apis} Apis */

/**
 * Replay read-only planner calls against the same lists. Failed calls and client factories
 * aren't cached; callers can still use ctx.liveApi for an explicit recheck.
 * @param {Apis} api
 * @returns {Apis}
 */
export function memoApi(api) {
  /** @type {Map<string, Promise<unknown>>} */
  const seen = new Map();
  const copy = (/** @type {unknown} */ v) => {
    try {
      return structuredClone(v);
    } catch {
      return v;
    }
  };
  /** @param {string} client @param {string} name @param {unknown[]} args */
  const keyOf = (client, name, args) => {
    if (args.some((a) => typeof a === 'function')) return undefined;
    try {
      return `${client}.${name}(${JSON.stringify(args)})`;
    } catch {
      return undefined;
    }
  };
  /** @param {string} client @param {object} target */
  const wrap = (client, target) =>
    new Proxy(target, {
      get(t, name, receiver) {
        const fn = Reflect.get(t, name, receiver);
        if (typeof fn !== 'function' || typeof name !== 'string') return fn;
        return (/** @type {unknown[]} */ ...args) => {
          const key = keyOf(client, name, args);
          if (key === undefined) return fn.apply(t, args);
          let p = seen.get(key);
          if (!p) {
            const result = fn.apply(t, args);
            if (!result || typeof result.then !== 'function') return result;
            const mine = Promise.resolve(result);
            seen.set(key, mine);
            mine.catch(() => {
              if (seen.get(key) === mine) seen.delete(key);
            });
            p = mine;
          }
          return p.then(copy);
        };
      },
    });
  return /** @type {Apis} */ (Object.fromEntries(Object.entries(api).map(([client, v]) => [client, v && typeof v === 'object' ? wrap(client, v) : v])));
}

/** @param {import('./config.js').InstallConfig} target @param {import('./config.js').InstallConfig} source */
export function replaceConfig(target, source) {
  for (const key of Object.keys(target)) Reflect.deleteProperty(target, key);
  Object.assign(target, structuredClone(source));
}

/** @param {import('./install.js').Ctx} ctx */
export const planAnswers = (ctx) => ({
  advanced: ctx.advanced, pendingSecret: ctx.pendingSecret, pendingGithubToken: ctx.pendingGithubToken,
  runFirstLoad: ctx.runFirstLoad, reloadHistoryDays: ctx.reloadHistoryDays, pendingUploads: ctx.pendingUploads,
});

/**
 * Only the questions before deployment may replay. Restore the config in place (save uses
 * the original reference) and restore the in-memory answers, including secrets.
 * @template T
 * @param {import('./install.js').Ctx} ctx
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function rewindable(ctx, fn) {
  const ui = /** @type {{ begin?: () => void, end?: () => void }} */ (/** @type {unknown} */ (ctx.ui));
  if (!ui.begin || !ui.end) return fn();
  const snapshot = structuredClone(ctx.config);
  const answers = planAnswers(ctx);
  const real = ctx.api;
  ctx.api = memoApi(real);
  ctx.liveApi = real;
  ui.begin();
  try {
    for (;;) {
      try {
        return await fn();
      } catch (err) {
        if (/** @type {Error | undefined} */ (err)?.name !== 'GoBack') throw err;
        replaceConfig(ctx.config, snapshot);
        Object.assign(ctx, answers);
      }
    }
  } finally {
    ctx.api = real;
    delete ctx.liveApi;
    ui.end();
  }
}
