import { operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { api, ask, read, write, accountShape } from "./kept";

// Our small apps at GitHub. The person makes each one with one tap (GitHub calls this way a
// "manifest"), so nobody has to copy a secret. One is for the sign-in, and can read nothing. The
// other one reads and writes comments, in the repositories that the person picks.

type Op<T, I> = Operation.Handle<T, I>;

/** The address of the page, as the browser sees it. */
export const url = tag<string>({ label: "github.url" });
/** The site of GitHub. */
export const site = tag<string>({ label: "github.site" });

export const paperSlot = tag<Op<Response, { status: number; body: string }>>({
  label: "github.paper",
});

/** The phone or computer with this cookie. None: nobody signed in there. */
export const knownSlot = tag<Op<Promise<unknown>, { cookie: string | null }>>({
  label: "github.known",
});

/** Ties the answer of GitHub to the browser that asked. */
export const COOKIE = "turnyard-github";
/** How long you can take on the pages of GitHub, in seconds. */
const WAITS = 3600;
/** GitHub takes no longer name for an app. */
const LONGEST = 34;

const madeShape = z.object({
  owner: accountShape,
  id: z.number(),
  client_id: z.string(),
  client_secret: z.string(),
  pem: z.string(),
  html_url: z.string(),
});

/** What GitHub sends back. It counts only in the browser that asked. */
export const backShape = z.object({ code: z.string(), proof: z.string() });

/** The way back to us. GitHub gives `state` back, and `proof` never leaves the browser and us. */
export const leave = operation({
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

const toldShape = z.object({
  /** Where GitHub sends you with the app. */
  back: z.string(),
  name: z.string(),
  words: z.string(),
  more: z.record(z.string(), z.unknown()),
});

/** One button, and GitHub shows the rest. */
const form = operation({
  label: "github.form",
  input: toldShape,
  depends: { url: url.required, site: site.required, paper: paperSlot.required, leave },
  run: ({ url, site, paper, leave }, { input: { back, name, words, more }, random }) => {
    const state = random.uuid();
    const manifest = JSON.stringify({
      name: `${name} ${new URL(url).host}`.slice(0, LONGEST),
      url,
      hook_attributes: { url: new URL("/github/hook", url).href, active: false },
      redirect_url: new URL(back, url).href,
      public: false,
      default_events: [],
      ...more,
    });
    const body = `<p>${words}</p>
<form method="post" action="${Bun.escapeHTML(`${site}/settings/apps/new?state=${state}`)}">
<input type="hidden" name="manifest" value="${Bun.escapeHTML(manifest)}">
<button>Make it on GitHub</button></form>`;
    const response = paper.run({ input: { status: 200, body } });
    return leave.run({ input: { response, state, proof: "app" } });
  },
});

/** The first time: the app for the sign-in. */
export const makeApp = operation({
  label: "github.makeApp",
  input: z.object({ name: z.string() }),
  depends: { url: url.required, form },
  run: ({ url, form }, { input: { name } }) =>
    form.run({
      input: {
        back: "/github/made",
        name: "Turnyard",
        words: `This is the first time. GitHub needs a small app for the sign-in. It can read
nothing of yours. Be signed in to GitHub as <b>${Bun.escapeHTML(name)}</b>.`,
        more: {
          callback_urls: [new URL("/github/back", url).href],
          default_permissions: {},
        },
      },
    }),
});

export const no = operation({
  label: "github.no",
  input: z.object({ why: z.string() }),
  depends: { paper: paperSlot.required },
  run: ({ paper }, { input: { why } }) => {
    const body = `<p>${Bun.escapeHTML(why)}</p>
<form action="/github"><button>Try again</button></form>`;
    return paper.run({ input: { status: 403, body } });
  },
});

const go = operation({
  label: "github.go",
  input: z.object({ to: z.string() }),
  run: (_, { input: { to } }) =>
    new Response(null, {
      status: 303,
      headers: { location: to, "cache-control": "no-store" },
    }),
});

/** The app that somebody made. One of somebody else does not count: so nobody can be first. */
const takeApp = operation({
  label: "github.takeApp",
  input: z.object({ code: z.string(), person: accountShape }),
  depends: { ask, no, api: api.required },
  run: async ({ ask, no, api }, { input: { code, person }, signal }) => {
    const to = `${api}/app-manifests/${encodeURIComponent(code)}/conversions`;
    const app = madeShape.parse(await ask.run({ input: { to, method: "POST" }, signal }));
    if (app.owner.id === person.id) return app;

    const why = `The app belongs to ${app.owner.login}, and this Turnyard to ${person.login}.`;
    return no.run({ input: { why } });
  },
});

/** The app for the sign-in is there. */
export const made = operation({
  label: "github.made",
  input: backShape,
  depends: { read, write, takeApp, go, url: url.required },
  run: async ({ read, write, takeApp, go, url }, { input: { code }, signal }) => {
    const kept = await read.run({ signal });
    if (!kept.app) {
      const got = await takeApp.run({ input: { code, person: kept.person }, signal });
      if (got instanceof Response) return got;
      const app = { client: got.client_id, secret: got.client_secret };
      await write.run({ input: { ...kept, app } });
    }

    return go.run({ input: { to: new URL("/github", url).href } });
  },
});

/** You pick the repositories at GitHub. */
const pick = operation({
  label: "github.pick",
  input: z.object({ page: z.string() }),
  depends: { go },
  run: ({ go }, { input: { page } }) => go.run({ input: { to: `${page}/installations/new` } }),
});

/** Tasks from issues: the app for it, and then its repositories. Only for who is signed in. */
export const tasks = operation({
  label: "github.tasks",
  input: z.object({ cookie: z.nullable(z.string()) }),
  depends: { known: knownSlot.required, read, go, pick, form, url: url.required },
  run: async ({ known, read, go, pick, form, url }, { input: { cookie }, signal }) => {
    const who = await known.run({ input: { cookie } });
    if (who === undefined) return go.run({ input: { to: new URL("/in", url).href } });

    const { person, tasks: app } = await read.run({ signal });
    if (app) return pick.run({ input: { page: app.page } });

    return form.run({
      input: {
        back: "/github/tasks/made",
        name: "Turnyard tasks",
        words: `With this app, a comment of yours on an issue becomes a task. It can read and write
issues, in the repositories that you pick in the next step. It cannot read your code. Be signed in to
GitHub as <b>${Bun.escapeHTML(person.login)}</b>.`,
        more: { setup_url: url, default_permissions: { issues: "write" } },
      },
    });
  },
});

/** The app for the tasks is there. */
export const tasksMade = operation({
  label: "github.tasksMade",
  input: backShape,
  depends: { read, write, takeApp, pick },
  run: async ({ read, write, takeApp, pick }, { input: { code }, signal }) => {
    const kept = await read.run({ signal });
    if (kept.tasks) return pick.run({ input: { page: kept.tasks.page } });

    const got = await takeApp.run({ input: { code, person: kept.person }, signal });
    if (got instanceof Response) return got;

    const { id, pem: key, html_url: page } = got;
    await write.run({ input: { ...kept, tasks: { id, key, page } } });
    return pick.run({ input: { page } });
  },
});
