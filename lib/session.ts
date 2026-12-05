// Signed login sessions and passphrase hashing. Web Crypto only, so it runs in middleware and on Workers.
export const SESSION_COOKIE = "tn_session";
const MAX_AGE_S = 60 * 60 * 24 * 14;

/** "office" is the shared admin login (OFFICE_PIN); anything else is a person's id. */
export const OFFICE_SUBJECT = "office";

/** Usernames are stored lowercase: letters, digits, dot, dash, underscore. */
export const USERNAME = /^[a-z0-9._-]{2,32}$/;

export interface SessionClaims {
  subject: string;
  /** Seconds since epoch when the session was issued; a newer passphrase invalidates older sessions. */
  issuedAt: number;
}

function secret(): string {
  return process.env.SESSION_SECRET || `${process.env.OFFICE_PIN ?? ""}:${process.env.CRON_SECRET ?? ""}:tensor`;
}

function hex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmac(data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
}

export async function makeSessionValue(subject: string): Promise<{ value: string; maxAge: number }> {
  const now = Math.floor(Date.now() / 1000);
  const body = `v2.${subject}.${now}.${now + MAX_AGE_S}`;
  return { value: `${body}.${await hmac(body)}`, maxAge: MAX_AGE_S };
}

/** Checks signature and expiry only. Whether the person still exists is checked in lib/auth. */
export async function readSessionValue(value: string | undefined): Promise<SessionClaims | null> {
  if (!value) return null;
  const parts = value.split(".");
  if (parts.length !== 5 || parts[0] !== "v2") return null;
  const [, subject, iat, exp, sig] = parts;
  if (!/^[\w-]{1,64}$/.test(subject)) return null;
  if (!(Number(exp) > Date.now() / 1000)) return null;
  const expected = await hmac(parts.slice(0, 4).join("."));
  return safeEqual(expected, sig) ? { subject, issuedAt: Number(iat) } : null;
}

/** Constant-time string compare for passphrases and shared secrets. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Passphrases: PBKDF2-SHA256 over an HMAC of the passphrase keyed with PASSPHRASE_PEPPER, a server secret
// that never sits in the database, so a copied database alone can't be used to guess passphrases offline.
// Rounds stay at 20,000 because more would push a login past the Workers CPU limit; the pepper, the
// login lockout (app/login) and long passphrases carry the rest.
const ITERATIONS = 20_000;

function b64(bytes: Uint8Array): string {
  let s = "";
  bytes.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s);
}
function unb64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

function pepper(): string | undefined {
  return process.env.PASSPHRASE_PEPPER || undefined;
}

async function derive(passphrase: string, salt: Uint8Array, iterations: number, pepperKey?: string): Promise<Uint8Array> {
  let input: Uint8Array = new TextEncoder().encode(passphrase.normalize("NFKC"));
  if (pepperKey) {
    const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(pepperKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    input = new Uint8Array(await crypto.subtle.sign("HMAC", k, input as BufferSource));
  }
  const key = await crypto.subtle.importKey("raw", input as BufferSource, "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, key, 256));
}

/** "pbkdf2p$..." when the server has a pepper; plain "pbkdf2$..." otherwise (local development). */
export async function hashPassphrase(passphrase: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const p = pepper();
  return `${p ? "pbkdf2p" : "pbkdf2"}$${ITERATIONS}$${b64(salt)}$${b64(await derive(passphrase, salt, ITERATIONS, p))}`;
}

export async function verifyPassphrase(passphrase: string, stored: string | null | undefined): Promise<boolean> {
  if (!stored) return false;
  const [scheme, iter, salt, hash] = stored.split("$");
  if (!salt || !hash || !(Number(iter) >= 1000)) return false;
  let p: string | undefined;
  if (scheme === "pbkdf2p") {
    p = pepper();
    if (!p) return false;
  } else if (scheme !== "pbkdf2") return false;
  const got = b64(await derive(passphrase, unb64(salt), Number(iter), p));
  return safeEqual(got, hash);
}

/** True when a stored hash predates the pepper (or has fewer rounds): rehash it after a successful login. */
export function needsRehash(stored: string | null | undefined): boolean {
  if (!stored) return false;
  const [scheme, iter] = stored.split("$");
  return (!!pepper() && scheme !== "pbkdf2p") || Number(iter) < ITERATIONS;
}

// 256 words: four of them and a number give about 38 bits.
const WORDS = (
  "acorn agate alder almond alpine amber anchor apple apricot arch arrow aspen atlas autumn badge " +
  "bamboo banjo banyan barley basil basket beacon bean bell berry birch bison blossom boat bonsai " +
  "border bottle branch brass breeze brick bridge brook bubble bucket buffalo cabin cactus camel " +
  "camera candle canoe canyon carbon cargo carrot castle cedar cello chalk cherry chess chestnut " +
  "cinder circle citrus clay cliff clock cloud clover cobalt coconut comet compass copper coral " +
  "cotton cougar crane crayon cricket crystal cumin cypress dahlia daisy delta desert diamond " +
  "dolphin dove dragon drum dune eagle earth echo ember emerald falcon fern ferry fiddle field fig " +
  "flame flint flute forest fossil fountain fox garden garnet gecko ginger glacier globe gold " +
  "granite grape gravel guava hammer harbor harp hazel heron hill honey horizon hornbill iris " +
  "island ivory jade jasmine jungle juniper kayak kestrel kettle kite koala ladder lagoon lake " +
  "lantern lemon lily lime linen lion lotus lychee magnet mango maple marble meadow melon meteor " +
  "mint monsoon moon moss mountain nectar neem nickel nutmeg oak oasis ocean olive onyx orange " +
  "orbit orchid otter owl paddle palm panda paper parrot peach peacock pearl pebble pepper piano " +
  "pine planet plum pollen pond poppy prism pumpkin quail quartz quill rabbit radish rain raven " +
  "reed ribbon river robin rocket rose ruby saffron sage salt sand sapphire satin sesame shell " +
  "silver sky slate snow spice spruce squirrel star stone storm summit sun swan tea temple thunder " +
  "tiger timber topaz tulip turtle valley velvet violet walnut water wave whale wheat willow wind " +
  "yak yarrow zebra zinc mirror pagoda saturn"
).split(" ");

/** Four words and a number, e.g. "cedar-monsoon-quartz-banyan-42": easy to read out, hard to guess. */
export function generatePassphrase(): string {
  const r = crypto.getRandomValues(new Uint32Array(5));
  return [0, 1, 2, 3].map((i) => WORDS[r[i] & 255]).join("-") + `-${10 + (r[4] % 90)}`;
}
