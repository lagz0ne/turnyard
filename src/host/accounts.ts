import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

// The sign-ins of this machine: one file for each account, that only you can read. Only the gate
// reads them, and only for a call that it lets through.

const dir = tag<string>({ label: "accounts.dir" });

/** A name is a file name too, so it can be no path. */
const nameShape = z.string().check(z.regex(/^[a-z0-9][a-z0-9-]*$/i));

/** An API key, or what `claude setup-token` prints. */
const tokenShape = z.string().check(z.regex(/^sk-ant-(api|oat)[\w-]+$/));

/** A proxy of yours that has the real sign-in, such as CLIProxyAPI or LiteLLM. */
const proxyShape = z.strictObject({
  url: z.url({ protocol: /^https?$/ }),
  /** What the proxy wants from us. */
  key: z.string().check(z.regex(/^[\x21-\x7e]+$/)),
  /** The name of the account in the proxy. None: the proxy has only one, or picks it. */
  as: z.optional(nameShape),
});

export type SignIn =
  | { readonly kind: "key" | "plan"; readonly token: string }
  | ({ readonly kind: "proxy" } & z.infer<typeof proxyShape>);

/** The file of an account: the token alone, or a proxy. None: it is no sign-in. */
const fileOf = operation({
  label: "accounts.fileOf",
  input: z.object({
    token: z.string(),
    proxy: z.optional(z.object({ url: z.string(), as: z.optional(z.string()) })),
  }),
  run: (_, { input: { token, proxy } }) => {
    if (!proxy) return tokenShape.safeParse(token).data;
    const known = proxyShape.safeParse({ ...proxy, key: token }).data;
    return known && JSON.stringify(known);
  },
});

const save = operation({
  label: "accounts.save",
  input: z.object({
    name: z.string(),
    token: z.string(),
    proxy: z.optional(z.object({ url: z.string(), as: z.optional(z.string()) })),
  }),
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
    return { kind: file.startsWith("sk-ant-api") ? "key" : "plan", token: file };
  },
});

export const accounts = capsule({
  label: "accounts",
  config: { dir: dir.required },
  exports: { save, read },
});
