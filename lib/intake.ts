import "server-only";
import { db, MEDIA_BUCKET, must } from "./db";
import { today } from "./dates";
import { whatsapp, type Button } from "./messaging";
import { classify, transcribe, type ClassifyInput, type Example } from "./ai";
import { maybeAutopilot, setMaterialStatus } from "./routing";
import { newLinkCode } from "./config";
import { reportUrl } from "./report";
import type { Decision, Person, Project, RouteTarget, Update, UpdateKind } from "./types";

// Site updates arrive on WhatsApp. Everything VeriHO sends here is a reply within the 24 hours after
// the person wrote, which WhatsApp allows for free.

/** One incoming WhatsApp message, reduced to what VeriHO uses. */
export interface Inbound {
  /** Sender's WhatsApp id: their number with country code, digits only. */
  from: string;
  /** WhatsApp message id, to skip webhook retries. */
  id: string;
  /** When it was sent (ISO). */
  at: string;
  /** Their WhatsApp profile name. */
  name?: string;
  kind: UpdateKind | null;
  /** Message text, or the caption of a photo or video. */
  text?: string;
  mediaId?: string;
  lat?: number;
  lng?: number;
  /** The id of a button or list row they tapped. */
  tap?: string;
}

const ROLE_HELP: Record<Person["role"], string> = {
  supervisor: "Send a photo with one line, a text, or a voice note in Hindi. VeriHO files it to your site and the office checks it.\nफ़ोटो के साथ एक लाइन, मैसेज या हिंदी में वॉइस नोट भेजें। VeriHO इसे आपकी साइट में दर्ज करेगा।\nWorking at another site? Send SITE.",
  doctor: "Send REPORT any time to get today's site report with photos. Questions that need your decision show there too.",
  procurement: "Material alerts come here when you have written to VeriHO in the last 24 hours. Your orders are always on the VeriHO website.",
  head: "Escalations come here when you have written to VeriHO in the last 24 hours. Everything is on the VeriHO website.",
  coordinator: "Review site updates in the VeriHO inbox.",
};

const NOT_LINKED = "This number is not linked to VeriHO yet. Send START and the code from the office, for example START 3FA9C1.\nयह नंबर जुड़ा नहीं है। ऑफिस से मिला कोड भेजें, जैसे START 3FA9C1";

async function reply(to: string, text: string, buttons?: Button[][]) {
  const r = await whatsapp.sendText(to, text, buttons);
  if (!r.ok) console.warn("[whatsapp] reply failed:", r.error);
}

async function personByNumber(waId: string): Promise<Person | null> {
  const { data } = await db().from("people").select("*").eq("whatsapp_id", waId).maybeSingle();
  return (data as Person | null) ?? null;
}

async function candidateProjects(person: Person): Promise<Project[]> {
  const sb = db();
  let q = sb.from("projects").select("*").in("status", ["active", "handover"]).order("start_date", { ascending: false });
  if (person.role === "supervisor") q = q.eq("supervisor_id", person.id);
  else if (person.role === "doctor") q = q.eq("doctor_id", person.id);
  const { data } = await q;
  let list = (data ?? []) as Project[];
  // A supervisor helping on another site: their remembered site counts too.
  if (person.current_project_id && !list.some((p) => p.id === person.current_project_id)) {
    const { data: cur } = await sb.from("projects").select("*").eq("id", person.current_project_id).maybeSingle();
    if (cur) list = [cur as Project, ...list];
  }
  return list;
}

function siteButtons(updateId: string, projects: Project[]): Button[][] {
  return projects.slice(0, 10).map((p) => [{ text: `${p.city} · ${p.name}`, data: `site:${updateId.slice(0, 8)}:${p.code}` }]);
}

