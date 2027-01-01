import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import type { Count } from "@/numbers/shape";

import { otlp } from "./otlp";

/** The collector of the settings. None: the traces stay in the files. */
export const collector = operation({
  label: "traces.collector",
  input: z.object({
    url: z.optional(z.string()),
    /** As OpenTelemetry writes them: `name=value,name=value`, with `%20` for a space. */
    headers: z.string(),
    who: z.object({ version: z.string(), name: z.string() }),
    wire: z.custom<typeof fetch>(),
    /** Counts the rows that got lost. */
    count: z.custom<Count>(),
  }),
  run: (_, { input: { url, headers, who, wire, count } }) => {
    if (url === undefined) return { add: undefined, parts: [] };

    const pairs = headers.split(",").flatMap((one) => {
      const [name = "", ...rest] = one.split("=");
      return rest.length ? [[name.trim(), decodeURIComponent(rest.join("=").trim())] as const] : [];
    });
    const one = otlp({ url, headers: Object.fromEntries(pairs), wire, who, count });
    return { add: one.add, parts: [one] };
  },
});
