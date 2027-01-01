import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { recordSlot } from "@/records/shape";
import { changePaper } from "@/stores/book";
import { bookSlot } from "@/stores/slots";
import { HERE } from "@/thread/numbers";

// The machines that may work for this server. You ask for a code here and type it on the new machine.
// It works once, and for ten minutes. The machine then has a key of its own. The server keeps only the
// hash of it, so what it keeps lets nobody in.

/** The address of this server, as another machine sees it. */
const url = tag<string>({ label: "joins.url" });

/** How long a code works. */
const CODE = 10 * 60_000;

/** No letter or number that looks like another one. */
const LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/** The name of this server. It is a machine too. */
const own = tag<string>({ label: "joins.own" });

const keptShape = z.array(
  z.object({
    name: z.string(),
    at: z.number(),
    /** None: a server with a version before 0.27. A server has its name as long as it comes from the
     * same `folder`, and a new key each time it starts. */
    hash: z.optional(z.string()),
    folder: z.optional(z.string()),
    /** It has NATS and an object store. */
    shares: z.optional(z.boolean()),
  }),
);

type Kept = z.infer<typeof keptShape>;

const nameShape = z.string().check(z.regex(/^[a-z0-9][a-z0-9-]{0,30}$/));

const hashOf = operation({
  label: "joins.hashOf",
  input: z.string(),
  run: (_, { input }) => new Bun.CryptoHasher("sha256").update(input).digest("hex"),
});

const codesShape = z.array(z.object({ hash: z.string(), name: z.string(), until: z.number() }));

type Codes = z.infer<typeof codesShape>;

/** Changes the codes that nobody used yet. The ones that are over go away. */
const changeCodes = operation({
  label: "joins.changeCodes",
  input: z.object({ change: z.custom<(codes: Codes) => Codes>() }),
  depends: { changePaper },
  run: ({ changePaper }, { input: { change }, clock }) => {
    const now = clock.currentTimeMillis();
    return changePaper.run({
      input: {
        name: "codes",
        change: (text = "[]") => {
          const all = codesShape.parse(JSON.parse(text)).filter(({ until }) => until >= now);
          return JSON.stringify(change(all));
        },
      },
    });
  },
});

const kept = operation({
  label: "joins.kept",
  depends: { book: bookSlot.required },
  run: async ({ book }) => keptShape.parse(JSON.parse((await book.read("hosts")) ?? "[]")),
});

const write = operation({
  label: "joins.write",
  input: z.object({ change: z.custom<(all: Kept) => Kept>() }),
  depends: { changePaper },
  run: ({ changePaper }, { input: { change } }) =>
    changePaper.run({
      input: {
        name: "hosts",
        change: (text = "[]") => JSON.stringify(change(keptShape.parse(JSON.parse(text)))),
      },
    }),
});

/** The machines that joined, and the other servers. */
const names = operation({
  label: "joins.names",
  depends: { kept, own: own.required },
  run: async ({ kept, own }): Promise<readonly string[]> =>
    (await kept.run()).map(({ name }) => name).filter((name) => name !== own),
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
  depends: { url: url.required, own: own.required, changeCodes, hashOf, names, newCode },
  run: async (deps, { input: { name }, clock }) => {
    const { url, own, changeCodes, hashOf, names, newCode } = deps;
    if (name === HERE || name === own || !nameShape.safeParse(name).success) {
      return {
        kind: "no",
        why: `Give it a name of small letters and numbers, but not "${name === own ? own : HERE}".`,
      } as const;
    }
    if ((await names.run()).includes(name)) {
      return { kind: "no", why: `There is a machine "${name}" already.` } as const;
    }

    const code = newCode.run();
    const until = clock.currentTimeMillis() + CODE;
    const one = { hash: hashOf.run({ input: code }), name, until };
    await changeCodes.run({ input: { change: (all) => [...all, one] } });
    return { kind: "code", url, code, until } as const;
  },
});

/** Uses up a code. None: it is over, or someone used it. */
const join = operation({
  label: "joins.join",
  input: z.object({ code: z.string() }),
  depends: { changeCodes, names, hashOf, write, record: recordSlot.required },
  run: async (deps, { input: { code }, clock }) => {
    const { changeCodes, names, hashOf, write, record } = deps;
    const used = hashOf.run({ input: code });
    let name: string | undefined;
    await changeCodes.run({
      input: {
        change: (all) => {
          name = all.find(({ hash }) => hash === used)?.name;
          return all.filter(({ hash }) => hash !== used);
        },
      },
    });
    if (name === undefined) return undefined;
    // Two codes for one name: the first one counts.
    if ((await names.run()).includes(name)) return undefined;

    const key = `${crypto.randomUUID()}${crypto.randomUUID()}`;
    const one = { name, at: clock.currentTimeMillis(), hash: hashOf.run({ input: key }) };
    await write.run({ input: { change: (all) => [...all, one] } });
    const what = `The machine "${name}" joined`;
    await record.run({ input: { fact: { kind: "rule", what } } });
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
    return (await kept.run()).find((one) => one.hash === hash)?.name;
  },
});

/** Its key does not work any more. */
const remove = operation({
  label: "joins.remove",
  input: z.object({ name: z.string() }),
  depends: { names, write, record: recordSlot.required },
  run: async ({ names, write, record }, { input: { name } }) => {
    if (!(await names.run()).includes(name)) return false;
    await write.run({ input: { change: (all) => all.filter((one) => one.name !== name) } });
    const what = `The key of the machine "${name}" ended`;
    await record.run({ input: { fact: { kind: "rule", what } } });
    return true;
  },
});

/** The list of machines with this server in it. It throws when this server can not be one of them. */
const withMe = operation({
  label: "joins.withMe",
  input: z.object({ all: z.custom<Kept>(), me: z.custom<Kept[number]>() }),
  run: (_, { input: { all, me } }): Kept => {
    const there = all.find(({ name }) => name === me.name);
    if (there && there.folder !== me.folder) {
      throw new Error(
        `There is a machine "${me.name}" already, with another folder. Give this one its own TURNYARD_NAME.`,
      );
    }

    const others = all.filter(({ name }) => name !== me.name);
    const servers = [...others.filter(({ folder }) => folder !== undefined), me];
    if (servers.length > 1 && servers.some(({ shares }) => !shares)) {
      throw new Error(
        "More than one server needs TURNYARD_NATS and TURNYARD_FILES on each of them.",
      );
    }
    return there ? all.map((one) => (one.name === me.name ? me : one)) : [...all, me];
  },
});

/** This server takes its name, and keeps it as long as it starts from the same folder. It gets a key:
 * it is a machine for a gate that runs alone. Empty: there is only this server. */
const claim = operation({
  label: "joins.claim",
  input: z.object({
    /** None: its store is a file in its folder, so there is no other server. */
    place: z.optional(z.object({ folder: z.string(), shares: z.boolean() })),
  }),
  depends: { own: own.required, withMe, write, hashOf },
  run: async ({ own, withMe, write, hashOf }, { input: { place }, clock }) => {
    if (!place) return "";

    const key = `${crypto.randomUUID()}${crypto.randomUUID()}`;
    const hash = hashOf.run({ input: key });
    const me = { name: own, at: clock.currentTimeMillis(), hash, ...place };
    await write.run({ input: { change: (all) => withMe.run({ input: { all, me } }) } });
    return key;
  },
});

export const joins = capsule({
  label: "joins",
  config: {
    book: bookSlot.required,
    url: url.required,
    own: own.required,
    record: recordSlot.required,
  },
  exports: { invite, join, known, names, remove, claim },
});
