// The reference host calls this subset of the world's MCP tools so journeys can control
// the notice, upload checks and interruptions seen by the player.
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { createMcpHandler, fromJsonSchema, McpServer } from "@modelcontextprotocol/server";

const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const APP = `ui://clockgrove/send-media/${manifest.version}/app.html`;
export const PLAYER = { token: "player-token-of-the-journey" };
/** Someone else the chat app may show the app for. */
export const OTHER = { token: "player-token-of-another-player" };

const NOTICE = {
  seenBy: "You, and the world's owner, who runs the service that checks your file and keeps it.",
  checkedBy: [
    { service: "Amazon Rekognition (AWS)", does: "looks for identity documents in a photo" },
    { service: "OpenAI", does: "writes down what is said in a recording" },
  ],
  deleting: "Erase anything you brought whenever you like: the world deletes the file.",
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
    /** How the world decides: `passed`, or the reason it refuses with. */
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
  const tools = {
    play_media: [
      { token: text, uploadId: text },
      (args) => (args.uploadId ? collect(args) : status()),
      linked,
    ],
    play_media_send: [{ ...file, token: text }, send, appOnly],
    play_act: [
      {
        token: text,
        action: {
          type: "object",
          properties: { kind: { const: "bring" }, item: uuid },
          required: ["kind", "item"],
          additionalProperties: false,
        },
        key,
      },
      ({ action }) => ({ outcome: brought(action.item), look: {} }),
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
            required: Object.keys(properties).filter(
              (one) => !["agree", "key", "uploadId"].includes(one),
            ),
            additionalProperties: false,
          }),
          ...(_meta && { _meta }),
        },
        async (args) => {
          world.calls.push({ name, args });
          const say = (body, more) => ({
            content: [{ type: "text", text: JSON.stringify(body) }],
            ...more,
          });
          try {
            if (![PLAYER.token, OTHER.token].includes(args.token))
              throw { error: "unauthorized", reason: "Who is it?" };
            const answer = run(args);
            return say(answer, { structuredContent: answer });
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
