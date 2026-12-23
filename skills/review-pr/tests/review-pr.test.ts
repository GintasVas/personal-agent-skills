import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';

import {
  bundleSkeleton,
  findingDigest,
  parsePatch,
  parseReviewLineMap,
  pruneStaleReviewInputs,
  sha256,
  validateInlineComments
} from '../scripts/lib/review-automation.ts';
import {
  materializeReviewBundles,
  verifyMaterializedReviewBundles
} from '../scripts/lib/review-bundles.ts';
import { withModelAttribution } from '../scripts/post-inline-pr-comments.ts';

const FINDING_BODY = '**[P1] - Correctness - confidence 85:**\n\nDescribe the defect.';
const UNVERIFIED_BODY =
  '**[Unverified] - Correctness - confidence 65:**\n\nNeeds verification: Check legacy plan defaults.';
const SELECTED_MODELS = ['claude-opus-5-6-high', 'grok-4.7-high'];

function addedFilePatch(path: string, newStart: number, lines: string[]) {
  return [
    `diff --git a/${path} b/${path}`,
    'new file mode 100644',
    'index 0000000000..1111111111',
    '--- /dev/null',
    `+++ b/${path}`,
    `@@ -0,0 +${newStart},${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
    ''
  ].join('\n');
}

function finding<T extends { anchor?: string; findingKey?: string }>(overrides: T) {
  return {
    anchor: 'first changed line',
    body: FINDING_BODY,
    line: 37,
    modelSlugs: [...SELECTED_MODELS].reverse(),
    path: 'docs/plan.md',
    side: 'RIGHT',
    ...overrides
  };
}

void test('line maps use RIGHT file lines instead of patch viewer lines', () => {
  const patch = addedFilePatch('docs/plan.md', 37, ['first changed line', 'second changed line']);

  assert.deepEqual(parseReviewLineMap(patch).locations[0], {
    anchor: 'first changed line',
    kind: 'addition',
    line: 37,
    path: 'docs/plan.md',
    side: 'RIGHT'
  });
});

function scoredComments(score: string) {
  return [{ ...finding({}), body: FINDING_BODY.replace('85', score) }];
}

void test('structured comments retain the full confidence range on a changed line', () => {
  const map = parseReviewLineMap(addedFilePatch('docs/plan.md', 37, ['first changed line']));
  for (const score of ['0', '49', '74', '75', '100']) {
    validateInlineComments(scoredComments(score), map, { codeReview: true });
  }
  for (const score of ['-1', '101', '1.5', '']) {
    assert.throws(() => validateInlineComments(scoredComments(score), map, { codeReview: true }));
  }
  assert.throws(() => validateInlineComments(scoredComments('74'), map), /at least 75/);
  const body = FINDING_BODY.replace('\n\n', '  \r\n\r\n');
  validateInlineComments([{ ...finding({}), body }], map, { codeReview: true });
});

void test('inline validation rejects a valid diff line paired with the wrong anchor', () => {
  const lineMap = parseReviewLineMap(addedFilePatch('docs/plan.md', 37, ['first changed line']));

  assert.throws(
    () => validateInlineComments([finding({ anchor: 'different changed line' })], lineMap),
    /anchor does not match/
  );
});

void test('documentation-only changes include every non-generated document', () => {
  const files = parsePatch(
    [
      addedFilePatch('docs/plan.md', 1, ['Plain project notes.']),
      addedFilePatch('docs/readme.md', 1, ['Another document.'])
    ].join('\n')
  );
  const bundles = bundleSkeleton({ files }).bundles;

  assert.deepEqual(
    files.map((file) => file.reviewable),
    [true, true]
  );
  assert.equal(bundles.length, 1);
  assert.equal(bundles[0].hunkIds.length, 2);
});

void test('mixed changes include every Markdown document', () => {
  const files = parsePatch(
    [
      addedFilePatch('src/change.js', 1, ['export const changed = true;']),
      addedFilePatch('docs/contract.md', 1, ['## Compatibility']),
      addedFilePatch('docs/readme.md', 1, ['Updated wording.']),
      addedFilePatch('docs/generated/readme.md', 1, ['Generated wording.'])
    ].join('\n')
  );

  assert.deepEqual(Object.fromEntries(files.map((file) => [file.path, file.reviewable])), {
    'docs/contract.md': true,
    'docs/generated/readme.md': true,
    'docs/readme.md': true,
    'src/change.js': true
  });
});

void test('large PR patches retain every reviewable hunk', () => {
  const files = parsePatch(
    Array.from({ length: 301 }, (_, index) =>
      addedFilePatch(`src/file-${index + 1}.ts`, 1, ['export {};'])
    ).join('\n')
  );
  const bundles = bundleSkeleton({ files }).bundles;

  assert.equal(files.length, 301);
  assert.equal(
    bundles.reduce((total, bundle) => total + bundle.hunkIds.length, 0),
    301
  );
});

void test('group roots keep nested changes together without mixing siblings or losing hunks', () => {
  const paths = [
    'openspec/changes/plan/proposal.md',
    'openspec/changes/plan/specs/booking/spec.md',
    'openspec/changes/other/proposal.md',
    'openspec/specs/booking/rules/spec.md',
    'openspec/specs/booking/spec.md',
    'src/schedule.ts'
  ];
  const files = parsePatch(paths.map((path) => addedFilePatch(path, 1, ['after'])).join(''));

  assert.deepEqual(bundleSkeleton({ files }, ['openspec/changes', 'openspec/specs']).bundles, [
    { name: 'openspec/changes/plan', hunkIds: [`${paths[0]}#1`, `${paths[1]}#1`] },
    { name: 'openspec/changes/other', hunkIds: [`${paths[2]}#1`] },
    { name: 'openspec/specs/booking', hunkIds: [`${paths[3]}#1`, `${paths[4]}#1`] },
    { name: 'src', hunkIds: [`${paths[5]}#1`] }
  ]);
});

