#!/usr/bin/env node
import { resolve } from 'node:path';

import {
  writeLine,
  errorMessage,
  fail,
  pruneStaleReviewInputs,
  removeReviewInputDirectory,
  runGit
} from './lib/review-automation.ts';

const [, , directory] = process.argv;

if (!directory) {
  fail(
    'Usage: cleanup-review-input.ts <directory> | --stale.',
    'Pass the directory reported by prepare-pr-review-input.ts, or --stale to remove review inputs older than 24 hours.'
  );
}

if (directory === '--stale') {
  try {
    const repositoryRoot = runGit(['rev-parse', '--show-toplevel']).trim();
    const removed = pruneStaleReviewInputs(repositoryRoot);

    for (const path of removed) {
      writeLine(`cleaned=${path}`);
    }
    writeLine(`stale=${removed.length}`);
  } catch (error) {
    fail(
      `Could not clean stale review inputs: ${errorMessage(error)}`,
      'Run from inside the repository that owns .tmp/review-*, then rerun cleanup.'
    );
  }
  process.exit(0);
}

const targetDirectory = resolve(directory);

try {
  removeReviewInputDirectory(targetDirectory);
  writeLine(`cleaned=${targetDirectory}`);
} catch (error) {
  fail(
    `Could not clean review input "${targetDirectory}": ${errorMessage(error)}`,
    'Only clean a marked review directory created under .tmp/review-*. Close any process using it, then rerun cleanup.'
  );
}
