import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { connect } from "./wire";

// A ChatGPT plan. The official Codex signs in to it and renews it, in a folder of its own on this
// machine. We only read the pass of the moment, for the gate. So no container gets the sign-in, and
// two runs cannot renew it at the same time.

const programSlot = tag<Operation.Handle<Promise<{ file: string }>, void>>({
  label: "codexPlan.program",
});

/** What the program gets beside its folder. */
const env = tag<Readonly<Record<string, string | undefined>>>({ label: "codexPlan.env" });

const homeIn = z.object({ home: z.string() });

/** The program, and what it gets for this folder. */
const ready = operation({
  label: "codexPlan.ready",
  input: homeIn,
  depends: { program: programSlot.required, env: env.required },
  run: async ({ program, env }, { input: { home } }) => {
    const { file } = await program.run();
    return { file, env: { ...env, CODEX_HOME: home } };
  },
});

/** You sign in: the program shows an address and a code. It is over when you are signed in. */
const enter = operation({
  label: "codexPlan.enter",
  input: homeIn,
  depends: { ready },
  run: async ({ ready }, { input: { home }, signal }) => {
    const { file, env } = await ready.run({ input: { home } });
    await mkdir(home, { recursive: true, mode: 0o700 });
    await writeFile(join(home, "config.toml"), 'cli_auth_credentials_store = "file"\n');

    const program = spawn(file, ["login", "--device-auth"], { stdio: "inherit", signal, env });
    const [code] = z
      .tuple([z.nullable(z.number()), z.unknown()])
      .parse(await once(program, "exit"));
    return { kind: code === 0 ? "in" : "out" } as const;
  },
});

const fileShape = z.object({
  tokens: z.object({ access_token: z.string(), account_id: z.string() }),
});

const passShape = z.object({ exp: z.number() });

/** The pass of the moment, and until when it is good. None: nobody is signed in there. */
const readPass = operation({
  label: "codexPlan.readPass",
  input: homeIn,
  run: async (_, { input: { home } }) => {
    const text = await readFile(join(home, "auth.json"), "utf8").catch(() => "{}");
    const known = fileShape.safeParse(JSON.parse(text)).data;
    if (!known) return undefined;

    const { access_token: token, account_id: id } = known.tokens;
    const said = Buffer.from(token.split(".")[1] ?? "", "base64url").toString();
    const { exp } = passShape.parse(JSON.parse(said));
    return { token, id, until: exp * 1000 };
  },
});

/** With a bad network it does not wait longer. */
const SLOW = 60_000;

const renew = operation({
  label: "codexPlan.renew",
  input: homeIn,
  depends: { ready, connect },
  run: async ({ ready, connect }, { input: { home } }) => {
    const { file, env } = await ready.run({ input: { home } });
    const program = spawn(file, ["app-server"], { env, timeout: SLOW });
    const wire = connect.run({ input: { program } });

    await wire.call("initialize", { clientInfo: { name: "turnyard", version: "1" } });
    wire.tell("initialized");
    await wire.call("account/read", { refreshToken: true });
    program.kill();
  },
});

/** One at a time for each folder: the second one would use an old sign-in, and end both. */
const renewing = resource({
  label: "codexPlan.renewing",
  factory: () => new Map<string, Promise<unknown>>(),
});

/** It must not end in the middle of a call. */
const SPARE = 10 * 60_000;

/** The pass for a call. One that ends soon, or that was refused, renews first. None: you must sign
 * in again. */
const pass = operation({
  label: "codexPlan.pass",
  input: z.object({ home: z.string(), refused: z.optional(z.string()) }),
  depends: { readPass, renew, renewing },
  run: async ({ readPass, renew, renewing }, { input: { home, refused }, clock }) => {
    const known = await readPass.run({ input: { home } });
    if (!known) return undefined;
    const lasts = known.until - clock.currentTimeMillis() > SPARE;
    if (lasts && known.token !== refused) return known;

    const work = renewing.get(home) ?? renew.settle({ input: { home } });
    renewing.set(home, work);
    await work;
    renewing.delete(home);
    const now = await readPass.run({ input: { home } });
    return now && now.until > clock.currentTimeMillis() ? now : undefined;
  },
});

export const codexPlan = capsule({
  label: "codexPlan",
  config: { program: programSlot.required, env: env.required },
  exports: { enter, pass },
});
