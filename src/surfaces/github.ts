import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { Handler } from "@tinkered/bun";
import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

// Sign in with GitHub, for one person. The first time, that person makes a small GitHub app of their
// own with one tap (GitHub calls this way a "manifest"), so nobody has to copy a secret. GitHub tells
// us who made the app and who signs in. We compare the number of the account and not its name,
// because somebody else can take a name that is free again.

type Op<T, I> = Operation.Handle<T, I>;

const file = tag<string>({ label: "github.file" });
/** The address of the page, as the browser sees it. */
const url = tag<string>({ label: "github.url" });
/** The only GitHub account that gets in. */
const person = tag<string>({ label: "github.person" });
/** GitHub itself: its site, and its API. */
const site = tag<string>({ label: "github.site" });
const api = tag<string>({ label: "github.api" });
/** Only a start file has the network. */
const wire = tag<typeof fetch>({ label: "github.wire" });

const admitSlot = tag<Op<Promise<Response>, { name: string }>>({ label: "github.admit" });
const paperSlot = tag<Op<Response, { status: number; body: string }>>({ label: "github.paper" });

/** Ties the answer of GitHub to the browser that asked. */
const COOKIE = "turnyard-github";
/** How long you can take on the pages of GitHub, in seconds. */
const WAITS = 3600;
/** GitHub takes no longer name for an app. */
const LONGEST = 34;

const accountShape = z.object({ id: z.number(), login: z.string() });

const keptShape = z.object({
  person: accountShape,
  app: z.optional(z.object({ client: z.string(), secret: z.string() })),
});

const madeShape = z.object({
  owner: accountShape,
  client_id: z.string(),
  client_secret: z.string(),
});

const tokenShape = z.object({ access_token: z.string() });

