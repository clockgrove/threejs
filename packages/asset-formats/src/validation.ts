import {
  ContractDecodeError,
  exactKeys,
  nonNegativeInteger,
  record,
  string,
} from "@clockgrove/client";

// The decoding helpers the asset formats share: the ones the engine's client SDK publishes, and the
// ones it does not export, written here. The formats belong to this repository and never import an
// engine-internal module.
export {
  array,
  ContractDecodeError,
  exactKeys,
  integer,
  literal,
  literalVersion,
  nonNegativeInteger,
  optional,
  record,
  string,
} from "@clockgrove/client";

export function utcTimestamp(value: unknown, path: string): string {
  const text = string(value, path);
  const seconds = text.slice(0, 19);
  const instant = Date.parse(`${seconds}Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/u.test(text) ||
    Number.isNaN(instant) ||
    new Date(instant).toISOString().slice(0, 19) !== seconds
  )
    throw new ContractDecodeError(path, "expected an RFC 3339 UTC timestamp");
  return text;
}

export function nullable<T>(
  value: unknown,
  path: string,
  decode: (v: unknown, p: string) => T,
): T | null {
  return value === null ? null : decode(value, path);
}
export function pattern(value: unknown, expression: RegExp, path: string, what: string): string {
  const decoded = string(value, path);
  if (!expression.test(decoded)) throw new ContractDecodeError(path, `expected ${what}`);
  return decoded;
}
export const KEBAB_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
export function kebabId(value: unknown, path: string): string {
  return pattern(value, KEBAB_ID, path, "a kebab-case id");
}
export function sha256(value: unknown, path: string): string {
  return pattern(value, /^[0-9a-f]{64}$/u, path, "a lowercase SHA-256");
}
/** Any string, the empty one included. */
export function text(value: unknown, path: string): string {
  if (typeof value !== "string") throw new ContractDecodeError(path, "expected a string");
  return value;
}
export function finite(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new ContractDecodeError(path, "expected a finite number");
  return value;
}
export function positive(value: unknown, path: string): number {
  const result = finite(value, path);
  if (result <= 0) throw new ContractDecodeError(path, "expected a positive number");
  return result;
}
export function positiveInteger(value: unknown, path: string): number {
  const result = nonNegativeInteger(value, path);
  if (result === 0) throw new ContractDecodeError(path, "expected a positive integer");
  return result;
}
export function boolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") throw new ContractDecodeError(path, "expected a boolean");
  return value;
}
/** A repository-relative path with no empty, `.` or `..` segment. */
export function relativePath(value: unknown, path: string): string {
  const result = string(value, path);
  if (
    !/^[a-zA-Z0-9_./-]+$/u.test(result) ||
    result.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new ContractDecodeError(path, "expected a safe relative path");
  return result;
}
/** A record of `{x, y, w, h}`-style integer fields, exactly those keys. */
export function integerFields<K extends string>(
  value: unknown,
  keys: readonly K[],
  path: string,
  decode: (v: unknown, p: string) => number = nonNegativeInteger,
): Readonly<Record<K, number>> {
  const v = record(value, path);
  exactKeys(v, keys, [], path);
  return Object.freeze(
    Object.fromEntries(keys.map((key) => [key, decode(v[key], `${path}.${key}`)])),
  ) as Readonly<Record<K, number>>;
}
