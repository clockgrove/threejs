// A stand-in for a world's guest `/mcp`, NOT the engine: the tools this app calls, with the names,
// input schemas and answers of clockgrove 860f67b2 (its golden tool list and media journeys), and a
// media desk that decides as a journey tells it. The engine's own checks are proved in the engine.
// A real world takes its place once this repository moves to `clockgrove` 0.233.0 or later, the first
// with the send tools, and a local world serves apps.
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { createMcpHandler, fromJsonSchema, McpServer } from "@modelcontextprotocol/server";

const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const APP = `ui://clockgrove/send-media/${manifest.version}/app.html`;
export const PLAYER = { token: "guest-token-of-the-journey" };
/** Someone else the chat app may show the app for. */
export const OTHER = { token: "guest-token-of-another-player" };
export const GAME = { gameId: "0b5f8a52-6f0e-4c1c-9d6f-2a1f6f2f7a11", ...PLAYER };

const NOTICE = {
  seenBy: "You, and the world's owner, who runs the media desk that checks your file and keeps it.",
  checkedBy: [
    { service: "Amazon Rekognition (AWS)", does: "looks for identity documents in a photo" },
    { service: "OpenAI", does: "writes down what is said in a recording" },
  ],
  deleting: "Erase anything you brought whenever you like: the desk deletes the file.",
};
export const PERSONAL =
  "This photo shows readable personal details, so it was deleted and nothing was kept.";

const text = { type: "string", minLength: 1 };
const uuid = { type: "string", pattern: "^[0-9a-f-]{36}$" };
const key = { type: "string", minLength: 1, maxLength: 64 };
const file = {
  agree: { type: "string", pattern: "^[0-9a-f]{64}$" },
  kind: { type: "string", enum: ["photo", "sound"] },
  upload: { type: "string" },
};

