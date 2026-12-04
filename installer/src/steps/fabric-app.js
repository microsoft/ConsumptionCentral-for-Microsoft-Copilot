// @ts-check
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * @param {string[]} args
 * @param {string} cwd
 * @returns {Promise<void>}
 */
function runNode(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`Model-backed app deployment failed (${signal ?? `exit ${code}`}).`));
    });
  });
}

/**
 * Deploys the model-backed Fabric app, never the PAX/CSV app or another app's saved configuration.
 * @param {import('../install.js').Ctx} ctx
 * @param {{ run?: (args: string[], cwd: string) => Promise<void> }} [opts]
 */
export async function ensureFabricApp(ctx, opts = {}) {
  const { config, sources, ui } = ctx;
  const workspaceId = config.fabric.workspaceId;
  const modelId = config.semanticModel.id;
  const tenantId = config.tenantId;
  if (!workspaceId || !modelId || !tenantId) {
    throw new Error('Deploy the Fabric semantic model before deploying its app.');
  }
  const appPath = sources.manifest.fabricApp?.path;
  const script = appPath && join(sources.dir, appPath, 'scripts', 'deploy.mjs');
  if (!script || !existsSync(script)) {
    throw new Error('The model-backed app deployment script is missing. Run this installer from a complete Consumption Central source checkout.');
  }
  const app = config.fabricApp ??= {};
  if (app.deploymentPending && !app.id) {
    throw new Error('A previous app deployment has no confirmed app ID. Check Copilot Apps and record its ID in fabricApp.id before retrying; the installer will not create a duplicate.');
  }
  const name = app.name ?? config.semanticModel.name ?? config.fabric.lakehouseName;
  if (!name) throw new Error('Set fabricApp.name before deploying the model-backed app.');
  const folder = mkdtempSync(join(tmpdir(), 'cc-fabric-app-'));
  const output = join(folder, 'result.json');
  try {
    const args = [
      script, '--variant', 'cc', '--workspace-id', workspaceId, '--cc-model', modelId,
      '--tenant', tenantId, '--app-name', name, '--output-json', output, '--yes',
      ...(app.id ? ['--app-id', app.id] : []),
      ...(['api', 'reports'].includes(config.dataSources.studioCredits) ? ['--studio-credits'] : []),
      ...(config.dataSources.studioCredits === 'reports' ? ['--studio-reports'] : []),
      ...(config.dataSources.azureAi === 'api' ? ['--azure'] : []),
    ];
    app.name = name;
    app.deploymentPending = true;
    ctx.save();
    await (opts.run ?? runNode)(args, sources.dir);
    const result = JSON.parse(readFileSync(output, 'utf8'));
    if (result.status !== 'completed' || !result.appId || result.workspaceId !== workspaceId ||
        result.modelId !== modelId || result.tenantId !== tenantId || result.appName !== name ||
        typeof result.url !== 'string' || !/^https:\/\//.test(result.url) ||
        (app.id && result.appId !== app.id)) {
      throw new Error('App deployment did not confirm the requested app, tenant, workspace and semantic model. The deployment remains pending reconciliation.');
    }
    app.id = result.appId;
    app.url = result.url;
    app.deployedAt = ctx.now().toISOString();
    delete app.deploymentPending;
    ctx.save();
    ui.ok(`Model-backed app: ${app.url}`);
    return true;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
