import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

export async function connectPlayer(world, credential) {
  const client = new Client({ name: "journey", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(world.mcpUrl), {
      requestInit: credential ? { headers: { authorization: `Bearer ${credential}` } } : {},
    }),
  );
  return client;
}