export async function standInWorld() {
  const html = await readFile(new URL("../dist/app.html", import.meta.url), "utf8");
  const world = {
    /** What the owner allows the app. */
    permissions: {},
    /** How the desk decides: `passed`, or the reason it refuses with. */
    verdict: "passed",
    /** What it reads in a file that passed. */
    words: "",
    /** How often it is still checking when asked. */
    checking: 0,
    /** Whether a call with a file is lost on its way here. */
    loses: false,
    /** Every call that reached the world, in order. */
    calls: [],
    /** Changes the notice, as an owner's new rule does. */
    rewrite(seenBy) {
      const said = { ...NOTICE, seenBy };
      this.notice = {
        version: createHash("sha256").update(JSON.stringify(said)).digest("hex"),
        ...said,
      };
    },
    reset() {
      this.rewrite(NOTICE.seenBy);
      uploads.clear();
      Object.assign(this, { permissions: {}, verdict: "passed", checking: 0, loses: false });
      this.words = "A red kite.";
      this.calls.length = 0;
    },
    /** The bytes of each file that arrived. */
    files: () =>
      world.calls.flatMap(({ args }) => (args.upload ? [Buffer.from(args.upload, "base64")] : [])),
    named: (name) => world.calls.filter((call) => call.name === name),
  };
  const uploads = new Map();

  const shown = ({ words: _words, asked: _asked, ...upload }) => upload;
  const collect = ({ uploadId }) => {
    const upload = uploads.get(uploadId);
    if (!upload) throw { error: "media_upload_not_found" };
    if (upload.asked < world.checking) upload.asked += 1;
    else if (upload.state === "checking") {
      if (world.verdict === "passed")
        Object.assign(upload, { state: "passed", item: randomUUID(), words: world.words });
      else Object.assign(upload, { state: "refused", outcome: "words", reason: world.verdict });
    }
    const passed = upload.state === "passed" && { words: upload.words, kept: "file" };
    return { upload: shown(upload), ...passed };
  };
  const status = () => ({
    notice: world.notice,
    agreed: false,
    uploads: [...uploads.values()].map(shown).reverse(),
  });
  const send = ({ agree, kind, upload }) => {
    if (agree !== world.notice.version)
      throw { error: "media_notice_changed", reason: "The notice changed." };
    if (Object.keys(world.calls.at(-1).args).at(-1) !== "upload") throw { error: "file_not_last" };
    if (!upload) throw { error: "media_file_missing" };
    const uploadId = randomUUID();
    uploads.set(uploadId, { uploadId, kind, state: "checking", asked: 0 });
    return collect({ uploadId });
  };
  const brought = (item) => {
    if (![...uploads.values()].some((upload) => upload.item === item))
      return { status: "refused", code: "absent", reason: "That isn't yours to bring." };
    return { status: "committed", thingId: "brought.1" };
  };

  const appOnly = { ui: { visibility: ["app"] } };
  const linked = { ui: { resourceUri: APP }, "ui/resourceUri": APP };
  /** name: [properties, answer, _meta, optional] */
  const tools = {
    shared_media: [{ token: text }, status, linked],
    shared_media_send: [{ ...file, token: text }, send, appOnly],
    shared_media_bring: [{ token: text, uploadId: text }, collect],
    shared_bring: [
      { token: text, item: uuid, key },
      ({ item }) => ({ outcome: brought(item), look: {} }),
    ],
    game_media: [{ gameId: uuid, token: text }, status, linked],
    game_media_send: [{ gameId: uuid, token: text, ...file }, send, appOnly],
    game_media_bring: [{ gameId: uuid, token: text, uploadId: uuid }, collect],
    act: [
      { gameId: uuid, token: text, action: { type: "object" }, key },
      ({ action }) => {
        const { status, ...refusal } = brought(action.item);
        return status === "refused" ? { refusal } : { inventory: [{ name: "Print" }] };
      },
    ],
  };

  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "stand-in-world", version: "1.0.0" });
    const { title } = manifest.mcpApp;
    registerAppResource(server, title, APP, { title }, async () => ({
      contents: [
        {
          uri: APP,
          mimeType: RESOURCE_MIME_TYPE,
          text: html,
          _meta: { ui: { permissions: world.permissions } },
        },
      ],
    }));
    for (const [name, [properties, run, _meta]] of Object.entries(tools))
      server.registerTool(
        name,
        {
          description: name,
          inputSchema: fromJsonSchema({
            type: "object",
            properties,
            required: Object.keys(properties).filter((one) => one !== "agree" && one !== "key"),
            additionalProperties: false,
          }),
          ...(_meta && { _meta }),
        },
        async (args) => {
          world.calls.push({ name, args });
          // Shared play answers with structured content too; a private game with its text alone.
          const say = (body, more) => ({
            content: [{ type: "text", text: JSON.stringify(body) }],
            ...more,
          });
          try {
            if (![PLAYER.token, OTHER.token].includes(args.token))
              throw { error: "unauthorized", reason: "Who is it?" };
            const answer = run(args);
            return say(answer, "gameId" in args ? {} : { structuredContent: answer });
          } catch (refusal) {
            return say({ ok: false, status: 403, ...refusal }, { isError: true });
          }
        },
      );
    return server;
  });

  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const cors = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "*",
      "access-control-expose-headers": "*",
    };
    if (request.method === "OPTIONS") return response.writeHead(204, cors).end();
    if (world.loses && body.includes('"upload"')) return request.socket.destroy();
    const answer = await handler.fetch(
      new Request(`http://${request.headers.host}${request.url}`, {
        method: request.method,
        headers: request.headers,
        ...(request.method === "POST" && { body }),
      }),
    );
    response.writeHead(answer.status, { ...Object.fromEntries(answer.headers), ...cors });
    response.end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  world.origin = `http://127.0.0.1:${server.address().port}`;
  world.url = `${world.origin}/mcp`;
  world.close = async () => {
    await handler.close();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  };
  world.reset();
  return world;
}
