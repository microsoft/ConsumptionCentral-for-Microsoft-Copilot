// @ts-check
import { randomUUID } from 'node:crypto';
import { HttpError } from '../http.js';
import { addTrackedSecret, promoteSecret, settleFailedSecret } from './secrets.js';

/**
 * @param {import('../config.js').InstallConfig} config
 * @param {string} secret
 */
export function notebookConnectionBody(config, secret) {
  return {
    connectivityType: 'ShareableCloud',
    displayName: config.notebookConnection?.name,
    allowUsageInUserControlledCode: true,
    connectionDetails: {
      type: 'Web', creationMethod: 'Web',
      parameters: [{ dataType: 'Text', name: 'url', value: 'https://graph.microsoft.com/v1.0/users' }],
    },
    privacyLevel: 'Organizational',
    credentialDetails: {
      singleSignOnType: 'None', connectionEncryption: 'NotEncrypted', skipTestConnection: true,
      credentials: {
        credentialType: 'ServicePrincipal', tenantId: config.tenantId,
        servicePrincipalClientId: config.app.appId, servicePrincipalSecret: secret,
      },
    },
  };
}

/**
 * Stores a separately tracked application credential in Fabric, never in notebook source.
 * The connection must still pass notebook runtime verification before it can replace Key Vault.
 * @param {import('../install.js').Ctx} ctx
 * @param {{ rotate?: boolean }} [opts]
 */
export async function ensureNotebookConnection(ctx, opts = {}) {
  const { config, api, ui } = ctx;
  const slot = config.notebookConnection;
  if (!slot) throw new Error('Configure notebookConnection before creating a code-first credential.');
  if (!config.tenantId || !config.app.appId || !config.app.objectId) {
    throw new Error('The notebook connection needs a configured tenant and application identity.');
  }

  slot.name ??= `${config.fabric.lakehouseName ?? 'Consumption Central'} Graph credential ${randomUUID()}`;
  ctx.save();
  const validate = (/** @type {any} */ connection) => {
    if (connection.displayName !== slot.name || connection.connectionDetails?.type !== 'Web' ||
        String(connection.connectionDetails?.path).replace(/\/$/, '').toLowerCase() !== 'https://graph.microsoft.com/v1.0/users' ||
        connection.allowUsageInUserControlledCode !== true ||
        connection.credentialDetails?.credentialType !== 'ServicePrincipal') {
      throw new Error('The recorded notebook connection is not the expected code-first Graph service-principal connection.');
    }
  };
  if (slot.id) {
    validate(await api.fabric.getConnection(slot.id));
    if (slot.secretKeyId && !opts.rotate && !slot.pendingSecretKeyIds?.length) return slot.id;
  } else {
    const matches = (await api.fabric.listConnections()).filter((c) => c.displayName === slot.name);
    if (matches.length) {
      if (!slot.creationPending || matches.length !== 1) {
        throw new Error('A notebook credential connection with this name already exists; it is not safe to adopt.');
      }
      validate(matches[0]);
      slot.id = matches[0].id;
      ctx.save();
    }
  }
  const end = new Date(ctx.now().getTime() + 90 * 86400_000);
  const credential = await addTrackedSecret(ctx, slot, config.app.objectId, 'Consumption Central notebook connection', end);
  try {
    const body = notebookConnectionBody(config, credential.secretText);
    for (let attempt = 0; ; attempt++) {
      try {
        if (slot.id) {
          await api.fabric.updateConnection(slot.id, { connectivityType: 'ShareableCloud', credentialDetails: body.credentialDetails });
        } else {
          slot.creationPending = true;
          ctx.save();
          const connection = await api.fabric.createConnection(body);
          if (!connection.id) throw new Error('Fabric did not return a notebook connection ID; reconcile before retrying.');
          slot.id = connection.id;
          ctx.save();
        }
        break;
      } catch (err) {
        if (!(err instanceof HttpError) || err.status !== 400 ||
            err.code !== 'DMTS_OAuthTokenRefreshFailedError' ||
            !JSON.stringify(err.body).includes('AADSTS7000215') || attempt >= 5) throw err;
        ui.info('Waiting for the new application credential to propagate before retrying the rejected connection request.');
        await ctx.sleep(10_000);
      }
    }
  } catch (err) {
    await settleFailedSecret(ctx, slot, config.app.objectId, credential.keyId, err);
    throw err;
  }
  validate(await api.fabric.getConnection(/** @type {string} */ (slot.id)));
  slot.secretExpires = credential.endDateTime;
  delete slot.creationPending;
  await promoteSecret(ctx, slot, config.app.objectId, credential.keyId, { keepPrevious: true });
  ui.ok(`Stored a dedicated application credential in Fabric connection ${slot.name}. Notebook runtime verification is still required.`);
  return /** @type {string} */ (slot.id);
}