const ask = operation({
  label: "github.ask",
  input: z.object({
    to: z.string(),
    method: z.optional(z.string()),
    body: z.optional(z.record(z.string(), z.string())),
    token: z.optional(z.string()),
  }),
  depends: { wire: wire.required },
  run: async ({ wire }, { input: { to, method, body, token }, signal }): Promise<unknown> => {
    const got = await wire(to, {
      method,
      signal,
      headers: {
        accept: "application/json",
        "user-agent": "turnyard",
        ...(body ? { "content-type": "application/json" } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (got.ok) return got.json();

    await got.body?.cancel();
    throw new Error(`GitHub answers ${got.status}.`);
  },
});

const write = operation({
  label: "github.write",
  input: keptShape,
  depends: { file: file.required },
  run: async ({ file }, { input, random }) => {
    const half = join(dirname(file), `.${random.uuid()}`);
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(half, JSON.stringify(input), { mode: 0o600 });
    await rename(half, file);
  },
});

/** The account that may come in, and the app. Another name in the settings starts new. */
const read = operation({
  label: "github.read",
  depends: { file: file.required, person: person.required, api: api.required, ask, write },
  run: async ({ file, person, api, ask, write }, { signal }) => {
    const text = await readFile(file, "utf8").catch(() => undefined);
    const kept = text === undefined ? undefined : keptShape.parse(JSON.parse(text));
    if (kept?.person.login.toLowerCase() === person.toLowerCase()) return kept;

    const to = `${api}/users/${encodeURIComponent(person)}`;
    const input = { person: accountShape.parse(await ask.run({ input: { to }, signal })) };
    await write.run({ input });
    return keptShape.parse(input);
  },
});

/** The way back to us. GitHub gives `state` back, and `proof` never leaves the browser and us. */
const leave = operation({
  label: "github.leave",
  input: z.object({ response: z.instanceof(Response), state: z.string(), proof: z.string() }),
  depends: { url: url.required },
  run: ({ url }, { input: { response, state, proof } }) => {
    const cookie = new Bun.Cookie({
      name: COOKIE,
      value: `${state}.${proof}`,
      path: "/github",
      httpOnly: true,
      sameSite: "lax",
      secure: url.startsWith("https:"),
      maxAge: WAITS,
    });
    response.headers.append("set-cookie", cookie.toString());
    response.headers.set("cache-control", "no-store");
    return response;
  },
});

/** The first time: one button, and GitHub shows the rest. */
const makeApp = operation({
  label: "github.makeApp",
  input: z.object({ name: z.string() }),
  depends: { url: url.required, site: site.required, paper: paperSlot.required, leave },
  run: ({ url, site, paper, leave }, { input: { name }, random }) => {
    const state = random.uuid();
    const manifest = JSON.stringify({
      name: `Turnyard ${new URL(url).host}`.slice(0, LONGEST),
      url,
      hook_attributes: { url: new URL("/github/hook", url).href, active: false },
      redirect_url: new URL("/github/made", url).href,
      callback_urls: [new URL("/github/back", url).href],
      public: false,
      default_permissions: {},
      default_events: [],
    });
    const body = `<p>This is the first time. GitHub needs a small app for the sign-in. It can read
nothing of yours. Be signed in to GitHub as <b>${Bun.escapeHTML(name)}</b>.</p>
<form method="post" action="${Bun.escapeHTML(`${site}/settings/apps/new?state=${state}`)}">
<input type="hidden" name="manifest" value="${Bun.escapeHTML(manifest)}">
<button>Make it on GitHub</button></form>`;
    const response = paper.run({ input: { status: 200, body } });
    return leave.run({ input: { response, state, proof: "app" } });
  },
});

const start = operation({
  label: "github.start",
  depends: { read, makeApp, leave, site: site.required, url: url.required },
  run: async ({ read, makeApp, leave, site, url }, { random, signal }) => {
    const { person, app } = await read.run({ signal });
    if (!app) return makeApp.run({ input: { name: person.login } });

    const state = random.uuid();
    const proof = `${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll("-", "");
    const to = new URL("/login/oauth/authorize", site);
    to.search = new URLSearchParams({
      client_id: app.client,
      redirect_uri: new URL("/github/back", url).href,
      state,
      login: person.login,
      allow_signup: "false",
      code_challenge: new Bun.CryptoHasher("sha256").update(proof).digest("base64url"),
      code_challenge_method: "S256",
    }).toString();
    const response = new Response(null, { status: 303, headers: { location: to.href } });
    return leave.run({ input: { response, state, proof } });
  },
});

const no = operation({
  label: "github.no",
  input: z.object({ why: z.string() }),
  depends: { paper: paperSlot.required },
  run: ({ paper }, { input: { why } }) => {
    const body = `<p>${Bun.escapeHTML(why)}</p>
<form action="/github"><button>Try again</button></form>`;
    return paper.run({ input: { status: 403, body } });
  },
});

/** What GitHub sends back. It counts only in the browser that asked. */
const backShape = z.object({ code: z.string(), proof: z.string() });

/** The person made the app. An app of somebody else is not taken, so nobody can be first here. */
const made = operation({
  label: "github.made",
  input: backShape,
  depends: { read, write, ask, no, api: api.required, url: url.required },
  run: async ({ read, write, ask, no, api, url }, { input: { code }, signal }) => {
    const { person, app } = await read.run({ signal });
    if (!app) {
      const to = `${api}/app-manifests/${encodeURIComponent(code)}/conversions`;
      const got = madeShape.parse(await ask.run({ input: { to, method: "POST" }, signal }));
      if (got.owner.id !== person.id) {
        const why = `The app belongs to ${got.owner.login}, and this Turnyard to ${person.login}.`;
        return no.run({ input: { why } });
      }
      await write.run({
        input: { person, app: { client: got.client_id, secret: got.client_secret } },
      });
    }

    const location = new URL("/github", url).href;
    return new Response(null, { status: 303, headers: { location } });
  },
});

const back = operation({
  label: "github.back",
  input: backShape,
  depends: {
    read,
    ask,
    no,
    admit: admitSlot.required,
    site: site.required,
    api: api.required,
    url: url.required,
  },
  run: async ({ read, ask, no, admit, site, api, url }, { input: { code, proof }, signal }) => {
    const { person, app } = await read.run({ signal });
    if (!app) return no.run({ input: { why: "The GitHub app is not here yet." } });

    const body = {
      client_id: app.client,
      client_secret: app.secret,
      code,
      code_verifier: proof,
      redirect_uri: new URL("/github/back", url).href,
    };
    const to = `${site}/login/oauth/access_token`;
    const given = await ask.run({ input: { to, method: "POST", body }, signal });
    // GitHub says "200" also when the code is wrong or old.
    const token = tokenShape.safeParse(given);
    if (!token.success) return no.run({ input: { why: "GitHub did not accept this sign-in." } });

    const who = accountShape.parse(
      await ask.run({ input: { to: `${api}/user`, token: token.data.access_token }, signal }),
    );
    if (who.id === person.id) return admit.run({ input: { name: `GitHub ${who.login}` } });
    return no.run({ input: { why: `${who.login} cannot sign in here.` } });
  },
});

/** The code and the proof, when this browser asked for them. */
const returned = operation({
  label: "github.returned",
  input: z.object({ query: z.instanceof(URLSearchParams), cookie: z.nullable(z.string()) }),
  run: (_, { input: { query, cookie } }) => {
    const code = query.get("code");
    const [state, proof] = (new Bun.CookieMap(cookie ?? "").get(COOKIE) ?? "").split(".");
    return code && state && proof && query.get("state") === state ? { code, proof } : undefined;
  },
});

const answer = operation({
  label: "github.answer",
  input: z.object({ request: z.instanceof(Request) }),
  depends: { start, no, returned, made, back },
  run: async ({ start, no, returned, ...steps }, { input: { request }, signal }) => {
    const { pathname, searchParams: query } = new URL(request.url);
    if (pathname === "/github") return start.run({ signal });

    const input = returned.run({ input: { query, cookie: request.headers.get("cookie") } });
    if (!input) return no.run({ input: { why: "This sign-in is over, or it is not yours." } });
    return steps[pathname === "/github/made" ? "made" : "back"].run({ input, signal });
  },
});

export const github = capsule({
  label: "github",
  config: {
    file: file.required,
    url: url.required,
    person: person.required,
    site: site.required,
    api: api.required,
    wire: wire.required,
    admit: admitSlot.required,
    paper: paperSlot.required,
  },
  hooks: {
    async start({ next, log }): Promise<Handler> {
      await next();
      return {
        maxBody: 1024,
        fetch: async (request, scope) => {
          const { pathname } = new URL(request.url);
          if (!["/github", "/github/made", "/github/back"].includes(pathname)) return undefined;
          if (request.method !== "GET") return undefined;

          const got = await scope.settle(answer, { input: { request }, signal: request.signal });
          if (got.status === "success") return got.value;
          log.warn("GitHub sign-in", { path: pathname });
          return scope.run(no, { input: { why: "GitHub does not answer. Try again soon." } });
        },
      };
    },
  },
});
