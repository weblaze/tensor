import type { Button, Channel, DownloadedFile, SendResult } from "./index";

// WhatsApp Cloud API (Meta). VeriHO may only message someone freely within 24 hours of their last
// message to it; outside that window WhatsApp needs paid templates, which this prototype doesn't use
// (lib/notify logs those messages as not sent, for the office to see).
const GRAPH = "https://graph.facebook.com/v21.0";

function token(): string | undefined {
  return process.env.WHATSAPP_TOKEN || undefined;
}
function phoneId(): string | undefined {
  return process.env.WHATSAPP_PHONE_NUMBER_ID || undefined;
}

/** VeriHO's own WhatsApp number, digits only, for wa.me links. */
export function whatsappNumber(): string | null {
  const n = (process.env.WHATSAPP_NUMBER ?? "").replace(/\D/g, "");
  return n || null;
}

async function graph<T = unknown>(path: string, body?: unknown): Promise<T> {
  const t = token();
  if (!t) throw new Error("WHATSAPP_TOKEN is not set");
  const res = await fetch(`${GRAPH}/${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${t}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; code?: number } };
  if (!res.ok || json.error) {
    const e = json.error;
    // 131047: more than 24 hours since the person last wrote; only templates can reach them.
    throw new Error(e?.code === 131047 ? "Outside WhatsApp's 24-hour reply window" : e?.message || `WhatsApp ${path} failed (${res.status})`);
  }
  return json;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Button rows become WhatsApp reply buttons (up to 3), a list (up to 10), or a link button. */
export function buildMessage(to: string, text: string, buttons?: Button[][] | null): Record<string, unknown> {
  const all = (buttons ?? []).flat();
  const links = all.filter((b) => b.url);
  const replies = all.filter((b) => !b.url && b.data);
  let body = text;
  const base = { messaging_product: "whatsapp", recipient_type: "individual", to };
  if (!replies.length && links.length === 1) {
    return { ...base, type: "interactive", interactive: { type: "cta_url", body: { text: clip(body, 1024) }, action: { name: "cta_url", parameters: { display_text: clip(links[0].text, 20), url: links[0].url } } } };
  }
  // Links that can't be buttons go into the text, where WhatsApp makes them tappable.
  if (links.length) body = `${body}\n${links.map((l) => `${l.text}: ${l.url}`).join("\n")}`;
  if (!replies.length) return { ...base, type: "text", text: { body: clip(body, 4096), preview_url: false } };
  if (replies.length <= 3) {
    return { ...base, type: "interactive", interactive: { type: "button", body: { text: clip(body, 1024) }, action: { buttons: replies.map((b) => ({ type: "reply", reply: { id: b.data!.slice(0, 256), title: clip(b.text, 20) } })) } } };
  }
  return {
    ...base,
    type: "interactive",
    interactive: {
      type: "list",
      body: { text: clip(body, 1024) },
      action: { button: "Choose", sections: [{ title: "Options", rows: replies.slice(0, 10).map((b) => ({ id: b.data!.slice(0, 200), title: clip(b.text, 24) })) }] },
    },
  };
}

const EXT: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a",
  "audio/aac": "aac", "audio/amr": "amr", "video/mp4": "mp4", "video/3gpp": "3gp",
};

export const whatsapp: Channel = {
  name: "whatsapp",
  configured: () => !!token() && !!phoneId(),

  async sendText(to, text, buttons): Promise<SendResult> {
    try {
      const r = await graph<{ messages?: { id: string }[] }>(`${phoneId()}/messages`, buildMessage(String(to), text, buttons));
      return { ok: true, messageId: r.messages?.[0]?.id };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  },

  async sendPhoto(to, photoUrl, caption): Promise<SendResult> {
    try {
      const r = await graph<{ messages?: { id: string }[] }>(`${phoneId()}/messages`, {
        messaging_product: "whatsapp", recipient_type: "individual", to: String(to), type: "image", image: { link: photoUrl, caption: caption ? clip(caption, 1024) : undefined },
      });
      return { ok: true, messageId: r.messages?.[0]?.id };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  },

  async downloadFile(mediaId): Promise<DownloadedFile> {
    const meta = await graph<{ url: string; mime_type: string }>(mediaId);
    const res = await fetch(meta.url, { headers: { authorization: `Bearer ${token()}` } });
    if (!res.ok) throw new Error(`WhatsApp media download failed (${res.status})`);
    const mime = (meta.mime_type || "application/octet-stream").split(";")[0].trim();
    return { bytes: await res.arrayBuffer(), mime, ext: EXT[mime] ?? "bin" };
  },

  linkUrl(code) {
    const n = whatsappNumber();
    return n ? `https://wa.me/${n}?text=${encodeURIComponent(`START ${code}`)}` : null;
  },
};

/** Check Meta's signature on a webhook body (X-Hub-Signature-256), with the app secret. */
export async function verifyWhatsappSignature(raw: string, header: string | null): Promise<boolean> {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret || !header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
  const expected = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  const given = header.slice(7).toLowerCase();
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

/** wa.me link that opens a chat with someone, text typed in: the office sends it from its own phone, free. */
export function shareUrl(phone: string | null | undefined, text: string): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length < 10) return null;
  // Indian numbers saved without the country code.
  const full = digits.length === 10 ? `91${digits}` : digits;
  return `https://wa.me/${full}?text=${encodeURIComponent(text)}`;
}
