import { homedir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";

import { ndJsonStream } from "@agentclientprotocol/sdk";
import { run } from "@tinkered/bun";
import { createScope } from "@tinkered/core";
import { version } from "root/package.json";
import { z } from "zod/mini";

import { coders } from "@/host/accounts";
import { loop } from "@/loop";

// `turnyard loop`: our own small agent. Turnyard starts it in the container of a thread, and talks with
// it by ACP on its input and output. It is not for a person.

const envShape = z.object({
  TURNYARD_LOOP_URL: z.url(),
  TURNYARD_LOOP_PASS: z.string(),
  TURNYARD_LOOP_MODEL: z.string(),
  TURNYARD_LOOP_CALLS: z.enum(coders),
  /** "any", or names with a comma between two of them. */
  TURNYARD_LOOP_SKILLS: z.string(),
  /** What its preset permits in one session, or "none". */
  TURNYARD_LOOP_LIMIT: z.union([z.literal("none"), z.coerce.number()]),
  TURNYARD_LOOP_CONTEXT: z.optional(z.coerce.number()),
});

// Its output is the line to Turnyard, so the AI SDK writes no advice for a person.
Object.assign(globalThis, { AI_SDK_LOG_WARNINGS: false });

const TEN_MINUTES = 600_000;

await run(async ({ env, exit, signal }) => {
  const own = envShape.parse(env);
  const { TURNYARD_LOOP_URL: url, TURNYARD_LOOP_PASS: key, TURNYARD_LOOP_CALLS: calls } = own;
  const { TURNYARD_LOOP_LIMIT: limit } = own;
  const names = own.TURNYARD_LOOP_SKILLS.split(",").filter(Boolean);
  const small = loop({
    skills: names.includes("any") ? undefined : names,
    version,
    work: process.cwd(),
    dir: join(homedir(), ".loop"),
    patience: TEN_MINUTES,
    provider: { url, key, calls },
    model: own.TURNYARD_LOOP_MODEL,
    context: own.TURNYARD_LOOP_CONTEXT,
    limit: limit === "none" ? undefined : limit,
    wire: fetch,
  });

  const scope = createScope({ signal, capsules: [small] });
  const line = ndJsonStream(Writable.toWeb(process.stdout), Bun.stdin.stream());
  void scope.run(small.speak, { input: { line }, signal }).then(
    () => exit(0),
    () => exit(1),
  );
  return scope;
});
