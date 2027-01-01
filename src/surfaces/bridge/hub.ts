import { createPrivateKey, createSign } from "node:crypto";

import { operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

// Calls to GitHub as our app: for one repository at a time, and only for its issues.

export type App = {
  readonly id: number;
  readonly key: string;
  /** The only account whose comments count. */
  readonly person: { readonly id: number; readonly login: string };
};

/** None: nobody made the app yet. */
export const appSlot = tag<Operation.Handle<Promise<App | undefined>, void>>({
  label: "bridge.app",
});

export const api = tag<string>({ label: "bridge.api" });
/** Only a start file has the network. */
export const wire = tag<typeof fetch>({ label: "bridge.wire" });

/** A pass of GitHub works for an hour. We take a new one before that. */
const EARLY = 5 * 60_000;

/** The passes that we have, by repository. */
const passes = resource({
  label: "bridge.passes",
  factory: () => new Map<string, { readonly token: string; readonly until: number }>(),
});

/** Shows GitHub that we are the app, for some minutes. */
const sign = operation({
  label: "bridge.sign",
  input: z.object({ app: z.custom<App>() }),
  run: (_, { input: { app }, clock }) => {
    const now = Math.floor(clock.currentTimeMillis() / 1000);
    // One minute back: the clock of GitHub can be behind ours.
    const claims = { iss: app.id, iat: now - 60, exp: now + 480 };
    const body = [{ alg: "RS256", typ: "JWT" }, claims]
      .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
      .join(".");
    const proof = createSign("RSA-SHA256").update(body).sign(createPrivateKey(app.key));
    return `${body}.${proof.toString("base64url")}`;
  },
});

/** Does it help to ask again later? GitHub says 403 too when we ask too often. */
const passing = operation({
  label: "bridge.passing",
  input: z.object({ status: z.number(), headers: z.instanceof(Headers) }),
  run: (_, { input: { status, headers } }) => {
    if (status >= 500 || status === 429 || status === 401) return true;
    if (status !== 403) return false;
    return headers.has("retry-after") || headers.get("x-ratelimit-remaining") === "0";
  },
});

const askShape = z.object({
  path: z.string(),
  method: z.optional(z.string()),
  body: z.optional(z.record(z.string(), z.unknown())),
});

/** `no`: GitHub does not do it, and asking again does not help. */
export type Got =
  | { readonly kind: "ok"; readonly body: unknown }
  | { readonly kind: "no"; readonly status: number };

/** One call. It throws when it can work later. */
const ask = operation({
  label: "bridge.ask",
  input: z.object({ ...askShape.shape, token: z.string() }),
  depends: { wire: wire.required, api: api.required, passing },
  run: async ({ wire, api, passing }, { input, signal }): Promise<Got> => {
    const { path, method, body, token } = input;
    const got = await wire(`${api}${path}`, {
      method,
      signal,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "turnyard",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (got.ok) return { kind: "ok", body: await got.json() };

    await got.body?.cancel();
    const { status, headers } = got;
    if (passing.run({ input: { status, headers } })) throw new Error(`GitHub answers ${status}.`);
    return { kind: "no", status };
  },
});

/** A pass for the issues of one repository. None: you did not pick it at GitHub. */
const passFor = operation({
  label: "bridge.passFor",
  input: z.object({ repo: z.string() }),
  depends: { app: appSlot.required, passes, sign, ask },
  run: async ({ app: readApp, passes, sign, ask }, { input: { repo }, signal, clock }) => {
    const had = passes.get(repo);
    if (had && had.until - EARLY > clock.currentTimeMillis()) return had.token;

    const app = await readApp.run();
    if (!app) return undefined;

    const token = sign.run({ input: { app } });
    const place = await ask.run({ input: { path: `/repos/${repo}/installation`, token }, signal });
    if (place.kind === "no") return undefined;

    const { id } = z.object({ id: z.number() }).parse(place.body);
    const path = `/app/installations/${id}/access_tokens`;
    const body = { repositories: [repo.split("/")[1]], permissions: { issues: "write" } };
    const got = await ask.run({ input: { path, method: "POST", body, token }, signal });
    if (got.kind === "no") return undefined;

    const pass = z.object({ token: z.string(), expires_at: z.string() }).parse(got.body);
    passes.set(repo, { token: pass.token, until: Date.parse(pass.expires_at) });
    return pass.token;
  },
});

/** One call for a repository. `path` starts after its name. */
export const call = operation({
  label: "bridge.call",
  input: z.object({ repo: z.string(), ...askShape.shape }),
  depends: { passFor, passes, ask },
  run: async ({ passFor, passes, ask }, { input, signal }): Promise<Got> => {
    const { repo, path, method, body } = input;
    const token = await passFor.run({ input: { repo }, signal });
    if (token === undefined) return { kind: "no", status: 404 };

    const to = { path: `/repos/${repo}${path}`, method, body, token };
    const got = await ask.settle({ input: to, signal });
    if (got.status === "success") return got.value;
    // The pass can be the reason: you took the repository away, and gave it back.
    passes.delete(repo);
    throw new Error("GitHub does not answer now.");
  },
});

const commentShape = z.object({
  id: z.number(),
  body: z.string(),
  user: z.nullable(z.object({ id: z.number(), login: z.string() })),
  created_at: z.string(),
  updated_at: z.string(),
  issue_url: z.string(),
  performed_via_github_app: z.optional(z.nullable(z.object({ id: z.number(), name: z.string() }))),
});

export type Comment = z.infer<typeof commentShape>;

const MOST = 100;

/** The comments of a repository or of one issue that changed after this time, the oldest first. */
export const commentsSince = operation({
  label: "bridge.commentsSince",
  input: z.object({ repo: z.string(), path: z.string(), since: z.string() }),
  depends: { call },
  run: async (
    { call },
    { input: { repo, path, since }, signal },
  ): Promise<Comment[] | undefined> => {
    const all: Comment[] = [];
    for (let page = 1; ; page += 1) {
      const query = new URLSearchParams({
        since,
        sort: "updated",
        direction: "asc",
        per_page: `${MOST}`,
        page: `${page}`,
      });
      const got = await call.run({
        input: { repo, path: `${path}/comments?${query.toString()}` },
        signal,
      });
      if (got.kind === "no") return undefined;

      const some = z.array(commentShape).parse(got.body);
      all.push(...some);
      if (some.length < MOST) return all;
    }
  },
});

/** Writes a comment once. After a stop, or with no answer, it looks for its mark first. */
export const comment = operation({
  label: "bridge.comment",
  input: z.object({
    repo: z.string(),
    number: z.number(),
    /** The same mark is the same comment. */
    mark: z.string(),
    text: z.string(),
    /** It was not written before this time. */
    since: z.number(),
  }),
  depends: { call, commentsSince, app: appSlot.required },
  run: async (deps, { input: { repo, number, mark, text, since }, signal }) => {
    const { call, commentsSince, app } = deps;
    const path = `/issues/${number}`;
    const sign = `<!-- turnyard ${mark} -->`;
    const time = new Date(since).toISOString();
    const all = await commentsSince.run({ input: { repo, path, since: time }, signal });
    const { id: own } = (await app.run()) ?? {};
    const had = all?.find(
      (one) => one.performed_via_github_app?.id === own && one.body.endsWith(sign),
    );
    if (had) return had.id;

    const body = { body: `${text}\n\n${sign}` };
    const got = await call.run({
      input: { repo, path: `${path}/comments`, method: "POST", body },
      signal,
    });
    return got.kind === "ok" ? commentShape.parse(got.body).id : undefined;
  },
});