/**
 * Adds ARM credentials using one new key shared with this install's Graph connection.
 * Once Graph accepts the key, any later failure keeps it tracked rather than revoking it.
 * @param {import('../install.js').Ctx} ctx
 */
export async function ensureArmNotebookConnection(ctx) {
  const { config, api } = ctx;
  const slot = config.notebookConnection;
  if (!slot?.id || !config.app.objectId) throw new Error('Create the tracked Graph connection first.');
  const graphConnection = await api.fabric.getConnection(slot.id);
  if (graphConnection.displayName !== slot.name || graphConnection.allowUsageInUserControlledCode !== true ||
      graphConnection.connectionDetails?.path !== 'https://graph.microsoft.com/v1.0/users' ||
      graphConnection.credentialDetails?.credentialType !== 'ServicePrincipal') {
    throw new Error('The saved Graph connection is not the expected credential store.');
  }
  if (slot.armId) {
    const saved = await api.fabric.getConnection(slot.armId);
    if (saved.displayName !== slot.armName || saved.allowUsageInUserControlledCode !== true ||
        saved.connectionDetails?.path !== 'https://management.azure.com/subscriptions?api-version=2022-12-01' ||
        saved.credentialDetails?.credentialType !== 'ServicePrincipal') {
      throw new Error('The saved ARM connection is not the expected test credential store.');
    }
    return slot.armId;
  }
  if (slot.armCreationPending) throw new Error('Reconcile the uncertain ARM connection creation before retrying.');
  if (slot.pendingSecretKeyIds?.length) throw new Error('Reconcile pending credential writes before creating another Graph/ARM key.');
  slot.armName ??= `${slot.name} ARM`;
  if ((await api.fabric.listConnections()).some((c) => c.displayName === slot.armName)) {
    throw new Error('An untracked ARM connection with this name exists; it cannot be adopted.');
  }
  const end = new Date(ctx.now().getTime() + 90 * 86400_000);
  const credential = await addTrackedSecret(ctx, slot, config.app.objectId, 'Consumption Central Graph and ARM connections', end);
  let graphStored = false;
  try {
    const graph = notebookConnectionBody(config, credential.secretText);
    for (let attempt = 0; ; attempt++) {
      try {
        await api.fabric.updateConnection(slot.id, { connectivityType: 'ShareableCloud', credentialDetails: graph.credentialDetails });
        break;
      } catch (err) {
        if (!(err instanceof HttpError) || err.status !== 400 ||
            err.code !== 'DMTS_OAuthTokenRefreshFailedError' ||
            !JSON.stringify(err.body).includes('AADSTS7000215') || attempt >= 5) throw err;
        await ctx.sleep(10_000);
      }
    }
    graphStored = true;
    slot.armCreationPending = true;
    ctx.save();
    const arm = {
      ...graph, displayName: slot.armName,
      connectionDetails: {
        type: 'Web', creationMethod: 'Web',
        parameters: [{ dataType: 'Text', name: 'url', value: 'https://management.azure.com/subscriptions?api-version=2022-12-01' }],
      },
    };
    const connection = await api.fabric.createConnection(arm);
    if (!connection.id) throw new Error('ARM connection creation returned no ID; reconcile before retrying.');
    slot.armId = connection.id;
    delete slot.armCreationPending;
    slot.secretExpires = credential.endDateTime;
    ctx.save();
  } catch (err) {
    if (!graphStored) await settleFailedSecret(ctx, slot, config.app.objectId, credential.keyId, err);
    throw err;
  }
  await promoteSecret(ctx, slot, config.app.objectId, credential.keyId, { keepPrevious: true });
  return slot.armId;
}
