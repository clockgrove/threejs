// The signed-in player's token goes back only to the world's tools over the chat app's connection.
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
export type Standing =
  | { state: "checking"; uploadId: string }
  | { state: "unchecked" | "refused"; uploadId: string; reason: string | undefined }
  | {
      state: "passed";
      uploadId: string;
      item: string;
      words: string | undefined;
      wordsOnly: boolean;
    };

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

export function standingOf(body: Fields): Standing {
  const upload = fields(body.upload);
  if (typeof upload?.uploadId !== "string") throw new Unanswered("The answer named no upload.");
  const { uploadId, state } = upload;
  if (state === "checking") return { state, uploadId };
  if (state === "refused" || state === "unchecked")
    return { state, uploadId, reason: words(upload.reason) };
  const item = words(upload.item);
  if (state === "passed" && item)
    return {
      state,
      uploadId,
      item,
      words: words(upload.words),
      wordsOnly: upload.kept === "words",
    };
  throw new Unanswered("The answer gave no usable upload result.");
}

export function confirmBring(answer: Fields): void {
  const outcome = fields(answer.outcome);
  if (outcome?.status === "refused") throw refusal(outcome);
  if (outcome?.status !== "committed") throw new Unanswered("The world hasn't answered yet.");
}

/** The world waits up to 75 s for its check, so a send is given longer than the SDK's minute. */
const SEND_TIMEOUT_MS = 100_000;

/** What a player who has left waits for: nothing of theirs goes on. */
const never = () => new Promise<never>(() => {});

export class World {
  readonly #app: App;
  /** The one place the token is held; undefined once the app has left the player. */
  #token: string | undefined;

  static of(app: App, args: Fields | undefined): World | undefined {
    const token = words(args?.token);
    return token ? new World(app, token) : undefined;
  }

  private constructor(app: App, token: string) {
    this.#app = app;
    this.#token = token;
  }

  isFor(args: Fields | undefined): boolean {
    return this.here && args?.token === this.#token;
  }

  get here(): boolean {
    return this.#token !== undefined;
  }

  /** Forgets the player. A call under way is never answered, and none is made again. */
  leave(): void {
    this.#token = undefined;
  }

  /** `say` as it may be shown: a world that repeats the player's token in it is not repeated. */
  withoutToken(say: string): string {
    return this.#token ? say.replaceAll(this.#token, "…") : say;
  }

  async #call(name: string, args: Fields, timeout?: number): Promise<Fields> {
    if (!this.here) return never();
    let result: Awaited<ReturnType<App["callServerTool"]>>;
    try {
      result = await this.#app.callServerTool(
        { name, arguments: { token: this.#token, ...args } },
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
    return statusOf(await this.#call("play_media", {}));
  }

  /** Sends the file with the player's yes. `upload` goes last: the world checks who sends first. */
  async send(kind: Kind, agree: string, upload: string): Promise<Standing> {
    return standingOf(
      await this.#call("play_media_send", { kind, agree, upload }, SEND_TIMEOUT_MS),
    );
  }

  async follow(uploadId: string): Promise<Standing> {
    return standingOf(await this.#call("play_media", { uploadId }));
  }

  /** Brings a passed item in. The same `key` again never brings it twice. */
  async bring(item: string, key: string): Promise<void> {
    const answer = await this.#call("play_act", { action: { kind: "bring", item }, key });
    confirmBring(answer);
  }
}
