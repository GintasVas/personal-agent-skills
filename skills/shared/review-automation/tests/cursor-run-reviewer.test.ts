import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import test from 'node:test';

import { record } from '../scripts/lib/review-automation.ts';

const script = resolve(import.meta.dirname, '../scripts/cursor-run-reviewer.ts');

void test('Cursor pins model, prompt and workspace', () => {
  const root = mkdtempSync(join(tmpdir(), 'cursor-reviewer-test-'));
  try {
    const bin = join(root, 'bin');
    const source = join(root, 'source');
    mkdirSync(bin);
    mkdirSync(source);
    const prompt = join(root, 'prompt.txt');
    const result = join(root, 'result.txt');
    const calls = join(root, 'calls.jsonl');
    writeFileSync(prompt, 'Reviewer model: mock-high\nRead only the supplied patch.');
    const stub = join(bin, 'cursor-agent');
    writeFileSync(
      stub,
      `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CALLS, JSON.stringify({ args, cwd: process.cwd() }) + '\\n');
if (args[0] === '--list-models') {
  if (process.env.FAIL_LIST) { process.stderr.write(process.env.REVIEW_STDERR || ''); process.exit(7); }
  console.log('Available models\\n\\nauto - Auto\\nmock-high - Mock High'); process.exit(0);
}
if (process.env.FAIL_REVIEW) { process.stderr.write(process.env.REVIEW_STDERR || ''); process.exit(1); }
if (process.env.EMPTY_REVIEW) process.exit(0);
console.log('reviewed:' + fs.readFileSync(0, 'utf8'));
`
    );
    chmodSync(stub, 0o755);
    const run = (model: string, extraEnv: Record<string, string> = {}) =>
      spawnSync(process.execPath, [script, model, prompt, result, source], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: calls, ...extraEnv }
      });
    const success = run('mock-high');
    assert.equal(success.status, 0, success.stderr);
    assert.equal(success.stderr, '');
    assert.equal(readFileSync(result, 'utf8'), `reviewed:${readFileSync(prompt, 'utf8')}\n`);
    assert.equal(
      success.stdout,
      `${JSON.stringify({ model: 'mock-high', reviewerId: 'cursor:mock-high', result })}\n`
    );
    const launched = readFileSync(calls, 'utf8')
      .trim()
      .split('\n')
      .map((line) => record(JSON.parse(line)));
    assert.deepEqual(launched[1].args, [
      '--print',
      '--mode',
      'ask',
      '--model',
      'mock-high',
      '--output-format',
      'text',
      '--workspace',
      source,
      '--add-dir',
      root
    ]);
    assert.equal(launched[1].args.includes('--trust'), false);
    assert.equal(launched[1].cwd, realpathSync(source));

    const unavailable = run('mock-unknown');
    assert.equal(unavailable.status, 1);
    assert.equal(unavailable.stderr, 'Unavailable explicit Cursor model: mock-unknown\n');
    assert.equal(existsSync(result), false);
    assert.equal(run('auto').stderr, 'Unavailable explicit Cursor model: auto\n');
    const failed = run('mock-high', { FAIL_REVIEW: '1' });
    assert.equal(failed.status, 1);
    assert.equal(failed.stderr, 'Cursor returned 1 without findings\n');
    assert.equal(existsSync(result), false);
    assert.equal(
      run('mock-high', { FAIL_REVIEW: '1', REVIEW_STDERR: 'trust needed' }).stderr,
      'trust needed\n'
    );
    const empty = run('mock-high', { EMPTY_REVIEW: '1' });
    assert.equal(empty.status, 1);
    assert.equal(empty.stderr, 'Cursor returned 0 without findings\n');
    writeFileSync(result, 'stale findings');
    const failedList = run('mock-high', { FAIL_LIST: '1' });
    assert.equal(failedList.status, 1);
    assert.equal(failedList.stderr, 'Cursor model list failed\n');
    assert.equal(existsSync(result), false);
    assert.equal(
      run('mock-high', { FAIL_LIST: '1', REVIEW_STDERR: 'models unavailable' }).stderr,
      'models unavailable\n'
    );
    const usage = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    assert.equal(usage.status, 2);
    assert.equal(
      usage.stderr,
      'Usage: cursor-run-reviewer.ts <model> <prompt-file> <result-file> <code-root>\n'
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
