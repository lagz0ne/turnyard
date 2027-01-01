import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod/mini";

import { HERE, PLACES } from "@/thread/numbers";

/** The packages of `bun install`, when this runs from the source. */
export const SOURCE = Bun.isStandaloneExecutable
  ? undefined
  : fileURLToPath(new URL("../node_modules", import.meta.url));

/** Our own small agent is this same program, as a file for Linux alone. So it is not there on a Mac, and
 * not when this runs from the source. */
export const LOOP =
  Bun.isStandaloneExecutable && process.platform === "linux"
    ? [process.execPath, "loop"]
    : undefined;

/** The agents that come with Turnyard here. */
export const AGENTS = ["claude", "codex", ...(LOOP ? ["loop"] : []), "script", "command"];

const fields = z.object({
  /** The folder with the data and the key. */
  TURNYARD_HOME: z._default(z.string(), join(homedir(), ".turnyard")),
  TURNYARD_PORT: z._default(z.coerce.number(), 4717),
  /** The store for the threads: `postgres://name:password@host/database`. None: a file in the folder. */
  TURNYARD_POSTGRES: z.optional(z.url({ protocol: /^postgres(ql)?$/ })),
  /** Closes the sign-ins on disk. None: the file `seal` in the folder. Many servers need the same one,
   * and then it also closes what Postgres has: `openssl rand -base64 32`. */
  TURNYARD_SEAL: z.optional(z.string().check(z.minLength(32))),
  /** Carries what agents do now between servers: `nats://host:4222`. None: this server only. */
  TURNYARD_NATS: z.optional(z.url({ protocol: /^(nats|tls)$/ })),
  /** The name of this server, when there is more than one. In a project it is the name of a machine. */
  TURNYARD_NAME: z._default(z.string().check(z.regex(/^[a-z0-9][a-z0-9-]{0,30}$/)), HERE),
  /** Where the servers share the saved work: a folder that all of them see, or `s3://bucket`. */
  TURNYARD_FILES: z.optional(z.string().check(z.regex(/^(\/|s3:\/\/).+/))),
  /** The bucket is not at Amazon: its address. And who you are there. */
  S3_ENDPOINT: z.optional(z.url({ protocol: /^https?$/ })),
  S3_REGION: z.optional(z.string()),
  S3_ACCESS_KEY_ID: z._default(z.string(), ""),
  S3_SECRET_ACCESS_KEY: z._default(z.string(), ""),
  /** A collector for the traces, with the names of OpenTelemetry: `http://host:4318`, and its headers as
   * `name=value,name=value`. None: only the files in the folder. */
  OTEL_EXPORTER_OTLP_ENDPOINT: z.optional(z.url({ protocol: /^https?$/ })),
  OTEL_EXPORTER_OTLP_HEADERS: z._default(z.string(), ""),
  /** The address of the gate, when it runs alone: `turnyard gate`. None: each server has one. */
  TURNYARD_GATE: z.optional(z.url({ protocol: /^https?$/ })),
  /** The address of the page as your phone sees it, such as `https://box.tail1234.ts.net`. */
  TURNYARD_PUBLIC: z.optional(z.url({ protocol: /^https?$/ })),
  /** The only GitHub account that can sign in to the page. None: only links of `turnyard phone`. */
  TURNYARD_GITHUB: z.optional(z.string().check(z.regex(/^[a-z\d](-?[a-z\d])*$/i))),
  /** How many agents can work at the same time. */
  TURNYARD_PLACES: z._default(z.coerce.number(), PLACES),
  /** The agent of a thread, when the task does not name one: `claude`, `codex`, `loop`, `script`, or one of
   * yours in `turnyard.json`. */
  TURNYARD_AGENT: z._default(z.string(), "script"),
  /** The model of Claude Code. */
  TURNYARD_CLAUDE_MODEL: z.optional(z.string()),
  /** The model of Codex. */
  TURNYARD_CODEX_MODEL: z.optional(z.string()),
  /** The model of our own agent, `loop`. */
  TURNYARD_LOOP_MODEL: z._default(z.string(), "claude-opus-5-6"),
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

export const envShape = fields.check(
  z.refine(({ TURNYARD_GATE: gate, TURNYARD_POSTGRES: store }) => !gate || store !== undefined, {
    error: "TURNYARD_GATE needs TURNYARD_POSTGRES: the gate knows your machines from there.",
  }),
);
