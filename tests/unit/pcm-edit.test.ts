import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { executeToolCall, getToolsForProfile } from '../../src/mcp/tools.js';
import { createIsolatedTestEnv } from '../fixtures/synthetic-fixtures.js';

const CAUSE = { reason: 'test write', provenance: { actor: 'tester' }, source_type: 'test', source_ref: 'pcm-edit.test' };

async function withEnv(run: (call: (args: Record<string, unknown>) => Promise<any>, env: ReturnType<typeof createIsolatedTestEnv>) => Promise<void>) {
  const env = createIsolatedTestEnv('unit_edit');
  try {
    await run(async (args) => {
      const res = await executeToolCall(env.service, 'pcm_edit', args, { profile: 'standard' });
      return JSON.parse(res.content[0].text);
    }, env);
  } finally {
    env.cleanup();
  }
}

const memory = (over: Record<string, unknown> = {}) => ({
  op: 'create', target: 'memory', id: 'mem_edit', content: '  exact bytes\r\n\té 🚀  ', fields: { type: 'working_note' }, ...CAUSE, ...over,
});

test('pcm_edit read-after-write: create, update, get without the index, delete', () =>
  withEnv(async (call, env) => {
    const stored = () => env.db.get<{ content: string; version: number }>('SELECT content, version FROM memories WHERE id = ?', ['mem_edit']);
    const created = (await call(memory({ tags: ['a'] }))).data;
    assert.equal(created.content, '  exact bytes\r\n\té 🚀  ');
    assert.equal(created.content, stored()?.content);
    assert.equal(created.version, 1);
    assert.equal(created.provenance.recorded_reason, 'test write');
    assert.ok(created.receipt.id);

    const updated = (await call({ op: 'update', target: 'memory', id: 'mem_edit', expected_version: 1, content: 'new', ...CAUSE })).data;
    assert.deepEqual([updated.version, updated.content, stored()?.content, updated.tags], [2, 'new', 'new', ['a']]);

    env.db.run('DELETE FROM memories_search_index');
    const got = (await call({ op: 'get', target: 'memory', id: 'mem_edit' })).data;
    assert.deepEqual([got.version, got.content, got.receipt], [2, 'new', null]);

    const deleted = (await call({ op: 'delete', target: 'memory', id: 'mem_edit', expected_version: 2 })).data;
    assert.deepEqual([deleted.deleted, deleted.status, deleted.version, deleted.content], [true, 'archived', 3, 'new']);
  }));

test('pcm_edit covers tasks, keeping causation in provenance', () =>
  withEnv(async (call) => {
    const created = (await call({ op: 'create', target: 'task', content: 'summary', current_stage: 'plan', fields: { title: 'T', confirmed_specification: 'spec' }, ...CAUSE })).data;
    assert.equal(created.content, 'summary');
    assert.equal(created.initial_request_summary, 'summary');
    assert.deepEqual([created.provenance.source, created.provenance.external_ref], ['test', 'pcm-edit.test']);
    const updated = (await call({ op: 'update', target: 'task', id: created.id, expected_version: 1, current_stage: 'build', status: 'ready', ...CAUSE })).data;
    assert.deepEqual([updated.version, updated.current_stage, updated.status], [2, 'build', 'ready']);
    const got = (await call({ op: 'get', target: 'task', id: created.id })).data;
    assert.equal(got.current_stage, 'build');
    const deleted = (await call({ op: 'delete', target: 'task', id: created.id, expected_version: 2 })).data;
    assert.deepEqual([deleted.status, deleted.version], ['archived', 3]);
  }));

test('pcm_edit secret visibility: hex SHA is stored verbatim; a credential is rejected and says so', () =>
  withEnv(async (call) => {
    const sha = 'deployed 9f8d3c2a1b4e5f60718293a4b5c6d7e8f9012345';
    const ok = (await call(memory({ content: sha }))).data;
    assert.equal(ok.content, sha);
    assert.deepEqual(ok.secret_scan, { stripped: false, note: null });

    const rejected = await call(memory({ id: 'mem_secret', content: `token ghp_${'a'.repeat(36)}` }));
    assert.equal(rejected.ok, false);
    assert.equal(rejected.error.details.stored, false);
    assert.equal(rejected.error.details.secret_scan.stripped, true);
    assert.match(rejected.error.details.secret_scan.note, /nothing was stored.*content/);
    assert.equal((await call({ op: 'get', target: 'memory', id: 'mem_secret' })).error.code, 'NOT_FOUND');
  }));

test('pcm_edit refuses stale versions, missing causation and arguments it would drop', () =>
  withEnv(async (call) => {
    await call(memory());
    for (const op of ['update', 'delete']) {
      const stale = await call({ op, target: 'memory', id: 'mem_edit', expected_version: 7, ...(op === 'update' ? { content: 'x', ...CAUSE } : {}) });
      assert.equal(stale.error.code, 'VERSION_CONFLICT');
      assert.equal(stale.error.details.actual_version, 1);
    }
    assert.equal((await call(memory({ id: 'm2', reason: undefined }))).error.code, 'INVALID_INPUT');
    assert.equal((await call({ op: 'update', target: 'memory', id: 'mem_edit', expected_version: 1, scope: 'user', ...CAUSE })).error.code, 'INVALID_INPUT');
    assert.equal((await call(memory({ id: 'm3', fields: { type: 'working_note', nope: 1 } }))).error.code, 'INVALID_INPUT');
    assert.equal((await call({ op: 'get', target: 'memory', id: 'mem_edit' })).data.version, 1);
  }));

test('pcm_edit is in standard and full, not core', () => {
  const has = (p: 'core' | 'standard' | 'full') => getToolsForProfile(p).some((t) => t.name === 'pcm_edit');
  assert.deepEqual([has('core'), has('standard'), has('full')], [false, true, true]);
});
