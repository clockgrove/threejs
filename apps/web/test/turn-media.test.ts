import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TurnContent } from "../src/turn-media.js";

it("presents the world's ordered text, inline picture and player-controlled sound", () => {
  const html = renderToStaticMarkup(
    createElement(TurnContent, {
      parts: [
        { type: "text", text: "Rain & thunder" },
        { type: "image", mimeType: "image/webp", data: "UklGRg==" },
        { type: "audio", mimeType: "audio/mpeg", data: "SUQz" },
      ],
    }),
  );
  expect(html).toMatch(
    /<p>Rain &amp; thunder<\/p><img [^>]*src="data:image\/webp;base64,UklGRg=="\/><audio controls="" src="data:audio\/mpeg;base64,SUQz"[^>]*><\/audio>$/u,
  );
});
