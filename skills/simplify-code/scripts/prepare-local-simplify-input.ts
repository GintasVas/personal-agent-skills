#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  bundleSkeleton,
  classifyPath,
  createReviewInputDirectory,
  directoryCluster,
  errorMessage,
  writeLine,
  fail,
  parsePatch,
  runGit,
  sha256,
  writeJsonFile
} from './lib/review-automation.ts';

function metadata(path: string, snapshotPath: string, snapshotDigest: string) {
  return {
    path,
    ...classifyPath(path),
    bundleCandidate: directoryCluster(path),
    hunks: [{ id: `${path}#1`, kind: 'file' }],
    snapshotPath,
    snapshotDigest
  };
}

function digest(entries: [string, Buffer][]) {
  const hash = createHash('sha256');

  for (const [path, content] of entries) {
    hash.update(path);
    hash.update('\0');
    hash.update(content);
    hash.update('\0');
  }

  return hash.digest('hex');
}

function pathspec(paths: string[]) {
  return paths.length > 0 ? ['--', ...paths] : [];
}

function pathsFrom(output: string) {
  return output.split('\n').filter(Boolean);
}

function listFiles(root: string, modes: string[], paths: string[]) {
  return pathsFrom(
    runGit(['-C', root, 'ls-files', ...modes, '--exclude-standard', ...pathspec(paths)])
  );
}

function untrackedPaths(root: string, paths: string[]) {
  return listFiles(root, ['--others'], paths);
}

function scopedPaths(root: string, paths: string[]) {
  return listFiles(root, ['--cached', '--others'], paths);
}

function changesPatch(root: string, paths: string[]) {
  const diffArguments = [
    '-C',
    root,
    'diff',
    '--no-ext-diff',
    '--no-color',
    '--no-textconv',
    '--no-indent-heuristic',
    '--diff-algorithm=myers',
    '--unified=3',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '--binary'
  ];
  const trackedPatch = runGit([...diffArguments, 'HEAD', ...pathspec(paths)]);
  const untrackedPatch = untrackedPaths(root, paths)
    .map((path) => runGit([...diffArguments, '--no-index', '--', '/dev/null', path], [0, 1]))
    .join('');

  return `${trackedPatch}${untrackedPatch}`;
}

function prepareChanges(root: string, outputDirectory: string, paths: string[]) {
  const patch = changesPatch(root, paths);
  const patchPath = join(outputDirectory, 'patch.diff');
  const patchDigest = sha256(patch);
  const manifestPath = join(outputDirectory, 'manifest.json');
  const files = parsePatch(patch);

  if (patch && files.length === 0) {
    throw new Error('could not parse any changed files from the generated patch');
  }

  const manifest = {
    schemaVersion: 1,
    scope: 'changes',
    root,
    patchPath,
    patchDigest,
    files
  };

  writeFileSync(patchPath, patch, 'utf8');
  writeJsonFile(manifestPath, manifest);
  writeJsonFile(join(outputDirectory, 'review-bundles.json'), bundleSkeleton(manifest));
  writeLine(`patch=${patchPath}`);
  writeLine(`manifest=${manifestPath}`);
  writeLine(`bundles=${join(outputDirectory, 'review-bundles.json')}`);
  writeLine(`patchDigest=${patchDigest}`);
}

function preparePaths(root: string, outputDirectory: string, paths: string[]) {
  const selectedPaths = scopedPaths(root, paths);
  const readablePaths = selectedPaths.filter((path) => existsSync(join(root, path)));
  const entries = readablePaths.map<[string, Buffer]>((path) => [
    path,
    readFileSync(join(root, path))
  ]);
  const inputDigest = digest(entries);
  const manifestPath = join(outputDirectory, 'manifest.json');
  const files = entries.map(([path, content]) => {
    const snapshotPath = join(outputDirectory, 'sources', path);
    mkdirSync(dirname(snapshotPath), { recursive: true });
    writeFileSync(snapshotPath, content);
    return metadata(path, snapshotPath, sha256(content));
  });
  const manifest = {
    schemaVersion: 1,
    scope: 'paths',
    root,
    inputDigest,
    files
  };

  writeJsonFile(manifestPath, manifest);
  writeJsonFile(join(outputDirectory, 'review-bundles.json'), bundleSkeleton(manifest));
  writeLine(`manifest=${manifestPath}`);
  writeLine(`bundles=${join(outputDirectory, 'review-bundles.json')}`);
  writeLine(`inputDigest=${inputDigest}`);
}

const [, , scope, ...paths] = process.argv;
const root = runGit(['rev-parse', '--show-toplevel']).trim();

if (!['changes', 'paths'].includes(scope) || (scope === 'paths' && paths.length === 0)) {
  fail(
    'Usage: prepare-local-simplify-input.ts changes [path...] | paths <path...>.',
    'Use changes for the current diff or paths for existing repository-relative files and directories.'
  );
}

try {
  const outputDirectory = createReviewInputDirectory(root);
  writeLine(`directory=${outputDirectory}`);
  if (scope === 'changes') {
    prepareChanges(root, outputDirectory, paths);
  } else {
    preparePaths(root, outputDirectory, paths);
  }
} catch (error) {
  fail(
    `Could not prepare local simplify input: ${errorMessage(error)}`,
    'Check the requested paths and rerun.'
  );
}
