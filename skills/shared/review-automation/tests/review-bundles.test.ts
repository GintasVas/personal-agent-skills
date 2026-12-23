import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { parsePatch, sha256 } from '../scripts/lib/review-automation.ts';
import { materializeReviewBundles } from '../scripts/lib/review-bundles.ts';

void test('bundles preserve raw file headers, hunk headers and body lines byte for byte', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'review-bundle-bytes-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const patch = [
    'diff --git a/src/old.ts b/src/renamed.ts',
    'similarity index 80%',
    'rename from src/old.ts',
    'rename to src/renamed.ts',
    'index 1111111..2222222 100644',
    '--- a/src/old.ts',
    '+++ b/src/renamed.ts',
    '@@ -1 +1 @@ exported function',
    '--- removed marker',
    '++++ added marker',
    '@@ -4,0 +5,2 @@',
    '+const next = true;',
    '+',
    String.raw`\ No newline at end of file`,
    'diff --git a/src/deleted.ts b/src/deleted.ts',
    'deleted file mode 100644',
    'index 3333333..0000000',
    '--- a/src/deleted.ts',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-const old = true;',
    ''
  ].join('\n');
  const patchPath = join(directory, 'patch.diff');
  writeFileSync(patchPath, patch);
  const files = parsePatch(patch);
  const manifest = { files, patchDigest: sha256(patch), patchPath };
  const input = {
    bundles: [
      { name: 'source', hunkIds: files.flatMap((file) => file.hunks.map((hunk) => hunk.id)) }
    ]
  };
  const materialized = materializeReviewBundles(manifest, input, directory);
  assert.equal(readFileSync(materialized.bundles[0].patchPath, 'utf8'), patch);
  assert.deepEqual(files[0].hunks[0], {
    id: 'src/renamed.ts#1',
    oldStart: 1,
    oldLines: 1,
    newStart: 1,
    newLines: 1,
    section: 'exported function'
  });
});
