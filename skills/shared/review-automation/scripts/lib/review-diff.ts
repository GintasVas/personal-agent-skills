import { isRecordList, sha256, type JsonObject } from './review-io.ts';
const DIGEST_LENGTH = 12;
const MIN_CANDIDATE_CONFIDENCE = 50;
const MIN_FINDING_CONFIDENCE = 75;
export const INLINE_COMMENT_HEADING =
  /^\*\*\[(P[0-2]|Question|Unverified)\] - [^:\n]+ - confidence (100|[1-9]?\d):\*\*\n\n\S/;

const LANGUAGE_BY_EXTENSION = new Map(
  Object.entries({
    js: 'JavaScript',
    jsx: 'JavaScript JSX',
    ts: 'TypeScript',
    tsx: 'TypeScript JSX',
    go: 'Go',
    py: 'Python',
    rb: 'Ruby',
    java: 'Java',
    kt: 'Kotlin',
    rs: 'Rust',
    sql: 'SQL',
    json: 'JSON',
    yml: 'YAML',
    yaml: 'YAML',
    md: 'Markdown',
    sh: 'Shell'
  })
);

type Hunk = {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  section: string;
};
type DiffLine = { line: string; path: string };
type DiffVisitor = {
  onFile?: (file: { path: string }, line: string) => void;
  onHunk?: (hunk: Hunk, line: string) => void;
  onFileLine?: (line: DiffLine) => void;
  onHunkLine?: (line: DiffLine) => void;
};
type DiffFile = {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  hunks: Hunk[];
};
type ReviewFlags = { reviewable?: boolean; generated?: boolean; lockfile?: boolean };
type ReviewFile = ReviewFlags & { path: string; bundleCandidate: string; hunks: { id: string }[] };
type ReviewLocation = { anchor: string; kind: string; line: number; path: string; side: string };
function languageFor(path: string) {
  const extension = path.split('.').pop()?.toLowerCase() ?? '';
  return LANGUAGE_BY_EXTENSION.get(extension) ?? 'Other';
}

function isLockfile(path: string) {
  return /(^|\/)(?:[^/]*lock|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/i.test(path);
}

function isGenerated(path: string) {
  return /(^|\/)(?:dist|build|coverage|generated)(\/|$)|\.(?:gen|generated)\.[^.]+$/i.test(path);
}

export function classifyPath(path: string) {
  return {
    language: languageFor(path),
    generated: isGenerated(path),
    lockfile: isLockfile(path)
  };
}

export function isReviewableFile(file: ReviewFlags) {
  return file.reviewable ?? (!file.generated && !file.lockfile);
}

function riskFor(path: string) {
  if (
    /(^|\/)(?:migrations?|schema|auth|authorization|permissions?|deploy|deployment|workflows?)(\/|$)/i.test(
      path
    )
  ) {
    return 'high';
  }

  if (/(^|\/)(?:api|http|database|persistence|queue|worker|concurrency|error)(\/|$)/i.test(path)) {
    return 'medium';
  }

  return 'normal';
}

export function directoryCluster(path: string) {
  const segments = path.split('/');
  return segments.length === 1 ? '.' : segments.slice(0, -1).join('/');
}

export function walkUnifiedDiff(patch: string, visitor: DiffVisitor) {
  let path;
  let inHunk = false;

  for (const line of patch.split('\n')) {
    const header = line.match(/^diff --git a\/(.+) b\/(.+)$/);

    if (header) {
      [, , path] = header;
      inHunk = false;
      visitor.onFile?.({ path }, line);
      continue;
    }

    if (!path) {
      continue;
    }

    const hunk = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: ?(.*))?$/);

    if (hunk) {
      inHunk = true;
      const [, oldStart, oldLines, newStart, newLines, section] = hunk;
      visitor.onHunk?.(
        {
          oldStart: Number(oldStart),
          oldLines: Number(oldLines ?? 1),
          newStart: Number(newStart),
          newLines: Number(newLines ?? 1),
          section: section ?? ''
        },
        line
      );
      continue;
    }

    if (inHunk) {
      visitor.onHunkLine?.({ line, path });
    } else {
      visitor.onFileLine?.({ line, path });
    }
  }
}

export function parseReviewLineMap(patch: string) {
  const locations: ReviewLocation[] = [];
  let oldLine: number;
  let newLine: number;

  walkUnifiedDiff(patch, {
    onHunk(hunk) {
      oldLine = hunk.oldStart;
      newLine = hunk.newStart;
    },
    onHunkLine({ line, path }) {
      const anchor = line.slice(1);

      if (line.startsWith('+')) {
        locations.push({
          anchor,
          kind: 'addition',
          line: newLine,
          path,
          side: 'RIGHT'
        });
        newLine += 1;
      } else if (line.startsWith('-')) {
        locations.push({
          anchor,
          kind: 'deletion',
          line: oldLine,
          path,
          side: 'LEFT'
        });
        oldLine += 1;
      } else if (line.startsWith(' ')) {
        locations.push(
          {
            anchor,
            kind: 'context',
            line: oldLine,
            path,
            side: 'LEFT'
          },
          {
            anchor,
            kind: 'context',
            line: newLine,
            path,
            side: 'RIGHT'
          }
        );
        oldLine += 1;
        newLine += 1;
      }
    }
  });

  return { locations, schemaVersion: 1 };
}

function reviewLocationKey({ line, path, side }: Pick<ReviewLocation, 'line' | 'path' | 'side'>) {
  return `${path}:${side}:${line}`;
}

export function isGeneralComment(comment: JsonObject) {
  return comment?.anchor === 'none';
}

// Must match finding_id in spec-audit-pr's audit_structure.py so posted
// markers and structural report IDs share one digest.
export function findingDigest(findingKey: string) {
  return sha256(findingKey.trim().split(/\s+/).join(' ').toLowerCase()).slice(0, DIGEST_LENGTH);
}

