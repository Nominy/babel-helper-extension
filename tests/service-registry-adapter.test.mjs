import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

async function importServiceRuntime() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'babel-helper-service-registry-'));
  const outfile = path.join(tempDir, 'service-runtime.mjs');
  await build({
    stdin: {
      contents: [
        "export { createBuiltinServiceRegistry } from './src/core/service-registry.ts';",
        "export { installLegacyRegistration, installLegacyServiceProvider } from './src/core/legacy-service-provider.ts';",
        "export { createScope } from './src/mod-platform/scope.ts';",
        "export { createRowServiceFacade } from './src/services/row-service-facade.ts';"
      ].join('\n'),
      resolveDir: process.cwd(),
      sourcefile: 'service-runtime-entry.ts'
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    logLevel: 'silent'
  });
  return import(pathToFileURL(outfile).href);
}

const runtime = await importServiceRuntime();

test('row facade resolves native identity through the current helper implementation', () => {
  const row = {};
  const identity = { annotationId: 'row-1', processedRecordingId: 'speaker-1' };
  let receivedOptions;
  const helper = {
    getCurrentActionRow(options) { receivedOptions = options; return row; },
    getRowIdentity(value) { assert.equal(value, row); return identity; },
    findRowByIdentity(value) { assert.equal(value, identity); return row; },
    getRowTextValue() { return 'before'; }
  };
  const rows = runtime.createRowServiceFacade(helper);
  assert.equal(rows.getCurrentActionRow(), row);
  assert.deepEqual(receivedOptions, { allowFallback: false });
  assert.equal(rows.getRowIdentity(row), identity);
  assert.equal(rows.findRowByIdentity(identity), row);
  assert.equal(rows.getRowTextValue(row), 'before');
  helper.getRowTextValue = () => 'after';
  assert.equal(rows.getRowTextValue(row), 'after');
});

test('built-in property handles remain late-bound through replace, decorate, and intercept', () => {
  const services = runtime.createBuiltinServiceRegistry();
  const capturedRows = services.rows;

  const disposeBase = services.provide('rows', { getRowTextValue: () => 'base' }, { owner: 'base' });
  assert.equal(capturedRows.getRowTextValue(), 'base');

  const disposeReplacement = services.replace(
    'rows',
    { getRowTextValue: () => 'replacement' },
    { owner: 'replacement' }
  );
  assert.equal(capturedRows.getRowTextValue(), 'replacement');

  const disposeDecorator = services.decorate(
    'rows',
    (next) => ({ getRowTextValue: () => `${next.getRowTextValue()} decorated` }),
    { owner: 'decorator' }
  );
  assert.equal(capturedRows.getRowTextValue(), 'replacement decorated');

  let intercepted = 0;
  const disposeInterceptor = services.intercept(
    'rows',
    'getRowTextValue',
    ({ next }) => {
      intercepted += 1;
      return next();
    },
    { owner: 'interceptor' }
  );
  assert.equal(capturedRows.getRowTextValue(), 'replacement decorated');
  assert.equal(intercepted, 1);

  disposeInterceptor.dispose();
  disposeInterceptor.dispose();
  disposeDecorator.dispose();
  disposeReplacement.dispose();
  assert.equal(capturedRows.getRowTextValue(), 'base');
  disposeBase.dispose();
  assert.throws(() => capturedRows.getRowTextValue(), /service|provider/i);
});

function legacyContext(helper) {
  return {
    helper,
    services: runtime.createBuiltinServiceRegistry(),
    scope: runtime.createScope('test:kernel'),
    state: {},
    config: {},
    runtime: {},
    onDispose() {},
    logger: {
      debug() {},
      info() {},
      warn() {},
      error() {}
    }
  };
}

test('legacy providers and unbind cleanup are owned and disposed idempotently', async () => {
  let registrations = 0;
  let cleanups = 0;
  let bound = true;
  const context = legacyContext({
    unbindRowTracking() {
      cleanups += 1;
      bound = false;
    }
  });
  const capturedRows = context.services.rows;

  const providerScope = runtime.installLegacyServiceProvider(
    context,
    'rows',
    () => {
      registrations += 1;
    },
    () => ({ getRowTextValue: () => (bound ? 'bound' : 'unbound') }),
    ['unbindRowTracking']
  );

  assert.equal(registrations, 1);
  assert.equal(capturedRows.getRowTextValue(), 'bound');
  await providerScope.dispose('test-stop');
  await providerScope.dispose('test-stop-again');
  assert.equal(cleanups, 1);
  assert.throws(() => capturedRows.getRowTextValue(), /service|provider/i);

  await context.scope.dispose('kernel-stop');
  assert.equal(cleanups, 1);
});

test('legacy registrations without a service own their cleanup and dispose idempotently', async () => {
  let registrations = 0;
  let cleanups = 0;
  const context = legacyContext({ unbindCutPreview() { cleanups += 1; } });

  const scope = runtime.installLegacyRegistration(context, 'timelineSelection', () => {
    registrations += 1;
  }, ['unbindCutPreview', 'unbindMissing']);

  assert.equal(registrations, 1);
  await scope.dispose('test-stop');
  await scope.dispose('test-stop-again');
  assert.equal(cleanups, 1);
  await context.scope.dispose('kernel-stop');
  assert.equal(cleanups, 1);
});
