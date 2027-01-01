import { homedir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";

import { ndJsonStream } from "@agentclientprotocol/sdk";
import { run } from "@tinkered/bun";
import { createScope } from "@tinkered/core";
import { version } from "root/package.json";
import { z } from "zod/mini";

import { loop } from "@/loop";

// `turnyard loop`: our own small agent. Turnyard starts it in the container of a thread, and talks with
// it by ACP on its input and output. It is not for a person.

const envShape = z.object({
  ANTHROPIC_BASE_URL: z.url(),
  ANTHROPIC_AUTH_TOKEN: z.string(),
  TURNYARD_LOOP_MODEL: z.string(),
});

const TEN_MINUTES = 600_000;

await run(async ({ env, exit, signal }) => {
  const { ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: key, ...rest } = envShape.parse(env);
  const own = loop({
    version,
    work: process.cwd(),
    dir: join(homedir(), ".loop"),
    patience: TEN_MINUTES,
    provider: { url, key },
    model: rest.TURNYARD_LOOP_MODEL,
    wire: fetch,
  });

  const scope = createScope({ signal, capsules: [own] });
  const line = ndJsonStream(Writable.toWeb(process.stdout), Bun.stdin.stream());
  void scope.run(own.speak, { input: { line }, signal }).then(
    () => exit(0),
    () => exit(1),
  );
  return scope;
});
