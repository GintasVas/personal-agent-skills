import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

export function writeLine(line: string) {
  process.stdout.write(`${line}\n`);
}
export type JsonObject = { [key: string]: JsonValue };
export type JsonValue = string | number | boolean | null | JsonObject | JsonValue[] | undefined;
const JSON_INDENT = 2;
export const MAX_BUFFER_BYTES = 67_108_864;

export function isRecord(value: JsonValue): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function record(value: JsonValue) {
  if (!isRecord(value)) throw new Error('Expected a JSON object.');
  return value;
}

export function isRecordList(value: JsonValue): value is JsonObject[] {
  return Array.isArray(value) && value.every(isRecord);
}

export function text(value: JsonValue) {
  if (typeof value !== 'string') throw new Error('Expected a string.');
  return value;
}

export function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

export function fail(message: string, fix: string): never {
  console.error(`ERROR: ${message}`);
  console.error(`FIX: ${fix}`);
  process.exit(1);
}

export function sha256(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex');
}

export function writeJsonFile<T>(path: string, value: T) {
  writeFileSync(path, serializeJson(value), 'utf8');
}

export function serializeJson<T>(value: T) {
  return `${JSON.stringify(value, null, JSON_INDENT)}\n`;
}

export function readJsonFile(path: string | number, message: string, fix: string): JsonValue {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    fail(message, fix);
  }
}

export function runGit(argumentsList: string[], acceptedStatuses?: number[]) {
  return run({ command: 'git', argumentsList, acceptedStatuses });
}

export function run({
  command,
  argumentsList,
  input,
  acceptedStatuses = [0]
}: {
  command: string;
  argumentsList: string[];
  input?: string;
  acceptedStatuses?: number[];
}) {
  const result = spawnSync(command, argumentsList, {
    encoding: 'utf8',
    input,
    maxBuffer: MAX_BUFFER_BYTES
  });

  if (result.error) {
    throw new Error(result.error.message);
  }

  if (result.status === null || !acceptedStatuses.includes(result.status)) {
    throw new Error(result.stderr.trim() || `${command} exited ${result.status}`);
  }

  return result.stdout;
}
