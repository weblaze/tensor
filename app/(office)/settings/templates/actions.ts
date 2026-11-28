"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireOffice } from "@/lib/auth";
import { db, must } from "@/lib/db";
import type { PlanMaterial, PlanTask } from "@/lib/planner";
import { chainTasks } from "@/lib/schedule";
import { configOf } from "@/lib/templateConfig";
import { loadTemplatePlan, saveTemplatePlan } from "@/lib/templatePlan";
import type { Material, Project, Task } from "@/lib/types";

function str(form: FormData, key: string): string {
  return String(form.get(key) ?? "").trim();
}
function done(path: string, msg: string): never {
  revalidatePath("/", "layout");
  redirect(`${path}?msg=${encodeURIComponent(msg)}`);
}
const DAY = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / DAY);

/** New template: blank, a copy of another template, or built from a project's actual plan. */
export async function createTemplateAction(form: FormData) {
  await requireOffice();
  const name = str(form, "name");
  if (!name) done("/settings/templates", "Give the template a name");
  const from = str(form, "from");
  // Building from blank with the guide ticked: the setup wizard asks the questions step by step.
  if (!from && form.get("wizard") === "on") redirect(`/settings/templates/new?tutorial=1&name=${encodeURIComponent(name)}`);
  const sb = db();

  let days = 45;
  let config: ReturnType<typeof configOf> | null = null;
  let tasks: PlanTask[] = [];
  let materials: PlanMaterial[] = [];
  if (from.startsWith("template:")) {
    const source = await loadTemplatePlan(from.slice(9));
    if (!source) done("/settings/templates", "That template is no longer there");
    days = source.template.default_days;
    config = configOf(source.template);
    // New keys, with the links between tasks kept.
    const keys = new Map([...source.tasks, ...source.materials].map((r) => [r.key, crypto.randomUUID()]));
    tasks = source.tasks.map((t) => ({ ...t, key: keys.get(t.key)!, ref: t.ref ? keys.get(t.ref) : null }));
    materials = source.materials.map((m) => ({ ...m, key: keys.get(m.key)!, ref: m.ref ? keys.get(m.ref) : null }));
  } else if (from.startsWith("project:")) {
    const id = from.slice(8);
    const [p, pt, pm] = await Promise.all([
      sb.from("projects").select("*").eq("id", id).single(),
      sb.from("tasks").select("*").eq("project_id", id).order("planned_start"),
      sb.from("materials").select("*").eq("project_id", id),
    ]);
    const project = p.data as Project;
    days = project.planned_days;
    config = configOf(project);
    const order = config.phases;
    const rows = ((pt.data ?? []) as Task[]).sort((a, b) => order.indexOf(a.phase) - order.indexOf(b.phase) || a.planned_start.localeCompare(b.planned_start));
    // The project's actual dates become days, then links ("after task 3"), so the copy reads as a chain.
    tasks = chainTasks(rows.map((t): PlanTask => ({
      key: crypto.randomUUID(), phase: t.phase, title: t.title, trade: t.trade, zone: t.zone, source: "template",
      start_day: Math.max(0, daysBetween(t.planned_start, project.start_date)),
      duration_days: Math.max(1, daysBetween(t.planned_end, t.planned_start) + 1),
    })));
    // Use the lead time the order actually took when the project recorded it.
    materials = ((pm.data ?? []) as Material[]).map((m): PlanMaterial => ({
      key: crypto.randomUUID(), item: m.item, trade: m.trade, qty: m.qty, unit: m.unit, source: "template",
      lead_time_days: m.ordered_at && m.received_at ? Math.max(1, daysBetween(m.received_at.slice(0, 10), m.ordered_at.slice(0, 10))) : m.lead_time_days,
      need_day: Math.max(0, daysBetween(m.need_by, project.start_date)),
    }));
  }

  const tpl = must(await sb.from("templates").insert({
    name, description: str(form, "description") || null, default_days: days,
    ...(config ? { phases: config.phases, task_statuses: config.task_statuses, trades: config.trades, zone_labels: config.zone_labels, project_fields: config.project_fields } : {}),
  }).select("id").single(), "create template") as { id: string };
  const saved = await saveTemplatePlan(tpl.id, tasks, materials);
  done(`/settings/templates/${tpl.id}`, `Template created with ${saved.tasks} tasks and ${saved.materials} materials`);
}

