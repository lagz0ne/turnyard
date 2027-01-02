import { Link, useNavigate } from "@tanstack/react-router";
import { useData, useRun } from "@tinkered/react";

import { board, proofShape } from "@/page/contract";
import { hand } from "@/page/hand";

import { Files, Go, When, Why, Write } from "./parts";

// Where you write a task for a new thread.

const names: Readonly<Record<string, string>> = { claude: "Claude Code", codex: "Codex" };

/** A new thread. */
export function Start() {
  const starts = useData(board.starts) ?? [];
  const following = useData(board.following) ?? [];
  const ready = following.filter(({ starts }) => starts);
  const waits = following.filter(({ preset }) => preset === undefined);

  // First each project as its preset says, and then with another agent.
  const here = new Set(ready.map(({ project }) => project));
  const ways = [
    ...ready.map(({ project, preset }) => ({
      start: { project, agent: undefined },
      name: `${project} · ${preset}`,
    })),
    ...starts
      .filter(({ project }) => here.has(project))
      .map(({ project, agent }) => ({
        start: { project, agent },
        name: `${project} · ${names[agent] ?? agent}`,
      })),
  ];
  const send = useRun(hand.send);
  const go = useNavigate();
  const begin = async (form: HTMLFormElement | null, anyway: boolean) => {
    if (!form) return;
    const picked = new FormData(form);
    const start = ways[Number(picked.get("start"))]?.start;

    const check = proofShape.safeParse(picked.get("check")).data;
    const got = await send
      .runAsync({ input: { for: "", start: start && { ...start, check }, anyway } })
      .catch(() => undefined);
    if (got?.kind !== "done" || !got.thread) return;
    await go({ to: "/t/$thread", params: { thread: got.thread } });
  };

  return (
    <form
      className="write"
      onSubmit={(event) => {
        event.preventDefault();
        void begin(event.currentTarget, false);
      }}
    >
      <Why said={send.data} error={send.error} anyway={(form) => void begin(form, true)} />
      {waits.length > 0 && (
        <p className="quiet">
          No preset yet, so nothing starts there: {waits.map(({ project }) => project).join(", ")}.{" "}
          <Link to="/p">Select one</Link>
        </p>
      )}
      {!ready.length && waits.length < following.length && (
        <p className="quiet">
          The work of your projects starts with a record. <Link to="/r">Create one</Link>
        </p>
      )}
      <Write to="" label="What do you want done?" busy={send.isPending}>
        <input
          name="check"
          className="check"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label="A command that proves it"
          placeholder="Done when this passes: bun test search"
        />
        <div className="row">
          <span className="picks">
            {ready.length > 0 && (
              <select name="start" aria-label="Project and agent">
                {ways.map(({ name }, i) => (
                  <option key={name} value={i}>
                    {name}
                  </option>
                ))}
              </select>
            )}
          </span>
          <Files to="" />
          <When to="" />
          <Go name="Start" disabled={send.isPending || !ready.length} />
        </div>
      </Write>
    </form>
  );
}
