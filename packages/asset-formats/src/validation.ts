import { ContractDecodeError, string } from "@clockgrove/client";

// The decoding helpers the asset formats share: the ones the engine's client SDK publishes, and the
// one it does not export (utcTimestamp), copied here. The formats belong to this repository and never
// import an engine-internal module.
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
