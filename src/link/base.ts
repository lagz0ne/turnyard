import { operation, tag } from "@tinkered/core";
import { z } from "zod/mini";

import { packShape, PIECE, pieceShape, whichShape } from "@/host/pack-store";
import type { DonePack, FindPack, ReadPack, WritePack } from "@/host/packs";

// The server's side of the packed bases: a machine finds one, reads a piece, or brings one.

export const findSlot = tag<FindPack>({ label: "link.findPack" });
export const readSlot = tag<ReadPack>({ label: "link.readPack" });
export const writeSlot = tag<WritePack>({ label: "link.writePack" });
export const doneSlot = tag<DonePack>({ label: "link.donePack" });

const bring = operation({
  label: "link.bringPiece",
  input: z.extend(pieceShape, { request: z.instanceof(Request) }),
  depends: { write: writeSlot.required },
  run: async ({ write }, { input: { request, ...at } }) => {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length > PIECE) {
      return Response.json({ why: "This piece is too large." }, { status: 413 });
    }
    await write.run({ input: { ...at, bytes } });
    return new Response();
  },
});

const give = operation({
  label: "link.givePiece",
  input: pieceShape,
  depends: { read: readSlot.required },
  run: async ({ read }, { input }) => {
    // It can be over since this machine heard of it.
    const got = await read.settle({ input });
    return got.status === "success"
      ? new Response(new Uint8Array(got.value))
      : Response.json({ why: "There is no such piece." }, { status: 404 });
  },
});

const end = operation({
  label: "link.endPack",
  input: z.extend(whichShape, { request: z.instanceof(Request) }),
  depends: { done: doneSlot.required },
  run: async ({ done }, { input: { request, ...which } }) => {
    const pack = packShape.safeParse(await request.json());
    if (!pack.success) return Response.json({ why: "This is not a pack." }, { status: 400 });
    await done.run({ input: { ...which, pack: pack.data } });
    return new Response();
  },
});

/** `rest`: the name of a base, and then the id of a pack with a number, or with `done`. */
export const callBase = operation({
  label: "link.callBase",
  input: z.object({
    request: z.instanceof(Request),
    project: z.string(),
    rest: z.array(z.string()),
  }),
  depends: { find: findSlot.required, give, bring, end },
  run: async ({ find, give, bring, end }, { input: { request, project, rest } }) => {
    const [name = "", id, last] = rest;
    const which = whichShape.safeParse({ project, name });
    if (which.success && id === undefined) {
      return Response.json({ pack: await find.run({ input: which.data }) });
    }
    if (which.success && last === "done") {
      return end.run({ input: { ...which.data, request } });
    }

    const at = pieceShape.safeParse({ project, name, id, piece: Number(last) });
    if (!at.success) return Response.json({ why: "There is no such base." }, { status: 404 });
    return request.method === "PUT"
      ? bring.run({ input: { ...at.data, request } })
      : give.run({ input: at.data });
  },
});
