// world dev exposes the player tools but doesn't install the workspace app.
// Attach its built resource to the published tool definitions for the reference host.
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { createMcpHandler, fromJsonSchema, McpServer } from "@modelcontextprotocol/server";

const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const APP = `ui://clockgrove/send-media/${manifest.version}/app.html`;
export async function appHost(client) {
  const { tools } = await client.listTools();
  const html = await readFile(new URL("../dist/app.html", import.meta.url), "utf8");
  const world = {
    /** What the owner allows the app. */
    permissions: {},
    client,
    calls: [],
    reset() {
      this.client = client;
      this.permissions = {};
      this.calls.length = 0;
    },
    /** The bytes of each file that arrived. */
    files: () =>
      world.calls.flatMap(({ args }) => (args.upload ? [Buffer.from(args.upload, "base64")] : [])),
    named: (name) => world.calls.filter((call) => call.name === name),
  };
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "app-host", version: "1.0.0" });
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
    for (const name of ["play_media", "play_media_send", "play_act"]) {
      const tool = tools.find((entry) => entry.name === name);
      server.registerTool(
        name,
        {
          description: tool.description,
          inputSchema: fromJsonSchema(tool.inputSchema),
          _meta:
            name === "play_media"
              ? { ui: { resourceUri: APP }, "ui/resourceUri": APP }
              : tool._meta,
        },
        async (args) => {
          world.calls.push({ name, args });
          return world.client.callTool({ name, arguments: args });
        },
      );
    }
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
