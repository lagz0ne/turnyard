import { join } from "node:path";

import { capsule, operation, tag, type Operation } from "@tinkered/core";

import type { Part } from "@/agents/npm";

// The program of Codex. `turnyard setup codex` gets the original from npm.

const NAME = "@openai/codex-linux";

/** Where setup puts it. */
const dir = tag<string>({ label: "codexProgram.dir" });

/** The packages of `bun install`, when this runs from the source. None: only setup gets it. */
const source = tag<string | undefined>({ label: "codexProgram.source", default: undefined });

/** The processor of this machine. The program runs in a container, so it is always for Linux. */
const arch = tag<string>({ label: "codexProgram.arch", default: process.arch });

const findSlot = tag<Operation.Handle<Part[], { names: string[] }>>({
  label: "codexProgram.find",
});

const getSlot = tag<
  Operation.Handle<Promise<{ kind: "there" | "new" }>, { parts: readonly Part[]; at: string }>
>({ label: "codexProgram.get" });

const thereSlot = tag<Operation.Handle<Promise<boolean>, { path: string }>>({
  label: "codexProgram.there",
});

const parts = operation({
  label: "codexProgram.parts",
  depends: { find: findSlot.required, arch },
  run: ({ find, arch }) => {
    const all = find.run({ input: { names: [`${NAME}-${arch}`] } });
    return { all, version: /^[\d.]+/.exec(all[0]?.version ?? "")?.[0] ?? "" };
  },
});

/** Gets it, when it is not here yet. */
const install = operation({
  label: "codexProgram.install",
  depends: { dir: dir.required, source, parts, get: getSlot.required },
  run: async ({ dir, source, parts, get }) => {
    if (source !== undefined) return { kind: "source" } as const;
    const { all, version } = parts.run();
    const { kind } = await get.run({ input: { parts: all, at: join(dir, version) } });
    return { kind, version };
  },
});

const arches: Readonly<Record<string, string>> = { x64: "x86_64", arm64: "aarch64" };

/** The file of the program. */
const load = operation({
  label: "codexProgram.load",
  depends: { dir: dir.required, source, parts, arch, there: thereSlot.required },
  run: async ({ dir, source, parts, arch, there }) => {
    const { version } = parts.run();
    const from = source ?? join(dir, version, "node_modules");
    const system = `${arches[arch] ?? arch}-unknown-linux-musl`;
    const file = join(from, `${NAME}-${arch}`, "vendor", system, "bin", "codex");

    if (await there.run({ input: { path: file } })) return { file, version };
    throw new Error(`Codex ${version} is not here. Run: turnyard setup codex`);
  },
});

/** Only the file. */
const fileOf = operation({
  label: "codexProgram.fileOf",
  depends: { load },
  run: async ({ load }): Promise<string | undefined> => (await load.run()).file,
});

/** Which version is here. */
const look = operation({
  label: "codexProgram.look",
  depends: { load },
  run: async ({ load }) => (await load.run()).version,
});

export const codexProgram = capsule({
  label: "codexProgram",
  config: {
    dir: dir.required,
    source,
    arch,
    // How it comes from npm.
    parts: findSlot.required,
    get: getSlot.required,
    there: thereSlot.required,
  },
  exports: { install, load, look, file: fileOf },
});