async function link(waId: string, code: string, name?: string) {
  const sb = db();
  const clean = code.trim().toUpperCase();
  const { data } = /^[A-Z0-9]{4,12}$/.test(clean)
    ? await sb.from("people").select("*").eq("link_code", clean).maybeSingle()
    : { data: null };
  const person = data as Person | null;
  if (!person) {
    await reply(waId, "That code did not match anyone. Ask the office for your VeriHO code and send START CODE.\nकोड सही नहीं है। ऑफिस से अपना कोड लें।");
    return;
  }
  await sb.from("people").update({ whatsapp_id: null, whatsapp_last_in: null }).eq("whatsapp_id", waId).neq("id", person.id);
  // A code works once: a fresh one replaces it, so a shared or leaked code cannot take over the link.
  must(await sb.from("people").update({ whatsapp_id: waId, whatsapp_last_in: new Date().toISOString(), link_code: newLinkCode() }).eq("id", person.id), "link number");
  const hello = `Linked as ${person.name}${name && !person.name.includes(name) ? ` (${name})` : ""}.`;
  await reply(waId, `${hello}\n${ROLE_HELP[person.role]}`);
}

async function storeMedia(projectCode: string, msg: Inbound): Promise<{ path: string; bytes: ArrayBuffer; mime: string } | null> {
  if (!msg.mediaId || !whatsapp.configured()) return null;
  try {
    const f = await whatsapp.downloadFile(msg.mediaId);
    const ext = msg.kind === "photo" && f.ext === "bin" ? "jpg" : f.ext;
    const mime = msg.kind === "photo" && f.mime === "application/octet-stream" ? "image/jpeg" : f.mime;
    const path = `${projectCode}/${today()}/${crypto.randomUUID()}.${ext}`;
    const up = await db().storage.from(MEDIA_BUCKET).upload(path, f.bytes, { contentType: mime, upsert: false });
    if (up.error) throw new Error(up.error.message);
    return { path, bytes: f.bytes, mime };
  } catch (e) {
    console.error("[intake] media store failed:", (e as Error).message);
    return null;
  }
}

async function classifyContext(projectId: string) {
  const sb = db();
  const [proj, tasks, mats, recent] = await Promise.all([
    sb.from("projects").select("name, city").eq("id", projectId).single(),
    sb.from("tasks").select("id, title, phase, trade, status").eq("project_id", projectId).order("sort"),
    sb.from("materials").select("id, item, trade, status").eq("project_id", projectId),
    sb.from("updates").select("raw_text, transcript, note, trade, zone, final_routes").eq("status", "approved")
      .eq("auto_routed", false).not("reviewed_at", "is", null).order("reviewed_at", { ascending: false }).limit(15),
  ]);
  const examples: Example[] = ((recent.data ?? []) as Pick<Update, "raw_text" | "transcript" | "note" | "trade" | "zone" | "final_routes">[])
    .filter((u) => u.raw_text || u.transcript)
    .map((u) => ({ text: (u.transcript || u.raw_text)!, note: u.note ?? "", trade: u.trade, zone: u.zone, routes: (u.final_routes ?? []) as RouteTarget[] }));
  return {
    projectName: proj.data ? `${proj.data.name}, ${proj.data.city}` : undefined,
    tasks: (tasks.data ?? []) as ClassifyInput["tasks"],
    materials: (mats.data ?? []) as ClassifyInput["materials"],
    examples,
  };
}

/** Classify a stored update against its project and save the suggestion. */
export async function sortUpdate(update: Update, image?: { bytes: ArrayBuffer; mime: string }): Promise<Update> {
  if (!update.project_id) return update;
  const ctx = await classifyContext(update.project_id);
  const text = update.transcript && update.kind === "voice" ? update.note ?? update.transcript : update.raw_text ?? "";
  const c = await classify({ text, kind: update.kind, image, ...ctx });
  const saved = must(
    await db().from("updates").update({
      note: update.kind === "voice" && update.note ? update.note : c.note,
      trade: c.trade,
      zone: c.zone,
      is_issue: c.is_issue,
      suggested_routes: c.routes,
      suggested_action: c.action,
      ai_confidence: c.confidence,
    }).eq("id", update.id).select("*").single(),
    "save classification",
  ) as Update;
  await maybeAutopilot(saved);
  return saved;
}

