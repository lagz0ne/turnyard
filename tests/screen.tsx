/** @jsxImportSource @opentui/react */
import { SyntaxStyle } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot } from "@opentui/react";
import { ws } from "@tinkered/bun/client";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { ScopeProvider } from "@tinkered/react";
import { expect } from "vite-plus/test";

import { page } from "@/page";
import { chest } from "@/page/chest";
import { hand } from "@/page/hand";
import { screens } from "@/page/screens";
import { told } from "@/page/told";
import { yard } from "@/page/yard";
import { App } from "@/term";
import { paints } from "@/term/parts";
import { seat } from "@/term/seat";
import { type News, tab } from "@/term/tab";
import { wall } from "@/term/wall";

import { makeShelf } from "./phone";

// The terminal app in a terminal in memory, with real keys: the same parts as `cmds/app.tsx`.

/** At this address nobody answers. */
const NOBODY = "ws://127.0.0.1:9/rpc";

export const makeScreen = async (at: {
  url: string;
  key: string;
  width?: number;
  shelf?: ReturnType<typeof makeShelf>;
}) => {
  const { url, key, width = 70, shelf = makeShelf() } = at;
  const copied: string[] = [];
  const news: News[] = [];
  const sockets: WebSocket[] = [];
  let away = false;
  const scope = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      ws.client({
        url: new URL("/rpc", url).href.replace("http", "ws"),
        socket: (to) => {
          const headers = {
            authorization: `Bearer ${key}`,
            "turnyard-by": Buffer.from("ann").toString("base64url"),
          };
          const one: WebSocket = Reflect.construct(WebSocket, [away ? NOBODY : to, { headers }]);
          sockets.push(one);
          return one;
        },
      }),
      page.board({ read: ws.client }),
      page.api({ remote: ws.client }),
      yard,
      screens,
      chest,
      hand({
        shelf,
        paste: { writeText: async (text) => void copied.push(text) },
        wire: fetch,
      }),
      told({ phone: {} }),
      seat,
      wall,
      tab({ tell: (now) => void news.push(now) }),
    ],
  }).ready;

  const screen = await createTestRenderer({ width, height: 30 });
  const paint = SyntaxStyle.fromStyles(paints, screen.renderer.nativeScene);
  createRoot(screen.renderer).render(
    <ScopeProvider scope={scope}>
      <App paint={paint} />
    </ScopeProvider>,
  );

  const shows = async () => {
    await screen.renderOnce();
    return screen.captureCharFrame();
  };
  /** Waits until the terminal shows this. */
  const sees = (words: string | RegExp) => expect.poll(shows, { timeout: 10_000 }).toMatch(words);
  const type = async (words: string) => {
    await screen.mockInput.typeText(words);
    await screen.renderOnce();
  };
  const press = async (...keys: Parameters<typeof screen.mockInput.pressKey>) => {
    screen.mockInput.pressKey(...keys);
    await screen.renderOnce();
  };
  /** The server goes away, and does not come back. */
  const cut = () => {
    away = true;
    sockets.at(-1)?.close();
  };
  const close = async () => {
    await screen.dispose();
    await scope.close();
  };
  return { ...screen, scope, shelf, copied, news, shows, sees, type, press, cut, close };
};
