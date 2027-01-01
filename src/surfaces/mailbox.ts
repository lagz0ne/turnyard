import { z } from "zod/mini";

/** Where a phone gets its messages: an address of its maker, and the keys to lock them. */
export const mailboxShape = z.object({
  endpoint: z.url({ protocol: /^https$/ }),
  keys: z.object({ p256dh: z.string(), auth: z.string() }),
});

export type Mailbox = z.infer<typeof mailboxShape>;
