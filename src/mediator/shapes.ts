import { z } from "zod/mini";

// The MCP servers of other people that your agents may use, as `turnyard.json` names them.

/** It is a file name and a part of a tool's name too. `git push` is a call of ours. */
export const serverName = z.string().check(z.regex(/^(?!git$)[a-z0-9][a-z0-9-]*$/));

/** Over the network only with HTTPS. On this machine, HTTP is enough. */
const address = z.union([
  z.url({ protocol: /^https$/ }),
  z.url({ protocol: /^http$/, hostname: /^(localhost|127\.0\.0\.1|\[::1\])$/ }),
]);

export const serverShape = z.strictObject({
  url: address,
  /** The projects whose agents can use it. */
  projects: z.array(z.string()).check(z.minLength(1)),
  /** Its tools. `yes`: the agent calls it. `ask`: you say yes to each call. An agent does not see a
   * tool that is not here. */
  tools: z.record(z.string(), z.enum(["yes", "ask"])),
});

export const serversShape = z.record(serverName, serverShape);

export type Servers = z.infer<typeof serversShape>;

/** A tool, as an agent sees it. */
export const offerShape = z.object({
  name: z.string(),
  description: z.string(),
  inputSchema: z.looseObject({ type: z.literal("object") }),
});

export type Offer = z.infer<typeof offerShape>;

/** What a tool gave. The agent gets it as it is. */
export const resultShape = z.object({
  content: z.array(z.looseObject({ type: z.string() })),
  isError: z.boolean(),
});

export type Result = z.infer<typeof resultShape>;

/** What a call of an agent comes to. */
export const usedShape = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("result"), result: resultShape }),
  /** Only with your yes. */
  z.object({
    kind: z.literal("ask"),
    call: z.object({ name: z.string(), input: z.string(), data: z.string() }),
  }),
  z.object({ kind: z.literal("no"), why: z.string() }),
]);

export type Used = z.infer<typeof usedShape>;

/** Between the name of a server and the one of its tool, as an agent sees them. */
export const JOINT = "__";
