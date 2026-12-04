// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ensureArmNotebookConnection, ensureNotebookConnection } from '../src/steps/notebook-connection.js';
import { HttpError } from '../src/http.js';
import { fakeCtx, fakeFabric, fakeGraph } from './fakes.js';

function setup() {
  const graph = fakeGraph();
  const fabric = fakeFabric();
  /** @type {any[]} */
  const connections = [];
  fabric.api.listConnections = async () => connections;
  fabric.api.getConnection = async (id) => connections.find((c) => c.id === id);
  fabric.api.createConnection = async (body) => {
    const connection = {
      id: 'code-first-connection', displayName: body.displayName,
      allowUsageInUserControlledCode: body.allowUsageInUserControlledCode,
      connectionDetails: { type: 'Web', path: body.connectionDetails.parameters[0].value },
      credentialDetails: { credentialType: body.credentialDetails.credentials.credentialType },
    };
    connections.push(connection);
    return connection;
  };
  const made = fakeCtx({ fabric: fabric.api, graph: graph.api });
  made.config.tenantId = 'tenant-test';
  made.config.notebookConnection = { name: 'Isolated Graph credential' };
  return { ...made, connections, graph };
}

test('code-first credentials are separately tracked and never persisted in the record', async () => {
  const { ctx, config, graph, connections } = setup();
  await graph.api.addPassword('obj-1', new Date('2027-01-01'), 'original deployment');
  const id = await ensureNotebookConnection(ctx);
  assert.equal(id, 'code-first-connection');
  assert.equal(connections[0].allowUsageInUserControlledCode, true);
  assert.equal(config.notebookConnection?.secretKeyId, 'key-2');
  assert.equal(JSON.stringify(config).includes('secret-2'), false);
  assert.equal(graph.calls.some((c) => c.startsWith('removePassword')), false);
  await ensureNotebookConnection(ctx);
  assert.equal(graph.calls.filter((c) => c.startsWith('addPassword')).length, 2);
});

test('an unrelated same-name connection is not adopted or given a new secret', async () => {
  const { ctx, connections, graph } = setup();
  connections.push({ id: 'original-connection', displayName: 'Isolated Graph credential' });
  await assert.rejects(ensureNotebookConnection(ctx), /not safe to adopt/);
  assert.equal(graph.calls.length, 0);
});

test('recorded code-first credentials must target Graph and explicitly permit notebook code', async () => {
  const { ctx, config, connections } = setup();
  await ensureNotebookConnection(ctx);
  connections[0].connectionDetails.path = 'https://management.azure.com';
  await assert.rejects(ensureNotebookConnection(ctx), /not the expected/);
  assert.equal(config.notebookConnection?.secretKeyId, 'key-1');
});

test('a rejected new-credential propagation request retries the same tracked secret', async () => {
  const { ctx, graph, sleeps } = setup();
  const create = ctx.api.fabric.createConnection;
  const values = [];
  ctx.api.fabric.createConnection = async (body) => {
    values.push(body.credentialDetails.credentials.servicePrincipalSecret);
    if (values.length === 1) throw new HttpError('Credential not propagated', {
      status: 400, method: 'POST', url: 'https://api.fabric.microsoft.com/v1/connections',
      code: 'DMTS_OAuthTokenRefreshFailedError', body: { message: 'AADSTS7000215' },
    });
    return create(body);
  };
  await ensureNotebookConnection(ctx);
  assert.equal(values.length, 2);
  assert.equal(values[0], values[1]);
  assert.deepEqual(sleeps, [10_000]);
  assert.equal(graph.calls.filter((c) => c.startsWith('addPassword')).length, 1);
});

test('a failed post-write readback preserves the stored credential and its pending tracking', async () => {
  const { ctx, config, graph } = setup();
  ctx.api.fabric.getConnection = async () => {
    throw new HttpError('Readback unavailable', {
      status: 404, method: 'GET', url: 'https://api.fabric.microsoft.com/v1/connections/new',
    });
  };
  await assert.rejects(ensureNotebookConnection(ctx), /Readback unavailable/);
  assert.equal(config.notebookConnection?.id, 'code-first-connection');
  assert.deepEqual(config.notebookConnection?.pendingSecretKeyIds, ['key-1']);
  assert.equal(config.notebookConnection?.secretKeyId, undefined);
  assert.equal(graph.calls.some((c) => c.startsWith('removePassword')), false);
  assert.equal(JSON.stringify(config).includes('secret-1'), false);
});

test('Graph and ARM receive one shared new credential without revoking existing keys', async () => {
  const { ctx, config, graph } = setup();
  await ensureNotebookConnection(ctx);
  const values = [];
  ctx.api.fabric.updateConnection = async (_id, body) => {
    assert.equal(body.connectivityType, 'ShareableCloud');
    values.push(body.credentialDetails.credentials.servicePrincipalSecret);
  };
  const create = ctx.api.fabric.createConnection;
  ctx.api.fabric.createConnection = async (body) => {
    values.push(body.credentialDetails.credentials.servicePrincipalSecret);
    return { ...await create(body), id: 'arm-connection' };
  };
  await ensureArmNotebookConnection(ctx);
  assert.equal(config.notebookConnection?.armId, 'arm-connection');
  assert.deepEqual(values, ['secret-2', 'secret-2']);
  assert.equal(config.notebookConnection?.secretKeyId, 'key-2');
  assert.equal(graph.calls.some((c) => c.startsWith('removePassword')), false);
  assert.equal(JSON.stringify(config).includes('secret-2'), false);
});

test('an ARM creation failure never revokes the key already stored in Graph', async () => {
  const { ctx, config, graph } = setup();
  await ensureNotebookConnection(ctx);
  ctx.api.fabric.updateConnection = async () => {};
  ctx.api.fabric.createConnection = async () => { throw new Error('ARM create failed'); };
  await assert.rejects(ensureArmNotebookConnection(ctx), /ARM create failed/);
  assert.deepEqual(config.notebookConnection?.pendingSecretKeyIds, ['key-2']);
  assert.equal(config.notebookConnection?.armCreationPending, true);
  assert.equal(graph.calls.some((c) => c.startsWith('removePassword')), false);
});

test('an uncertain Graph credential update blocks another paired key until reconciled', async () => {
  const { ctx, config, graph } = setup();
  await ensureNotebookConnection(ctx);
  ctx.api.fabric.updateConnection = async () => { throw new Error('Connection interrupted after submission'); };
  await assert.rejects(ensureArmNotebookConnection(ctx), /Connection interrupted/);
  assert.deepEqual(config.notebookConnection?.pendingSecretKeyIds, ['key-2']);
  await assert.rejects(ensureArmNotebookConnection(ctx), /Reconcile pending credential writes/);
  assert.equal(graph.calls.filter((c) => c.startsWith('addPassword')).length, 2);
  assert.equal(graph.calls.some((c) => c.startsWith('removePassword')), false);
});
