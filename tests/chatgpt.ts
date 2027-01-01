import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod/mini";

const askShape = z.object({ refresh_token: z.string() });

// A ChatGPT plan that is false, and the place where the official Codex renews it.

const part = (words: object) => Buffer.from(JSON.stringify(words)).toString("base64url");

/** What OpenAI gives: `n` says which one it is, and it is good for so many seconds. */
const passOf = (n: number, seconds: number) => {
  const auth = { chatgpt_plan_type: "plus", chatgpt_account_id: "acct-1", chatgpt_user_id: "me" };
  const exp = Math.floor(Date.now() / 1000) + seconds;
  const words = { exp, n, email: "me@example.com", "https://api.openai.com/auth": auth };
  return `${part({ alg: "none", typ: "JWT" })}.${part(words)}.c2ln`;
};

/** The sign-in of this folder, as Codex writes it. */
export const signIn = async (home: string, seconds: number) => {
  const pass = passOf(0, seconds);
  const tokens = {
    id_token: pass,
    access_token: pass,
    refresh_token: "again-0",
    account_id: "acct-1",
  };
  const last_refresh = new Date().toISOString();

  await mkdir(home, { recursive: true });
  await writeFile(join(home, "config.toml"), 'cli_auth_credentials_store = "file"\n');
  const words = { auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens, last_refresh };
  await writeFile(join(home, "auth.json"), JSON.stringify(words));
  return pass;
};

/** It takes each old sign-in only once, as the real one does. */
export const makeRenewer = () => {
  const asked: string[] = [];
  let over = false;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const { refresh_token: old } = askShape.parse(await request.json());
      asked.push(old);

      if (over || old !== `again-${asked.length - 1}`) {
        return Response.json({ error: { code: "refresh_token_reused" } }, { status: 401 });
      }

      const pass = passOf(asked.length, 864_000);
      const again = `again-${asked.length}`;
      return Response.json({ id_token: pass, access_token: pass, refresh_token: again });
    },
  });
  return {
    asked,
    /** What the official Codex gets. It cannot reach the real OpenAI. */
    env: {
      PATH: process.env.PATH ?? "",
      CODEX_REFRESH_TOKEN_URL_OVERRIDE: `http://127.0.0.1:${server.port}/token`,
      HTTPS_PROXY: "http://127.0.0.1:9",
      HTTP_PROXY: "http://127.0.0.1:9",
      NO_PROXY: "127.0.0.1",
    },
    end: () => {
      over = true;
    },
    close: () => server.stop(true),
  };
};
