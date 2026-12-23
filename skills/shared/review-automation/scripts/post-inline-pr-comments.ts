#!/usr/bin/env node
import { realpathSync } from 'node:fs';

import type { JsonObject, JsonValue } from './lib/review-automation.ts';
import {
  errorMessage,
  writeLine,
  fail,
  findingDigest,
  getPullRequest,
  hasInlineLocation,
  isGeneralComment,
  parseReviewLineMap,
  parseReviewManifest,
  record,
  text,
  pullRequestRepository,
  readInlineCommentInput,
  readJsonFile,
  run,
  runGit,
  validateInlineComments,
  verifiedReviewInput
} from './lib/review-automation.ts';

const FINDING_MARKER = /<!-- agent-finding:([0-9a-f]{12}) -->/g;

type PullRequest = ReturnType<typeof getPullRequest>;
type Manifest = ReturnType<typeof parseReviewManifest>;
type PostingInput = ReturnType<typeof readInlineCommentInput> & {
  expectedHeadRefOid: string;
  manifest: Manifest;
  reference: string;
};
type InlineComment = { body: string; path: string; line: number; side: string };
type ReviewPayload = { body: string; commit_id: string; event: string; comments: InlineComment[] };
type Dependencies = typeof defaultDependencies & {
  onPosted?: (url: string) => void;
  onSkipped?: (url: string) => void;
};

function postGitHubJson(endpoint: string, payload: ReviewPayload | { body: string }) {
  return record(
    JSON.parse(
      run({
        command: 'gh',
        argumentsList: ['api', '--method', 'POST', endpoint, '--input', '-'],
        input: JSON.stringify(payload)
      })
    )
  );
}

const defaultDependencies = {
  createReview(repository: string, pullRequestNumber: number, payload: ReviewPayload) {
    return postGitHubJson(`repos/${repository}/pulls/${pullRequestNumber}/reviews`, payload);
  },
  reviewCommentUrls(repository: string, pullRequestNumber: number, reviewId: number) {
    return run({
      command: 'gh',
      argumentsList: [
        'api',
        '--paginate',
        `repos/${repository}/pulls/${pullRequestNumber}/reviews/${reviewId}/comments`,
        '--jq',
        '.[].html_url'
      ]
    })
      .split('\n')
      .filter(Boolean);
  },
  createGeneralComment(repository: string, pullRequestNumber: number, payload: { body: string }) {
    return postGitHubJson(`repos/${repository}/issues/${pullRequestNumber}/comments`, payload);
  },
  listComments(repository: string, pullRequestNumber: number) {
    return ['pulls', 'issues'].flatMap((kind) =>
      run({
        command: 'gh',
        argumentsList: [
          'api',
          '--paginate',
          `repos/${repository}/${kind}/${pullRequestNumber}/comments`,
          '--jq',
          '.[] | {body, html_url}'
        ]
      })
        .split('\n')
        .filter(Boolean)
        .map((line) => record(JSON.parse(line)))
    );
  },
  getVerifiedPatch(pullRequest: PullRequest, manifest: Manifest) {
    const root = runGit(['rev-parse', '--show-toplevel']).trim();
    return verifiedReviewInput(root, manifest, pullRequest).patch;
  },
  getPullRequest
};

function validateModelSlugs(
  modelSlugs: JsonValue,
  fieldName: string
): asserts modelSlugs is string[] {
  if (
    !Array.isArray(modelSlugs) ||
    modelSlugs.length === 0 ||
    modelSlugs.some((model) => typeof model !== 'string' || model.length === 0) ||
    new Set(modelSlugs).size !== modelSlugs.length
  ) {
    throw new Error(`${fieldName} must be a non-empty array of unique model slugs`);
  }
}

