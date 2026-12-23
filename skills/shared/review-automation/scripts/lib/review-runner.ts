import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { MAX_BUFFER_BYTES, writeLine } from './review-io.ts';

const USAGE_ERROR = 2;
type AgentRun = (args: string[], input?: string) => SpawnSyncReturns<string>;
type Reviewer = {
  command: string;
  host: string;
  usage: string;
  listArgs: string[];
  listFailure: (list: SpawnSyncReturns<string>) => string;
  resolveModel: (output: string, model: string) => string | undefined;
  unavailableModel: (model: string) => string;
  preflight?: (run: AgentRun, resolvedModel: string, model: string) => string | undefined;
  reviewArgs: (model: string, cwd: string, promptPath: string) => string[];
};

export function runReviewer({
  command,
  host,
  usage,
  listArgs,
  listFailure,
  resolveModel,
  unavailableModel,
  preflight,
  reviewArgs
}: Reviewer) {
  const [, , model, promptPath, resultPath, codeRoot] = process.argv;
  if (!model || !promptPath || !resultPath || !codeRoot) {
    console.error(usage);
    process.exit(USAGE_ERROR);
  }

  const cwd = resolve(codeRoot);
  rmSync(resultPath, { force: true });
  const runAgent = (args: string[], input?: string) =>
    spawnSync(command, args, { cwd, encoding: 'utf8', input, maxBuffer: MAX_BUFFER_BYTES });
  const list = runAgent(listArgs);
  if (list.error || list.status !== 0) {
    console.error(listFailure(list));
    process.exit(1);
  }
  const resolvedModel = resolveModel(list.stdout, model);
  if (!resolvedModel) {
    console.error(unavailableModel(model));
    process.exit(1);
  }
  const preflightFailure = preflight?.(runAgent, resolvedModel, model);
  if (preflightFailure) {
    console.error(preflightFailure);
    process.exit(1);
  }

  const result = runAgent(reviewArgs(model, cwd, promptPath), readFileSync(promptPath, 'utf8'));
  if (result.error || result.status !== 0 || !result.stdout?.trim()) {
    console.error(
      result.error?.message || result.stderr || `${host} returned ${result.status} without findings`
    );
    process.exit(1);
  }
  writeFileSync(resultPath, result.stdout);
  writeLine(
    JSON.stringify({
      model,
      reviewerId: `${host.toLowerCase()}:${model}`,
      result: resolve(resultPath)
    })
  );
}
