import "server-only";
import { db, must } from "./db";
import { chainTasks, isLinked, linkMaterials, removeTask, settle, type StartRule } from "./schedule";
import { configOf } from "./templateConfig";
import type { PlanMaterial, PlanTask } from "./planner";
import type { Template, TemplateMaterial, TemplateTask } from "./types";

// A template's plan: its task and material rows, plus how they are linked ("starts after task 3").
// The links live in app_settings under schedule:<template id>; the rows always hold the worked-out
// days, so everything that only needs days can ignore the links.

interface ScheduleDoc {
  tasks: Record<string, { rule: StartRule; ref: string; lag: number }>;
  materials: Record<string, { ref: string; offset: number }>;
}

const docKey = (templateId: string) => `schedule:${templateId}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function loadDoc(templateId: string): Promise<ScheduleDoc | null> {
  const { data } = await db().from("app_settings").select("value").eq("key", docKey(templateId)).maybeSingle();
  if (!data) return null;
  const v = (data.value ?? {}) as Partial<ScheduleDoc>;
  return { tasks: v.tasks ?? {}, materials: v.materials ?? {} };
}

export async function deleteSchedule(templateId: string): Promise<void> {
  await db().from("app_settings").delete().eq("key", docKey(templateId));
}

/** Tasks and materials of a template in the order the office arranged them, with their links. */
export async function loadTemplatePlan(templateId: string): Promise<{ template: Template; tasks: PlanTask[]; materials: PlanMaterial[] } | null> {
  const sb = db();
  const [t, tt, tm, saved] = await Promise.all([
    sb.from("templates").select("*").eq("id", templateId).maybeSingle(),
    sb.from("template_tasks").select("*").eq("template_id", templateId).order("sort"),
    sb.from("template_materials").select("*").eq("template_id", templateId).order("need_day"),
    loadDoc(templateId),
  ]);
  if (!t.data) return null;
  const doc: ScheduleDoc = saved ?? { tasks: {}, materials: {} };
  const rows = must(tt, "template tasks") as TemplateTask[];
  const phases = configOf(t.data as Template).phases;
  const rank = (p: string) => { const i = phases.indexOf(p); return i === -1 ? phases.length : i; };
  const ids = new Set(rows.map((r) => r.id));
  const tasks: PlanTask[] = [...rows]
    .sort((a, b) => rank(a.phase) - rank(b.phase) || a.sort - b.sort || a.start_day - b.start_day)
    .map((r) => {
      const link = doc.tasks[r.id];
      return {
        key: r.id, phase: r.phase, title: r.title, trade: r.trade, zone: r.zone, start_day: r.start_day, duration_days: r.duration_days, source: "template",
        ...(link && ids.has(link.ref) ? { rule: link.rule, ref: link.ref, lag: link.lag } : { rule: "day" as const, ref: null, lag: 0 }),
      };
    });
  const materials: PlanMaterial[] = (must(tm, "template materials") as TemplateMaterial[]).map((m) => {
    const link = doc.materials[m.id];
    return {
      key: m.id, item: m.item, trade: m.trade, qty: m.qty, unit: m.unit, lead_time_days: m.lead_time_days, need_day: m.need_day, source: "template",
      ...(link && ids.has(link.ref) ? { ref: link.ref, offset: link.offset } : { ref: null, offset: 0 }),
    };
  });
  // Saved before links existed: show the same days as links, so the office edits a chain, not numbers.
  if (!saved) return { template: t.data as Template, tasks: chainTasks(tasks), materials: linkMaterials(tasks, materials) };
  return { template: t.data as Template, tasks, materials };
}

const text = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const whole = (v: unknown, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number(v) || 0)));

/** Keep a row's key as its id when it is this template's (or unused); otherwise give it a new one. */
async function idsFor(table: "template_tasks" | "template_materials", templateId: string, keys: string[]): Promise<Map<string, string>> {
  const valid = keys.filter((k) => UUID.test(k));
  const { data } = valid.length ? await db().from(table).select("id, template_id").in("id", valid) : { data: [] };
  const taken = new Set(((data ?? []) as { id: string; template_id: string }[]).filter((r) => r.template_id !== templateId).map((r) => r.id));
  return new Map(keys.map((k) => [k, UUID.test(k) && !taken.has(k) ? k : crypto.randomUUID()]));
}

/** Replace a template's plan with these rows, in this order. Untitled rows are dropped. */
export async function saveTemplatePlan(templateId: string, tasksIn: PlanTask[], materialsIn: PlanMaterial[]): Promise<{ tasks: number; materials: number }> {
  const sb = db();
  const clamp = settle(
    tasksIn.slice(0, 400).map((t) => ({ ...t, duration_days: whole(t.duration_days, 1, 730), start_day: whole(t.start_day, 0, 3650), lag: whole(t.lag, 0, 730) })),
    materialsIn.slice(0, 400).map((m) => ({ ...m, need_day: whole(m.need_day, 0, 3650), offset: whole(m.offset, 0, 730) })),
  );
  // Untitled tasks are dropped the same way the editor removes a task, so what follows them keeps its day.
  let plan = clamp;
  for (const t of clamp.tasks) if (!text(t.title, 120)) plan = removeTask(plan.tasks, plan.materials, t.key);
  const settled = settle(plan.tasks, plan.materials);
  const tasks = settled.tasks;
  const materials = settled.materials.filter((m) => text(m.item, 120));

  const [taskIds, materialIds] = await Promise.all([
    idsFor("template_tasks", templateId, tasks.map((t) => t.key)),
    idsFor("template_materials", templateId, materials.map((m) => m.key)),
  ]);
  const doc: ScheduleDoc = { tasks: {}, materials: {} };
  const taskRows = tasks.map((t, i) => {
    const id = taskIds.get(t.key)!;
    const ref = isLinked(t) ? taskIds.get(t.ref!) : undefined;
    if (ref) doc.tasks[id] = { rule: t.rule!, ref, lag: t.lag ?? 0 };
    return {
      id, template_id: templateId, phase: text(t.phase, 80) || "Build", title: text(t.title, 120), trade: text(t.trade, 80) || "Civil",
      zone: t.zone === "critical" ? "critical" : "general", start_day: t.start_day, duration_days: t.duration_days, sort: i + 1,
    };
  });
  const materialRows = materials.map((m) => {
    const id = materialIds.get(m.key)!;
    const ref = m.ref ? taskIds.get(m.ref) : undefined;
    if (ref) doc.materials[id] = { ref, offset: m.offset ?? 0 };
    return {
      id, template_id: templateId, item: text(m.item, 120), trade: text(m.trade, 80) || "Civil",
      qty: m.qty === null || m.qty === undefined || !Number.isFinite(Number(m.qty)) ? null : Number(m.qty),
      unit: text(m.unit, 20) || null, lead_time_days: whole(m.lead_time_days, 0, 730), need_day: m.need_day,
    };
  });

  const [oldT, oldM] = await Promise.all([
    sb.from("template_tasks").select("id").eq("template_id", templateId),
    sb.from("template_materials").select("id").eq("template_id", templateId),
  ]);
  const gone = (old: unknown, rows: { id: string }[]) => {
    const keep = new Set(rows.map((r) => r.id));
    return ((old ?? []) as { id: string }[]).map((r) => r.id).filter((id) => !keep.has(id));
  };
  // Write the new rows before removing old ones, so a failure never leaves an empty template.
  if (taskRows.length) must(await sb.from("template_tasks").upsert(taskRows), "save tasks");
  if (materialRows.length) must(await sb.from("template_materials").upsert(materialRows), "save materials");
  const dropT = gone(oldT.data, taskRows);
  const dropM = gone(oldM.data, materialRows);
  if (dropT.length) must(await sb.from("template_tasks").delete().in("id", dropT), "remove tasks");
  if (dropM.length) must(await sb.from("template_materials").delete().in("id", dropM), "remove materials");
  must(await sb.from("app_settings").upsert({ key: docKey(templateId), value: doc }), "save task links");
  return { tasks: taskRows.length, materials: materialRows.length };
}
