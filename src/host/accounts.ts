import { mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

import { capsule, operation, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import { readClosed, writeClosed } from "@/seal/files";
import { closeSlot, openSlot } from "@/seal/slots";

// The sign-ins of this machine: one closed file for each account. Only the gate opens them, and only
// for a call that it lets through. A ChatGPT plan is a folder: it has to renew,
// and the official Codex does that in it.

const dir = tag<string>({ label: "accounts.dir" });

/** A ChatGPT plan, in a folder of its own. */
const planSlots = {
  enter: tag<Operation.Handle<Promise<{ kind: "in" | "out" }>, { home: string }>>({
    label: "accounts.enter",
  }),
  pass: tag<
    Operation.Handle<
      Promise<{ token: string; id: string } | undefined>,
      { home: string; refused?: string | undefined }
    >
  >({ label: "accounts.pass" }),
};

/** A plan that does not renew any more. Someone must sign in again. */
export class Ended extends Error {}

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
  | {
      readonly kind: "chatgpt";
      readonly token: string;
      /** Its name at OpenAI. */
      readonly id: string;
      readonly agent: "codex";
    }
  | ({ readonly kind: "proxy" } & z.infer<typeof proxyShape>)
  | {
      /** An API key that stays at the server. The gate there adds it to a call. */
      readonly kind: "gate";
      readonly url: string;
      /** What lets this machine in there. */
      readonly key: string;
      /** The name of the account there. */
      readonly as: string;
      /** Another one when the API key is a new one. */
      readonly mark: string;
      readonly agent: Coder;
    };

/** An API key that stays at the server. */
export type FarSignIn = Extract<SignIn, { kind: "gate" }>;

/** The API keys that the server has for this machine. */
const farSlot = tag<Operation.Handle<Promise<FarSignIn | undefined>, { name: string }>>({
  label: "accounts.far",
});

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

const isFolder = operation({
  label: "accounts.isFolder",
  input: z.object({ path: z.string() }),
  run: async (_, { input: { path } }) => {
    const known = await stat(path).catch(() => undefined);
    return known?.isDirectory() ?? false;
  },
});

/** The new sign-in takes the place of the old one. */
const put = operation({
  label: "accounts.put",
  input: z.object({ half: z.string(), name: z.string() }),
  depends: { dir: dir.required, isFolder },
  run: async ({ dir, isFolder }, { input: { half, name } }) => {
    const path = join(dir, name);
    // A file takes the place of a file at once. A folder must go first.
    const folders = await Promise.all(
      [half, path].map((one) => isFolder.run({ input: { path: one } })),
    );
    if (folders.includes(true)) await rm(path, { recursive: true, force: true });
    await rename(half, path);
  },
});

const write = operation({
  label: "accounts.write",
  input: z.object({ name: z.string(), file: z.string() }),
  depends: { dir: dir.required, put, writeClosed },
  run: async ({ dir, put, writeClosed }, { input: { name, file }, random }) => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const half = join(dir, `.${random.uuid()}`);
    await writeClosed.run({ input: { path: half, name: `accounts/${name}`, text: file } });
    await put.run({ input: { half, name } });
  },
});

const save = operation({
  label: "accounts.save",
  input: z.object({ name: z.string(), token: z.string(), proxy: proxyIn }),
  depends: { fileOf, write },
  run: async ({ fileOf, write }, { input: { name, token, proxy } }) => {
    if (!nameShape.safeParse(name).success) return { kind: "bad name" } as const;
    const file = fileOf.run({ input: { token: token.trim(), proxy } });
    if (file === undefined) return { kind: "bad token" } as const;

    await write.run({ input: { name, file } });
    return { kind: "saved" } as const;
  },
});

/** You sign in to a ChatGPT plan, and it stays here under this name. */
const enter = operation({
  label: "accounts.enterPlan",
  input: z.object({ name: z.string() }),
  depends: { dir: dir.required, enter: planSlots.enter.required, put },
  run: async ({ dir, enter, put }, { input: { name }, random, signal }) => {
    if (!nameShape.safeParse(name).success) return { kind: "bad name" } as const;
    const half = join(dir, `.${random.uuid()}`);
    const { kind } = await enter.run({ input: { home: half }, signal });
    if (kind === "in") {
      await put.run({ input: { half, name } });
      return { kind: "saved" } as const;
    }

    await rm(half, { recursive: true, force: true });
    return { kind: "not in" } as const;
  },
});

/** What `login` kept in a file, or the API key at the server. */
const readKey = operation({
  label: "accounts.readKey",
  input: z.object({ name: nameShape }),
  depends: { dir: dir.required, far: farSlot.optional, readClosed },
  run: async (
    { dir, far, readClosed },
    { input: { name } },
  ): Promise<Exclude<SignIn, { kind: "chatgpt" }>> => {
    const path = join(dir, name);
    const file = await readClosed.run({ input: { path, name: `accounts/${name}` } });
    if (file === undefined) {
      const there = far.present ? await far.value.run({ input: { name } }) : undefined;
      if (there) return there;
      throw new Error(`Nobody signed in to "${name}" here. Run: turnyard login ${name}`);
    }

    if (file.startsWith("{")) return { kind: "proxy", ...proxyShape.parse(JSON.parse(file)) };
    const agent = file.startsWith("sk-ant-") ? "claude" : "codex";
    return { kind: file.startsWith("sk-ant-oat") ? "plan" : "key", token: file, agent };
  },
});

/** A proxy that you have already pays for the calls of another agent from now on. Its key stays. */
const change = operation({
  label: "accounts.change",
  input: z.object({ name: z.string(), agent: z.string() }),
  depends: { readKey, write },
  run: async ({ readKey, write }, { input: { name, agent } }) => {
    const known = z.enum(coders).safeParse(agent).data;
    if (!known) return { kind: "bad agent" } as const;

    const got = await readKey.settle({ input: { name } });
    if (got.status !== "success" || got.value.kind !== "proxy") {
      return { kind: "no proxy" } as const;
    }

    const { kind: _, ...proxy } = got.value;
    await write.run({ input: { name, file: JSON.stringify({ ...proxy, agent: known }) } });
    return { kind: "saved" } as const;
  },
});

/** Read for each call, so a new sign-in works at once. */
const read = operation({
  label: "accounts.read",
  input: z.object({
    name: nameShape,
    /** The provider did not take this pass. A plan renews it. */
    refused: z.optional(z.string()),
  }),
  depends: { dir: dir.required, isFolder, pass: planSlots.pass.required, readKey },
  run: async ({ dir, isFolder, pass, readKey }, { input: { name, refused } }): Promise<SignIn> => {
    const home = join(dir, name);
    if (await isFolder.run({ input: { path: home } })) {
      const known = await pass.run({ input: { home, refused } });
      if (known) return { kind: "chatgpt", token: known.token, id: known.id, agent: "codex" };
      const way = `turnyard login ${name} --chatgpt`;
      throw new Ended(`ChatGPT did not renew the sign-in "${name}". If it stays so, run: ${way}`);
    }

    return readKey.run({ input: { name } });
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
  config: {
    dir: dir.required,
    close: closeSlot.required,
    open: openSlot.required,
    // How a ChatGPT plan signs in, and how it gets a pass.
    enter: planSlots.enter.required,
    pass: planSlots.pass.required,
    far: farSlot.optional,
  },
  exports: { save, change, enter, read, works },
});
