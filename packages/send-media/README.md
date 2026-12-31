# @clockgrove/send-media

One [MCP App](https://github.com/modelcontextprotocol/ext-apps) with which a player sends a photo or recording into a [Clockgrove](https://github.com/clockgrove/clockgrove) world without leaving their chat. Any world can include it.

The player picks a file, or makes one where the chat app grants the camera or microphone. They read the world's own notice (where the file goes, what checks it, who will see it) and say yes. They hear whether it is being checked, passed or was refused, and bring what passed into the world with a second yes.

## Include it in a world

Use a world with bringing rules that accept photos or recordings and the `play_media`, `play_media_send` and `play_act` tools from `clockgrove` 0.616.0. Players sign in through their chat app's connection to the world's `/mcp` endpoint.

1. Put the package, as `npm pack` makes it, in the world's repository, and commit it:

   ```sh
   mkdir -p deploy/mcp-apps
   npm pack @clockgrove/send-media@0.1.0 --pack-destination deploy/mcp-apps
   ```

   Until the package is on npm, make the same file from a checkout of this repository, in `packages/send-media`: `pnpm install`, then `npm pack --pack-destination <world>/deploy/mcp-apps`.

2. Name it in `deploy/environments/<environment>.json`, with what the owner allows it:

   ```json
   "mcpApps": [
     {
       "package": "@clockgrove/send-media",
       "version": "0.1.0",
       "allow": { "permissions": { "camera": {}, "microphone": {} } }
     }
   ]
   ```

   Leave out `camera`, `microphone` or all of `allow`, and the app hides that choice; picking a file still works. It asks for no outside address, so never allow it one.

3. Run `pnpm world:deploy --world <dir> --environment <name> --plan` and read its `mcpApps` section, then deploy.

The app is shown beside the answer of `play_media`. A player gets it by asking in the chat to bring a photo or recording.

## Chat apps it has been tried in

| Chat app | Tried | What was seen |
| --- | --- | --- |
| The MCP Apps reference host (`examples/basic-host`, v2.2.0) | By this repository's browser journeys, with local player tools and a zero spending allowance | Consent, devices and refusals |
| Claude, on the web and phones | Not yet | |
| ChatGPT, on the web and phones | Not yet | |

Claude Code shows no MCP Apps. There, and in any chat app that shows none, the world's tools still answer in words.

Whether a chat app lets an app open the phone's file picker or camera differs, so the app looks at what it was granted:

- **Camera and microphone.** It offers them only when the chat app or the browser says they were granted. Where neither says, the choice is hidden; a phone's file picker often offers the camera itself.
- **Sending.** A chat app that gives its apps no way to call the world's tools gets one plain sentence and nothing to press.

## What it does with the file and the player

- It calls only the world's own tools through the chat app's connection. It reads the notice and checks an upload with `play_media`, sends the file with `play_media_send` and brings the item in with `play_act`. It opens no link and contacts no address, and the page's own content policy allows none.
- It ships no token and asks for none. The app returns the player's `token` from the original tool call only to the world's tools. It keeps the token in memory until the app closes or the chat app switches players. It never displays, stores or logs the token or gives it to the model or chat.
- Nothing is sent before the yes, and the yes is asked for every file. If the notice changed meanwhile, the new one is shown and asked about first.
- A recording made in the app stops after 5 minutes. It is repackaged in the page as the plain M4A the world takes, without encoding it again. A browser that records no AAC gives an M4A that holds Opus.
- The world takes photos up to 25 MB and recordings up to 10 MB, and decides which formats it takes.

## Work on it

```sh
pnpm --filter @clockgrove/send-media run check   # types and the build, dist/app.html
pnpm --filter @clockgrove/send-media run test    # the packed file
CI=true pnpm exec vitest run --config tests/ci/vitest.browser.config.ts packages/send-media/test/
```

The last runs the browser journeys in the reference host. The host attaches the built app and forwards player calls to the local world's MCP endpoint. One world has uploads off. Two use synthetic PLAYER_MEDIA settings with a zero allowance and different visitor policies. Switching between those worlds after the preview exercises consent when the policy changes. The world refuses the files before paid checks. Unit tests use the published client schema for results that would require those checks.

`dist/THIRD_PARTY_NOTICES.md`, packed beside the page, names what the page bundles and each licence. One is Mediabunny under MPL-2.0, unmodified; its source is at <https://github.com/Vanilagy/mediabunny>.
