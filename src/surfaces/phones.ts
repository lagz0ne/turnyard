import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { Handler } from "@tinkered/bun";
import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

// Who can open the page. You ask for a link on the machine of the server, and open it on your
// phone. It works once, and for ten minutes. The phone then has a cookie that no script can read.
// The server keeps only the hash of it, so its file signs in nobody.

const file = tag<string>({ label: "phones.file" });
/** The address of the page, as your phone sees it. */
const url = tag<string>({ label: "phones.url" });

/** How long a link works. */
const LINK = 10 * 60_000;
/** How long a phone stays signed in, in seconds. Browsers keep no cookie for much longer. */
const STAYS = 365 * 24 * 3600;

const COOKIE = "turnyard";

const keptShape = z.array(
  z.object({ id: z.string(), name: z.string(), at: z.number(), hash: z.string() }),
);

type Kept = z.infer<typeof keptShape>;

/** A phone or computer that is signed in. */
export type Phone = Omit<Kept[number], "hash">;

const hashOf = operation({
  label: "phones.hashOf",
  input: z.string(),
  run: (_, { input }) => new Bun.CryptoHasher("sha256").update(input).digest("hex"),
});

/** The links that nobody opened yet. They are gone when the server stops. */
const links = resource({
  label: "phones.links",
  factory: () => new Map<string, { readonly name: string; readonly until: number }>(),
});

const read = operation({
  label: "phones.read",
  depends: { file: file.required },
  run: async ({ file }) =>
    keptShape.parse(JSON.parse(await readFile(file, "utf8").catch(() => "[]"))),
});

/** One change at a time, or the second one would lose the first. */
const turns = resource({ label: "phones.turns", factory: () => ({ last: Promise.resolve() }) });

const write = operation({
  label: "phones.write",
  input: z.object({ change: z.custom<(kept: Kept) => Kept>() }),
  depends: { file: file.required, read, turns },
  run: async ({ file, read, turns }, { input: { change }, random }) => {
    const mine = turns.last.then(async () => {
      const half = join(dirname(file), `.${random.uuid()}`);
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(half, JSON.stringify(change(await read.run())), { mode: 0o600 });
      await rename(half, file);
    });
    turns.last = mine.catch(() => undefined);
    await mine;
  },
});

const invite = operation({
  label: "phones.invite",
  input: z.object({ name: z.string().check(z.minLength(1)) }),
  depends: { links, url: url.required },
  run: ({ links, url }, { input: { name }, clock }) => {
    const code = crypto.randomUUID();
    const until = clock.currentTimeMillis() + LINK;
    links.set(code, { name, until });
    return { link: new URL(`/in?code=${code}`, url).href, until };
  },
});

const list = operation({
  label: "phones.list",
  depends: { read },
  run: async ({ read }): Promise<readonly Phone[]> =>
    (await read.run()).map(({ id, name, at }) => ({ id, name, at })),
});

/** It must sign in again. */
const forget = operation({
  label: "phones.forget",
  input: z.object({ id: z.string() }),
  depends: { read, write },
  run: async ({ read, write }, { input: { id } }) => {
    if (!(await read.run()).some((phone) => phone.id === id)) return false;
    await write.run({ input: { change: (kept) => kept.filter((phone) => phone.id !== id) } });
    return true;
  },
});

/** The name of the phone that sends this cookie. */
const known = operation({
  label: "phones.known",
  input: z.object({ cookie: z.nullable(z.string()) }),
  depends: { read, hashOf },
  run: async ({ read, hashOf }, { input: { cookie } }) => {
    const pass = new Bun.CookieMap(cookie ?? "").get(COOKIE);
    if (!pass) return undefined;
    const hash = hashOf.run({ input: pass });
    return (await read.run()).find((phone) => phone.hash === hash)?.name;
  },
});

/** Uses up a link. The answer is the pass of the new phone. */
const enter = operation({
  label: "phones.enter",
  input: z.object({ code: z.string() }),
  depends: { links, write, hashOf },
  run: async ({ links, write, hashOf }, { input: { code }, clock }) => {
    const link = links.get(code);
    links.delete(code);
    const at = clock.currentTimeMillis();
    if (!link || link.until < at) return undefined;

    const pass = `${crypto.randomUUID()}${crypto.randomUUID()}`;
    const hash = hashOf.run({ input: pass });
    const phone = { id: hash.slice(0, 8), name: link.name, at, hash };
    await write.run({ input: { change: (kept) => [...kept, phone] } });
    return pass;
  },
});

/** A page with no script. It must work before the phone is signed in. */
const paper = operation({
  label: "phones.paper",
  input: z.object({ status: z.number(), body: z.string() }),
  run: (_, { input: { status, body } }) =>
    new Response(
      `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Turnyard</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:48px 20px;color:#111;background:#fff}
h1{font-size:24px;margin:0 0 8px}button{font:inherit;font-weight:600;margin-top:16px;padding:12px 20px;
border:0;border-radius:4px;background:#d92d20;color:#fff}code{background:#f2f2f2;padding:2px 6px}</style>
<h1>Turnyard</h1>${body}</html>`,
      {
        status,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
        },
      },
    ),
});

/** Opening the link only shows a button: a program that looks at links does not use it up. */
const ask = operation({
  label: "phones.ask",
  input: z.object({ code: z.string() }),
  depends: { paper },
  run: ({ paper }, { input: { code } }) => {
    const safe = code.replaceAll(/[^\w-]/g, "");
    const body = `<p>Sign in on this phone. It stays signed in for a year.</p>
<form method="post" action="/in"><input type="hidden" name="code" value="${safe}">
<button>Sign in</button></form>`;
    return paper.run({ input: { status: 200, body } });
  },
});

const signIn = operation({
  label: "phones.signIn",
  input: z.object({ code: z.string() }),
  depends: { enter, paper, url: url.required },
  run: async ({ enter, paper, url }, { input }) => {
    const value = await enter.run({ input });
    if (!value) {
      const body = `<p>This link is over, or someone used it. Make a new one on the machine of the
server:</p><p><code>turnyard phone</code></p>`;
      return paper.run({ input: { status: 403, body } });
    }

    const cookie = new Bun.Cookie({
      name: COOKIE,
      value,
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: url.startsWith("https:"),
      maxAge: STAYS,
    });
    return new Response(null, {
      status: 303,
      headers: { location: "/", "set-cookie": cookie.toString(), "cache-control": "no-store" },
    });
  },
});

export const phones = capsule({
  label: "phones",
  config: { file: file.required, url: url.required },
  exports: { invite, list, forget, known },
  hooks: {
    async start({ next }): Promise<Handler> {
      await next();
      return {
        maxBody: 1024,
        fetch: async (request, scope) => {
          const { pathname, searchParams } = new URL(request.url);
          if (pathname !== "/in") return undefined;
          if (request.method !== "POST") {
            return scope.run(ask, { input: { code: searchParams.get("code") ?? "" } });
          }

          const code = new URLSearchParams(await request.text()).get("code") ?? "";
          return scope.run(signIn, { input: { code } });
        },
      };
    },
  },
});
