import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod/mini";

import { PLACES } from "@/thread/numbers";

/** The packages of `bun install`, when this runs from the source. */
export const SOURCE = Bun.isStandaloneExecutable
  ? undefined
  : fileURLToPath(new URL("../node_modules", import.meta.url));

export const envShape = z.object({
  /** The folder with the data and the key. */
  TURNYARD_HOME: z._default(z.string(), join(homedir(), ".turnyard")),
  TURNYARD_PORT: z._default(z.coerce.number(), 4717),
  /** The store for the threads: `postgres://name:password@host/database`. None: a file in the folder. */
  TURNYARD_POSTGRES: z.optional(z.url({ protocol: /^postgres(ql)?$/ })),
  /** Carries what agents do now between servers: `nats://host:4222`. None: this server only. */
  TURNYARD_NATS: z.optional(z.url({ protocol: /^(nats|tls)$/ })),
  /** The address of the page as your phone sees it, such as `https://box.tail1234.ts.net`. */
  TURNYARD_PUBLIC: z.optional(z.url({ protocol: /^https?$/ })),
  /** The only GitHub account that can sign in to the page. None: only links of `turnyard phone`. */
  TURNYARD_GITHUB: z.optional(z.string().check(z.regex(/^[a-z\d](-?[a-z\d])*$/i))),
  /** How many agents can work at the same time. */
  TURNYARD_PLACES: z._default(z.coerce.number(), PLACES),
  /** The agent of a thread, when the task does not name one: `claude`, `codex`, `script`, or one of
   * yours in `turnyard.json`. */
  TURNYARD_AGENT: z._default(z.string(), "script"),
  /** The model of Claude Code. */
  TURNYARD_CLAUDE_MODEL: z.optional(z.string()),
  /** The model of Codex. */
  TURNYARD_CODEX_MODEL: z.optional(z.string()),
  /** The server that the commands call, when it is not on this machine, and its key. */
  TURNYARD_URL: z.optional(z.string()),
  TURNYARD_KEY: z.optional(z.string()),
  /** What makes the closed place of a run: `docker`, or `bwrap`, which starts much faster. */
  TURNYARD_RUNNER: z._default(z.enum(["docker", "bwrap"]), "docker"),
  /** For the command `docker`. */
  PATH: z.optional(z.string()),
  HOME: z.optional(z.string()),
  DOCKER_HOST: z.optional(z.string()),
  /** Where the gate sends the model calls. */
  ANTHROPIC_BASE_URL: z._default(z.string(), "https://api.anthropic.com"),
  OPENAI_BASE_URL: z._default(z.string(), "https://api.openai.com"),
  /** The same for a ChatGPT plan. */
  CHATGPT_BASE_URL: z._default(z.string(), "https://chatgpt.com/backend-api/codex"),
  USER: z._default(z.string(), "you"),
});
