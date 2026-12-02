import { NextResponse, type NextRequest } from "next/server";
import { handleInbound, parseWebhook, type WaWebhook } from "@/lib/intake";
import { verifyWhatsappSignature } from "@/lib/messaging/whatsapp";
import { safeEqual } from "@/lib/session";

export const dynamic = "force-dynamic";

// Meta checks the webhook once with the verify token set in the app dashboard.
export function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const token = process.env.WHATSAPP_VERIFY_TOKEN;
  if (q.get("hub.mode") === "subscribe" && token && safeEqual(q.get("hub.verify_token") ?? "", token)) {
    return new NextResponse(q.get("hub.challenge") ?? "", { status: 200, headers: { "content-type": "text/plain" } });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

// Incoming messages. Every request is signed by Meta with the app secret.
export async function POST(req: NextRequest) {
  const raw = await req.text();
  if (!(await verifyWhatsappSignature(raw, req.headers.get("x-hub-signature-256")))) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  let body: WaWebhook;
  try { body = JSON.parse(raw) as WaWebhook; } catch { return NextResponse.json({ ok: false }, { status: 400 }); }
  for (const msg of parseWebhook(body)) {
    try {
      await handleInbound(msg);
    } catch (e) {
      // Answer 200 anyway so Meta does not keep retrying a message that will fail the same way.
      console.error("[whatsapp] message failed:", e);
    }
  }
  return NextResponse.json({ ok: true });
}