/** Confirm the filing; a supervisor with several sites gets one-tap buttons to move it if it went to the wrong one. */
async function confirm(to: string, u: Update, project: Project, sites: Project[]) {
  const trade = u.trade ? ` · ${u.trade}` : "";
  const others = sites.filter((p) => p.id !== project.id).slice(0, 9);
  const hint = others.length ? "\nWrong site? Tap below. / गलत साइट? नीचे दबाएँ।" : "";
  await reply(
    to,
    `Logged for ${project.city}${trade}. Office will review.\n${project.city}${trade} में दर्ज हो गया। ऑफिस देखेगा।${hint}`,
    others.length ? others.map((p) => [{ text: `Move to ${p.city}`, data: `mv:${u.id.slice(0, 8)}:${p.code}` }]) : undefined,
  );
}

/** A doctor asks for the report: reply with today's link for each of their clinics. */
async function sendReportLinks(to: string, projects: Project[]) {
  if (!projects.length) return reply(to, "No clinic is linked to you yet. Please call your Design Matrix coordinator.");
  if (projects.length === 1) {
    const p = projects[0];
    return reply(to, `Today's site report for ${p.name}, ${p.city}. It updates through the day; earlier days are inside.`, [[{ text: "Open report", url: reportUrl(p) }]]);
  }
  return reply(to, `Today's site reports:\n${projects.map((p) => `${p.name}, ${p.city}: ${reportUrl(p)}`).join("\n")}`);
}

