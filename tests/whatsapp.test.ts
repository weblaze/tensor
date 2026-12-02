import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { buildMessage, shareUrl, verifyWhatsappSignature } from "@/lib/messaging/whatsapp";
import { parseWebhook, type WaWebhook } from "@/lib/intake";

const hook = (messages: unknown[]): WaWebhook => ({
  object: "whatsapp_business_account",
  entry: [{ changes: [{ field: "messages", value: { contacts: [{ wa_id: "919812345678", profile: { name: "Ramesh" } }], messages } as never }] }],
});

describe("WhatsApp webhook", () => {
  it("reads text, photos, voice notes, locations and button taps", () => {
    const got = parseWebhook(hook([
      { from: "919812345678", id: "m1", timestamp: "1764750000", type: "text", text: { body: "START 3FA9C1" } },
      { from: "919812345678", id: "m2", timestamp: "1764750001", type: "image", image: { id: "img1", caption: "glass broken" } },
      { from: "919812345678", id: "m3", timestamp: "1764750002", type: "audio", audio: { id: "aud1", voice: true } },
      { from: "919812345678", id: "m4", timestamp: "1764750003", type: "location", location: { latitude: 28.9, longitude: 77.0 } },
      { from: "919812345678", id: "m5", timestamp: "1764750004", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "mv:abcd1234:DM-0002", title: "Move to Bhopal" } } },
      { from: "919812345678", id: "m6", timestamp: "1764750005", type: "sticker" },
    ]));
    expect(got.map((m) => m.kind)).toEqual(["text", "photo", "voice", "location", null, null]);
    expect(got[0]).toMatchObject({ text: "START 3FA9C1", name: "Ramesh", at: new Date(1764750000 * 1000).toISOString() });
    expect(got[1]).toMatchObject({ mediaId: "img1", text: "glass broken" });
    expect(got[3]).toMatchObject({ lat: 28.9, lng: 77.0 });
    expect(got[4].tap).toBe("mv:abcd1234:DM-0002");
  });

  it("ignores delivery receipts", () => {
    expect(parseWebhook({ entry: [{ changes: [{ value: { statuses: [{ id: "x" }] } as never }] }] })).toEqual([]);
  });

  it("checks Meta's signature with the app secret", async () => {
    process.env.WHATSAPP_APP_SECRET = "test-secret";
    const body = JSON.stringify(hook([]));
    const sig = `sha256=${createHmac("sha256", "test-secret").update(body).digest("hex")}`;
    expect(await verifyWhatsappSignature(body, sig)).toBe(true);
    expect(await verifyWhatsappSignature(`${body} `, sig)).toBe(false);
    expect(await verifyWhatsappSignature(body, null)).toBe(false);
  });
});

describe("WhatsApp messages", () => {
  it("uses reply buttons for up to three choices and a list for more", () => {
    const three = buildMessage("91", "Wrong site?", [[{ text: "Move to Bhopal", data: "mv:1" }], [{ text: "Move to Sonipat", data: "mv:2" }]]);
    expect(three).toMatchObject({ type: "interactive", interactive: { type: "button" } });
    const many = buildMessage("91", "Which site?", Array.from({ length: 5 }, (_, i) => [{ text: `Site ${i}`, data: `s:${i}` }]));
    expect(many).toMatchObject({ type: "interactive", interactive: { type: "list" } });
  });

  it("turns a single link into a link button and plain text otherwise", () => {
    expect(buildMessage("91", "Report", [[{ text: "Open report", url: "https://x.test/r/1" }]])).toMatchObject({ interactive: { type: "cta_url" } });
    expect(buildMessage("91", "Hello")).toMatchObject({ type: "text", text: { body: "Hello" } });
  });

  it("builds share links from saved phone numbers", () => {
    expect(shareUrl("+91 98100 00006", "Hi")).toBe("https://wa.me/919810000006?text=Hi");
    expect(shareUrl("98100 00006", "Hi")).toBe("https://wa.me/919810000006?text=Hi");
    expect(shareUrl(null, "Hi")).toBeNull();
  });
});
