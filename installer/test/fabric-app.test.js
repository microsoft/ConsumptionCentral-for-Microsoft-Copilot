// @ts-check
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { ensureFabricApp } from '../src/steps/fabric-app.js';
import { fakeCtx } from './fakes.js';
import { apiOnlyDataSources } from '../src/uploads.js';

function setup() {
  const made = fakeCtx();
  made.config.tenantId = 'tenant-test';
  made.config.semanticModel.id = 'model-test';
  made.config.fabricApp = { name: 'Isolated API app' };
  return made;
}

/** @param {string[]} args @param {Record<string, unknown>} [overrides] */
function complete(args, overrides = {}) {
  const value = (/** @type {string} */ flag) => args[args.indexOf(flag) + 1];
  const output = value('--output-json');
  writeFileSync(output, JSON.stringify({
    status: 'completed', appId: 'managed-app-test', appName: value('--app-name'),
    tenantId: value('--tenant'), workspaceId: value('--workspace-id'),
    modelId: value('--cc-model'), url: 'https://apps.example.test/isolated', ...overrides,
  }));
  return output;
}

test('Fabric deployment explicitly targets this record and records only confirmed deployment', async () => {
  const { ctx, config, saves } = setup();
  let output = '';
  await ensureFabricApp(ctx, { run: async (args, cwd) => {
    assert.equal(cwd, ctx.sources.dir);
    assert.equal(args.includes('--app-id'), false);
    assert.equal(config.fabricApp?.deploymentPending, true);
    assert.equal(saves(), 1);
    output = complete(args);
  } });
  assert.equal(config.fabricApp?.id, 'managed-app-test');
  assert.equal(config.fabricApp?.deploymentPending, undefined);
  assert.equal(existsSync(output), false);
  assert.equal(saves(), 2);
});

test('Fabric app updates use the record app ID rather than a global app', async () => {
  const { ctx, config } = setup();
  assert.ok(config.fabricApp);
  config.fabricApp.id = 'existing-isolated-app';
  await ensureFabricApp(ctx, { run: async (args) => {
    assert.equal(args[args.indexOf('--app-id') + 1], 'existing-isolated-app');
    complete(args, { appId: 'existing-isolated-app' });
  } });
  assert.equal(config.fabricApp.id, 'existing-isolated-app');
});

test('Fabric app capabilities follow explicit sources, never existing notebooks or deployment identity', async () => {
  for (const [studio, azure, wanted] of [
    ['skip', 'skip', []],
    ['api', 'skip', ['--studio-credits']],
    ['reports', 'api', ['--studio-credits', '--studio-reports', '--azure']],
  ]) {
    const { ctx, config } = setup();
    config.dataSources = apiOnlyDataSources();
    Object.assign(config.dataSources, { studioCredits: studio, azureAi: azure });
    config.fabric.notebooks.studioConsumption = 'old-optional-notebook';
    config.fabricApp = { id: 'existing-isolated-app', name: 'Isolated API app' };
    await ensureFabricApp(ctx, { run: async (args) => {
      for (const flag of ['--studio-credits', '--studio-reports', '--azure']) {
        assert.equal(args.includes(flag), wanted.includes(flag), `${studio}/${azure}: ${flag}`);
      }
      complete(args, { appId: 'existing-isolated-app' });
    } });
  }
});

test('a different model result is not accepted as a deployed app', async () => {
  const { ctx, config } = setup();
  await assert.rejects(ensureFabricApp(ctx, {
    run: async (args) => { complete(args, { modelId: 'original-model' }); },
  }), /did not confirm/);
  assert.equal(config.fabricApp?.id, undefined);
  assert.equal(config.fabricApp?.deploymentPending, true);
});

test('an uncertain app creation cannot be blindly retried', async () => {
  const { ctx, config } = setup();
  await assert.rejects(ensureFabricApp(ctx, { run: async () => {
    throw new Error('Deployment response lost');
  } }), /Deployment response lost/);
  assert.equal(config.fabricApp?.deploymentPending, true);
  await assert.rejects(ensureFabricApp(ctx, {
    run: async () => { assert.fail('Must reconcile before creating another app'); },
  }), /will not create a duplicate/);
});

test('Fabric app deployment requires a deployed semantic model', async () => {
  const { ctx } = setup();
  delete ctx.config.semanticModel.id;
  await assert.rejects(ensureFabricApp(ctx), /Deploy the Fabric semantic model/);
});
