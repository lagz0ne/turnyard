import { operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { limitsSlot } from "./slots";

/** The name of this server. */
export const serverName = tag<string>({ label: "stores.server" });

/** A server that stopped leaves its work to another one after this time. */
const ALONE = 60_000;

/** Work that only one server may do, such as to tell your phone. True: it is this one, for a minute.
 * A server that starts again under its old name goes on at once. */
export const isAlone = operation({
  label: "stores.isAlone",
  input: z.object({ work: z.string() }),
  depends: { limits: limitsSlot.required, server: serverName.required },
  run: ({ limits, server }, { input: { work }, clock }) => {
    const until = clock.currentTimeMillis() + ALONE;
    return limits.take({ name: `only ${work}`, who: server, until, most: 1 });
  },
});
