import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

import {
  fail,
  isRecord,
  isRecordList,
  readJsonFile,
  record,
  run,
  runGit,
  sha256,
  text,
  type JsonValue
} from './review-io.ts';
export * from './review-io.ts';
export * from './review-diff.ts';
export * from './review-runner.ts';
const STALE_REVIEW_INPUT_MS = 86_400_000;
const REVIEW_INPUT_PREFIX = 'review-';
const REVIEW_INPUT_MARKER = '.agent-review-input';
const REVIEW_INPUT_MARKER_CONTENT = 'agent-review-input\n';
const REVIEW_INPUT_REF_ROOT = 'refs/agent-review-input';
type PullRequest = ReturnType<typeof getPullRequest>;
type Comparison = ReturnType<typeof pullRequestComparison>;
type ReviewSource = ReturnType<typeof reviewSourceLocation>;
type ReviewManifest = ReturnType<typeof parseReviewManifest>;

export function getPullRequest(reference: string) {
  const pr = record(
    JSON.parse(
      run({
        command: 'gh',
        argumentsList: [
          'pr',
          'view',
          reference,
          '--json',
          'number,baseRefName,baseRefOid,headRefName,headRefOid,url'
        ]
      })
    )
  );
  if (typeof pr.number !== 'number')
    throw new Error('gh pr view did not return a pull request number');
  return {
    number: pr.number,
    url: text(pr.url),
    baseRefName: text(pr.baseRefName),
    baseRefOid: text(pr.baseRefOid),
    headRefName: text(pr.headRefName),
    headRefOid: text(pr.headRefOid)
  };
}

export function pullRequestRepository(url: string) {
  const segments = new URL(url).pathname.split('/').filter(Boolean);

  const [, , resource, number] = segments;
  if (!number || resource !== 'pull') {
    throw new Error(`Could not determine repository from PR URL "${url}".`);
  }

  return `${segments[0]}/${segments[1]}`;
}

export function pullRequestRepositoryUrl(url: string) {
  return `${new URL(url).origin}/${pullRequestRepository(url)}.git`;
}

export function pullRequestComparison(pullRequest: PullRequest) {
  return {
    base: {
      name: pullRequest.baseRefName,
      oid: pullRequest.baseRefOid
    },
    head: {
      name: pullRequest.headRefName,
      oid: pullRequest.headRefOid
    },
    schemaVersion: 1
  };
}

export function samePullRequestComparison(first: Comparison, second: Comparison) {
  return (
    first?.base?.name === second?.base?.name &&
    first?.base?.oid === second?.base?.oid &&
    first?.head?.name === second?.head?.name &&
    first?.head?.oid === second?.head?.oid
  );
}

function reviewSourceLocation(directory: string) {
  const prefix = `${REVIEW_INPUT_REF_ROOT}/${basename(directory)}`;

  return {
    temporaryBaseRef: `${prefix}/base`,
    temporaryRef: `${prefix}/head`,
    verifyBaseRef: `${prefix}/verify-base`,
    verifyHeadRef: `${prefix}/verify-head`,
    worktreePath: join(directory, 'source')
  };
}

function resolveCommit(repositoryRoot: string, ref: string) {
  return runGit(['-C', repositoryRoot, 'rev-parse', `${ref}^{commit}`]).trim();
}

function deleteRef(repositoryRoot: string, ref: string) {
  runGit(['-C', repositoryRoot, 'update-ref', '-d', ref], [0, 1]);
}

// GitHub refreshes baseRefOid lazily after the base branch moves, so the
// fetched branch tip defines the PR diff base, as it does in GitHub's own diff.
function fetchPullRequestRefs(
  repositoryRoot: string,
  pullRequest: PullRequest,
  { baseRef, headRef }: { baseRef: string; headRef: string }
) {
  runGit([
    '-C',
    repositoryRoot,
    'fetch',
    '--no-tags',
    pullRequestRepositoryUrl(pullRequest.url),
    `refs/pull/${pullRequest.number}/head:${headRef}`,
    `refs/heads/${pullRequest.baseRefName}:${baseRef}`
  ]);

  const fetchedHead = resolveCommit(repositoryRoot, headRef);

  if (fetchedHead !== pullRequest.headRefOid) {
    throw new Error(`fetched PR head ${fetchedHead} does not match ${pullRequest.headRefOid}`);
  }

  return resolveCommit(repositoryRoot, baseRef);
}

export function createReviewSource(
  repositoryRoot: string,
  directory: string,
  pullRequest: PullRequest
) {
  const repositoryUrl = pullRequestRepositoryUrl(pullRequest.url);
  const source = { repositoryUrl, ...reviewSourceLocation(directory) };

  try {
    const baseRefOid = fetchPullRequestRefs(repositoryRoot, pullRequest, {
      baseRef: source.temporaryBaseRef,
      headRef: source.temporaryRef
    });

    runGit([
      '-C',
      repositoryRoot,
      'worktree',
      'add',
      '--detach',
      source.worktreePath,
      source.temporaryRef
    ]);

    return { baseRefOid, source };
  } catch (error) {
    removeReviewSource(repositoryRoot, source);
    throw error;
  }
}

