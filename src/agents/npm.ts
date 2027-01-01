import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";

import { capsule, operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

// Gets the programs of the agents from npm, in the versions of our lock file. They belong to their
// makers, so our program file does not have them in it.

/** The text of our lock file: the versions, and the hash of each package. */
const lock = tag<string>({ label: "npm.lock", default: "" });

const registry = tag<string>({ label: "npm.registry", default: "https://registry.npmjs.org" });

/** How it calls the registry. Only a start file has the network. */
const wire = tag<typeof fetch>({ label: "npm.wire", default: fetch });

export type Part = {
  /** The name of its folder. */
  readonly name: string;
  /** Its name in the registry. It is another one for a program that has a package for each system. */
  readonly real: string;
  readonly version: string;
  readonly hash: string;
};

/** These packages, as our lock file names them. */
const find = operation({
  label: "npm.find",
  input: z.object({ names: z.array(z.string()) }),
  depends: { lock },
  run: ({ lock }, { input: { names } }): Part[] => {
    const lines = lock.split("\n").map((line) => line.trim());
    return names.map((name) => {
      const line = lines.find((one) => one.startsWith(`"${name}": [`)) ?? "";
      const [, real, version] = /: \["(@?[^"@]+)@(\d[^"]*)"/.exec(line) ?? [];
      const [, hash] = /"sha512-([^"]+)"\]/.exec(line) ?? [];
      if (!real || !version || !hash) throw new Error(`It is not made for this machine: ${name}.`);
      return { name, real, version, hash };
    });
  },
});

const fetchPart = operation({
  label: "npm.fetchPart",
  input: z.object({ part: z.custom<Part>(), into: z.string() }),
  depends: { registry, wire },
  run: async ({ registry, wire }, { input: { part, into }, signal }) => {
    const { name, real, version, hash } = part;
    const url = `${registry}/${real}/-/${basename(real)}-${version}.tgz`;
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
  label: "npm.isThere",
  input: z.object({ path: z.string() }),
  run: (_, { input: { path } }) =>
    stat(path).then(
      () => true,
      () => false,
    ),
});

/** Puts these packages into this folder, all or none. */
const get = operation({
  label: "npm.get",
  input: z.object({ parts: z.custom<readonly Part[]>(), at: z.string() }),
  depends: { fetchPart, isThere },
  run: async ({ fetchPart, isThere }, { input: { parts, at } }) => {
    if (await isThere.run({ input: { path: at } })) return { kind: "there" } as const;

    await mkdir(dirname(at), { recursive: true });
    const into = await mkdtemp(`${at}.`);
    try {
      await Promise.all(parts.map((part) => fetchPart.run({ input: { part, into } })));
      await rename(into, at);
    } finally {
      await rm(into, { recursive: true, force: true });
    }

    return { kind: "new" } as const;
  },
});

export const npm = capsule({
  label: "npm",
  config: { lock, registry, wire },
  exports: { find, get, isThere },
});
