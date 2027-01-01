import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

// The sign-ins of this machine: one file for each account, that only you can read. Only the gate
// reads them, and only for a call that it lets through.

const dir = tag<string>({ label: "accounts.dir" });

/** A name is a file name too, so it can be no path. */
const nameShape = z.string().check(z.regex(/^[a-z0-9][a-z0-9-]*$/i));

/** The agents that need a sign-in. A sign-in works only in its own agent. */
export const coders = ["claude", "codex"] as const;

export type Coder = (typeof coders)[number];

/** An API key of Anthropic or OpenAI, or what `claude setup-token` prints. */
const tokenShape = z.string().check(z.regex(/^sk-(ant-(api|oat)|(?!ant-))[\w-]+$/));

/** A proxy of yours that has the real sign-in, such as CLIProxyAPI or LiteLLM. */
const proxyShape = z.strictObject({
  url: z.url({ protocol: /^https?$/ }),
  /** What the proxy wants from us. */
  key: z.string().check(z.regex(/^[\x21-\x7e]+$/)),
  /** The name of the account in the proxy. None: the proxy has only one, or picks it. */
  as: z.optional(nameShape),
  /** The agent that it is for: a proxy can have accounts of each maker. */
  agent: z._default(z.enum(coders), "claude"),
});

export type SignIn =
  | { readonly kind: "key" | "plan"; readonly token: string; readonly agent: Coder }
  | ({ readonly kind: "proxy" } & z.infer<typeof proxyShape>);

/** A proxy, as the command line names it. */
const proxyIn = z.optional(
  z.object({
    url: z.string(),
    as: z.optional(z.string()),
    agent: z.optional(z.string()),
  }),
);

/** The file of an account: the token alone, or a proxy. None: it is no sign-in. */
const fileOf = operation({
  label: "accounts.fileOf",
  input: z.object({ token: z.string(), proxy: proxyIn }),
  run: (_, { input: { token, proxy } }) => {
    if (!proxy) return tokenShape.safeParse(token).data;
    const known = proxyShape.safeParse({ ...proxy, key: token }).data;
    return known && JSON.stringify(known);
  },
});

const save = operation({
  label: "accounts.save",
  input: z.object({ name: z.string(), token: z.string(), proxy: proxyIn }),
  depends: { dir: dir.required, fileOf },
  run: async ({ dir, fileOf }, { input: { name, token, proxy }, random }) => {
    if (!nameShape.safeParse(name).success) return { kind: "bad name" } as const;
    const file = fileOf.run({ input: { token: token.trim(), proxy } });
    if (file === undefined) return { kind: "bad token" } as const;

    await mkdir(dir, { recursive: true, mode: 0o700 });
    const half = join(dir, `.${random.uuid()}`);
    await writeFile(half, file, { mode: 0o600 });
    await rename(half, join(dir, name));
    return { kind: "saved" } as const;
  },
});

/** Read for each call, so a new sign-in works at once. */
const read = operation({
  label: "accounts.read",
  input: z.object({ name: nameShape }),
  depends: { dir: dir.required },
  run: async ({ dir }, { input: { name } }): Promise<SignIn> => {
    const file = await readFile(join(dir, name), "utf8").catch(() => {
      throw new Error(`Nobody signed in to "${name}" here. Run: turnyard login ${name}`);
    });
    if (file.startsWith("{")) return { kind: "proxy", ...proxyShape.parse(JSON.parse(file)) };
    const agent = file.startsWith("sk-ant-") ? "claude" : "codex";
    return { kind: file.startsWith("sk-ant-oat") ? "plan" : "key", token: file, agent };
  },
});

/** The first of these accounts that works in this agent. */
const fit = operation({
  label: "accounts.fit",
  input: z.object({ names: z.array(z.string()), agent: z.enum(coders) }),
  depends: { read },
  run: async ({ read }, { input: { names, agent } }) => {
    for (const name of names) {
      const known = await read.run({ input: { name } });
      if (known.agent === agent) return name;
    }
    throw new Error(`No account of this project works in ${agent}: ${names.join(", ")}.`);
  },
});

/** The agents that these accounts work in. An account that nobody signed in to has none. */
const works = operation({
  label: "accounts.works",
  input: z.object({ names: z.array(z.string()) }),
  depends: { read },
  run: async ({ read }, { input: { names } }) => {
    const all = await Promise.all(names.map((name) => read.settle({ input: { name } })));
    const mine = all.flatMap((got) => (got.status === "success" ? [got.value.agent] : []));
    return coders.filter((agent) => mine.includes(agent));
  },
});

export const accounts = capsule({
  label: "accounts",
  config: { dir: dir.required },
  exports: { save, read, fit, works },
});
