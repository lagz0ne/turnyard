import { operation } from "@tinkered/core";
import { z } from "zod/mini";

import { nameShape, type Part, type Piece, shapes } from "./shape";

// The parts that an agent can draw. Each one has props, a text form for a place that cannot draw it,
// and what you can say with it. The page paints them, and no code of an agent runs there.

/** A part from its JSON. None: it is not right, and then you see it as the code that it is. */
const partOf = operation({
  label: "parts.partOf",
  input: z.object({ name: nameShape, json: z.string(), at: z.number() }),
  run: (_, { input: { name, json, at } }): Part | undefined => {
    const text = z.pipe(
      z.string(),
      z.transform((one) => JSON.parse(one)),
    );
    try {
      const props = text.parse(json);
      switch (name) {
        case "choice":
          return { kind: name, at, ...shapes.choice.parse(props) };
        case "form":
          return { kind: name, at, ...shapes.form.parse(props) };
      }
    } catch {
      return undefined;
    }
  },
});

/** A block of code: its fence, its name, what is in it, and its end if that came. */
const BLOCK = /^(`{3,})[ \t]*([^\n`]*)\n([^]*?)(?:^(\1`*)[ \t]*(?:\n|$)|$(?![^]))/gm;

/** Cuts the words of an agent at its parts. */
export const piecesOf = operation({
  label: "parts.piecesOf",
  input: z.object({ text: z.string() }),
  depends: { partOf },
  run: ({ partOf }, { input: { text } }): readonly Piece[] => {
    const pieces: Piece[] = [];
    let from = 0;
    let at = 0;

    for (const found of text.matchAll(BLOCK)) {
      const [all, , first = "", json = "", end] = found;
      const name = nameShape.safeParse(first.trim());
      if (!name.success) continue;

      const open = { kind: "open", name: name.data } as const;
      const part = end ? partOf.run({ input: { name: name.data, json, at } }) : open;
      if (!part) continue;

      pieces.push({ kind: "words", text: text.slice(from, found.index) }, part);
      from = found.index + all.length;
      at += 1;
    }

    pieces.push({ kind: "words", text: text.slice(from) });
    return pieces.filter((piece) => piece.kind !== "words" || piece.text.trim());
  },
});

/** One piece, for a place that cannot draw. */
const flatOf = operation({
  label: "parts.flatOf",
  input: z.object({ piece: z.custom<Piece>() }),
  run: (_, { input: { piece } }) => {
    switch (piece.kind) {
      case "words":
        return piece.text.trim();
      case "open":
        return "...";
      case "choice":
        return [piece.ask, ...piece.of.map((one) => `- ${one}`)].join("\n");
      case "form":
        return [
          piece.ask,
          ...piece.fields.map(({ name, of }) => `- ${name}${of ? `: ${of.join(", ")}` : ""}`),
        ].join("\n");
    }
  },
});

/** The words of an agent, for a place that cannot draw. */
export const flat = operation({
  label: "parts.flat",
  input: z.object({ text: z.string() }),
  depends: { piecesOf, flatOf },
  run: ({ piecesOf, flatOf }, { input: { text } }) => {
    const pieces = piecesOf.run({ input: { text } });
    if (pieces.every(({ kind }) => kind === "words")) return text;
    return pieces.map((piece) => flatOf.run({ input: { piece } })).join("\n\n");
  },
});

type Picked = { readonly kind: "task"; readonly text: string } | { readonly kind: "wrong" };

/** What you said with a part, as the next task. The values have the order of its fields. */
export const taskOf = operation({
  label: "parts.taskOf",
  input: z.object({ part: z.custom<Part>(), values: z.array(z.string()) }),
  run: (_, { input: { part, values } }): Picked => {
    const fields = part.kind === "form" ? part.fields : [{ name: "", of: part.of, maybe: false }];
    const given = fields.map(({ name, of, maybe }, i) => {
      const value = values[i]?.trim() ?? "";
      const good = value ? !of || of.includes(value) : maybe === true;
      return { good, text: name ? `${name}: ${value || "(nothing)"}` : value };
    });
    if (values.length !== fields.length || given.some(({ good }) => !good)) {
      return { kind: "wrong" };
    }
    return { kind: "task", text: [part.ask, ...given.map(({ text }) => text)].join("\n") };
  },
});
