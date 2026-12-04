// @ts-check
import { cellText, pyString, toSourceLines } from './notebook.js';
import { PRODUCT_TOKEN } from '../product.js';

/**
 * Fabric returns an audience-specific access token, not the application's client secret.
 * The local connection ID is scoped to the credential-store notebook, not the global ID.
 * @param {import('./notebook.js').Notebook} notebook
 * @param {{ kind: string, connectionId: string, artifactId: string, tenantId: string, clientId: string }} settings
 */
export function applyNotebookBearer(notebook, settings) {
  for (const id of [settings.connectionId, settings.artifactId, settings.tenantId, settings.clientId]) {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) throw new Error('Fabric token configuration requires valid UUIDs.');
  }
  const graph = settings.kind !== 'azureAi';
  const audiences = graph ? ['00000003-0000-0000-c000-000000000000', 'https://graph.microsoft.com'] :
    ['https://management.azure.com', 'https://management.core.windows.net'];
  const auth = {
    costManagement: {
      find: /secret = notebookutils\.credentials\.getSecret\(KEY_VAULT_URL, CLIENT_SECRET_NAME\)[\s\S]*?\ndel secret, response/,
      replace: 'token = app_token({"accessToken": _cc_connection_token()})',
    },
    orgGraph: {
      find: /def get_graph_token\(tenant_id, client_id, client_secret\):[\s\S]*?(?=\n_unset =)/,
      replace: 'def get_graph_token(tenant_id, client_id, client_secret):\n    return _cc_connection_token()\n',
    },
    studioConsumption: {
      find: /def _graph_token\(\):[\s\S]*?(?=\ndef _no_access\()/,
      replace: 'def _graph_token():\n    return _cc_connection_token()\n\n',
    },
    azureAi: {
      find: /def arm_headers\(\):[\s\S]*?(?=\ndef retry_delay\()/,
      replace: `def arm_headers():
    global _token, _token_until
    if _token is None or time.monotonic() >= _token_until:
        _token = _cc_connection_token()
        _token_until = time.monotonic() + max(0, _cc_token_expiry - time.time() - 300)
    return {"Authorization": f"Bearer {_token}", "Content-Type": "application/json",
            "ClientType": "${PRODUCT_TOKEN}"}

`,
    },
  }[settings.kind];
  if (!auth) throw new Error(`Fabric bearer credentials are unsupported for ${settings.kind}.`);
  let matches = 0;
  for (const cell of notebook.cells) {
    if (cell.cell_type !== 'code') continue;
    let text = cellText(cell);
    if (auth.find.test(text)) {
      text = text.replace(auth.find, auth.replace);
      matches++;
    }
    if (settings.kind === 'orgGraph') text = text.replace(", ('CLIENT_SECRET', CLIENT_SECRET)", '');
    cell.source = toSourceLines(text);
  }
  if (matches !== 1) throw new Error(`Expected exactly one ${settings.kind} authentication block; found ${matches}.`);
  const helper = `import json as _cc_json, base64 as _cc_base64, time as _cc_time
_cc_token_expiry = 0

def _cc_connection_token():
    global _cc_token_expiry
    envelope = notebookutils.connections.getCredential(${pyString(settings.connectionId)}, ${pyString(settings.artifactId)})
    entries = _cc_json.loads(envelope["credential"])["credentialData"]
    fields = {item["name"]: item["value"] for item in entries}
    if len(fields) != len(entries) or not isinstance(fields.get("AccessToken"), str):
        raise RuntimeError("Fabric returned an invalid bearer credential envelope.")
    if str(fields.get("tenantId", "")).lower() != ${pyString(settings.tenantId.toLowerCase())}:
        raise RuntimeError("Fabric credential tenant does not match this installation.")
    token = fields["AccessToken"]
    try:
        part = token.split(".")[1]
        claims = _cc_json.loads(_cc_base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))
        expires = float(claims["exp"])
    except (ValueError, KeyError, TypeError, IndexError):
        raise RuntimeError("Fabric returned an invalid access token.") from None
    if (str(claims.get("aud", "")).rstrip("/").lower() not in ${JSON.stringify(audiences)}
            or str(claims.get("tid", "")).lower() != ${pyString(settings.tenantId.toLowerCase())}
            or str(claims.get("appid") or claims.get("azp") or "").lower() != ${pyString(settings.clientId.toLowerCase())}
            or not expires > _cc_time.time() + 60):
        raise RuntimeError("Fabric token audience, tenant, application or expiry is invalid.")
    _cc_token_expiry = expires
    return token
`;
  notebook.cells.unshift({ cell_type: 'code', metadata: {}, execution_count: null, outputs: [], source: toSourceLines(helper) });
  return notebook;
}
