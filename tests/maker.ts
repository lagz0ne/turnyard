import { randomUUID } from "node:crypto";

// The maker of a phone: it gives addresses to phones, takes messages for them, and checks who sends.
// The phone here can open a message, as a browser does (RFC 8291).

const EC = { name: "ECDH", namedCurve: "P-256" };

const text = (words: string) => new TextEncoder().encode(words);

/** One step of HKDF with SHA-256. */
const derive = async (
  secret: BufferSource,
  salt: BufferSource,
  info: BufferSource,
  size: number,
) => {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  const how = { name: "HKDF", hash: "SHA-256", salt, info };
  return new Uint8Array(await crypto.subtle.deriveBits(how, key, size * 8));
};

const joined = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));

/** One part of a text with many, or nothing. */
const partsOf = (words: string, by: string): [string, string, string] => {
  const [one = "", two = "", three = ""] = words.split(by);
  return [one, two, three];
};

/** The sender must show the key that the phone was given. */
const isFrom = async (header: string, key: string, origin: string) => {
  const [token, open] = partsOf(header.replace("vapid t=", ""), ", k=");
  const [head, body, sign] = partsOf(token, ".");

  const raw = Buffer.from(open, "base64url");
  const curve = { name: "ECDSA", namedCurve: "P-256" };
  const own = await crypto.subtle.importKey("raw", raw, curve, false, ["verify"]);
  const how = { name: "ECDSA", hash: "SHA-256" };
  const signature = Buffer.from(sign, "base64url");

  const right = await crypto.subtle.verify(how, own, signature, text(`${head}.${body}`));
  const { aud, sub } = JSON.parse(Buffer.from(body, "base64url").toString());
  return right && open === key && aud === origin && sub === "https://turnyard.example";
};

export const makeMaker = () => {
  const origin = "https://maker.example";
  const mails = new Map<string, { key: string; open: (body: Uint8Array) => Promise<unknown> }>();
  const got: { to: string; topic: string | null; note: unknown }[] = [];
  /** What the maker answers in place of taking a message. */
  let fault: number | undefined;
  /** Runs when a message is taken, before the sender hears that. */
  let taken = () => {};

  const wire = async (to: string | URL | Request, init?: RequestInit) => {
    const request = new Request(to, init);
    if (fault === 0) throw new TypeError("no network");
    if (fault) return new Response("no", { status: fault });

    const mail = mails.get(request.url);
    if (!mail) return new Response("gone", { status: 410 });
    const header = request.headers.get("authorization") ?? "";
    if (!(await isFrom(header, mail.key, origin))) return new Response("who?", { status: 403 });

    const note = await mail.open(new Uint8Array(await request.arrayBuffer()));
    got.push({ to: request.url, topic: request.headers.get("topic"), note });
    taken();
    return new Response(null, { status: 201 });
  };

  /** The parts of a browser that `told` uses. */
  const makeBrowser = ({ says = "granted" }: { says?: string } = {}) => {
    let permission = "default";
    let mail: Awaited<ReturnType<typeof makeMail>> | null = null;
    const closed: string[] = [];

    const makeMail = async (key: string) => {
      const pair = await crypto.subtle.generateKey(EC, true, ["deriveBits"]);
      const open = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
      const auth = crypto.getRandomValues(new Uint8Array(16));
      const endpoint = `${origin}/${randomUUID()}`;

      mails.set(endpoint, {
        key,
        open: async (body) => {
          const salt = body.slice(0, 16);
          const theirs = body.slice(21, 86);

          const other = await crypto.subtle.importKey("raw", theirs, EC, false, []);
          const way = { name: "ECDH", public: other };
          const shared = await crypto.subtle.deriveBits(way, pair.privateKey, 256);
          const info = joined(text("WebPush: info\0"), open, theirs);

          const secret = await derive(shared, auth, info, 32);
          const lock = await derive(secret, salt, text("Content-Encoding: aes128gcm\0"), 16);
          const iv = await derive(secret, salt, text("Content-Encoding: nonce\0"), 12);

          const aes = await crypto.subtle.importKey("raw", lock, "AES-GCM", false, ["decrypt"]);
          const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, aes, body.slice(86));
          // After the words come a 2 and zeroes.
          const words = Buffer.from(plain).toString();
          return JSON.parse(words.slice(0, words.lastIndexOf("\u0002")));
        },
      });
      return {
        endpoint,
        toJSON: () => ({
          endpoint,
          expirationTime: null,
          keys: {
            p256dh: Buffer.from(open).toString("base64url"),
            auth: Buffer.from(auth).toString("base64url"),
          },
        }),
        unsubscribe: async () => {
          mail = null;
          return mails.delete(endpoint);
        },
      };
    };

    const registration = {
      pushManager: {
        getSubscription: async () => mail,
        subscribe: async ({ applicationServerKey }: { applicationServerKey: string }) => {
          mail = await makeMail(applicationServerKey);
          return mail;
        },
      },
      getNotifications: async ({ tag }: { tag: string }) => [
        { close: () => void closed.push(tag) },
      ],
    };

    return {
      closed,
      workers: {
        register: async (path: string) => path,
        ready: Promise.resolve(registration),
      },
      notes: {
        get permission() {
          return permission;
        },
        requestPermission: async () => {
          permission = says;
          return says;
        },
      },
    };
  };

  return {
    wire: Object.assign(wire, { preconnect: () => {} }),
    got,
    makeBrowser,
    breakWith: (status?: number) => {
      fault = status;
    },
    onTaken: (run: () => void) => {
      taken = run;
    },
  };
};
