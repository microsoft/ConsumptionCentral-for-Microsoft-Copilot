// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { notebookSettings } from '../src/steps/notebook-settings.js';
import { cellText, prepareNotebook } from '../src/transform/notebook.js';
import { fakeCtx, realSources } from './fakes.js';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sources = realSources();
for (const kind of ['costManagement', 'orgGraph', 'studioConsumption', 'azureAi']) {
  test(`Fabric bearer ${kind} compiles and removes client-secret acquisition`, () => {
    const { ctx, config } = fakeCtx();
    config.keyVault.mode = 'fabric-connection';
    ctx.user.tenantId = id(1);
    config.app.appId = id(2);
    config.dataSources.studioCredits = 'reports';
    config.notebookConnection = { probeNotebookId: id(3), localConnectionId: id(4), armLocalConnectionId: id(5) };
    const nb = sources.catalog.find((n) => n.key === kind);
    assert.ok(nb);
    const prepared = prepareNotebook(sources.notebooks[kind], notebookSettings(ctx, nb));
    const text = prepared.cells.filter((c) => c.cell_type === 'code').map(cellText).join('\n');
    assert.match(text, /def _cc_connection_token/);
    assert.equal(text.includes(`getCredential('${kind === 'azureAi' ? id(5) : id(4)}', '${id(3)}')`), true);
    assert.doesNotMatch(text, /"grant_type": "client_credentials"|'grant_type':\s*'client_credentials'/);
    const compiled = spawnSync('python', ['-c', 'import ast,sys; tree=ast.parse(sys.stdin.read()); assert not any(isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute) and n.func.attr=="getSecret" for n in ast.walk(tree)), "Unexpected Key Vault call"'], { input: text, encoding: 'utf8' });
    assert.equal(compiled.status, 0, compiled.stderr);
  });
}

test('Fabric bearer mode refuses a missing ARM-local binding rather than reusing a Graph token', () => {
  const { ctx, config } = fakeCtx();
  config.keyVault.mode = 'fabric-connection';
  config.notebookConnection = { probeNotebookId: id(3), localConnectionId: id(4) };
  const nb = sources.catalog.find((n) => n.key === 'azureAi');
  assert.ok(nb);
  assert.throws(() => notebookSettings(ctx, nb), /ARM connection/);
});
