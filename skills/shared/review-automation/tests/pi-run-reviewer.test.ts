import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  rmSync,
  chmodSync,
  realpathSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import test from 'node:test';

import { record } from '../scripts/lib/review-automation.ts';

const script = resolve(import.meta.dirname, '../scripts/pi-run-reviewer.ts');

void test('Pi pins model, input and source, and fails closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'pi-reviewer-test-'));
  try {
    const bin = join(root, 'bin');
    const source = join(root, 'source');
    mkdirSync(bin);
    mkdirSync(source);
    const prompt = join(root, 'prompt.txt');
    const result = join(root, 'result.txt');
    const calls = join(root, 'calls.jsonl');
    writeFileSync(prompt, 'Reviewer model: mock/first:high\nRead only the supplied patch.');
    const stub = join(bin, 'pi');
    writeFileSync(
      stub,
      `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CALLS, JSON.stringify({ args, cwd: process.cwd() }) + '\\n');
if (args.includes('--list-models')) {
  if (process.env.FAIL_LIST) { process.stderr.write(process.env.REVIEW_STDERR || ''); process.exit(7); }
  console.log('provider  model            context  max-out  thinking  images\\n' +
    (args.includes('--no-extensions') ? 'mock      first            1M       128K     yes       yes' :
      'mock      extension        1M       128K     yes       yes'));
  process.exit(0);
}
if (args[0] === 'auth') { if (process.env.UNAUTHENTICATED) { process.stderr.write('provider auth details'); process.exit(1); } process.exit(0); }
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
    const success = run('mock/first:high');
    assert.equal(success.status, 0, success.stderr);
    assert.equal(success.stderr, '');
    assert.equal(readFileSync(result, 'utf8'), `reviewed:${readFileSync(prompt, 'utf8')}\n`);
    assert.equal(
      success.stdout,
      `${JSON.stringify({ model: 'mock/first:high', reviewerId: 'pi:mock/first:high', result })}\n`
    );
    const launched = readFileSync(calls, 'utf8')
      .trim()
      .split('\n')
      .map((line) => record(JSON.parse(line)));
    assert.deepEqual(launched[0].args, [
      '--no-approve',
      '--no-extensions',
      '--no-mcp',
      '--no-skills',
      '--list-models'
    ]);
    assert.deepEqual(launched[1].args, ['auth', 'check', '--model', 'mock/first']);
    assert.deepEqual(launched[2].args, [
      '--print',
      '--no-session',
      '--no-approve',
      '--no-extensions',
      '--no-mcp',
      '--no-skills',
      '--tools',
      'read,grep,find,ls',
      '--model',
      'mock/first:high'
    ]);
    assert.equal(launched[2].cwd, realpathSync(source));

    const unavailable = run('mock/other');
    assert.equal(unavailable.status, 1);
    assert.equal(unavailable.stderr, 'Unavailable Pi model: mock/other\n');
    assert.equal(existsSync(result), false);
    assert.equal(run('mock/extension').stderr, 'Unavailable Pi model: mock/extension\n');
    assert.equal(existsSync(result), false);
    const unauthenticated = run('mock/first', { UNAUTHENTICATED: '1' });
    assert.equal(unauthenticated.status, 1);
    assert.equal(unauthenticated.stderr, 'Pi model is not authenticated: mock/first\n');
    assert.equal(existsSync(result), false);
    const failed = run('mock/first', { FAIL_REVIEW: '1' });
    assert.equal(failed.status, 1);
    assert.equal(failed.stderr, 'Pi returned 1 without findings\n');
    assert.equal(existsSync(result), false);
    assert.equal(
      run('mock/first', { FAIL_REVIEW: '1', REVIEW_STDERR: 'provider failure' }).stderr,
      'provider failure\n'
    );
    const empty = run('mock/first', { EMPTY_REVIEW: '1' });
    assert.equal(empty.status, 1);
    assert.equal(empty.stderr, 'Pi returned 0 without findings\n');
    writeFileSync(result, 'stale findings');
    const failedList = run('mock/first', { FAIL_LIST: '1' });
    assert.equal(failedList.status, 1);
    assert.equal(failedList.stderr, '\n');
    assert.equal(existsSync(result), false);
    assert.equal(
      run('mock/first', { FAIL_LIST: '1', REVIEW_STDERR: 'models unavailable' }).stderr,
      'models unavailable\n'
    );
    const usage = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    assert.equal(usage.status, 2);
    assert.equal(
      usage.stderr,
      'Usage: pi-run-reviewer.ts <provider/model[:thinking]> <prompt-file> <result-file> <code-root>\n'
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
