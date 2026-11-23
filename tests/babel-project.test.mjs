import test from 'node:test';
import assert from 'node:assert/strict';
import { importBundleFile } from './fixtures/bundle.mjs';

const { readBabelProjectKind } = await importBundleFile({
  entryPoints: ['src/core/babel-project.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node20', logLevel: 'silent'
});

// The lintingProject Babel's workbench carries on an improv task (recovered editor, 2026-11-20 bundle).
const improv = { id: 'p', nickname: 'emotion-tx-improv-ru', transcriptionVariant: null, language: 'ru',
  category: 'i18n-emotion', productKind: 'transcription' };

test('contract C-IMPROV-1: a project is improv or emotion exactly when Babel’s own linter configuration says so', () => {
  assert.equal(readBabelProjectKind(improv), 'improv');
  assert.equal(readBabelProjectKind({ ...improv, language: 'RU' }), 'improv');
  // The nickname names the language of the project it belongs to.
  assert.equal(readBabelProjectKind({ ...improv, nickname: 'emotion-tx-improv-en' }), 'emotion');
  assert.equal(readBabelProjectKind({ ...improv, nickname: 'emotion-tx-ru' }), 'emotion');
  for (const other of [
    { ...improv, category: 'transcription' },
    { ...improv, productKind: 'tts-submission' },
    { ...improv, transcriptionVariant: 'gold' },
    { ...improv, language: null },
    { nickname: 'emotion-tx-improv-ru' },
    null, undefined, 'emotion-tx-improv-ru'
  ]) assert.equal(readBabelProjectKind(other), null, JSON.stringify(other));
});
