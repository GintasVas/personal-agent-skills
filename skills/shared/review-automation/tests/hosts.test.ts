import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

void test('shared host guidance preserves model selection and delegation boundaries', () => {
  const required = {
    pi: [
      'pi-run-reviewer.ts',
      'cursor-run-reviewer.ts',
      'Cursor Agent model `claude-opus-5-6-high`',
      'cursor-agent --workspace "$source" --list-models',
      'Never add `--trust` automatically.'
    ],
    'cursor-cli': [
      'cursor-run-reviewer.ts',
      'cursor-agent --workspace "$source" --list-models',
      'Never add `--trust` automatically.'
    ],
    'cursor-desktop': [
      'Do not invoke `cursor-agent` or `cursor-run-reviewer.ts` from the desktop GUI.',
      'native model-pinned subagent mechanism',
      'invoke `AskQuestion`'
    ],
    other: [
      'models to use before any other tool use.',
      'reviewer or subagent mechanism',
      "host's model picker",
      'Otherwise,',
      'comma-separated exact slugs'
    ]
  };
  for (const [host, snippets] of Object.entries(required)) {
    const content = readFileSync(new URL(`../hosts/${host}.md`, import.meta.url), 'utf8');
    for (const snippet of snippets) assert.ok(content.includes(snippet), `${host}: ${snippet}`);
    if (host !== 'cursor-desktop') assert.ok(!content.includes('AskQuestion'), host);
  }
});
