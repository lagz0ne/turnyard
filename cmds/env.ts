import { homedir } from "node:os";
import { join } from "node:path";

import { z } from "zod/mini";

import { PLACES } from "@/thread/numbers";

export const envShape = z.object({
  /** The folder with the data and the key. */
  TURNYARD_HOME: z._default(z.string(), join(homedir(), ".turnyard")),
  TURNYARD_PORT: z._default(z.coerce.number(), 4717),
  /** How many agents can work at the same time. */
  TURNYARD_PLACES: z._default(z.coerce.number(), PLACES),
  /** The agent of a thread, when the task does not name one: `claude` or `script`. */
  TURNYARD_AGENT: z._default(z.enum(["claude", "script"]), "script"),
  /** The Git repository that the threads work on: an address or a path. */
  TURNYARD_REPO: z.optional(z.string()),
  /** The model of Claude Code. */
  TURNYARD_CLAUDE_MODEL: z.optional(z.string()),
  /** The server that the commands call, when it is not on this machine, and its key. */
  TURNYARD_URL: z.optional(z.string()),
  TURNYARD_KEY: z.optional(z.string()),
  /** What Claude Code gets of this environment, and nothing else. */
  PATH: z.optional(z.string()),
  HOME: z.optional(z.string()),
  LANG: z.optional(z.string()),
  TMPDIR: z.optional(z.string()),
  HTTPS_PROXY: z.optional(z.string()),
  NO_PROXY: z.optional(z.string()),
  NODE_EXTRA_CA_CERTS: z.optional(z.string()),
  /** Another place for its model calls, such as a proxy. */
  ANTHROPIC_BASE_URL: z.optional(z.string()),
  USER: z._default(z.string(), "you"),
});
