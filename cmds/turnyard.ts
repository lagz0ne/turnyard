#!/usr/bin/env bun
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { run } from "@tinkered/bun";
import { createScope } from "@tinkered/core";
import { version } from "root/package.json";

import { cli } from "@/surfaces/cli";
import { paste } from "@/surfaces/paste";

import { envShape } from "./env";

// The command. `serve` is the server, `app` is the terminal app, `join` and `host` make this a machine
// of another server, `gate` is only the door to the models, `loop` is our own small agent, `login` keeps a token here, `setup` gets what the agents need, `copy` brings the
// threads into Postgres, `restored` makes all fit after a backup came back, and each other one only calls the server.

if (process.argv[2] === "serve") await import("./serve");
else if (process.argv[2] === "login") {
  if (process.argv.includes("--chatgpt")) await import("./login-chatgpt");
  else if (process.argv.includes("--server")) await import("./login-server");
  else if (process.argv.includes("--agent") && !process.argv.includes("--proxy")) {
    await import("./login-agent");
  } else await import("./login");
} else if (process.argv[2] === "setup") await import("./setup");
else if (process.argv[2] === "join") await import("./join");
else if (process.argv[2] === "copy") await import("./copy");
else if (process.argv[2] === "restored") await import("./restored");
else if (process.argv[2] === "app") {
  if (process.stdin.isTTY && process.stdout.isTTY) await import("./app");
  else {
    process.stderr.write("This needs a terminal. In a script, use `turnyard send` and `read`.\n");
    process.exitCode = 2;
  }
} else if (process.argv[2] === "host") await import("./host");
else if (process.argv[2] === "gate") await import("./gate");
else if (process.argv[2] === "loop") await import("./loop");
else if (process.argv[2] === "--version") process.stdout.write(`${version}\n`);
else {
  await run(async ({ env, args, stdout, stderr, exit, signal }) => {
    const given = envShape.parse(env);
    const kept = await readFile(join(given.TURNYARD_HOME, "key"), "utf8").catch(() => "");
    const line = cli({
      wire: fetch,
      url: given.TURNYARD_URL ?? `http://127.0.0.1:${given.TURNYARD_PORT}`,
      key: given.TURNYARD_KEY ?? kept.trim(),
      stdout,
      stderr,
      terminal: process.stderr.isTTY,
      by: given.USER,
      stdin: process.stdin,
    });

    const scope = createScope({ signal, capsules: [paste, line] });
    void scope.run(line.command, { input: { argv: [...args] }, signal }).then(
      (code) => exit(code),
      () => exit(1),
    );
    return scope;
  });
}