void test('materialized bundles contain assigned hunks and reject later truncation', () => {
  const directory = mkdtempSync(join(tmpdir(), 'review-bundle-test-'));
  const patch = [
    addedFilePatch('src/first.ts', 1, ['export const first = true;']),
    addedFilePatch('src/second.ts', 1, ['const marker = "diff --git a/not-a-header";'])
  ].join('\n');
  const patchPath = join(directory, 'patch.diff');
  writeFileSync(patchPath, patch, 'utf8');
  const manifest = {
    files: parsePatch(patch),
    patchDigest: sha256(patch),
    patchPath
  };
  const bundleInput = {
    bundles: [
      {
        hunkIds: ['src/first.ts#1', 'src/second.ts#1'],
        name: 'source'
      }
    ]
  };

  try {
    const materialized = materializeReviewBundles(manifest, bundleInput, directory);
    const content = readFileSync(materialized.bundles[0].patchPath, 'utf8');
    const anchors = readFileSync(materialized.bundles[0].anchorsPath, 'utf8');

    assert.match(content, /diff --git a\/src\/first\.ts b\/src\/first\.ts/);
    assert.match(content, /diff --git a\/src\/second\.ts b\/src\/second\.ts/);
    assert.match(content, /diff --git a\/not-a-header/);
    assert.match(anchors, /"locations"/);
    assert.deepEqual(verifyMaterializedReviewBundles(manifest, materialized), {
      bundles: 1,
      hunks: 2
    });

    writeFileSync(materialized.bundles[0].anchorsPath, '', 'utf8');
    assert.throws(
      () => verifyMaterializedReviewBundles(manifest, materialized),
      /does not match the pinned review input/
    );

    materializeReviewBundles(manifest, bundleInput, directory);
    writeFileSync(materialized.bundles[0].patchPath, '', 'utf8');
    assert.throws(
      () => verifyMaterializedReviewBundles(manifest, materialized),
      /does not match the pinned review input/
    );
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

void test('a posted unverified candidate does not block a later confirmed finding', () => {
  const candidate = finding({ findingKey: 'docs/plan.md:default year' });
  const [unverified, confirmed] = withModelAttribution(
    [{ ...candidate, body: UNVERIFIED_BODY }, candidate],
    SELECTED_MODELS
  );

  assert.equal(confirmed.digest, findingDigest(candidate.findingKey));
  assert.notEqual(unverified.digest, confirmed.digest);
});

void test('stale pruning keeps refs whose input lives in another worktree', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'review-prune-')));
  const bin = join(root, 'bin');
  const main = join(root, 'main');
  const linked = join(root, 'linked');
  const path = process.env.PATH;
  const realGit = process.env.REAL_GIT;
  t.after(() => {
    process.env.PATH = path;
    rmSync(root, { force: true, recursive: true });
  });

  if (realGit) {
    mkdirSync(bin);
    symlinkSync(realGit, join(bin, 'git'));
    process.env.PATH = `${bin}${delimiter}${path}`;
  }

  const git = (...argumentsList: string[]) =>
    execFileSync('git', ['-C', main, ...argumentsList], {
      encoding: 'utf8'
    }).trim();
  mkdirSync(main);
  git('init', '--quiet');
  git(
    '-c',
    'user.email=test@example.com',
    '-c',
    'user.name=Test',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--allow-empty',
    '--quiet',
    '-m',
    'init'
  );
  git('worktree', 'add', '--quiet', '--detach', linked);
  mkdirSync(join(main, '.tmp'));
  mkdirSync(join(linked, '.tmp', 'review-linked'), { recursive: true });
  git('update-ref', 'refs/agent-review-input/review-linked/head', 'HEAD');
  git('update-ref', 'refs/agent-review-input/review-orphan/head', 'HEAD');

  pruneStaleReviewInputs(main);

  assert.equal(
    git('for-each-ref', '--format=%(refname)', 'refs/agent-review-input/'),
    'refs/agent-review-input/review-linked/head'
  );
});
