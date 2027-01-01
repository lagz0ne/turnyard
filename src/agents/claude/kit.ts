import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

import type { query } from "@anthropic-ai/claude-agent-sdk";
import { capsule, operation, resource, tag } from "@tinkered/core";
import { z } from "zod/mini";

// Claude Code itself. It belongs to Anthropic, so our program file does not have it in it:
// `turnyard setup` gets the original from npm, in the version of our lock file.

const SDK = "@anthropic-ai/claude-agent-sdk";

/** Where setup puts it. None: this runs from the source, and `bun install` has it. */
const dir = tag<string | undefined>({ label: "kit.dir", default: undefined });

/** The text of our lock file: the versions, and the hash of each package. */
const lock = tag<string>({ label: "kit.lock", default: "" });

const registry = tag<string>({ label: "kit.registry", default: "https://registry.npmjs.org" });

/** How it calls the registry. Only a start file has the network. */
const wire = tag<typeof fetch>({ label: "kit.wire", default: fetch });

/** The code that setup put here. Only a start file can load it. */
const given = tag<unknown>({ label: "kit.given", default: undefined });

/** The processor of this machine. The program runs in a container, so it is always for Linux. */
const arch = tag<string>({ label: "kit.arch", default: process.arch });

export type Kit = {
  readonly query: typeof query;
  /** The program. None: the SDK finds it. */
  readonly program?: string | undefined;
};

type Part = { readonly name: string; readonly version: string; readonly hash: string };

/** The packages that it needs, as our lock file names them. */
const parts = operation({
  label: "kit.parts",
  depends: { lock, arch },
  run: ({ lock, arch }): Part[] =>
    [SDK, `${SDK}-linux-${arch}`, "zod"].map((name) => {
      const line = lock.split("\n").find((one) => one.trim().startsWith(`"${name}": [`)) ?? "";
      const [, version] = /@(\d[^"@]*)"/.exec(line) ?? [];
      const [, hash] = /"sha512-([^"]+)"\]/.exec(line) ?? [];
      if (!version || !hash) throw new Error(`Claude Code is not made for this machine: ${name}.`);
      return { name, version, hash };
    }),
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

const fetchPart = operation({
  label: "kit.fetchPart",
  input: z.object({ part: z.custom<Part>(), into: z.string() }),
  depends: { registry, wire },
  run: async ({ registry, wire }, { input: { part, into }, signal }) => {
    const { name, version, hash } = part;
    const url = `${registry}/${name}/-/${basename(name)}-${version}.tgz`;
    const got = await wire(url, { signal });
    if (!got.ok || !got.body) throw new Error(`${url} says ${got.status}.`);

    const packed = join(into, `${basename(name)}.tgz`);
    const file = await open(packed, "w");
    const sum = createHash("sha512");
    for await (const bytes of got.body) {
      sum.update(bytes);
      await file.write(bytes);
    }
    await file.close();
    if (sum.digest("base64") !== hash) throw new Error(`${url} is not the package that we know.`);

    const at = join(into, "node_modules", name);
    await mkdir(at, { recursive: true });
    await promisify(execFile)("tar", ["-xzf", packed, "-C", at, "--strip-components=1"]);
    await rm(packed);
  },
});

const isThere = operation({
  label: "kit.isThere",
  input: z.object({ path: z.string() }),
  run: (_, { input: { path } }) =>
    stat(path).then(
      () => true,
      () => false,
    ),
});

/** Gets it, when it is not here yet. */
const install = operation({
  label: "kit.install",
  depends: { place, parts, fetchPart, isThere },
  run: async ({ place, parts, fetchPart, isThere }) => {
    const at = place.run();
    if (at === undefined) return { kind: "source" } as const;
    const version = basename(at);
    if (await isThere.run({ input: { path: at } })) return { kind: "there", version } as const;

    await mkdir(dirname(at), { recursive: true });
    const into = await mkdtemp(`${at}.`);
    try {
      await Promise.all(parts.run().map((part) => fetchPart.run({ input: { part, into } })));
      await rename(into, at);
    } finally {
      await rm(into, { recursive: true, force: true });
    }

    return { kind: "new", version } as const;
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
  depends: { place, isThere },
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

export const kit = capsule({
  label: "kit",
  config: { dir, lock, registry, wire, given, arch },
  exports: { install, find, look, load },
});
