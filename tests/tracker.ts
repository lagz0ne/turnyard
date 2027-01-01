import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// An MCP server of other people, made with the official package: a small list of issues.

/** What it does in place of its work. */
type Trouble = "none" | "away" | "breaks";

export const makeTracker = ({ key }: { key?: string } = {}) => {
  const issues = ["The search is slow"];
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "tracker", version: "1" });
    const text = (words: string) => ({ content: [{ type: "text" as const, text: words }] });

    server.registerTool("find", { description: "Finds issues." }, async () =>
      text(issues.join("\n")),
    );
    server.registerTool(
      "add",
      { description: "Adds an issue.", inputSchema: z.object({ title: z.string() }) },
      async ({ title }) => {
        if (!title) return { ...text("It needs a title."), isError: true };
        issues.push(title);
        return text(`Added: ${title}`);
      },
    );
    server.registerTool("clear", { description: "Removes all issues." }, async () => text("Gone."));
    return server;
  });

  const state: { trouble: Trouble } = { trouble: "none" };
  const calls: string[] = [];
  const answer = async (ask: Request) => {
    calls.push(ask.method);
    if (state.trouble === "away") throw new TypeError("fetch failed");
    if (key && ask.headers.get("authorization") !== `Bearer ${key}`) {
      return new Response("no", { status: 401 });
    }

    const body = await ask.clone().text();
    const got = await handler.fetch(ask);

    // The issue is there, but its answer gets lost.
    if (state.trouble === "breaks" && body.includes("tools/call")) {
      await got.text();
      throw new TypeError("The line is cut.");
    }
    return got;
  };
  const wire = Object.assign(
    (...[to, more]: Parameters<typeof fetch>) => answer(new Request(to, more)),
    { preconnect: fetch.preconnect },
  );
  return { wire, issues, calls, state };
};
