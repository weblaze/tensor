"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOffice } from "@/lib/auth";
import { demoMode, headName, newLinkCode } from "@/lib/config";
import { configOf } from "@/lib/templateConfig";
import { db, must } from "@/lib/db";
import { notifyPerson } from "@/lib/notify";
import { buildPlan, createProject, type PlanMaterial, type PlanPreview, type PlanTask } from "@/lib/planner";
import { approveUpdate, holdUpdate, setAutopilot } from "@/lib/routing";
import { settle } from "@/lib/schedule";
import { runDailyChecks } from "@/lib/cron";
import { sortUpdate } from "@/lib/intake";
import { ROLES, ROUTES, type Person, type Project, type Role, type RouteTarget, type Update, type Zone } from "@/lib/types";

function str(form: FormData, key: string): string {
  return String(form.get(key) ?? "").trim();
}

function back(form: FormData, fallback: string): string {
  const b = str(form, "back");
  return b.startsWith("/") && !b.startsWith("//") ? b : fallback;
}

function withMsg(path: string, msg: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}msg=${encodeURIComponent(msg)}`;
}

function refreshAll() {
  revalidatePath("/", "layout");
}

// ---------- Inbox ----------

export interface ReviewResult { ok: boolean; message: string }

export async function approveUpdateAction(form: FormData): Promise<ReviewResult> {
  const viewer = await requireOffice();
  const id = str(form, "id");
  const routes = form.getAll("routes").map(String).filter((r): r is RouteTarget => (ROUTES as string[]).includes(r));
  try {
    const res = await approveUpdate(id, {
      routes,
      note: str(form, "note") || undefined,
      trade: form.has("trade") ? str(form, "trade") || null : undefined,
      zone: form.has("zone") ? ((str(form, "zone") || null) as Zone | null) : undefined,
      applySuggestedAction: form.get("apply_action") !== "off",
      reviewedBy: viewer.person?.id ?? null,
    });
    refreshAll();
    const WHO: Record<RouteTarget, string> = { doctor: "the doctor", procurement: "procurement", head: await headName() };
    const parts = [
      "Approved",
      res.action ? res.action : null,
      res.notified.filter((n) => n.sent).length ? `sent to ${res.notified.filter((n) => n.sent).map((n) => WHO[n.target]).join(" and ")}` : null,
      res.notified.filter((n) => !n.sent).length ? `${res.notified.filter((n) => !n.sent).map((n) => WHO[n.target]).join(" and ")} not reachable on WhatsApp right now, logged in Settings` : null,
      routes.includes("doctor") ? "in tonight's doctor report" : null,
    ].filter(Boolean);
    return { ok: true, message: parts.join(" · ") };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

export async function holdUpdateAction(form: FormData): Promise<ReviewResult> {
  const viewer = await requireOffice();
  try {
    await holdUpdate(str(form, "id"), viewer.person?.id ?? null);
    refreshAll();
    return { ok: true, message: "Held. It stays out of every report until you reopen it." };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

export async function fileUpdateAction(form: FormData): Promise<ReviewResult> {
  await requireOffice();
  const id = str(form, "id");
  const projectId = str(form, "project_id");
  if (!projectId) return { ok: false, message: "Choose a site first" };
  try {
    const u = must(await db().from("updates").update({ project_id: projectId, offered_project_ids: null }).eq("id", id).select("*").single(), "file update") as Update;
    await sortUpdate(u);
    refreshAll();
    return { ok: true, message: "Filed to the site and sorted" };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

export async function addDecisionAction(form: FormData) {
  await requireOffice();
  const projectId = str(form, "project_id");
  const question = str(form, "question");
  if (!question) redirect(withMsg(back(form, `/projects/${projectId}`), "Write the question first"));
  const d = must(await db().from("decisions").insert({ project_id: projectId, question }).select("id").single(), "add decision") as { id: string };
  const { data } = await db().from("projects").select("*, doctor:people!projects_doctor_id_fkey(*)").eq("id", projectId).single();
  const proj = data as Project & { doctor: Person | null };
  let note = "Question added to the doctor's report";
  if (proj.doctor) {
    const r = await notifyPerson(proj.doctor, "decision", `${proj.doctor.name}, the team needs your decision for ${proj.name}:\n${question}`, {
      projectId,
      buttons: [[{ text: "Approve", data: `dec:${d.id}:approved` }, { text: "Request change", data: `dec:${d.id}:change` }]],
    });
    if (r.status === "sent") note = "Question sent to the doctor on WhatsApp";
  }
  refreshAll();
  redirect(withMsg(back(form, `/projects/${projectId}`), note));
}

// ---------- Planner ----------

export async function previewPlanAction(input: { templateId: string; notes: string; useAi: boolean; plannedDays: number }): Promise<PlanPreview | { error: string }> {
  await requireOffice();
  try {
    return await buildPlan(input.templateId, { notes: input.notes, useAi: input.useAi, plannedDays: input.plannedDays });
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function createProjectAction(input: {
  name: string;
  city: string;
  templateId: string;
  doctorId: string;
  supervisorId: string;
  coordinatorId: string;
  startDate: string;
  plannedDays: number;
  orderNotes: string;
  details?: Record<string, string>;
  tasks: PlanTask[];
  materials: PlanMaterial[];
}): Promise<{ error: string } | never> {
  await requireOffice();
  if (!input.name.trim() || !input.city.trim()) return { error: "Add the clinic name and city" };
  const { data: tpl } = await db().from("templates").select("project_fields").eq("id", input.templateId).maybeSingle();
  const missing = configOf(tpl).project_fields.filter((f) => f.required && !input.details?.[f.key]?.trim());
  if (missing.length) return { error: `Fill in ${missing.map((f) => f.label).join(", ")}` };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startDate)) return { error: "Pick a start date" };
  let created: { id: string; code: string };
  // Work the days out again from the links, so the plan saved is the one that was shown.
  const plan = settle(input.tasks, input.materials);
  try {
    created = await createProject({
      ...input,
      tasks: plan.tasks,
      materials: plan.materials,
      name: input.name.trim(),
      city: input.city.trim(),
      doctorId: input.doctorId || null,
      supervisorId: input.supervisorId || null,
      coordinatorId: input.coordinatorId || null,
      plannedDays: Math.max(1, Math.round(input.plannedDays)),
    });
  } catch (e) {
    return { error: (e as Error).message };
  }
  refreshAll();
  redirect(withMsg(`/projects/${created.id}`, `${created.code} created with ${input.tasks.length} tasks and ${input.materials.length} materials`));
}

// ---------- People ----------

export async function savePersonAction(form: FormData) {
  await requireOffice();
  const id = str(form, "id");
  const name = str(form, "name");
  const role = str(form, "role") as Role;
  if (!name || !ROLES.includes(role)) redirect(withMsg("/people", "Add a name and role"));
  const sb = db();
  const row = { name, role, phone: str(form, "phone") || null };
  const saved = must(
    id ? await sb.from("people").update(row).eq("id", id).select("id, current_project_id").single()
       : await sb.from("people").insert(row).select("id, current_project_id").single(),
    "save person",
  ) as { id: string; current_project_id: string | null };

  // Sites: the person becomes the supervisor (or doctor) of each ticked site and stops being it elsewhere.
  const sites = form.getAll("sites").map(String).filter(Boolean);
  for (const col of ["supervisor_id", "doctor_id"] as const) {
    const mine = (role === "supervisor" && col === "supervisor_id") || (role === "doctor" && col === "doctor_id");
    const { data: held } = await sb.from("projects").select("id").eq(col, saved.id).neq("status", "closed");
    const drop = (held ?? []).map((p) => p.id as string).filter((pid) => !mine || !sites.includes(pid));
    if (drop.length) await sb.from("projects").update({ [col]: null }).in("id", drop);
    if (mine && sites.length) await sb.from("projects").update({ [col]: saved.id }).in("id", sites);
  }
  // The bot's remembered site must be one of theirs.
  if (saved.current_project_id && !sites.includes(saved.current_project_id)) {
    await sb.from("people").update({ current_project_id: role === "supervisor" && sites.length === 1 ? sites[0] : null }).eq("id", saved.id);
  }
  refreshAll();
  redirect(withMsg(`/people?edit=${saved.id}`, id ? `${name} saved` : `${name} added. Send them their WhatsApp link below.`));
}

export async function unlinkPersonAction(form: FormData) {
  await requireOffice();
  await db().from("people").update({ whatsapp_id: null, whatsapp_last_in: null }).eq("id", str(form, "id"));
  refreshAll();
  redirect(withMsg(`/people?edit=${str(form, "id")}`, "WhatsApp disconnected"));
}

export async function newLinkCodeAction(form: FormData) {
  await requireOffice();
  const code = newLinkCode();
  await db().from("people").update({ link_code: code }).eq("id", str(form, "id"));
  refreshAll();
  redirect(withMsg(`/people?edit=${str(form, "id")}`, `New link made (code ${code}). The old one no longer works.`));
}

export async function testMessageAction(form: FormData) {
  await requireOffice();
  const { data } = await db().from("people").select("*").eq("id", str(form, "id")).single();
  const p = data as Person;
  const r = await notifyPerson(p, "test", `Test from VeriHO. ${p.name}, you are linked as ${p.role}.`);
  refreshAll();
  redirect(withMsg(`/people?edit=${p.id}`, r.status === "sent" ? `Test message sent to ${p.name}` : `Not sent: ${r.error}`));
}

// ---------- Settings ----------

export async function autopilotAction(form: FormData) {
  await requireOffice();
  const enabled = form.get("enabled") === "on";
  const min = Math.min(0.99, Math.max(0.5, Number(str(form, "min_confidence")) || 0.9));
  await setAutopilot({ enabled, min_confidence: min });
  refreshAll();
  redirect(withMsg(back(form, "/settings"), enabled ? `Autopilot on for suggestions at ${Math.round(min * 100)}% confidence or more` : "Autopilot off; every update waits for review"));
}

export async function runChecksAction(form: FormData) {
  await requireOffice();
  const s = await runDailyChecks({ force: true });
  refreshAll();
  const reports = s.reports.filter((r) => r.status === "sent" || r.status === "skipped").length;
  redirect(withMsg(back(form, "/settings"), `Checks done · ${s.alerts} procurement alerts · ${s.escalations} escalations · ${reports} doctor reports · ${s.quietSites.length} quiet sites`));
}

export async function resetDemoAction(form: FormData) {
  await requireOffice();
  // Never on a production deployment: reseed_demo() replaces every project.
  if (!demoMode()) redirect(withMsg("/settings", "Demo reset is switched off on this deployment"));
  if (str(form, "confirm") !== "RESET") redirect(withMsg("/settings", "Type RESET to confirm"));
  must(await db().rpc("reseed_demo"), "reset demo");
  refreshAll();
  redirect(withMsg("/settings", "Demo data reset. WhatsApp links were kept."));
}

export async function deletePersonAction(form: FormData) {
  await requireOffice();
  if (form.get("confirm") !== "on") redirect(withMsg("/people", "Tick the box to confirm"));
  const id = str(form, "id");
  const { data: p } = await db().from("people").select("name").eq("id", id).single();
  const { error } = await db().from("people").delete().eq("id", id);
  refreshAll();
  redirect(withMsg("/people", error
    ? `${p?.name ?? "This person"} has updates or projects on record, so they can't be removed. Disconnect their WhatsApp instead.`
    : `${p?.name ?? "Person"} removed`));
}