export function parseReviewManifest(value: JsonValue) {
  const manifest = record(value);
  const source = record(manifest.source);
  const comparison = record(manifest.comparison);
  const head = record(comparison.head);
  if (!isRecordList(manifest.files)) throw new Error('Expected a review manifest with files.');
  return {
    files: manifest.files.map((file) => ({ path: text(file.path) })),
    source: { worktreePath: text(source.worktreePath), temporaryRef: text(source.temporaryRef) },
    pullRequest: { url: text(record(manifest.pullRequest).url) },
    comparison: {
      base: { name: text(record(comparison.base).name) },
      head: { name: text(head.name), oid: text(head.oid) }
    },
    patchDigest: text(manifest.patchDigest)
  };
}

function compareWithCurrentPullRequest(
  repositoryRoot: string,
  manifest: ReviewManifest,
  current: PullRequest
) {
  const location = reviewSourceLocation(dirname(resolve(manifest.source.worktreePath)));
  const refs = {
    baseRef: location.verifyBaseRef,
    headRef: location.verifyHeadRef
  };

  try {
    deleteRef(repositoryRoot, refs.baseRef);
    deleteRef(repositoryRoot, refs.headRef);
    const baseRefOid = fetchPullRequestRefs(repositoryRoot, current, refs);
    const patch = createReviewPatch(repositoryRoot, {
      temporaryBaseRef: refs.baseRef,
      temporaryRef: refs.headRef
    });
    const patchPaths = new Set(manifest.files.map((file) => file.path));
    const contextChanges =
      current.headRefOid === manifest.comparison.head.oid
        ? []
        : runGit([
            '-C',
            repositoryRoot,
            'diff',
            '--name-only',
            manifest.source.temporaryRef,
            refs.headRef
          ])
            .split('\n')
            .filter((path) => path !== '' && !patchPaths.has(path));

    return {
      baseRefOid,
      contextChanges,
      patch,
      patchDigest: sha256(patch)
    };
  } finally {
    deleteRef(repositoryRoot, refs.baseRef);
    deleteRef(repositoryRoot, refs.headRef);
  }
}

export function verifiedReviewInput(
  repositoryRoot: string,
  manifest: ReviewManifest,
  current: PullRequest
) {
  const stale = `PR #${current.number} no longer matches the pinned review input.`;
  if (
    current.url !== manifest.pullRequest.url ||
    current.baseRefName !== manifest.comparison.base.name ||
    current.headRefName !== manifest.comparison.head.name
  ) {
    throw new Error(stale);
  }

  const comparison = compareWithCurrentPullRequest(repositoryRoot, manifest, current);
  if (comparison.patchDigest !== manifest.patchDigest) {
    throw new Error(stale);
  }
  return comparison;
}

export function createReviewPatch(
  repositoryRoot: string,
  source: Pick<ReviewSource, 'temporaryRef' | 'temporaryBaseRef'>,
  { namesOnly = false } = {}
) {
  if (!source?.temporaryBaseRef || !source?.temporaryRef) {
    throw new Error('review source is missing its pinned base or head ref');
  }

  return runGit([
    '-C',
    repositoryRoot,
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    ...(namesOnly ? ['--name-only', '-z'] : ['--binary', '--full-index']),
    `${source.temporaryBaseRef}...${source.temporaryRef}`
  ]);
}

export function removeReviewSource(repositoryRoot: string, source: ReviewSource) {
  if (!source?.worktreePath || !source?.temporaryRef) {
    return;
  }

  if (registeredWorktreePaths(repositoryRoot).includes(source.worktreePath)) {
    runGit(['-C', repositoryRoot, 'worktree', 'remove', '--force', source.worktreePath]);
  }

  for (const ref of [
    source.temporaryRef,
    source.temporaryBaseRef,
    source.verifyHeadRef,
    source.verifyBaseRef
  ]) {
    if (ref) {
      deleteRef(repositoryRoot, ref);
    }
  }
  runGit(['-C', repositoryRoot, 'worktree', 'prune']);
}

function registeredWorktreePaths(repositoryRoot: string) {
  return runGit(['-C', repositoryRoot, 'worktree', 'list', '--porcelain'])
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length));
}

export function reviewInputRoot(repositoryRoot: string) {
  return join(repositoryRoot, '.tmp');
}

export function createReviewInputDirectory(repositoryRoot: string) {
  const root = reviewInputRoot(repositoryRoot);
  mkdirSync(root, { recursive: true });
  pruneStaleReviewInputs(repositoryRoot);
  const directory = mkdtempSync(join(root, REVIEW_INPUT_PREFIX));
  markReviewInput(directory);
  return directory;
}

export function markReviewInput(directory: string) {
  writeFileSync(join(directory, REVIEW_INPUT_MARKER), REVIEW_INPUT_MARKER_CONTENT, 'utf8');
}

