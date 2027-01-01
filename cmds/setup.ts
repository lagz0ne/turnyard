import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { run } from "@tinkered/bun";
import { createScope } from "@tinkered/core";
import lock from "root/bun.lock" with { type: "text" };
import image from "root/image/Dockerfile" with { type: "text" };

import { kit } from "@/agents/claude/kit";

import { envShape } from "./env";

// `turnyard setup`: gets Claude Code, and makes the image of its containers. You can run it again.

await run(async ({ env, stdout, stderr, exit, signal }) => {
  const { TURNYARD_HOME: home } = envShape.parse(env);
  if (process.platform !== "linux") {
    stderr.write("Claude Code needs a server on Linux. The other commands work here too.\n");
    exit(1);
    return createScope({ signal });
  }

  await mkdir(home, { recursive: true, mode: 0o700 });
  const program = kit({
    dir: Bun.isStandaloneExecutable ? join(home, "claude-code") : undefined,
    lock,
    wire: fetch,
  });
  const scope = createScope({ signal, capsules: [program] });
  stdout.write("Gets Claude Code from npm. It is about 100 MB.\n");
  const got = await scope.run(program.install, { signal });
  if (got.kind !== "source") stdout.write(`Claude Code is here: ${got.version}.\n`);

  stdout.write("Makes the image of the containers.\n");
  const docker = Bun.spawn(["docker", "build", "--tag", "turnyard", "-"], {
    stdin: new Blob([image]),
    stdout: "inherit",
    stderr: "inherit",
    signal,
  });
  exit(await docker.exited);
  return scope;
});
