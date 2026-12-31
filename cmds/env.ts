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
  /** The server that the commands call, when it is not on this machine, and its key. */
  TURNYARD_URL: z.optional(z.string()),
  TURNYARD_KEY: z.optional(z.string()),
  USER: z._default(z.string(), "you"),
});
