import { capsule, resource, type Resource, tag } from "@tinkered/core";

import type { Book } from "@/stores/slots";

import { closeSlot, openSlot } from "./slots";

/** The book as the store has it. It is a slot of its own: the others get the closed one. */
const rawSlot = tag<Resource.Handle<Book>>({ label: "sealedBook.raw" });

const book = resource({
  label: "sealedBook.book",
  depends: { book: rawSlot.required, close: closeSlot.required, open: openSlot.required },
  factory: ({ book, close, open }): Book => {
    const look = async (name: string) => {
      const raw = await book.read(name);
      const text = raw && (await open.run({ input: { name: `papers/${name}`, text: raw } }));
      return { raw, text };
    };
    const put = async (name: string, was: string | undefined, text: string) => {
      const closed = await close.run({ input: { name: `papers/${name}`, text } });
      return book.write({ name, was, text: closed });
    };
    return {
      read: async (name) => {
        const { raw, text } = await look(name);
        // A paper from before, that nobody closed. When somebody writes it now, that one closes it.
        if (raw !== undefined && raw === text) await put(name, raw, raw);
        return text;
      },
      write: async ({ name, was, text }) => {
        const now = await look(name);
        return now.text === was && put(name, now.raw, text);
      },
    };
  },
});

/** The same book, and each paper in it is closed. */
export const sealedBook = capsule({
  label: "sealedBook",
  config: { book: rawSlot.required, close: closeSlot.required, open: openSlot.required },
  exports: { book },
});
