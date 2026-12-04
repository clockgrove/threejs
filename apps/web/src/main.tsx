/// <reference types="vite/client" />

import { createRoot } from "react-dom/client";
import { tokenSignIn } from "./credentials.js";
import { ShellErrorBoundary } from "./recovery.js";
import { WorldApp } from "./scene.js";
import { worldShell } from "./shell.js";
import "./world-shell-tokens.css";
import "./world-shell.css";

for (const [name, value] of Object.entries(worldShell.tokens))
  document.documentElement.style.setProperty(name, value);

const element = document.getElementById("root");
if (!element) throw new Error("missing application root");
// The dev shell's sign-in: a pasted token, kept in memory only and checked only by the runtime. A
// game passes its own sign-in's credential provider instead.
createRoot(element).render(
  <ShellErrorBoundary>
    <WorldApp signIn={tokenSignIn()} />
  </ShellErrorBoundary>,
);
