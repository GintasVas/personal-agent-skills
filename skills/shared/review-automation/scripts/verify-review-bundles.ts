#!/usr/bin/env node
import { errorMessage, fail, readJsonFile, writeLine } from './lib/review-automation.ts';
import { verifyMaterializedReviewBundles, parseBundleManifest } from './lib/review-bundles.ts';

const [, , manifestPath, bundlesPath] = process.argv;

if (!manifestPath || !bundlesPath) {
  fail(
    'Usage: verify-review-bundles.ts <manifest.json> <materialized-review-bundles.json>.',
    'Pass the review manifest and the output from build-review-bundles.ts.'
  );
}

try {
  const manifest = parseBundleManifest(
    readJsonFile(
      manifestPath,
      `Could not read review manifest "${manifestPath}".`,
      'Pass valid JSON written for this review.'
    )
  );
  const materialized = readJsonFile(
    bundlesPath,
    `Could not read materialized bundle list "${bundlesPath}".`,
    'Pass valid JSON written by build-review-bundles.ts.'
  );
  const result = verifyMaterializedReviewBundles(manifest, materialized);

  writeLine(
    `verified ${result.hunks} reviewable hunks across ${result.bundles} materialized bundles`
  );
} catch (error) {
  fail(
    `Could not verify review bundles: ${errorMessage(error)}`,
    'Rebuild the bundle files from the pinned review input before launching reviewers.'
  );
}
