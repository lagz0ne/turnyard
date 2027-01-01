import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exits } from "@tinkered/cli/test";
import { createScope } from "@tinkered/core";
import { expect, test } from "vite-plus/test";

import { kit } from "@/agents/claude/kit";
import { codexProgram } from "@/agents/codex/program";
import { npm } from "@/agents/npm";

// How a program file gets the agents: from a registry that plays npm.

const SDK = "@anthropic-ai/claude-agent-sdk";

const pack = async (files: Record<string, string>) => {
  const dir = await mkdtemp(join(tmpdir(), "turnyard-pack-"));
  await mkdir(join(dir, "package"));
  for (const [name, text] of Object.entries(files)) {
    await writeFile(join(dir, "package", name), text);
  }
  execFileSync("tar", ["-czf", join(dir, "all.tgz"), "-C", dir, "package"]);
  return readFile(join(dir, "all.tgz"));
};

const begin = async (change: (body: Buffer) => Buffer = (body) => body) => {
  const packed = {
    [SDK]: await pack({ "sdk.mjs": "export const query = () => 'asked';" }),
    [`${SDK}-linux-x64`]: await pack({ claude: "the program" }),
    "@openai/codex-linux-x64": await pack({ "README.md": "" }),
    zod: await pack({ "index.js": "" }),
  };
  const line = ([name, body]: [string, Buffer]) =>
    `    "${name}": ["${name}@1.2.3", "", {}, "sha512-${createHash("sha512").update(body).digest("base64")}"],`;
  const lock = Object.entries(packed).map(line).join("\n");

  const asked: string[] = [];
  const registry = Bun.serve({
    port: 0,
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      asked.push(pathname);
      const found = Object.entries(packed).find(([name]) => pathname.startsWith(`/${name}/-/`));
      return found
        ? new Response(new Uint8Array(change(found[1])))
        : new Response("", { status: 404 });
    },
  });
  const dir = join(await mkdtemp(join(tmpdir(), "turnyard-kit-")), "claude-code");

  const open = async (
    more: {
      arch?: string;
      lock?: string;
      dir?: string | undefined;
      given?: unknown;
      /** The packages of `bun install`, for Codex. */
      source?: string;
    } = {},
  ) => {
    const { lock: text = lock, source, ...rest } = more;
    const parts = npm({ lock: text, registry: registry.url.origin });
    const from = { parts: parts.find, get: parts.get, there: parts.isThere };
    const own = kit({ dir, arch: "x64", ...from, ...rest });
    const other = codexProgram({ dir: `${dir}-codex`, arch: "x64", source, ...from });

    const capsules = [exits({ file: process.env.TINKER_EXITS }), parts, own, other];
    const scope = await createScope({ capsules }).ready;
    return {
      install: () => scope.run(own.install),
      find: () => scope.run(own.find),
      look: () => scope.run(own.look),
      load: () => scope.run(own.load),
      file: () => scope.run(own.file),
      installCodex: () => scope.run(other.install),
      lookCodex: () => scope.run(other.look),
      fileCodex: () => scope.run(other.file),
    };
  };
  return { open, asked, dir, registry };
};

test("setup gets the packages of our lock file once, and then the agent can start", async () => {
  const { open, asked, dir, registry } = await begin();
  const { install, find, look, load } = await open();
  expect(await find()).toBeUndefined();
  await expect(load()).rejects.toThrow("Run: turnyard setup");
  await expect(look()).rejects.toThrow("1.2.3 is not here. Run: turnyard setup");

  expect(await install()).toEqual({ kind: "new", version: "1.2.3" });
  expect(await install()).toEqual({ kind: "there", version: "1.2.3" });
  expect(asked.toSorted()).toEqual([
    `/${SDK}-linux-x64/-/claude-agent-sdk-linux-x64-1.2.3.tgz`,
    `/${SDK}/-/claude-agent-sdk-1.2.3.tgz`,
    "/zod/-/zod-1.2.3.tgz",
  ]);

  await expect(look()).rejects.toThrow("1.2.3 is new here. Start the server again.");

  // The start file loads the code, and gives it to the next scope.
  const given: unknown = await import((await find()) ?? "");
  const started = await open({ given });
  expect(await started.look()).toBe("1.2.3");
  const { query, program = "" } = await started.load();
  expect(query).toBeTypeOf("function");
  expect(await readFile(program, "utf8")).toBe("the program");
  expect(await started.file()).toBe(program);
  expect(await readdir(dir)).toEqual(["1.2.3"]);
  await registry.stop();
});

test("a package with another hash, or none for this machine, leaves nothing behind", async () => {
  const { open, dir, registry } = await begin((body) => Buffer.concat([body, Buffer.from("x")]));
  const { install } = await open();
  await expect(install()).rejects.toThrow("is not the package that we know");
  expect(await readdir(dir)).toEqual([]);

  await registry.stop(true);
  await expect(install()).rejects.toThrow();
  const other = await open({ arch: "riscv64" });
  await expect(other.install()).rejects.toThrow("not made for this machine");
});

test("from the source, the packages are there already", async () => {
  const { open, registry } = await begin();
  const { install, find, load, installCodex } = await open({ dir: undefined, source: "/none" });
  expect(await find()).toBeUndefined();

  expect(await install()).toEqual({ kind: "source" });
  expect(await installCodex()).toEqual({ kind: "source" });
  expect((await load()).program).toBeUndefined();
  await registry.stop();
});

test("our real lock file names each package for both processors", async () => {
  const lock = await readFile("bun.lock", "utf8");
  const { open, registry } = await begin();
  for (const arch of ["x64", "arm64"]) {
    const { install } = await open({ lock, arch });
    // The registry here has other bytes: so the real hash was asked for.
    await expect(install()).rejects.toThrow(/says 404|not the package that we know/);
  }
  await registry.stop();
});

test("setup gets Codex too, only when you ask for it", async () => {
  const { open, asked, dir, registry } = await begin();
  const { installCodex, lookCodex, fileCodex } = await open();
  await expect(lookCodex()).rejects.toThrow("Codex 1.2.3 is not here. Run: turnyard setup codex");

  expect(await installCodex()).toEqual({ kind: "new", version: "1.2.3" });
  expect(await installCodex()).toEqual({ kind: "there", version: "1.2.3" });
  expect(asked).toEqual(["/@openai/codex-linux-x64/-/codex-linux-x64-1.2.3.tgz"]);

  // The real package has the program here.
  const bin = "vendor/x86_64-unknown-linux-musl/bin";
  const at = join(`${dir}-codex`, "1.2.3/node_modules/@openai/codex-linux-x64", bin);
  await mkdir(at, { recursive: true });
  await writeFile(join(at, "codex"), "");
  expect(await fileCodex()).toBe(join(at, "codex"));
  await registry.stop();
});
