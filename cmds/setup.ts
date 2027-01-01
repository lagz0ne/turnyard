import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { run } from "@tinkered/bun";
import { createScope } from "@tinkered/core";
import lock from "root/bun.lock" with { type: "text" };
import image from "root/image/Dockerfile" with { type: "text" };

import { kit } from "@/agents/claude/kit";
import { codexProgram } from "@/agents/codex/program";
import { npm } from "@/agents/npm";
import { bwrap } from "@/host/bwrap";
import { docker } from "@/host/docker";

import { envShape, SOURCE } from "./env";

// `turnyard setup`: gets Claude Code, and makes the image of the containers. `turnyard setup codex`
// gets Codex. You can run both again.

await run(async ({ env, args, stdout, stderr, exit, signal }) => {
  const { TURNYARD_HOME: home, TURNYARD_RUNNER: runs, ...rest } = envShape.parse(env);
  if (process.platform !== "linux") {
    stderr.write("An agent needs a server on Linux. The other commands work here too.\n");
    exit(1);
    return createScope({ signal });
  }

  await mkdir(home, { recursive: true, mode: 0o700 });
  const parts = npm({ lock, wire: fetch });
  const from = { parts: parts.find, get: parts.get, there: parts.isThere };
  const program = kit({ dir: SOURCE ? undefined : join(home, "claude-code"), ...from });
  const other = codexProgram({ dir: join(home, "codex"), source: SOURCE, ...from });
  const machine = { PATH: rest.PATH, HOME: rest.HOME, DOCKER_HOST: rest.DOCKER_HOST };
  const tool = docker({ home, env: machine });
  const fast = bwrap({
    program: Bun.which("bwrap", { PATH: rest.PATH }),
    images: join(home, "images"),
    temp: join(home, "temp"),
    env: machine,
    docker: tool.command,
    id: tool.image,
    sweep: tool.sweep,
  });
  const scope = createScope({ signal, capsules: [parts, program, other, tool, fast] });

  if (args[1] === "codex") {
    stdout.write("Gets Codex from npm. It is about 120 MB.\n");
    await scope.run(other.install, { signal });
    stdout.write(`Codex is here: ${await scope.run(other.look, { signal })}.\n`);
    exit(0);
    return scope;
  }

  stdout.write("Gets Claude Code from npm. It is about 100 MB.\n");
  const got = await scope.run(program.install, { signal });
  if (got.kind !== "source") stdout.write(`Claude Code is here: ${got.version}.\n`);

  stdout.write("Makes the image of the containers.\n");
  const build = Bun.spawn(["docker", "build", "--tag", "turnyard", "-"], {
    stdin: new Blob([image]),
    stdout: "inherit",
    stderr: "inherit",
    signal,
  });
  const code = await build.exited;
  if (code === 0 && runs === "bwrap") {
    await scope.run(fast.version, { signal });
    stdout.write("Takes the files out of the image, for bubblewrap.\n");
    await scope.run(fast.files, { input: { image: "turnyard" }, signal });
  }
  exit(code);
  return scope;
});
