#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

// A small agent that speaks ACP. It does what the real ones do seldom. Its first word says which:
//
//   plain     it says back all that it heard, and has a place for a system prompt
//   no-tools  it has no MCP over HTTP
//   old       it speaks another version of ACP
//   long      its answer gets too long
//   dies      it ends in the middle
//   busy      it says all kinds of things
//   skills    it says back all that it heard, and the skills of its settings

const [, , mode = "plain"] = process.argv;

const write = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

const say = (update) => write({ method: "session/update", params: { sessionId: "s", update } });

const text = (words) => ({ type: "text", text: words });

const busy = () => {
  const call = { toolCallId: "1", title: "Edit a file", kind: "edit" };
  const diff = { type: "diff", path: "/work/a.txt", oldText: "one", newText: "two" };
  const other = { toolCallId: "2", title: "weather", rawInput: { city: "Hue" }, status: "failed" };

  say({ sessionUpdate: "plan", entries: [] });
  say({ sessionUpdate: "agent_thought_chunk", content: text("**I look first**") });
  say({ sessionUpdate: "agent_message_chunk", messageId: "a", content: text("First words.") });
  say({ sessionUpdate: "agent_message_chunk", messageId: "b", content: text("Second words.") });
  say({ sessionUpdate: "tool_call", ...call, status: "pending" });
  say({ sessionUpdate: "tool_call_update", toolCallId: "1", status: "in_progress" });
  say({ sessionUpdate: "tool_call_update", toolCallId: "1", status: "completed", content: [diff] });
  say({
    sessionUpdate: "tool_call",
    ...other,
    content: [{ type: "content", content: text("No.") }],
  });
  say({ sessionUpdate: "usage_update", used: 900, size: 1000 });
  say({ sessionUpdate: "compaction_update", compactionId: "c", status: "in_progress" });
  say({ sessionUpdate: "compaction_update", compactionId: "c", status: "completed" });
  say({ sessionUpdate: "agent_message_chunk", messageId: "c", content: text("Bye") });
};

let system = "";

const answers = {
  initialize: () => ({
    protocolVersion: mode === "old" ? 0 : 1,
    agentInfo: { name: "odd", version: "1.2.3" },
    agentCapabilities: {
      mcpCapabilities: { http: mode !== "no-tools" },
      sessionCapabilities: mode === "plain" ? { systemPrompt: {} } : {},
    },
  }),
  "session/new": ({ systemPrompt }) => {
    system = systemPrompt?.content[0].text ?? "";
    return { sessionId: "s" };
  },
  "session/prompt": ({ prompt }) => {
    const words = prompt.map((one) => one.text).join("\n");
    appendFileSync("/work/heard", `${words}\n`);
    if (mode === "dies") {
      process.stderr.write("No memory is left.");
      process.exit(1);
    }

    if (mode === "busy") busy();
    if (mode === "skills") {
      const content = text(`Skills: ${process.env.MY_SKILLS ?? "?"}. Heard: ${words}`);
      say({ sessionUpdate: "agent_message_chunk", content });
    }
    if (mode === "long") return { stopReason: "max_tokens" };
    if (mode === "plain") {
      const content = text(`System: ${system.length > 0}. Heard: ${words}`);
      say({ sessionUpdate: "agent_message_chunk", content });
    }
    return { stopReason: "end_turn" };
  },
};

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  const answer = answers[method];
  if (answer) write({ id, result: answer(params) });
  else write({ id, error: { code: -32601, message: `There is no ${method}.` } });
});
