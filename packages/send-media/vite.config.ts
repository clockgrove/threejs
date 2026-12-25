import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// One HTML file holds the whole app, as the engine's deploy and the MCP Apps extension ask.
export default defineConfig({
  plugins: [viteSingleFile()],
  build: {
    target: "es2022",
    modulePreload: false,
    rolldownOptions: {
      input: "app.html",
      // The SDK logs every message it sends and gets, the player's token and file in them.
      output: { minify: { compress: { dropConsole: true }, mangle: true, codegen: true } },
    },
    // What the file bundles, with each licence; packed beside it.
    license: { fileName: "THIRD_PARTY_NOTICES.md" },
  },
});