type ValidComment = { path: string; body: string; anchor: string };
type InlineLocation = { line: number; side: string };

export function hasInlineLocation<T extends JsonObject>(comment: T): comment is T & InlineLocation {
  return (
    !isGeneralComment(comment) &&
    typeof comment.line === 'number' &&
    Number.isInteger(comment.line) &&
    (comment.side === 'LEFT' || comment.side === 'RIGHT')
  );
}

export function validateInlineComments<T extends JsonObject>(
  comments: T[],
  lineMap: ReturnType<typeof parseReviewLineMap>,
  { codeReview = false } = {}
): asserts comments is (T & ValidComment)[] {
  if (!isRecordList(comments) || comments.length === 0) {
    throw new Error('the comment input must contain a non-empty JSON array');
  }

  const locations = new Map(
    (lineMap?.locations ?? []).map((location) => [reviewLocationKey(location), location])
  );

  for (const comment of comments) {
    const { path } = comment;
    const general = isGeneralComment(comment);
    const inline = hasInlineLocation(comment);

    if (
      typeof path !== 'string' ||
      typeof comment.anchor !== 'string' ||
      typeof comment.body !== 'string' ||
      (!general && !inline)
    ) {
      throw new Error(
        'every comment needs string path, anchor, and body fields; inline comments also need an integer line and LEFT or RIGHT side, and general comments use anchor "none"'
      );
    }

    const body = codeReview ? comment.body.replaceAll(/ *\r?\n/g, '\n') : comment.body;
    const heading = body.match(INLINE_COMMENT_HEADING);
    if (!heading) {
      throw new Error(
        `comment for ${comment.path}:${comment.line} must start with bold severity and confidence`
      );
    }

    const [, kind, score] = heading;
    const confidence = Number(score);
    const unverified = kind === 'Unverified';
    if (codeReview) {
      if (!inline || unverified || kind === 'Question') {
        throw new Error('Code reviews require an inline P0, P1 or P2 finding.');
      }
    } else if (unverified) {
      if (confidence < MIN_CANDIDATE_CONFIDENCE || confidence >= MIN_FINDING_CONFIDENCE) {
        throw new Error(
          `Unverified candidates need confidence ${MIN_CANDIDATE_CONFIDENCE}-${MIN_FINDING_CONFIDENCE - 1}.`
        );
      }
      const [, , firstBodyLine] = comment.body.split('\n');
      if (!/^Needs verification: \S/.test(firstBodyLine)) {
        throw new Error('Unverified candidates must name the missing evidence.');
      }
      if (general) {
        throw new Error('Unverified comments need a changed line.');
      }
    } else if (confidence < MIN_FINDING_CONFIDENCE) {
      throw new Error(
        `Findings and questions need confidence of at least ${MIN_FINDING_CONFIDENCE}.`
      );
    }

    if (/\blines?\s+\d+\b/i.test(comment.body)) {
      throw new Error(
        `comment for ${comment.path}:${comment.line} must not cite source line numbers in its body`
      );
    }

    if (!inline) {
      continue;
    }

    const location = locations.get(
      reviewLocationKey({ line: comment.line, path, side: comment.side })
    );

    if (!location) {
      throw new Error(
        `${comment.path}:${comment.line} is not present on the ${comment.side} side of the pinned diff`
      );
    }

    if ((codeReview || unverified) && location.kind === 'context') {
      throw new Error('Code reviews and unverified comments need a changed line.');
    }

    if (comment.anchor !== location.anchor) {
      throw new Error(
        `${comment.path}:${comment.line} anchor does not match the ${comment.side} side of the pinned diff`
      );
    }
  }
}

export function parsePatch(patch: string) {
  const files: DiffFile[] = [];
  let file: DiffFile;

  walkUnifiedDiff(patch, {
    onFile({ path }) {
      file = {
        path,
        status: 'modified',
        additions: 0,
        deletions: 0,
        hunks: []
      };
      files.push(file);
    },
    onFileLine({ line }) {
      if (line.startsWith('new file mode ')) {
        file.status = 'added';
      } else if (line.startsWith('deleted file mode ')) {
        file.status = 'deleted';
      }
    },
    onHunk(hunk) {
      file.hunks.push(hunk);
    },
    onHunkLine({ line }) {
      if (line.startsWith('+')) {
        file.additions += 1;
      } else if (line.startsWith('-')) {
        file.deletions += 1;
      }
    }
  });

  return files.map((entry) => {
    const classification = classifyPath(entry.path);

    return {
      ...entry,
      hunks: entry.hunks.map((hunk, index) => ({
        id: `${entry.path}#${index + 1}`,
        ...hunk
      })),
      ...classification,
      risk: riskFor(entry.path),
      bundleCandidate: directoryCluster(entry.path),
      reviewable:
        classification.language === 'Markdown' ||
        (!classification.generated && !classification.lockfile)
    };
  });
}

export function bundleSkeleton(manifest: { files: ReviewFile[] }, groupRoots: string[] = []) {
  const bundles = new Map<string, { name: string; hunkIds: string[] }>();

  for (const file of manifest.files.filter(isReviewableFile)) {
    const root = groupRoots.find((path) => file.path.startsWith(`${path}/`));
    const name = root
      ? `${root}/${file.path.slice(root.length + 1).split('/')[0]}`
      : file.bundleCandidate;
    const bundle: { name: string; hunkIds: string[] } = bundles.get(name) ?? { name, hunkIds: [] };
    bundle.hunkIds.push(...file.hunks.map((hunk) => hunk.id));
    bundles.set(name, bundle);
  }

  return { bundles: [...bundles.values()] };
}
