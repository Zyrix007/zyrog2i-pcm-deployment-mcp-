import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import * as vm from 'node:vm';
import { createPcmHttpServer } from '../../src/http/app.js';
import { CONNECT_PORTAL_JS } from '../../src/http/connect-ui.js';

test('Signed-in data download requires auth and CSRF, returns a snapshot, and keeps no file', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pcm-export-'));
  const password = 'StrongTestPassword!98765';
  const runtime = createPcmHttpServer({
    dataDir: path.join(root, 'data'),
    artifactRoot: path.join(root, 'artifacts'),
    exportDir: path.join(root, 'exports'),
    port: 0,
    host: '127.0.0.1',
    publicUrl: 'http://127.0.0.1:8080',
    allowedHosts: ['127.0.0.1'],
    adminEmail: 'owner@local.pcm',
    adminPassword: password,
    bootstrapApiKey: 'pcm_live_export_key_1234567890abcdef',
    logLevel: 'silent',
  });
  const { url } = await runtime.listen();
  try {
    new vm.Script(CONNECT_PORTAL_JS);
    const exportUrl = `${url}/api/admin/export`;
    assert.equal((await fetch(exportUrl, { method: 'POST' })).status, 401);
    const agentKey = { Authorization: 'Bearer pcm_live_export_key_1234567890abcdef' };
    const login = await fetch(`${url}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@local.pcm', password }),
    });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const { csrf_token } = (await login.json()) as { csrf_token: string };
    assert.equal((await fetch(exportUrl, { method: 'POST', headers: { Cookie: cookie } })).status, 403);

    const res = await fetch(exportUrl, { method: 'POST', headers: { Cookie: cookie, 'X-CSRF-Token': csrf_token } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition') ?? '', /^attachment; filename="pcm-snapshot-.*\.json"$/);
    const body = (await res.json()) as { manifest: { format: string }; data: Record<string, unknown> };
    assert.equal(body.manifest.format, 'ZyroG2i_PCM_Namespace_Snapshot');
    assert.ok('memories' in body.data);
    assert.deepEqual(fs.readdirSync(path.join(root, 'exports')), []);

    // Existing agent credentials still work after an export.
    const rpc = await fetch(`${url}/api/mcp`, {
      method: 'POST',
      headers: { ...agentKey, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(rpc.status, 200);
  } finally {
    await runtime.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
