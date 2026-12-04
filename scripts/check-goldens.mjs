// Refuses the fixture world's golden-capture approval unless its approver is one approvers.json
// recognises: a person it lists, or an agent citing a delegation it records. Run by `pnpm check`.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const approversFile = "approvers.json";
const capturesFile = "tests/visual/approved-captures.json";

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value) => typeof value === "string" && value.trim() !== "";

function fail(message) {
  console.error(message);
  process.exit(1);
}

// A missing approvers.json recognises nobody; a malformed one is refused.
function readApprovers() {
  const path = join(root, approversFile);
  if (!existsSync(path)) return { people: [], delegations: [] };
  const invalid = (detail) => fail(`APPROVERS_INVALID: ${approversFile}: ${detail}`);
  let json;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return invalid(error.message);
  }
  if (!isRecord(json) || !Array.isArray(json.people) || !Array.isArray(json.delegations))
    invalid("needs `people` and `delegations` arrays");
  json.people.forEach((person, index) => {
    if (!isRecord(person) || !text(person.login)) invalid(`people[${index}] needs a \`login\``);
  });
  const ids = new Set();
  json.delegations.forEach((delegation, index) => {
    if (
      !isRecord(delegation) ||
      !["id", "owner", "date", "grant"].every((key) => text(delegation[key]))
    )
      invalid(`delegations[${index}] needs \`id\`, \`owner\`, \`date\` and \`grant\``);
    if (ids.has(delegation.id)) invalid(`delegations[${index}] repeats id ${delegation.id}`);
    ids.add(delegation.id);
  });
  return json;
}

function approverRefusal(approver, registry) {
  if (!isRecord(approver) || (approver.kind !== "person" && approver.kind !== "agent"))
    return `GOLDEN_APPROVER_REQUIRED: ${capturesFile}: the approval names no approver; a reviewer name alone is not one`;
  if (approver.kind === "person") {
    const login = approver.login;
    if (!text(login) || login.endsWith("[bot]"))
      return `GOLDEN_REVIEWER_NOT_HUMAN: ${capturesFile}: approver ${JSON.stringify(login ?? null)} is not a person's login`;
    return registry.people.some((person) => person.login === login)
      ? null
      : `GOLDEN_APPROVER_UNRECOGNISED: ${capturesFile}: person ${JSON.stringify(login)} is not listed in ${approversFile}`;
  }
  const { agent, delegation } = approver;
  if (!text(agent))
    return `GOLDEN_APPROVER_REQUIRED: ${capturesFile}: the agent approval does not name the agent`;
  return text(delegation) && registry.delegations.some((d) => d.id === delegation)
    ? null
    : `GOLDEN_DELEGATION_UNRECOGNISED: ${capturesFile}: agent ${JSON.stringify(agent)} cites delegation ${JSON.stringify(delegation ?? null)}, which ${approversFile} does not record`;
}

const registry = readApprovers();
let captures;
try {
  captures = JSON.parse(readFileSync(join(root, capturesFile), "utf8"));
} catch (error) {
  fail(`GOLDEN_APPROVALS_INVALID: ${capturesFile}: ${error.message}`);
}
const refusal = approverRefusal(captures?.review?.approver, registry);
if (refusal !== null) fail(refusal);
