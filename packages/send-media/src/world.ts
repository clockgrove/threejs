// The world as this app reaches it: only its own guest tools, called through the chat app's
// connection. The player's `gameId` and `token` are the arguments of the tool call the app is shown
// for; they stay in one private field and go back to the same world as arguments, nowhere else.
import type { App } from "@modelcontextprotocol/ext-apps";

export type Kind = "photo" | "sound";
export type Fields = Record<string, unknown>;

/** The limits the send tools state for each kind. */
export const LIMIT_MIB: Record<Kind, number> = { photo: 25, sound: 10 };

/** The world's own words on what happens to a file; `version` is what a yes says yes to. */
export interface Notice {
  readonly version: string;
  readonly seenBy: string;
  readonly checkedBy: readonly { readonly service: string; readonly does: string }[];
  readonly deleting: string;
}

export interface Upload {
  readonly uploadId: string;
  readonly state: "checking" | "passed" | "refused" | "unchecked";
  readonly item?: string;
  readonly reason?: string;
}

/** Where a sent file stands, with what the world read in it once it passed. */
export interface Standing {
  readonly upload: Upload;
  readonly words?: string;
  readonly kept?: "file" | "words";
}

export interface Status {
  readonly notice: Notice;
  readonly uploads: readonly Upload[];
}

/** The world answered no; `message` is its own reason when it gave one. */
export class Refused extends Error {
  constructor(
    readonly code: string,
    reason: string | undefined,
  ) {
    super(reason ?? "The world said no, and gave no reason.");
  }
}

/** No answer of the world's came back: the chat app, or the way to the world, failed. */
export class Unanswered extends Error {}

const fields = (value: unknown): Fields | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : undefined;
const words = (value: unknown) => (typeof value === "string" && value ? value : undefined);

const refusal = (body: Fields) =>
  new Refused(String(body.error ?? body.code ?? ""), words(body.reason));

/** A tool's result, as the chat app hands it on. */
export interface Answer {
  readonly isError?: boolean | undefined;
  readonly structuredContent?: unknown;
  readonly content?: readonly unknown[] | undefined;
}

/** A tool result's own object, or the world's refusal thrown. */
export function answerOf(result: Answer): Fields {
  let body = fields(result.structuredContent);
  for (const part of body ? [] : (result.content ?? [])) {
    const text = fields(part)?.text;
    if (typeof text !== "string") continue;
    try {
      body = fields(JSON.parse(text));
    } catch {
      // Words for the model, not an answer.
    }
    if (body) break;
  }
  if (result.isError || body?.error !== undefined) throw refusal(body ?? {});
  if (!body) throw new Unanswered("The answer held nothing to read.");
  return body;
}

export function statusOf(body: Fields): Status {
  const notice = fields(body.notice);
  if (
    typeof notice?.version !== "string" ||
    typeof notice.seenBy !== "string" ||
    typeof notice.deleting !== "string" ||
    !Array.isArray(notice.checkedBy)
  )
    throw new Unanswered("The world gave no notice.");
  return {
    notice: notice as unknown as Notice,
    uploads: Array.isArray(body.uploads) ? (body.uploads as Upload[]) : [],
  };
}

function standingOf(body: Fields): Standing {
  if (typeof fields(body.upload)?.uploadId !== "string")
    throw new Unanswered("The answer named no upload.");
  return body as unknown as Standing;
}

/** The world waits up to 75 s for its check, so a send is given longer than the SDK's minute. */
const SEND_TIMEOUT_MS = 100_000;

/** What a player who has left waits for: nothing of theirs goes on. */
const never = () => new Promise<never>(() => {});

export class World {
  readonly #app: App;
  /** The one place the token is held; undefined once the app has left the player. */
  #player: { readonly gameId?: unknown; readonly token: string } | undefined;
  readonly #game: boolean;

  /** `args` are those of the tool call this app is shown for; undefined when they name no player. */
  static of(app: App, args: Fields | undefined): World | undefined {
    return typeof args?.token === "string" ? new World(app, args.token, args.gameId) : undefined;
  }

  private constructor(app: App, token: string, gameId: unknown) {
    this.#app = app;
    this.#game = typeof gameId === "string";
    this.#player = this.#game ? { gameId, token } : { token };
  }

  /** Whether `args` name the player this is already for, in the same game. */
  isFor(args: Fields | undefined): boolean {
    const game = typeof args?.gameId === "string" ? args.gameId : undefined;
    return this.here && args?.token === this.#player?.token && game === this.#player?.gameId;
  }

  get here(): boolean {
    return this.#player !== undefined;
  }

  /** Forgets the player. A call under way is never answered, and none is made again. */
  leave(): void {
    this.#player = undefined;
  }

  /** `say` as it may be shown: a world that repeats the player's token in it is not repeated. */
  withoutToken(say: string): string {
    return this.#player?.token ? say.replaceAll(this.#player.token, "…") : say;
  }

  async #call(name: string, args: Fields, timeout?: number): Promise<Fields> {
    if (!this.here) return never();
    let result: Awaited<ReturnType<App["callServerTool"]>>;
    try {
      result = await this.#app.callServerTool(
        { name, arguments: { ...this.#player, ...args } },
        timeout === undefined ? {} : { timeout },
      );
    } catch (error) {
      if (!this.here) return never();
      // The world ends an exchange it won't read with an error whose `data` is its refusal.
      const data = fields((error as { data?: unknown }).data);
      if (words(data?.reason)) throw refusal(data!);
      // The chat app's own error may repeat what was asked, token and all, so it goes no further.
      throw new Unanswered("No answer came.");
    }
    if (!this.here) return never();
    return answerOf(result);
  }

  async status(): Promise<Status> {
    return statusOf(await this.#call(this.#game ? "game_media" : "shared_media", {}));
  }

  /** Sends the file with the player's yes. `upload` goes last: the world checks who sends first. */
  async send(kind: Kind, agree: string, upload: string): Promise<Standing> {
    const tool = this.#game ? "game_media_send" : "shared_media_send";
    return standingOf(await this.#call(tool, { kind, agree, upload }, SEND_TIMEOUT_MS));
  }

  async follow(uploadId: string): Promise<Standing> {
    const tool = this.#game ? "game_media_bring" : "shared_media_bring";
    return standingOf(await this.#call(tool, { uploadId }));
  }

  /** Brings a passed item in. The same `key` again never brings it twice. */
  async bring(item: string, key: string): Promise<void> {
    const answer = this.#game
      ? await this.#call("act", { action: { kind: "bring", item }, key })
      : await this.#call("shared_bring", { item, key });
    const refused = fields(answer.refusal);
    if (refused) throw refusal(refused);
    const outcome = fields(answer.outcome);
    if (outcome?.status === "refused") throw refusal(outcome);
    if (outcome && outcome.status !== "committed")
      throw new Unanswered("The world hasn't answered yet.");
  }
}
