#!/usr/bin/env node
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import {
  bundleSkeleton,
  createReviewPatch,
  createReviewSource,
  createReviewInputDirectory,
  errorMessage,
  writeLine,
  fail,
  getPullRequest,
  isChildPath,
  isReviewableFile,
  markReviewInput,
  parsePatch,
  parseReviewManifest,
  parseReviewLineMap,
  readJsonFile,
  removeReviewSource,
  reviewInputRoot,
  runGit,
  sha256,
  pullRequestComparison,
  samePullRequestComparison,
  verifiedReviewInput,
  writeJsonFile
} from './lib/review-automation.ts';

function prepare(reference: string, outputDirectory: string | undefined, groupRoots: string[]) {
  const repositoryRoot = runGit(['rev-parse', '--show-toplevel']).trim();
  const temporaryRoot = reviewInputRoot(repositoryRoot);
  const before = getPullRequest(reference);

  const directory = outputDirectory
    ? resolve(outputDirectory)
    : createReviewInputDirectory(repositoryRoot);

  if (!isChildPath(temporaryRoot, directory)) {
    fail(
      `"${directory}" is not a child of "${temporaryRoot}".`,
      'Use a directory under .tmp/review-* for review input.'
    );
  }

  const patchPath = join(directory, 'patch.diff');
  const lineMapPath = join(directory, 'line-map.json');
  const manifestPath = join(directory, 'manifest.json');
  const bundlesPath = join(directory, 'review-bundles.json');
  const changedPathsPath = join(directory, 'changed-paths.json');
  mkdirSync(directory, { recursive: true });
  markReviewInput(directory);
  let source;
  let patchDigest;
  let files;
  let additions;
  let deletions;
  let reviewableHunks;
  let mergeBaseOid;

  let pinned;

  try {
    let baseRefOid;
    ({ baseRefOid, source } = createReviewSource(repositoryRoot, directory, before));
    pinned = { ...before, baseRefOid };
    mergeBaseOid = runGit([
      '-C',
      repositoryRoot,
      'merge-base',
      source.temporaryBaseRef,
      source.temporaryRef
    ]).trim();
    const patch = createReviewPatch(repositoryRoot, source);
    const changedPaths = createReviewPatch(repositoryRoot, source, { namesOnly: true })
      .split('\0')
      .filter(Boolean);
    const after = getPullRequest(reference);

    if (!samePullRequestComparison(pullRequestComparison(before), pullRequestComparison(after))) {
      throw new Error(
        `PR #${before.number} changed while fetching its diff. Rerun prepare so every reviewer receives one immutable patch.`
      );
    }

    patchDigest = sha256(patch);
    files = parsePatch(patch);
    additions = files.reduce((total, file) => total + file.additions, 0);
    deletions = files.reduce((total, file) => total + file.deletions, 0);
    reviewableHunks = files
      .filter(isReviewableFile)
      .reduce((total, file) => total + file.hunks.length, 0);
    const manifest = {
      schemaVersion: 3,
      pullRequest: {
        ...pinned,
        reference
      },
      comparison: pullRequestComparison(pinned),
      mergeBaseOid,
      source,
      patchDigest,
      patchPath,
      lineMapPath,
      files
    };

    writeFileSync(patchPath, patch, 'utf8');
    writeJsonFile(lineMapPath, parseReviewLineMap(patch));
    writeJsonFile(manifestPath, manifest);
    writeJsonFile(bundlesPath, bundleSkeleton(manifest, groupRoots));
    writeJsonFile(changedPathsPath, changedPaths);
  } catch (error) {
    if (source) {
      removeReviewSource(repositoryRoot, source);
    }
    rmSync(directory, { force: true, recursive: true });
    throw error;
  }

  writeLine(`directory=${directory}`);
  writeLine(`patch=${patchPath}`);
  writeLine(`lineMap=${lineMapPath}`);
  writeLine(`manifest=${manifestPath}`);
  writeLine(`bundles=${bundlesPath}`);
  writeLine(`changedPaths=${changedPathsPath}`);
  writeLine(`baseRefName=${before.baseRefName}`);
  writeLine(`baseRefOid=${pinned.baseRefOid}`);
  writeLine(`mergeBaseOid=${mergeBaseOid}`);
  writeLine(`headRefName=${before.headRefName}`);
  writeLine(`headRefOid=${before.headRefOid}`);
  writeLine(`source=${source.worktreePath}`);
  writeLine(`temporaryRef=${source.temporaryRef}`);
  writeLine(`patchDigest=${patchDigest}`);
  writeLine(`files=${files.length}`);
  writeLine(`additions=${additions}`);
  writeLine(`deletions=${deletions}`);
  writeLine(`reviewableHunks=${reviewableHunks}`);
}

function verify(reference: string, manifestPath: string) {
  const manifest = parseReviewManifest(
    readJsonFile(
      manifestPath,
      `Could not read review manifest "${manifestPath}".`,
      'Pass the manifest written by prepare.'
    )
  );
  const current = getPullRequest(reference);
  const staleFix =
    'Do not post or present the findings as current. Rerun prepare and review the new base-to-head patch.';

  const repositoryRoot = runGit(['rev-parse', '--show-toplevel']).trim();
  let verified;
  try {
    verified = verifiedReviewInput(repositoryRoot, manifest, current);
  } catch (error) {
    fail(errorMessage(error), staleFix);
  }
  const { baseRefOid, contextChanges } = verified;

  writeLine(`verified=${manifestPath}`);
  writeLine(`baseRefOid=${baseRefOid}`);
  writeLine(`headRefOid=${current.headRefOid}`);
  writeLine(`patchDigest=${manifest.patchDigest}`);

  if (current.headRefOid !== manifest.comparison.head.oid) {
    const contextChangesPath = join(dirname(resolve(manifestPath)), 'context-changes.txt');
    writeFileSync(contextChangesPath, contextChanges.map((path) => `${path}\n`).join(''), 'utf8');
    writeLine(`pinnedHeadRefOid=${manifest.comparison.head.oid}`);
    writeLine(`contextChanges=${contextChanges.length}`);
    writeLine(`contextChangesPath=${contextChangesPath}`);
  }
}

const [, , command, reference, ...args] = process.argv;

try {
  if (command === 'prepare' && reference) {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { 'group-root': { type: 'string', multiple: true } }
    });
    const groupRoots = values['group-root'] ?? [];
    if (
      positionals.length > 1 ||
      groupRoots.some((root) => root.split('/').some((part) => !part || part === '..'))
    ) {
      throw new Error('Pass at most one output directory and use repository-relative group roots.');
    }
    prepare(reference, positionals[0], groupRoots);
  } else if (command === 'verify' && reference && args.length === 1) {
    verify(reference, args[0]);
  } else {
    fail(
      'Usage: prepare-pr-review-input.ts prepare <PR> [output-directory] [--group-root <path>]... | verify <PR> <manifest-path>.',
      'Pass a PR number or URL and the required output or manifest path.'
    );
  }
} catch (error) {
  fail(
    `Could not ${command ?? 'run'} review input preparation: ${errorMessage(error)}`,
    'Check GitHub authentication and the PR reference, then rerun.'
  );
}
