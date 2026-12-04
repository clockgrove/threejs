import type { CredentialProvider } from "@clockgrove/client";

/**
 * The game's sign-in as this client sees it: one credential provider, a function that returns a
 * fresh token from one of the world's trusted issuers, which the client hands to `@clockgrove/client`
 * for every scene connection and HTTP request and never keeps; and a way to sign the player out. The
 * game supplies it; the client signs nobody in itself.
 */
export interface GameSignIn {
  /** A fresh token each call; rejects while nobody is signed in. */
  readonly credential: CredentialProvider;
  /** Drops the player's credential: the provider gives no token until the game signs in again. */
  signOut(): void;
}

/** The dev shell's sign-in: a token pasted into its field, such as a local world's ready-line credential. */
export interface TokenSignIn extends GameSignIn {
  /** Keeps `token` in memory only, replacing any earlier one. */
  enter(token: string): void;
  readonly signedIn: () => boolean;
}

/**
 * A pasted token kept in memory only: never written to storage, a cookie or the URL, and dropped on
 * sign-out. The provider returns it as long as it is held.
 */
export function tokenSignIn(): TokenSignIn {
  let token: string | undefined;
  return {
    credential: async () => {
      if (token === undefined) throw new Error("not signed in");
      return token;
    },
    enter(value) {
      const trimmed = value.trim();
      token = trimmed === "" ? undefined : trimmed;
    },
    signOut() {
      token = undefined;
    },
    signedIn: () => token !== undefined,
  };
}