function isMarkedReviewInput(directory: string) {
  const markerPath = join(directory, REVIEW_INPUT_MARKER);
  return existsSync(markerPath) && readFileSync(markerPath, 'utf8') === REVIEW_INPUT_MARKER_CONTENT;
}

export function removeReviewInputDirectory(targetDirectory: string) {
  if (!existsSync(targetDirectory)) {
    return;
  }

  const temporaryRoot = dirname(targetDirectory);
  const repositoryRoot = resolve(
    runGit(['-C', dirname(temporaryRoot), 'rev-parse', '--show-toplevel']).trim()
  );

  if (
    basename(temporaryRoot) !== '.tmp' ||
    temporaryRoot !== resolve(reviewInputRoot(repositoryRoot)) ||
    !isChildPath(temporaryRoot, targetDirectory)
  ) {
    throw new Error(`"${targetDirectory}" is not a child of "${temporaryRoot}".`);
  }

  if (!isMarkedReviewInput(targetDirectory)) {
    throw new Error(`"${targetDirectory}" is not a marked review input directory.`);
  }

  const expectedSource = reviewSourceLocation(targetDirectory);
  const manifestPath = join(targetDirectory, 'manifest.json');
  let source;

  if (existsSync(manifestPath)) {
    const manifest = record(JSON.parse(readFileSync(manifestPath, 'utf8')));

    if (manifest.source != null) {
      if (
        !isRecord(manifest.source) ||
        manifest.source.temporaryRef !== expectedSource.temporaryRef ||
        typeof manifest.source.worktreePath !== 'string' ||
        resolve(manifest.source.worktreePath) !== expectedSource.worktreePath
      ) {
        throw new Error(`"${targetDirectory}" has an unexpected review source.`);
      }

      source = expectedSource;
    }
  } else if (existsSync(expectedSource.worktreePath)) {
    source = expectedSource;
  }

  if (source) {
    removeReviewSource(repositoryRoot, source);
  }
  rmSync(targetDirectory, { force: true, recursive: true });
}

// Interrupted runs never reach cleanup, so every new review input first
// removes marked inputs older than STALE_REVIEW_INPUT_MS and orphaned refs.
export function pruneStaleReviewInputs(repositoryRoot: string, now = Date.now()) {
  const root = resolve(reviewInputRoot(repositoryRoot));
  const removed: string[] = [];

  if (!existsSync(root)) {
    return removed;
  }

  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const directory = join(root, entry.name);

    if (
      !entry.isDirectory() ||
      !entry.name.startsWith(REVIEW_INPUT_PREFIX) ||
      !isMarkedReviewInput(directory) ||
      now - statSync(join(directory, REVIEW_INPUT_MARKER)).mtimeMs < STALE_REVIEW_INPUT_MS
    ) {
      continue;
    }

    try {
      removeReviewInputDirectory(directory);
      removed.push(directory);
    } catch {
      continue;
    }
  }

  const refs = runGit([
    '-C',
    repositoryRoot,
    'for-each-ref',
    '--format=%(refname)',
    `${REVIEW_INPUT_REF_ROOT}/`
  ]);
  // Linked worktrees share refs, so a ref is orphaned only when no worktree
  // still holds its review input directory.
  const inputRoots = [repositoryRoot, ...registeredWorktreePaths(repositoryRoot)].map(
    reviewInputRoot
  );

  for (const ref of refs.split('\n').filter(Boolean)) {
    const directoryName = ref.slice(REVIEW_INPUT_REF_ROOT.length + 1).split('/')[0];

    if (!inputRoots.some((inputRoot) => existsSync(join(inputRoot, directoryName)))) {
      deleteRef(repositoryRoot, ref);
    }
  }

  runGit(['-C', repositoryRoot, 'worktree', 'prune']);
  return removed;
}

export function isChildPath(parent: string, path: string) {
  const childPath = relative(resolve(parent), resolve(path));
  return Boolean(childPath) && !childPath.startsWith('..') && !isAbsolute(childPath);
}

export function readInlineCommentInput(path: string) {
  const source = path === '-' ? 0 : path;
  const input = readJsonFile(
    source,
    path === '-' ? 'Could not parse standard input as JSON.' : `Could not parse "${path}" as JSON.`,
    'Provide an object with selectedModels and a non-empty comments array.'
  );

  if (
    !isRecord(input) ||
    !Array.isArray(input.selectedModels) ||
    !isRecordList(input.comments) ||
    input.comments.length === 0
  ) {
    fail(
      'The comment input must contain selectedModels and a non-empty comments array.',
      'Provide the selected model order and the approved findings.'
    );
  }

  if (
    input.skill !== undefined &&
    input.skill !== 'review-pr' &&
    input.skill !== 'simplify-code' &&
    input.skill !== 'spec-audit-pr'
  ) {
    fail('Unknown review skill.', 'Use review-pr, simplify-code or spec-audit-pr.');
  }

  return {
    comments: input.comments,
    selectedModels: input.selectedModels,
    codeReview: input.skill === 'review-pr' || input.skill === 'simplify-code'
  };
}
