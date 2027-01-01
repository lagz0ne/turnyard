/** @jsxImportSource @opentui/react */
import { useData, useRun } from "@tinkered/react";

import { board } from "@/page/contract";
import { groups } from "@/page/hand";

import { Bad, Note, picks } from "./parts";
import { seat } from "./seat";

// The list: what needs you comes first, as on the page.

const MARKS: Readonly<Record<string, string>> = { "needs you": "?", new: "*", runs: ">" };

const FRESH = { name: "+ New thread", description: "", value: "" };

export function List({ focused }: { focused: boolean }) {
  const all = useData(groups);
  const alarms = useData(board.alarms) ?? [];
  const paused = useData(board.paused) ?? [];
  const pick = useData(seat.pick);
  const open = useRun(seat.open);
  const mark = useRun(seat.mark);
  if (!all) return <Note>Turnyard. It asks the server.</Note>;

  const rows = all.flatMap((group) =>
    group.rows.map(({ id, title, ask, agent }) => ({
      name: `${MARKS[group.name] ?? " "} ${title}`,
      description: `  ${group.name} · ${(ask ?? `${id} · ${agent}`).replaceAll(/\s+/g, " ")}`,
      value: id,
    })),
  );
  const options = [FRESH, ...rows];
  // The list changes under the mark, so the mark holds the name and not the place.
  const at = options.findIndex(({ value }) => value === (pick ?? rows[0]?.value));
  return (
    <>
      {alarms.map(({ id, title, text }) => (
        <Bad key={id}>{`! ${title}. ${text}`}</Bad>
      ))}
      {paused.length ? (
        <Bad>{`! You paused ${paused.map((name) => name || "all new work").join(", ")}.`}</Bad>
      ) : null}
      <select
        {...picks}
        focused={focused}
        flexGrow={1}
        options={options}
        selectedIndex={Math.max(at, 0)}
        showScrollIndicator
        onChange={(i) => mark.run({ input: { thread: options[i]?.value ?? null } })}
        onSelect={(i) => open.run({ input: { thread: options[i]?.value ?? "" } })}
      />
    </>
  );
}
