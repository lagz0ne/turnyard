/** @jsxImportSource @opentui/react */
import { writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { createCliRenderer, SyntaxStyle } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { run } from "@tinkered/bun";
import { ws } from "@tinkered/bun/client";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { z } from "zod/mini";

import { page } from "@/page";
import { hand } from "@/page/hand";
import { screens } from "@/page/screens";
import { told } from "@/page/told";
import { yard } from "@/page/yard";
import { App } from "@/term";
import { paints } from "@/term/parts";
import { seat } from "@/term/seat";
import { tab } from "@/term/tab";
import { wall } from "@/term/wall";

import { envShape } from "./env";

// `turnyard app [thread]`: the same parts as the page in the browser, drawn in a terminal.

const keptShape = z.record(z.string(), z.string());

await run(async ({ env, args, exit, signal }) => {
  const given = envShape.parse(env);
  const home = given.TURNYARD_HOME;
  const kept = await readFile(join(home, "key"), "utf8").catch(() => "");
  const url = new URL("/rpc", given.TURNYARD_URL ?? `http://127.0.0.1:${given.TURNYARD_PORT}`);

  // What you wrote and did not send yet, for the next time.
  const file = join(home, "terminal.json");
  const had = keptShape.safeParse(JSON.parse(await readFile(file, "utf8").catch(() => "{}")));
  const words = new Map(Object.entries(had.success ? had.data : {}));

  const renderer = await createCliRenderer({ exitOnCtrlC: true, onDestroy: () => exit(0) });
  const scope = await createScope({
    signal,
    capsules: [
      ws.client({
        url: url.href.replace(/^http/, "ws"),
        headers: {
          authorization: `Bearer ${given.TURNYARD_KEY ?? kept.trim()}`,
          "turnyard-by": Buffer.from(given.USER).toString("base64url"),
        },
        keepAlive: { every: 25_000, wait: 5000 },
      }),
      page.board({ read: ws.client }),
      page.api({ remote: ws.client }),
      yard,
      screens,
      hand({
        shelf: {
          getItem: (name) => words.get(name) ?? null,
          setItem: (name, value) => {
            words.set(name, value);
            writeFileSync(file, JSON.stringify(Object.fromEntries(words)), { mode: 0o600 });
          },
        },
        // You add a file with `turnyard send --file`.
        wire: fetch,
        paste: { writeText: async (text) => void renderer.copyToClipboardOSC52(text) },
      }),
      told({ phone: {} }),
      seat,
      wall,
      tab({
        tell: ({ title, message, ...now }) => {
          renderer.setTerminalTitle(title);
          renderer.setProgramStatus({ ...now, app: "turnyard", message: message.slice(0, 200) });
        },
      }),
    ],
  }).ready;

  const [, thread] = args;
  if (thread) void scope.settle(seat.open, { input: { thread } });
  const paint = SyntaxStyle.fromStyles(paints, renderer.nativeScene);
  createRoot(renderer).render(
    <ScopeProvider scope={scope}>
      <App paint={paint} />
    </ScopeProvider>,
  );
  return scope;
});
