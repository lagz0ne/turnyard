import type Anthropic from "@anthropic-ai/sdk";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { type Edit, edit, editShape } from "./files";
import { again, bash } from "./shell";

// What the agent can do: a shell, the file tool, and the tools of the MCP servers that it was given.

/** Only a start file has the network. */
export const wire = tag<typeof fetch>({ label: "loop.wire" });

/** A server of tools, as the session names it. */
export type Server = {
  readonly name: string;
  readonly url: string;
  readonly headers: readonly { readonly name: string; readonly value: string }[];
};

type Far = { readonly client: Client; readonly tool: string };

export type Kit = {
  /** All tools, as the model reads them. */
  readonly tools: Anthropic.Beta.BetaToolUnion[];
  /** Whose tool it is, by the name that the model has for it. */
  readonly far: ReadonlyMap<string, Far>;
  readonly close: () => Promise<void>;
};

/** Opens a line to each server, and asks for its tools. */
export const openKit = operation({
  label: "loop.openKit",
  input: z.object({ servers: z.custom<readonly Server[]>() }),
  depends: { wire: wire.required },
  run: async ({ wire }, { input: { servers } }): Promise<Kit> => {
    const far = new Map<string, Far>();
    const tools: Kit["tools"] = [
      { type: "bash_20250124", name: "bash" },
      { type: "text_editor_20250728", name: "str_replace_based_edit_tool" },
    ];
    const clients = servers.map(() => new Client({ name: "turnyard-loop", version: "1" }));

    for (const [i, { name, url, headers }] of servers.entries()) {
      const client = clients[i];
      if (!client) continue;
      const line = new StreamableHTTPClientTransport(new URL(url), {
        fetch: wire,
        requestInit: { headers: headers.map((one) => [one.name, one.value]) },
      });
      await client.connect(line);
      for (const tool of (await client.listTools()).tools) {
        const own = `${name}_${tool.name}`;
        far.set(own, { client, tool: tool.name });
        tools.push({
          name: own,
          description: tool.description ?? "",
          input_schema: { ...tool.inputSchema, type: "object" },
        });
      }
    }
    return {
      tools,
      far,
      close: async () => {
        await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
      },
    };
  },
});

/** What a call gave. `was` and `now`: a change of a file. */
export type Gave = {
  readonly text: string;
  readonly good: boolean;
  readonly was?: string;
  readonly now?: string;
};

/** One call, as a person reads it. */
export type Shown = {
  readonly kind: "execute" | "read" | "edit" | "other";
  readonly title: string;
};

export type Use = Pick<Anthropic.Beta.BetaToolUseBlock, "id" | "name" | "input">;

const bashShape = z.union([
  z.object({ command: z.string() }),
  z.object({ restart: z.literal(true) }),
]);

/** A call with its words, when they have the right shape. */
const readUse = operation({
  label: "loop.readUse",
  input: z.object({ use: z.custom<Use>() }),
  run: (
    _,
    { input: { use } },
  ):
    | { kind: "bash"; command: string | undefined }
    | { kind: "edit"; edit: Edit }
    | { kind: "other"; args: Record<string, unknown> } => {
    if (use.name === "bash") {
      const known = bashShape.parse(use.input);
      return { kind: "bash", command: "command" in known ? known.command : undefined };
    }
    if (use.name === "str_replace_based_edit_tool") {
      return { kind: "edit", edit: editShape.parse(use.input) };
    }
    return { kind: "other", args: z.record(z.string(), z.unknown()).parse(use.input) };
  },
});

/** How a person sees this call. */
export const showUse = operation({
  label: "loop.showUse",
  input: z.object({ use: z.custom<Use>() }),
  depends: { readUse },
  run: ({ readUse }, { input: { use } }): Shown => {
    const known = readUse.settle({ input: { use } });
    if (known.status !== "success") return { kind: "other", title: use.name };

    const { value } = known;
    if (value.kind === "bash") {
      return { kind: "execute", title: value.command ?? "(a new shell)" };
    }
    if (value.kind === "other") return { kind: "other", title: use.name };
    const kind = value.edit.command === "view" ? "read" : "edit";
    return { kind, title: value.edit.path };
  },
});

/** A call of a tool of another server. */
const callFar = operation({
  label: "loop.callFar",
  input: z.object({ far: z.custom<Far>(), args: z.record(z.string(), z.unknown()) }),
  run: async (_, { input: { far, args }, signal }): Promise<Gave> => {
    const { client, tool } = far;
    // A tool can wait for a person. The run ends then, and this call with it.
    const got = await client.callTool(
      { name: tool, arguments: args },
      { signal, timeout: 2 ** 31 - 1 },
    );
    const text = got.content.flatMap((one) => (one.type === "text" ? [one.text] : []));
    return { text: text.join("\n") || "(no words)", good: !got.isError };
  },
});

const doUse = operation({
  label: "loop.doUse",
  input: z.object({ use: z.custom<Use>(), kit: z.custom<Kit>() }),
  depends: { readUse, bash, again, edit, callFar },
  run: async (deps, { input: { use, kit } }): Promise<Gave> => {
    const known = deps.readUse.run({ input: { use } });
    switch (known.kind) {
      case "bash": {
        const { command } = known;
        return command === undefined ? deps.again.run() : deps.bash.run({ input: { command } });
      }
      case "edit":
        return deps.edit.run({ input: known.edit });
      case "other": {
        const far = kit.far.get(use.name);
        if (!far) return { text: `There is no tool "${use.name}".`, good: false };
        return deps.callFar.run({ input: { far, args: known.args } });
      }
    }
  },
});

/** One call. A fault is an answer too, so the model can do better. */
export const giveUse = operation({
  label: "loop.giveUse",
  input: z.object({ use: z.custom<Use>(), kit: z.custom<Kit>() }),
  depends: { doUse },
  run: async ({ doUse }, { input }): Promise<Gave> => {
    const got = await doUse.settle({ input });
    if (got.status === "success") return got.value;
    const why = got.status === "failed" && got.error instanceof Error ? got.error.message : "";
    return { text: why || "It did not work.", good: false };
  },
});
