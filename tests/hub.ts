import { createVerify, generateKeyPairSync, randomUUID } from "node:crypto";

// A small GitHub: the sign-in, the tap that makes an app, and the comments on one issue. It checks
// what the real one checks.

const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
});

/** The only app that reads issues here. */
const APP = { id: 9, name: "Turnyard tasks" };
const ISSUE = 12;

const people = new Map([
  ["lagz0ne", 42],
  ["stranger", 7],
]);

export const makeHub = () => {
  /** Who is signed in to GitHub in this browser. */
  let who = "lagz0ne";
  let broken = false;
  const made = new Map<string, string>();
  const apps = new Map<string, string>();
  const given = new Map<string, { client: string; challenge: string; back: string; who: string }>();
  const tokens = new Map<string, string>();

  const account = (login: string) => {
    const id = people.get(login.toLowerCase());
    return id ? { id, login } : undefined;
  };

  /** The repository where the app is installed. None: you did not pick one yet. */
  let picked: string | undefined;
  /** GitHub writes the next comment, and its answer gets lost. */
  let cuts = false;
  let locked = false;
  let count = 100;
  const passes = new Set<string>();
  const eyes: number[] = [];
  const comments: ReturnType<typeof makeComment>[] = [];

  const makeComment = (by: string, body: string, app?: { id: number; name: string }) => {
    const time = new Date().toISOString().replace(/\.\d+Z$/, "Z");
    return {
      id: (count += 1),
      body,
      user: { id: people.get(by) ?? 0, login: by },
      created_at: time,
      updated_at: time,
      issue_url: `https://api.github.com/repos/lagz0ne/shop/issues/${ISSUE}`,
      performed_via_github_app: app ?? null,
    };
  };

  /** Is it our app that asks? */
  const signed = (request: Request) => {
    const [head = "", body = "", proof = ""] = passIn(request).split(".");
    const right = createVerify("RSA-SHA256").update(`${head}.${body}`);
    if (!right.verify(publicKey, proof, "base64url")) return false;
    const { iss, iat, exp } = JSON.parse(Buffer.from(body, "base64url").toString());
    return iss === APP.id && iat < exp && exp - iat <= 600;
  };

  const passIn = (request: Request) =>
    request.headers.get("authorization")?.replace("Bearer ", "") ?? "";

  /** What the app may do in the repository that you picked. */
  const inRepo = (request: Request & { params: { repo: string } }, answer: () => Response) => {
    if (broken) return say({ message: "no" }, 502);
    if (!passes.has(passIn(request))) return say({ message: "Bad credentials" }, 401);
    return request.params.repo === picked ? answer() : say(undefined);
  };

  const listed = (request: Request, all: typeof comments) => {
    const { searchParams } = new URL(request.url);
    const since = searchParams.get("since") ?? "";
    const most = Number(searchParams.get("per_page") ?? 30);
    const from = (Number(searchParams.get("page") ?? 1) - 1) * most;
    return say(all.filter((one) => one.updated_at >= since).slice(from, from + most));
  };

  const say = (body: unknown, status = body ? 200 : 404) =>
    Response.json(body ?? { message: "Not Found" }, { status });

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    routes: {
      "/users/:name": ({ params }) => say(account(params.name)),
      "/user": (request) => {
        const token = request.headers.get("authorization")?.replace("Bearer ", "") ?? "";
        return say(account(tokens.get(token) ?? ""), tokens.has(token) ? 200 : 401);
      },
      "/app-manifests/:code/conversions": {
        POST: ({ params, url: to }) => {
          const owner = account(made.get(params.code) ?? "");
          made.delete(params.code);
          if (!owner) return say(undefined);

          const client = `app-${apps.size + 1}`;
          const secret = randomUUID();
          apps.set(client, secret);
          const html_url = new URL("/apps/turnyard-tasks", to).href;
          const ids = { id: APP.id, client_id: client, client_secret: secret };
          return say({ owner, ...ids, pem: privateKey, html_url }, 201);
        },
      },
      "/login/oauth/access_token": {
        POST: async (request) => {
          const body = await request.json();
          const grant = given.get(body.code);
          given.delete(body.code);

          const proof = new Bun.CryptoHasher("sha256").update(body.code_verifier);
          const sent = [body.client_id, proof.digest("base64url"), body.redirect_uri].join();
          const right = [grant?.client, grant?.challenge, grant?.back].join();
          if (!grant || sent !== right || apps.get(grant.client) !== body.client_secret) {
            return say({ error: "bad_verification_code" }, 200);
          }

          const token = `ghu_${randomUUID()}`;
          tokens.set(token, grant.who);
          return say({ access_token: token, token_type: "bearer", scope: "" });
        },
      },
      "/repos/lagz0ne/:repo/installation": (request) => {
        if (!signed(request)) return say({ message: "Bad credentials" }, 401);
        return say(request.params.repo === picked ? { id: 5 } : undefined);
      },
      "/app/installations/5/access_tokens": {
        POST: async (request) => {
          const { repositories, permissions } = await request.json();
          const right = repositories.join() === picked && permissions.issues === "write";
          if (!signed(request) || !right) return say({ message: "Bad credentials" }, 401);

          const token = `ghs_${randomUUID()}`;
          passes.add(token);
          return say({ token, expires_at: new Date(Date.now() + 3_600_000).toISOString() }, 201);
        },
      },
      "/repos/lagz0ne/:repo/issues/comments": (request) =>
        inRepo(request, () => listed(request, comments)),
      "/repos/lagz0ne/:repo/issues/comments/:id/reactions": {
        POST: (request) =>
          inRepo(request, () => {
            eyes.push(Number(request.params.id));
            return say({ id: 1 }, 201);
          }),
      },
      "/repos/lagz0ne/:repo/issues/12": (request) =>
        inRepo(request, () =>
          say({
            title: "The search is slow",
            html_url: "https://github.com/lagz0ne/shop/issues/12",
            body: "It takes 3 seconds.\nPlease help.",
            user: { login: "stranger" },
            comments: comments.length,
          }),
        ),
      "/repos/lagz0ne/:repo/issues/12/comments": {
        GET: (request) => inRepo(request, () => listed(request, comments)),
        POST: async (request) => {
          const { body } = await request.json();
          return inRepo(request, () => {
            if (locked) return say({ message: "Issue is locked" }, 403);

            const made = makeComment("turnyard-tasks[bot]", body, APP);
            comments.push(made);
            if (!cuts) return say(made, 201);
            cuts = false;
            return say({ message: "lost" }, 502);
          });
        },
      },
    },
    fetch: () => say(undefined),
  });
  const url = server.url.origin;

  return {
    url,
    /** What the server of Turnyard uses to reach it. */
    wire: Object.assign(
      async (...args: Parameters<typeof fetch>) => {
        if (broken) throw new Error("no network");
        return fetch(...args);
      },
      { preconnect: fetch.preconnect },
    ),
    breaks: (now: boolean) => void (broken = now),
    signIn: (name: string) => void (who = name),
    /** You install the app in this repository. */
    pick: (repo?: string) => void (picked = repo),
    /** Somebody writes a comment on the issue. */
    write: (by: string, body: string, app?: { id: number; name: string }) => {
      const made = makeComment(by, body, app);
      comments.push(made);
      return made;
    },
    cut: () => void (cuts = true),
    /** Nobody can write a comment on the issue now. */
    lock: (now: boolean) => void (locked = now),
    /** What our app wrote there, with no marks. */
    told: () =>
      comments
        .filter((one) => one.performed_via_github_app?.id === APP.id)
        .map(({ body }) => body.replace(/\n\n<!-- .* -->$/, "")),
    eyes,
    /** You tap "Create GitHub App". The answer is where GitHub sends you. */
    create: (manifest: { redirect_url: string }, state: string) => {
      const code = randomUUID();
      made.set(code, who);
      return `${manifest.redirect_url}?${new URLSearchParams({ code, state }).toString()}`;
    },
    /** You tap "Authorize". */
    authorize: (to: URL) => {
      const { client_id = "", state = "", ...more } = Object.fromEntries(to.searchParams);
      const { redirect_uri: back = "", code_challenge: challenge = "" } = more;
      const code = randomUUID();
      given.set(code, { client: client_id, challenge, back, who });
      return `${back}?${new URLSearchParams({ code, state }).toString()}`;
    },
    close: () => server.stop(true),
  };
};

/** A browser that keeps its cookies, and follows nothing by itself. */
export const makeBrowser = (base: string) => {
  const jar = new Bun.CookieMap();
  return {
    jar,
    open: async (path: string) => {
      const { pathname, search } = new URL(path, base);
      const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
      const got = await fetch(new URL(pathname + search, base), {
        redirect: "manual",
        headers: { cookie },
      });
      for (const one of got.headers.getSetCookie()) {
        const { name, value } = Bun.Cookie.parse(one);
        jar.set(name, value);
      }
      return { status: got.status, to: got.headers.get("location") ?? "", text: await got.text() };
    },
  };
};
