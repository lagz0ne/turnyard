/** @jsxImportSource @opentui/react */
import { useData, useRun } from "@tinkered/react";

import { board } from "@/page/contract";

import { Bad, Note, picks } from "./parts";
import { seat } from "./seat";
import { wall, wallOf } from "./wall";

// A screen: what is wrong comes first, and then the blocks from the file of the screens, as on the page.

export function List({ focused }: { focused: boolean }) {
  const [screen, why, pick] = useData([wall.screen, wall.why, seat.pick]);
  const now = useData(wallOf({ screen }));
  const alarms = useData(board.alarms) ?? [];
  const paused = useData(board.paused) ?? [];
  const choose = useRun(wall.choose);
  const mark = useRun(seat.mark);
  if (!now) return <Note>Turnyard. It asks the server.</Note>;

  const { options, notes } = now;
  const first = options.find(({ value }) => value !== "");
  // The list changes under the mark, so the mark holds the name and not the place.
  const at = options.findIndex(({ value }) => value === (pick ?? first?.value));
  return (
    <>
      {alarms.map(({ id, title, text }) => (
        <Bad key={id}>{`! ${title}. ${text}`}</Bad>
      ))}
      {paused.length ? (
        <Bad>{`! You paused ${paused.map((name) => name || "all new work").join(", ")}.`}</Bad>
      ) : null}
      {why ? <Bad>{why}</Bad> : null}
      {notes.length ? <Note>{notes.join("\n")}</Note> : null}
      <select
        {...picks}
        focused={focused}
        flexGrow={1}
        options={options}
        selectedIndex={Math.max(at, 0)}
        showScrollIndicator
        onChange={(i) => mark.run({ input: { thread: options[i]?.value ?? null } })}
        onSelect={(i) => {
          const act = options[i]?.act;
          if (act) choose.run({ input: act });
        }}
      />
    </>
  );
}