/** Save the plan editor on a template page. */
export async function saveTemplatePlanAction(templateId: string, tasks: PlanTask[], materials: PlanMaterial[]): Promise<{ ok: boolean; message: string }> {
  await requireOffice();
  try {
    const { data } = await db().from("templates").select("id").eq("id", templateId).maybeSingle();
    if (!data) return { ok: false, message: "That template is no longer there" };
    const saved = await saveTemplatePlan(templateId, tasks, materials);
    revalidatePath("/", "layout");
    return { ok: true, message: `Saved ${saved.tasks} tasks and ${saved.materials} materials. New projects use this plan; running ones keep theirs.` };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

export async function deleteTemplateAction(form: FormData) {
  await requireOffice();
  const id = str(form, "id");
  if (form.get("confirm") !== "on") done(`/settings/templates/${id}`, "Tick the box to confirm the delete");
  const { count } = await db().from("projects").select("id", { count: "exact", head: true }).eq("template_id", id);
  if (count) done(`/settings/templates/${id}`, `${count} ${count === 1 ? "project uses" : "projects use"} this template, so it stays. Rename it instead.`);
  must(await db().from("templates").delete().eq("id", id), "delete template");
  await db().from("app_settings").delete().eq("key", `schedule:${id}`);
  done("/settings/templates", "Template deleted");
}

// ---------- Setup wizard ----------

export interface WizardTemplate {
  name: string;
  description: string;
  days: number;
  phases: string[];
  statuses: { label: string; kind: "todo" | "doing" | "done" | "blocked" }[];
  trades: string[];
  zones: { critical: string; general: string };
  fields: { label: string; kind: "text" | "phone" | "person" | "date"; required: boolean; help?: string }[];
  /** Days count from 0 (the first day); links say what each task waits for. */
  tasks: PlanTask[];
  materials: PlanMaterial[];
}

const clean = (s: unknown, max = 80) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const uniq = (xs: string[]) => [...new Set(xs.map((x) => clean(x)).filter(Boolean))];

/** Save what the setup wizard collected as a template. */
export async function createTemplateFromWizardAction(input: WizardTemplate, templateId?: string): Promise<{ error: string } | never> {
  await requireOffice();
  const name = clean(input.name, 120);
  const phases = uniq(input.phases);
  const trades = uniq(input.trades);
  const statuses = input.statuses
    .map((s) => ({ label: clean(s.label, 40), kind: s.kind }))
    .filter((s) => s.label && ["todo", "doing", "done", "blocked"].includes(s.kind));
  if (!name) return { error: "Give the template a name (step 1)" };
  if (!phases.length) return { error: "Add at least one phase (step 2)" };
  if (!statuses.some((s) => s.kind === "todo") || !statuses.some((s) => s.kind === "done")) {
    return { error: "Statuses need at least one 'not started' and one 'finished' kind (step 3)" };
  }
  if (new Set(statuses.map((s) => s.label.toLowerCase())).size !== statuses.length) return { error: "Two statuses have the same name (step 3)" };
  if (!trades.length) return { error: "Add at least one trade or team (step 4)" };
  const days = Math.max(1, Math.min(730, Math.round(Number(input.days) || 45)));
  const keys = new Set<string>();
  const fields = input.fields.map((f) => clean(f.label, 60)).map((label, i) => {
    let key = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || `field_${i + 1}`;
    while (keys.has(key)) key = `${key}_${i + 1}`;
    keys.add(key);
    const f = input.fields[i];
    return { key, label, kind: ["text", "phone", "person", "date"].includes(f.kind) ? f.kind : "text", required: !!f.required, ...(f.help ? { help: clean(f.help, 120) } : {}) };
  }).filter((f) => f.label);

  const sb = db();
  const row = {
    name,
    description: clean(input.description, 200) || null,
    default_days: days,
    phases,
    task_statuses: statuses,
    trades,
    zone_labels: { critical: clean(input.zones.critical, 30) || "Critical", general: clean(input.zones.general, 30) || "General" },
    project_fields: fields,
  };
  let tpl: { id: string };
  if (templateId) {
    // Running projects keep their own copies, so editing the setup never changes them.
    tpl = must(await sb.from("templates").update(row).eq("id", templateId).select("id").single(), "save template") as { id: string };
  } else {
    tpl = must(await sb.from("templates").insert(row).select("id").single(), "create template") as { id: string };
  }
  const saved = await saveTemplatePlan(
    tpl.id,
    input.tasks.map((t) => ({ ...t, phase: phases.includes(clean(t.phase)) ? clean(t.phase) : phases[0], trade: clean(t.trade) || trades[0], source: "template" })),
    input.materials.map((m) => ({ ...m, trade: clean(m.trade) || trades[0], source: "template" })),
  );
  const tasks = { length: saved.tasks };
  const materials = { length: saved.materials };
  done(`/settings/templates/${tpl.id}`, templateId
    ? `Setup saved: ${phases.length} phases, ${tasks.length} tasks, ${materials.length} materials. Running projects keep their own copy.`
    : `Your template is ready: ${phases.length} phases, ${tasks.length} tasks, ${materials.length} materials. Plan a project from it next.`);
}
