import { CLIENT_RESULT_CODES } from "@clockgrove/client";

const CLIENT_REFUSALS: Readonly<Record<string, string>> = {
  [CLIENT_RESULT_CODES.notSignedIn]: "sign in to do this",
  [CLIENT_RESULT_CODES.runtimeUnavailable]: "the world did not answer; try again",
  [CLIENT_RESULT_CODES.invalidAnswer]: "the world's answer could not be read",
};

/**
 * A refusal as the shell words it. The SDK's own result codes (`CLIENT_RESULT_CODES`:
 * `not_signed_in`, `runtime_unavailable`, `invalid_answer`) are worded here; any other code is the
 * server's own, shown as it sent it. The shell invents no code of its own.
 */
export function refusalText(code: string): string {
  return CLIENT_REFUSALS[code] ?? code;
}
