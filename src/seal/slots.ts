import { type Operation, tag } from "@tinkered/core";

// What keeps a sign-in closed on disk, for each part that keeps one.

type Turns = Operation.Handle<Promise<string>, { name: string; text: string }>;

/** Closes a text. `name` belongs to it: under another name it does not open. */
export const closeSlot = tag<Turns>({ label: "seal.closes" });

/** Opens it again. A text that nobody closed comes back as it is. */
export const openSlot = tag<Turns>({ label: "seal.opens" });
