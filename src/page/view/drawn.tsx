import { useData, useRun } from "@tinkered/react";
import { Check } from "lucide-react";

import { api, PAGE, pickId } from "@/page/contract";
import { type Drawn, picked } from "@/page/hand";
import type { Part } from "@/parts/shape";

import { Why, Words } from "./parts";

// The words of an agent, with the parts that it drew. Each part works once.

type Place = { readonly thread: string; readonly line?: number | undefined };

/** You used this part already. */
function Used({ text }: { text: string }) {
  const [ask, ...said] = text.split("\n");
  return (
    <div className="part used">
      <p>{ask}</p>
      {said.map((one) => (
        <p key={one}>
          <Check aria-hidden="true" /> {one}
        </p>
      ))}
    </div>
  );
}

type Field = Extract<Part, { kind: "form" }>["fields"][number];

/** One field: you pick, or you write. */
function Input({ field: { name, of, value, maybe } }: { field: Field }) {
  return (
    <label>
      <span>
        {name}
        {maybe ? <small> (if you want)</small> : null}
      </span>
      {of ? (
        <select name={name} defaultValue={value ?? ""} required={!maybe}>
          <option value="">Pick one</option>
          {of.map((one) => (
            <option key={one}>{one}</option>
          ))}
        </select>
      ) : (
        <textarea name={name} defaultValue={value} rows={1} required={!maybe} />
      )}
    </label>
  );
}

/** A part that waits for you. Before its line is there, its buttons do nothing. */
function Open({ part, thread, line }: { part: Part } & Place) {
  const pick = useRun(api["thread.pick"]);
  const off = line === undefined || pick.isPending;
  const say = (values: string[], anyway = false) => {
    if (line !== undefined) pick.run({ input: { thread, line, at: part.at, values, anyway } });
  };

  const fill = (form: HTMLFormElement | null, anyway: boolean) => {
    if (part.kind === "choice" || !form) return;
    const given = new FormData(form);
    const all = part.fields.map(({ name }) => given.get(name));
    say(
      all.map((value) => (typeof value === "string" ? value : "")),
      anyway,
    );
  };

  return (
    <form
      className="part"
      aria-label={part.ask}
      onSubmit={(event) => {
        event.preventDefault();
        fill(event.currentTarget, false);
      }}
    >
      <p>{part.ask}</p>
      {part.kind === "choice" ? (
        <div className="choices">
          {part.of.map((value) => (
            <button key={value} type="button" disabled={off} onClick={() => say([value])}>
              {value}
            </button>
          ))}
        </div>
      ) : (
        <>
          {part.fields.map((field) => (
            <Input key={field.name} field={field} />
          ))}
          <button disabled={off}>Send</button>
        </>
      )}
      <Why said={pick.data} error={pick.error} anyway={(form) => fill(form, true)} />
    </form>
  );
}

function Ready({ part, thread, line }: { part: Part; thread: string; line: number }) {
  const page = Math.floor((line - 1) / PAGE);
  const text = useData(picked({ thread, page })).get(pickId.parse({ line, at: part.at }));
  return text === undefined ? (
    <Open part={part} thread={thread} line={line} />
  ) : (
    <Used text={text} />
  );
}

export function DrawnWords({
  thread,
  drawn: { pieces, line, save },
}: {
  thread: string;
  drawn: Drawn;
}) {
  const from = save === undefined ? undefined : { thread, save };
  // The pieces only grow at the end, so a piece keeps its place.
  return (
    <>
      {pieces.map((piece, i) => {
        switch (piece.kind) {
          case "words":
            return <Words key={i} text={piece.text} from={from} />;
          case "open":
            return (
              <p key={i} className="note">
                Draws a {piece.name} ...
              </p>
            );
          case "choice":
          case "form":
            return line === undefined ? (
              <Open key={i} part={piece} thread={thread} />
            ) : (
              <Ready key={i} part={piece} thread={thread} line={line} />
            );
        }
      })}
    </>
  );
}