export function withModelAttribution<T extends JsonObject>(
  comments: T[],
  selectedModels: JsonValue
) {
  validateModelSlugs(selectedModels, 'selectedModels');

  return comments.map((comment) => {
    const location = isGeneralComment(comment) ? comment.path : `${comment.path}:${comment.line}`;

    if (
      typeof comment.body === 'string' &&
      (/^Found by:/m.test(comment.body) || comment.body.includes('<!-- agent-finding:'))
    ) {
      throw new Error(
        `comment for ${location} must not include a Found by footer or finding marker`
      );
    }

    let foundBy;

    if (comment.tool !== undefined) {
      if (
        typeof comment.tool !== 'string' ||
        !/^[\w.-]+$/.test(comment.tool) ||
        comment.modelSlugs !== undefined
      ) {
        throw new Error(`tool for ${location} must be a script name and replaces modelSlugs`);
      }

      foundBy = [comment.tool];
    } else {
      const { modelSlugs } = comment;
      validateModelSlugs(modelSlugs, `modelSlugs for ${location}`);

      if (modelSlugs.some((model) => !selectedModels.includes(model))) {
        throw new Error(`modelSlugs for ${location} must be selected models`);
      }

      foundBy = selectedModels.filter((model) => modelSlugs.includes(model));
    }

    if (
      comment.findingKey !== undefined &&
      (typeof comment.findingKey !== 'string' || !comment.findingKey.trim())
    ) {
      throw new Error(`findingKey for ${location} must be a non-empty string`);
    }

    const key = comment.findingKey;
    const unverified =
      typeof comment.body === 'string' && comment.body.startsWith('**[Unverified]');
    const digest = key && findingDigest(unverified ? `unverified:${key}` : key);
    const file = isGeneralComment(comment) ? `\n\nFile: \`${comment.path}\`` : '';
    const marker = digest ? `\n\n<!-- agent-finding:${digest} -->` : '';
    return {
      ...comment,
      body: `${comment.body}${file}\n\nFound by: ${foundBy.map((name) => `\`${name}\``).join(', ')}${marker}`,
      digest
    };
  });
}

function postedFindings(dependencies: Dependencies, repository: string, pullRequestNumber: number) {
  const posted = new Map<string, string>();

  for (const { body, html_url: url } of dependencies.listComments(repository, pullRequestNumber)) {
    if (body == null) continue;
    for (const [, digest] of text(body).matchAll(FINDING_MARKER)) {
      posted.set(digest, text(url));
    }
  }

  return posted;
}

function postReview(
  {
    repository,
    pullRequest,
    comments
  }: { repository: string; pullRequest: PullRequest; comments: InlineComment[] },
  dependencies: Dependencies
) {
  const review = dependencies.createReview(repository, pullRequest.number, {
    body: 'Review findings',
    commit_id: pullRequest.headRefOid,
    event: 'COMMENT',
    comments: comments.map(({ body, path, line, side }) => ({ body, path, line, side }))
  });

  if (
    typeof review.id !== 'number' ||
    !Number.isSafeInteger(review.id) ||
    typeof review.html_url !== 'string' ||
    !review.html_url.includes('#pullrequestreview-')
  ) {
    throw new Error('GitHub did not return a submitted review. Check the PR before retrying.');
  }

  try {
    const urls = dependencies.reviewCommentUrls(repository, pullRequest.number, review.id);
    if (urls.length !== comments.length || urls.some((url) => !url.includes('#discussion_r'))) {
      throw new Error('GitHub did not return all inline comment URLs.');
    }
    for (const url of urls) {
      dependencies.onPosted?.(url);
    }
  } catch (error) {
    dependencies.onPosted?.(review.html_url);
    throw new Error(
      `GitHub submitted the review, but listing its comments failed: ${errorMessage(error)}`,
      {
        cause: error
      }
    );
  }
}

export function postInlineComments(
  { codeReview, comments, expectedHeadRefOid, manifest, reference, selectedModels }: PostingInput,
  dependencies: Dependencies = defaultDependencies
) {
  const pullRequest = dependencies.getPullRequest(reference);

  if (typeof pullRequest.url !== 'string') {
    throw new Error('gh pr view did not return the pull request URL');
  }

  if (pullRequest.headRefOid !== expectedHeadRefOid) {
    throw new Error(
      `Do not post stale findings. PR #${pullRequest.number} changed from ${expectedHeadRefOid} to ${pullRequest.headRefOid}`
    );
  }

  const repository = pullRequestRepository(pullRequest.url);
  const lineMap = parseReviewLineMap(dependencies.getVerifiedPatch(pullRequest, manifest));
  validateInlineComments(comments, lineMap, { codeReview });
  const attributedComments = withModelAttribution(comments, selectedModels);
  const posted = attributedComments.some((comment) => comment.digest)
    ? postedFindings(dependencies, repository, pullRequest.number)
    : new Map<string, string>();

  const seen = new Set<string>();
  const pending = attributedComments.filter((comment) => {
    const url = comment.digest ? posted.get(comment.digest) : undefined;
    if (url !== undefined) {
      dependencies.onSkipped?.(url);
      return false;
    }
    if (!comment.digest) return true;
    if (seen.has(comment.digest)) return false;
    seen.add(comment.digest);
    return true;
  });

  const inline = pending.filter(hasInlineLocation);
  if (inline.length > 0) {
    postReview({ repository, pullRequest, comments: inline }, dependencies);
  }

  for (const comment of pending.filter(isGeneralComment)) {
    const response = dependencies.createGeneralComment(repository, pullRequest.number, {
      body: comment.body
    });
    if (typeof response.html_url !== 'string' || !response.html_url.includes('#issuecomment-')) {
      throw new Error(`GitHub did not create a general comment for ${comment.path}`);
    }
    dependencies.onPosted?.(response.html_url);
  }
}

function main() {
  const [, , reference, expectedHeadRefOid, manifestPath, commentsPath] = process.argv;

  if (!reference || !expectedHeadRefOid || !manifestPath || !commentsPath) {
    fail(
      'Usage: post-inline-pr-comments.ts <PR> <headRefOid> <manifest.json> <comments.json|->.',
      'Pass the reviewed PR, its verified SHA, its manifest, and the approved findings.'
    );
  }

  try {
    const input = readInlineCommentInput(commentsPath);
    const manifest = parseReviewManifest(
      readJsonFile(
        manifestPath,
        'Could not read the pinned review manifest.',
        'Pass the manifest written by prepare.'
      )
    );
    postInlineComments(
      { ...input, expectedHeadRefOid, manifest, reference },
      {
        ...defaultDependencies,
        onPosted(url) {
          writeLine(url);
        },
        onSkipped(url) {
          writeLine(`alreadyPosted=${url}`);
        }
      }
    );
  } catch (error) {
    fail(
      `Could not finish posting PR comments: ${errorMessage(error)}`,
      'Check GitHub authentication, the pinned SHA, and every requested diff location and anchor.'
    );
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) {
  main();
}
