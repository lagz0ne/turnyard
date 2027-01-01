import { randomUUID } from "node:crypto";

// A small GitHub: the sign-in, and the tap that makes an app. It checks what the real one checks.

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
        POST: ({ params }) => {
          const owner = account(made.get(params.code) ?? "");
          made.delete(params.code);
          if (!owner) return say(undefined);

          const client = `app-${apps.size + 1}`;
          const secret = randomUUID();
          apps.set(client, secret);
          return say({ owner, client_id: client, client_secret: secret, pem: "-", id: 1 }, 201);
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
