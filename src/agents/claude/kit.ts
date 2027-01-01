import { basename, join } from "node:path";

import type { query } from "@anthropic-ai/claude-agent-sdk";
import { capsule, operation, resource, tag, type Operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Part } from "@/agents/npm";

// Claude Code itself. It belongs to Anthropic, so our program file does not have it in it:
// `turnyard setup` gets the original from npm, in the version of our lock file.

const SDK = "@anthropic-ai/claude-agent-sdk";

/** Where setup puts it. None: this runs from the source, and `bun install` has it. */
const dir = tag<string | undefined>({ label: "kit.dir", default: undefined });

const findSlot = tag<Operation.Handle<Part[], { names: string[] }>>({ label: "kit.find" });

const getSlot = tag<
  Operation.Handle<Promise<{ kind: "there" | "new" }>, { parts: readonly Part[]; at: string }>
>({ label: "kit.get" });

const thereSlot = tag<Operation.Handle<Promise<boolean>, { path: string }>>({
  label: "kit.there",
});

/** The code that setup put here. Only a start file can load it. */
const given = tag<unknown>({ label: "kit.given", default: undefined });

/** The processor of this machine. The program runs in a container, so it is always for Linux. */
const arch = tag<string>({ label: "kit.arch", default: process.arch });

export type Kit = {
  readonly query: typeof query;
  /** The program. None: the SDK finds it. */
  readonly program?: string | undefined;
};

/** The packages that it needs. */
const parts = operation({
  label: "kit.parts",
  depends: { find: findSlot.required, arch },
  run: ({ find, arch }) => find.run({ input: { names: [SDK, `${SDK}-linux-${arch}`, "zod"] } }),
});

/** Each version has its own folder. */
const place = operation({
  label: "kit.place",
  depends: { dir, parts },
  run: ({ dir, parts }) => {
    if (dir === undefined) return undefined;
    return join(dir, parts.run()[0]?.version ?? "");
  },
});

/** Gets it, when it is not here yet. */
const install = operation({
  label: "kit.install",
  depends: { place, parts, get: getSlot.required },
  run: async ({ place, parts, get }) => {
    const at = place.run();
    if (at === undefined) return { kind: "source" } as const;
    const { kind } = await get.run({ input: { parts: parts.run(), at } });
    return { kind, version: basename(at) };
  },
});

const sdkShape = z.object({
  query: z.custom<typeof query>((value) => typeof value === "function"),
});

const sdkModule = resource({
  label: "module:claude-agent-sdk",
  factory: async () => {
    const { query } = await import("@anthropic-ai/claude-agent-sdk");
    return { query };
  },
});

/** From the source: `bun install` has it. */
const fromSource = operation({
  label: "kit.fromSource",
  depends: { sdk: sdkModule },
  run: async ({ sdk }): Promise<Kit> => ({ query: sdk.query }),
});

/** Where the code is that setup put here. */
const find = operation({
  label: "kit.find",
  depends: { place, isThere: thereSlot.required },
  run: async ({ place, isThere }) => {
    const at = place.run();
    if (at === undefined) return undefined;
    const sdk = join(at, "node_modules", SDK, "sdk.mjs");
    return (await isThere.run({ input: { path: sdk } })) ? sdk : undefined;
  },
});

/** Which version is here, and if this server can use it. */
const look = operation({
  label: "kit.look",
  depends: { place, find, given },
  run: async ({ place, find, given }) => {
    const at = place.run();
    if (at === undefined) return "from the source";
    const version = basename(at);
    if (!(await find.run())) throw new Error(`${version} is not here. Run: turnyard setup`);

    if (given === undefined) throw new Error(`${version} is new here. Start the server again.`);
    return version;
  },
});

const load = operation({
  label: "kit.load",
  depends: { place, arch, fromSource, given },
  run: async ({ place, arch, fromSource, given }): Promise<Kit> => {
    const at = place.run();
    if (at === undefined) return fromSource.run();
    if (given === undefined) {
      throw new Error(
        "Claude Code is not here yet. Run: turnyard setup. Then start the server again.",
      );
    }

    const { query } = sdkShape.parse(given);
    return { query, program: join(at, "node_modules", `${SDK}-linux-${arch}`, "claude") };
  },
});

/** Only the file. None: the SDK knows where it is. */
const fileOf = operation({
  label: "kit.fileOf",
  depends: { load },
  run: async ({ load }) => (await load.run()).program,
});

export const kit = capsule({
  label: "kit",
  config: {
    dir,
    given,
    arch,
    // How it comes from npm.
    parts: findSlot.required,
    get: getSlot.required,
    there: thereSlot.required,
  },
  exports: { install, find, look, load, file: fileOf },
});
