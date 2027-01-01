import type { Handler } from "@tinkered/bun";
import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { bookSlot } from "@/stores/slots";

import {
  backShape,
  COOKIE,
  knownSlot,
  leave,
  made,
  makeApp,
  no,
  paperSlot,
  site,
  tasks,
  tasksMade,
  url,
} from "./apps";
import { accountShape, api, ask, have, person, read, wire } from "./kept";

// Sign in with GitHub, for one person. GitHub tells us who made our app and who signs in. We compare
// the number of the account and not its name, because somebody else can take a name that is free
// again.

const admitSlot = tag<Operation.Handle<Promise<Response>, { name: string }>>({
  label: "github.admit",
});

const tokenShape = z.object({ access_token: z.string() });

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
  depends: { start, tasks, no, returned, made, back, tasksMade },
  run: async ({ start, tasks, no, returned, ...steps }, { input: { request }, signal }) => {
    const { pathname, searchParams: query } = new URL(request.url);
    const cookie = request.headers.get("cookie");
    if (pathname === "/github") return start.run({ signal });
    if (pathname === "/github/tasks") return tasks.run({ input: { cookie }, signal });

    const input = returned.run({ input: { query, cookie } });
    if (!input) return no.run({ input: { why: "This sign-in is over, or it is not yours." } });
    if (pathname === "/github/made") return steps.made.run({ input, signal });
    if (pathname === "/github/back") return steps.back.run({ input, signal });
    return steps.tasksMade.run({ input, signal });
  },
});

const PATHS = ["/github", "/github/made", "/github/back", "/github/tasks", "/github/tasks/made"];

/** What a task from an issue needs: who you are at GitHub, and our app there. */
const tasksApp = operation({
  label: "github.tasksApp",
  depends: { have },
  run: async ({ have }) => {
    const { person, tasks } = (await have.run()) ?? {};
    return person && tasks && { id: tasks.id, key: tasks.key, person };
  },
});

export const github = capsule({
  label: "github",
  config: {
    book: bookSlot.required,
    url: url.required,
    person: person.required,
    site: site.required,
    api: api.required,
    wire: wire.required,
    admit: admitSlot.required,
    paper: paperSlot.required,
    known: knownSlot.required,
  },
  exports: { tasksApp },
  hooks: {
    async start({ next, log }): Promise<Handler> {
      await next();
      return {
        maxBody: 1024,
        fetch: async (request, scope) => {
          const { pathname } = new URL(request.url);
          if (!PATHS.includes(pathname)) return undefined;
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
