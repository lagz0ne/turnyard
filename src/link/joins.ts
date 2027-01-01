import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join as path } from "node:path";

import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { HERE } from "@/thread/numbers";

// The machines that may work for this server. You ask for a code here and type it on the new machine.
// It works once, and for ten minutes. The machine then has a key of its own. The server keeps only the
// hash of it, so its file lets nobody in.

const file = tag<string>({ label: "joins.file" });

/** The address of this server, as another machine sees it. */
const url = tag<string>({ label: "joins.url" });

/** How long a code works. */
const CODE = 10 * 60_000;

/** No letter or number that looks like another one. */
const LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

const keptShape = z.array(z.object({ name: z.string(), at: z.number(), hash: z.string() }));

type Kept = z.infer<typeof keptShape>;

const nameShape = z.string().check(z.regex(/^[a-z0-9][a-z0-9-]{0,30}$/));

const hashOf = operation({
  label: "joins.hashOf",
  input: z.string(),
  run: (_, { input }) => new Bun.CryptoHasher("sha256").update(input).digest("hex"),
});

/** The codes that nobody used yet. They are gone when the server stops. */
const codes = resource({
  label: "joins.codes",
  factory: () => new Map<string, { readonly name: string; readonly until: number }>(),
});

/** What the file holds. Each call of a machine needs it, so it is read once. */
const kept = resource({
  label: "joins.kept",
  depends: { file: file.required },
  factory: ({ file }) => ({
    all: readFile(file, "utf8")
      .catch(() => "[]")
      .then((text): Kept => keptShape.parse(JSON.parse(text))),
  }),
});

/** One change at a time: each one waits for the one before. */
const write = operation({
  label: "joins.write",
  input: z.object({ change: z.custom<(all: Kept) => Kept>() }),
  depends: { file: file.required, kept },
  run: async ({ file, kept }, { input: { change }, random }) => {
    const before = kept.all;
    const mine = before.then(async (had) => {
      const all = change(had);
      const half = path(dirname(file), `.${random.uuid()}`);

      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(half, JSON.stringify(all), { mode: 0o600 });
      await rename(half, file);

      return all;
    });
    kept.all = mine.catch(() => before);
    await mine;
  },
});

/** The machines that joined. */
const names = operation({
  label: "joins.names",
  depends: { kept },
  run: async ({ kept }): Promise<readonly string[]> => (await kept.all).map(({ name }) => name),
});

/** Twelve letters: nobody can guess that in ten minutes. */
const newCode = operation({
  label: "joins.newCode",
  run: () => {
    const all = [...crypto.getRandomValues(new Uint8Array(12))];
    const letters = all.map((n) => LETTERS[n % LETTERS.length]).join("");
    return `${letters.slice(0, 4)}-${letters.slice(4, 8)}-${letters.slice(8)}`;
  },
});

/** A code for a new machine, or why not. */
const invite = operation({
  label: "joins.invite",
  input: z.object({ name: z.string() }),
  depends: { url: url.required, codes, names, newCode },
  run: async ({ url, codes, names, newCode }, { input: { name }, clock }) => {
    if (name === HERE || !nameShape.safeParse(name).success) {
      return {
        kind: "no",
        why: `Give it a name of small letters and numbers, but not "here".`,
      } as const;
    }
    if ((await names.run()).includes(name)) {
      return { kind: "no", why: `There is a machine "${name}" already.` } as const;
    }

    const code = newCode.run();
    const until = clock.currentTimeMillis() + CODE;
    codes.set(code, { name, until });
    return { kind: "code", url, code, until } as const;
  },
});

/** Uses up a code. None: it is over, or someone used it. */
const join = operation({
  label: "joins.join",
  input: z.object({ code: z.string() }),
  depends: { codes, names, hashOf, write },
  run: async ({ codes, names, hashOf, write }, { input: { code }, clock }) => {
    const found = codes.get(code);
    codes.delete(code);
    const { name, until = 0 } = found ?? {};
    if (name === undefined || until < clock.currentTimeMillis()) return undefined;
    // Two codes for one name: the first one counts.
    if ((await names.run()).includes(name)) return undefined;

    const key = `${crypto.randomUUID()}${crypto.randomUUID()}`;
    const one = { name, at: clock.currentTimeMillis(), hash: hashOf.run({ input: key }) };
    await write.run({ input: { change: (all) => [...all, one] } });
    return { name, key };
  },
});

/** The machine that has this key. */
const known = operation({
  label: "joins.known",
  input: z.object({ header: z.nullable(z.string()) }),
  depends: { kept, hashOf },
  run: async ({ kept, hashOf }, { input: { header } }) => {
    if (!header?.startsWith("Bearer ")) return undefined;
    const hash = hashOf.run({ input: header.slice("Bearer ".length) });
    return (await kept.all).find((one) => one.hash === hash)?.name;
  },
});

/** Its key does not work any more. */
const remove = operation({
  label: "joins.remove",
  input: z.object({ name: z.string() }),
  depends: { names, write },
  run: async ({ names, write }, { input: { name } }) => {
    if (!(await names.run()).includes(name)) return false;
    await write.run({ input: { change: (all) => all.filter((one) => one.name !== name) } });
    return true;
  },
});

export const joins = capsule({
  label: "joins",
  config: { file: file.required, url: url.required },
  exports: { invite, join, known, names, remove },
});