const WORD = (text: string) => text.trim().replace(/^\//, "").toLowerCase();

export async function handleInbound(msg: Inbound): Promise<void> {
  const text = (msg.text ?? "").trim();
  const start = /^\/?start\s+([a-z0-9]{4,12})\s*$/i.exec(text);
  if (start) return link(msg.from, start[1], msg.name);

  const person = await personByNumber(msg.from);
  if (!person) return reply(msg.from, NOT_LINKED);
  // They wrote, so VeriHO may reply (and send their alerts) for the next 24 hours.
  await db().from("people").update({ whatsapp_last_in: new Date().toISOString() }).eq("id", person.id);

  if (msg.tap) return handleTap(person, msg.from, msg.tap);

  const word = WORD(text);
  if (["help", "start", "hi", "hello", "namaste"].includes(word)) return reply(msg.from, `You are linked as ${person.name}.\n${ROLE_HELP[person.role]}`);

  const projects = await candidateProjects(person);

  // Doctors read; every message from them gets today's report.
  if (person.role === "doctor" || ["report", "रिपोर्ट"].includes(word)) return sendReportLinks(msg.from, projects);

  if (word === "site") {
    if (!projects.length) return reply(msg.from, "No active site is assigned to you. Please call the office.");
    return reply(msg.from, "Which site are you reporting from?\nआप किस साइट से भेज रहे हैं?",
      projects.slice(0, 10).map((p) => [{ text: `${p.city} · ${p.name}`, data: `setsite:${p.code}` }]));
  }

  if (!msg.kind) return reply(msg.from, "Please send a photo, a text, a voice note or your location.\nफ़ोटो, मैसेज, वॉइस नोट या लोकेशन भेजें।");

  // WhatsApp retries webhooks; skip a message already stored.
  const { data: dup } = await db().from("updates").select("id").eq("person_id", person.id).eq("whatsapp_message_id", msg.id).maybeSingle();
  if (dup) return;

  // Resolve the site: the only one, the remembered one, or ask.
  let project: Project | null = null;
  if (projects.length === 1) project = projects[0];
  else if (person.current_project_id) project = projects.find((p) => p.id === person.current_project_id) ?? null;
  if (!project && projects.length === 0 && person.role !== "supervisor") {
    return reply(msg.from, "Thanks. There is no active site linked to you, so this was not filed. Please call the office.");
  }

  const media = await storeMedia(project?.code ?? "unassigned", msg);
  let transcript: string | null = null;
  let english: string | null = null;
  if (msg.kind === "voice" && media) {
    const t = await transcribe({ bytes: media.bytes, mime: media.mime });
    if (t) { transcript = t.original; english = t.english; }
  }

  const inserted = must(
    await db().from("updates").insert({
      project_id: project?.id ?? null,
      person_id: person.id,
      received_at: msg.at,
      kind: msg.kind,
      media_path: media?.path ?? null,
      raw_text: text || null,
      transcript,
      note: english ?? (msg.kind === "location" ? "Location shared from site" : null),
      lat: msg.lat ?? null,
      lng: msg.lng ?? null,
      whatsapp_message_id: msg.id,
      offered_project_ids: project ? null : projects.map((p) => p.id),
    }).select("*").single(),
    "store update",
  ) as Update;

  if (!project) {
    if (!projects.length) {
      return reply(msg.from, "Saved. No site is assigned to you yet, so the office will file it.\nसेव हो गया। ऑफिस इसे सही साइट में डालेगा।");
    }
    return reply(msg.from, "Which site is this for?\nयह किस साइट का है?", siteButtons(inserted.id, projects));
  }

  const image = msg.kind === "photo" && media ? { bytes: media.bytes, mime: media.mime } : undefined;
  const sorted = await sortUpdate(inserted, image);
  await confirm(msg.from, sorted, project, projects);
}

async function handleTap(person: Person, to: string, data: string): Promise<void> {
  const sb = db();

  if (data.startsWith("setsite:")) {
    const { data: p } = await sb.from("projects").select("*").eq("code", data.slice(8)).maybeSingle();
    if (!p) return reply(to, "That site was not found.");
    await sb.from("people").update({ current_project_id: p.id }).eq("id", person.id);
    return reply(to, `Now reporting for ${p.city} · ${p.name}.\nअब आपकी अपडेट ${p.city} साइट में जाएंगी।`);
  }

  if (data.startsWith("mv:")) {
    // Move a just-sent update to another of the sender's sites, and remember that site for next time.
    const [, shortId, code] = data.split(":");
    const { data: p } = await sb.from("projects").select("*").eq("code", code).maybeSingle();
    const target = p as Project | null;
    const mine = await candidateProjects(person);
    if (!target || !mine.some((x) => x.id === target.id)) return reply(to, "That is not one of your sites.");
    const { data: recent } = await sb.from("updates").select("*").eq("person_id", person.id).order("received_at", { ascending: false }).limit(30);
    const u = ((recent ?? []) as Update[]).find((x) => x.id.startsWith(shortId));
    if (!u) return reply(to, "That update was not found.");
    if (u.status !== "pending") return reply(to, "The office has already reviewed it. Call them to move it.");
    await sb.from("people").update({ current_project_id: target.id }).eq("id", person.id);
    const moved = must(await sb.from("updates").update({ project_id: target.id }).eq("id", u.id).select("*").single(), "move update") as Update;
    return confirm(to, await sortUpdate(moved), target, mine);
  }

  if (data.startsWith("site:")) {
    const [, shortId, code] = data.split(":");
    const { data: p } = await sb.from("projects").select("*").eq("code", code).maybeSingle();
    const project = p as Project | null;
    if (!project) return reply(to, "That site was not found.");
    const { data: pending } = await sb.from("updates").select("*").eq("person_id", person.id).is("project_id", null)
      .order("received_at", { ascending: false }).limit(20);
    const u = ((pending ?? []) as Update[]).find((x) => x.id.startsWith(shortId));
    await sb.from("people").update({ current_project_id: project.id }).eq("id", person.id);
    if (!u) return reply(to, "Already filed.");
    const filed = must(await sb.from("updates").update({ project_id: project.id, offered_project_ids: null }).eq("id", u.id).select("*").single(), "file update") as Update;
    return confirm(to, await sortUpdate(filed), project, await candidateProjects(person));
  }

  if (data.startsWith("ord:")) {
    const id = data.slice(4);
    if (!["procurement", "coordinator", "head"].includes(person.role)) return reply(to, "Only the office can mark orders.");
    const { data: m } = await sb.from("materials").select("id, item, status").eq("id", id).maybeSingle();
    if (!m) return reply(to, "That item was not found.");
    if (m.status === "to_order" || m.status === "issue") await setMaterialStatus(id, "ordered");
    return reply(to, `${m.item} marked ordered. Thank you.`);
  }

  if (data.startsWith("dec:")) {
    const [, id, answer] = data.split(":");
    if (person.role !== "doctor" || !["approved", "change"].includes(answer)) return;
    const { data: d } = await sb.from("decisions").select("*, projects!inner(doctor_id)").eq("id", id).maybeSingle();
    const dec = d as (Decision & { projects: { doctor_id: string } }) | null;
    if (!dec || dec.projects.doctor_id !== person.id) return reply(to, "That question was not found.");
    if (!dec.answer) await sb.from("decisions").update({ answer, answered_at: new Date().toISOString() }).eq("id", id);
    return reply(to, answer === "approved" ? "Thank you. Your approval is recorded and the team will proceed." : "Noted. The coordinator will call you to discuss the change.");
  }
}

// ---------- Webhook payload ----------

interface WaMedia { id: string; mime_type?: string; caption?: string }
interface WaMessage {
  from: string;
  id: string;
  timestamp: string;
  type: string;
  text?: { body: string };
  image?: WaMedia;
  audio?: WaMedia & { voice?: boolean };
  video?: WaMedia;
  document?: WaMedia & { filename?: string };
  location?: { latitude: number; longitude: number };
  interactive?: { type: string; button_reply?: { id: string; title: string }; list_reply?: { id: string; title: string } };
  button?: { payload?: string; text?: string };
}
export interface WaWebhook {
  object?: string;
  entry?: { changes?: { field?: string; value?: { contacts?: { wa_id: string; profile?: { name?: string } }[]; messages?: WaMessage[] } }[] }[];
}

/** Turn Meta's webhook body into the messages VeriHO handles (delivery receipts and the rest are ignored). */
export function parseWebhook(body: WaWebhook): Inbound[] {
  const out: Inbound[] = [];
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const v = change.value;
      for (const m of v?.messages ?? []) {
        const name = v?.contacts?.find((c) => c.wa_id === m.from)?.profile?.name;
        const base = { from: m.from, id: m.id, at: new Date(Number(m.timestamp) * 1000 || Date.now()).toISOString(), name };
        const doc = m.document?.mime_type?.startsWith("image/") ? m.document : undefined;
        if (m.type === "text") out.push({ ...base, kind: "text", text: m.text?.body });
        else if (m.type === "image" || doc) out.push({ ...base, kind: "photo", mediaId: (m.image ?? doc)!.id, text: (m.image ?? doc)!.caption });
        else if (m.type === "audio") out.push({ ...base, kind: "voice", mediaId: m.audio?.id });
        else if (m.type === "video") out.push({ ...base, kind: "video", mediaId: m.video?.id, text: m.video?.caption });
        else if (m.type === "location") out.push({ ...base, kind: "location", lat: m.location?.latitude, lng: m.location?.longitude });
        else if (m.type === "interactive") out.push({ ...base, kind: null, tap: m.interactive?.button_reply?.id ?? m.interactive?.list_reply?.id });
        else if (m.type === "button") out.push({ ...base, kind: null, tap: m.button?.payload, text: m.button?.text });
        else out.push({ ...base, kind: null });
      }
    }
  }
  return out;
}
