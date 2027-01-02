import { ws } from "@tinkered/bun/client";
import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";

import { page } from "@/page";
import { chest } from "@/page/chest";
import { hand } from "@/page/hand";
import { rack } from "@/page/rack";
import { items } from "@/page/records";
import { screens } from "@/page/screens";
import { told } from "@/page/told";
import { yard } from "@/page/yard";

// A phone with the page open, without a browser: the same parts as `cmds/page/browser.tsx`.

/** What a phone keeps when the page is closed. */
export const makeShelf = () => {
  const all = new Map<string, string>();
  return {
    getItem: (name: string) => all.get(name) ?? null,
    setItem: (name: string, value: string) => void all.set(name, value),
  };
};

/** Opens the link of `turnyard phone`, and taps the button. The answer is the cookie. */
export const enter = async (url: string, link: string) => {
  const code = new URL(link).searchParams.get("code") ?? "";
  const got = await fetch(new URL("/in", url), {
    method: "POST",
    body: new URLSearchParams({ code }),
    redirect: "manual",
  });
  const text = await got.text();
  return { status: got.status, text, cookie: got.headers.get("set-cookie") ?? "" };
};

export const makePhone = async (at: {
  url: string;
  cookie?: string;
  shelf?: ReturnType<typeof makeShelf>;
  /** What the browser can do with messages. */
  messages?: Parameters<typeof told>[0]["phone"];
}) => {
  const { url, cookie = "", shelf = makeShelf(), messages = {} } = at;
  const pasted: string[] = [];
  const sockets: WebSocket[] = [];
  const scope = await createScope({
    capsules: [
      exits({ file: process.env.TINKER_EXITS }),
      ws.client({
        url: new URL("/rpc", url).href.replace("http", "ws"),
        socket: (to: string) => {
          // A browser sends the cookie by itself. Here the types are those of a browser, with no headers.
          const one: WebSocket = Reflect.construct(WebSocket, [to, { headers: { cookie } }]);
          sockets.push(one);
          return one;
        },
      }),
      page.board({ read: ws.client }),
      page.api({ remote: ws.client }),
      yard,
      rack,
      items,
      screens,
      chest,
      hand({
        shelf,
        paste: { writeText: async (text) => void pasted.push(text) },
        wire: (to, how) => fetch(new URL(to, url), { ...how, headers: { cookie } }),
      }),
      told({ phone: messages }),
    ],
  }).ready;
  return {
    scope,
    shelf,
    pasted,
    /** The network goes away. */
    cut: () => sockets.at(-1)?.close(),
    close: () => scope.close(),
  };
};
