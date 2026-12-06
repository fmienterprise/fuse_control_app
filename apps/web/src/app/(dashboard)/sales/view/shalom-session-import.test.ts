import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SHALOM_IMPORT_GUIDANCE,
  refreshShalomSessionStatus,
  startShalomImport,
} from './shalom-session-import.ts';

const okFetch = (calls: string[], body: any) => async (url: string) => {
  calls.push(url);
  return { ok: true, json: async () => body };
};

test('primary import action opens the guide and never dispatches headless capture', async () => {
  const calls: string[] = [];
  let opened = false;
  const state = await startShalomImport({
    fetchFn: okFetch(calls, { shalom: { manualSession: { importedAt: 'x', valid: true } } }),
    openGuide: () => {
      opened = true;
    },
  });
  assert.equal(opened, true);
  assert.deepEqual(calls, ['/api/shipping/couriers/session']);
  assert.ok(calls.every((u) => !u.includes('/capture')));
  assert.equal(state?.valid, true);
});

test('guidance points to real Chromium and the extension', () => {
  const text = SHALOM_IMPORT_GUIDANCE.steps.join(' ');
  assert.match(text, /Chromium/);
  assert.match(text, /extensión FUSE × Shalom/);
  assert.match(text, /pro\.shalom\.pe/);
  assert.match(SHALOM_IMPORT_GUIDANCE.fallbackLabel, /respaldo manual/);
});

test('session status can be refreshed and degrades to null on failure', async () => {
  const calls: string[] = [];
  const s = await refreshShalomSessionStatus({
    fetchFn: okFetch(calls, { shalom: { manualSession: { importedAt: 't', valid: false } } }),
  });
  assert.equal(s?.valid, false);
  const failed = await refreshShalomSessionStatus({
    fetchFn: async () => {
      throw new Error('net');
    },
  });
  assert.equal(failed, null);
  const notOk = await refreshShalomSessionStatus({
    fetchFn: async () => ({ ok: false, json: async () => ({}) }),
  });
  assert.equal(notOk, null);
});
