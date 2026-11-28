import "server-only";
import { db, must } from "./db";
import { addDays, today } from "./dates";
import { suggestPlan } from "./ai";
import { configOf, DEFAULT_CONFIG } from "./templateConfig";
import { loadTemplatePlan } from "./templatePlan";
import type { StartRule } from "./schedule";
import type { Source, Template, Zone } from "./types";

export interface PlanTask {
  key: string;
  phase: string;
  title: string;
  trade: string;
  zone: Zone;
  start_day: number;
  duration_days: number;
  /** How the start is decided; see lib/schedule. */
  rule?: StartRule;
  ref?: string | null;
  lag?: number;
  source: Source;
  why?: string;
}

export interface PlanMaterial {
  key: string;
  item: string;
  trade: string;
  qty: number | null;
  unit: string | null;
  lead_time_days: number;
  template_lead_days?: number;
  need_day: number;
  /** Task it is needed for, and how many days before that task starts. */
  ref?: string | null;
  offset?: number;
  source: Source;
  why?: string;
}

export interface PlanPreview {
  tasks: PlanTask[];
  materials: PlanMaterial[];
  aiEngine: "gemini" | "keywords" | null;
}

const PHASE_ORDER = DEFAULT_CONFIG.phases;

/** Position of a phase in the office's own order (a template's or project's phases), unknown last. */
export function phaseRank(phase: string, order: string[] = PHASE_ORDER): number {
  const i = order.indexOf(phase);
  return i === -1 ? order.length : i;
}

export async function listTemplates(): Promise<Template[]> {
  return must(await db().from("templates").select("*").order("name"), "templates") as Template[];
}

/** Template → tasks and materials, with learned tasks, learned lead times and optional AI suggestions. */
export async function buildPlan(templateId: string, opts: { notes?: string; useAi?: boolean; plannedDays?: number } = {}): Promise<PlanPreview> {
  const sb = db();
  const [plan, lt, ll] = await Promise.all([
    loadTemplatePlan(templateId),
    sb.from("learned_tasks").select("*").eq("template_id", templateId),
    sb.from("learned_lead_times").select("*").eq("template_id", templateId),
  ]);
  if (!plan) throw new Error("template: not found");
  const { template } = plan;
  const tasks: PlanTask[] = [...plan.tasks];

  const have = new Set(tasks.map((t) => t.title.toLowerCase()));
  for (const l of (lt.data ?? []) as { title: string; phase: string; trade: string; zone: Zone; start_day: number; duration_days: number; projects: number }[]) {
    if (have.has(l.title.toLowerCase())) continue;
    tasks.push({
      key: `l-${l.title}`,
      phase: l.phase,
      title: l.title,
      trade: l.trade,
      zone: l.zone,
      start_day: l.start_day,
      duration_days: l.duration_days,
      source: "learned",
      why: `Added by hand in ${l.projects} past projects`,
    });
  }

  const learnedLead = new Map<string, { days: number; samples: number }>();
  for (const l of (ll.data ?? []) as { item: string; lead_time_days: number; samples: number }[]) {
    learnedLead.set(l.item.toLowerCase(), { days: l.lead_time_days, samples: l.samples });
  }
  const materials: PlanMaterial[] = plan.materials.map((m) => {
    const learned = learnedLead.get(m.item.toLowerCase());
    if (!learned || learned.days === m.lead_time_days) return { ...m, template_lead_days: m.lead_time_days };
    return {
      ...m,
      lead_time_days: learned.days,
      template_lead_days: m.lead_time_days,
      source: "learned",
      why: `Actual ${learned.days} days across ${learned.samples} past deliveries (template says ${m.lead_time_days})`,
    };
  });

  let aiEngine: PlanPreview["aiEngine"] = null;
  if (opts.useAi && opts.notes?.trim()) {
    const s = await suggestPlan({
      notes: opts.notes,
      templateName: template.name,
      plannedDays: opts.plannedDays ?? template.default_days,
      existingTasks: tasks.map((t) => t.title),
      existingMaterials: materials.map((m) => m.item),
      phases: configOf(template).phases,
      trades: configOf(template).trades,
    });
    aiEngine = s.engine;
    const phases = configOf(template).phases;
    // A suggestion in a phase this office doesn't have goes beside the template task nearest its day.
    const near = (day: number) => [...tasks].sort((a, b) => Math.abs(a.start_day - day) - Math.abs(b.start_day - day))[0]?.phase ?? phases[0];
    s.tasks.forEach((t, i) => tasks.push({ ...t, phase: phases.includes(t.phase) ? t.phase : near(t.start_day), key: `a-t-${i}`, source: "ai" }));
    s.materials.forEach((m, i) => materials.push({ ...m, key: `a-m-${i}`, source: "ai" }));
  }

  const order = configOf(template).phases;
  // A stable sort: template tasks keep the office's order, suggestions follow them in each phase.
  tasks.sort((a, b) => phaseRank(a.phase, order) - phaseRank(b.phase, order));
  materials.sort((a, b) => a.need_day - a.lead_time_days - (b.need_day - b.lead_time_days));
  return { tasks, materials, aiEngine };
}

export async function nextProjectCode(): Promise<string> {
  const { data } = await db().from("projects").select("code");
  const max = Math.max(0, ...((data ?? []) as { code: string }[]).map((p) => Number(p.code.replace(/\D/g, "")) || 0));
  return `DM-${String(max + 1).padStart(4, "0")}`;
}

export interface CreateProjectInput {
  name: string;
  city: string;
  templateId: string;
  doctorId: string | null;
  supervisorId: string | null;
  coordinatorId: string | null;
  startDate: string;
  plannedDays: number;
  orderNotes: string;
  /** Values for the template's project detail fields, by key. */
  details?: Record<string, string>;
  tasks: PlanTask[];
  materials: PlanMaterial[];
}

export async function createProject(input: CreateProjectInput): Promise<{ id: string; code: string }> {
  const sb = db();
  const code = await nextProjectCode();
  const project = must(
    await sb.from("projects").insert({
      code,
      name: input.name,
      city: input.city,
      template_id: input.templateId,
      doctor_id: input.doctorId,
      supervisor_id: input.supervisorId,
      coordinator_id: input.coordinatorId,
      start_date: input.startDate,
      planned_days: input.plannedDays,
      order_notes: input.orderNotes || null,
      // The project keeps its own copy of how this office works, so later template edits don't change it.
      ...(await templateConfigCopy(input.templateId)),
      details: input.details ?? {},
    }).select("id, code").single(),
    "create project",
  ) as { id: string; code: string };

  const t0 = today();
  const taskRows = input.tasks.map((t, i) => {
    const start = addDays(input.startDate, t.start_day);
    return {
      project_id: project.id,
      phase: t.phase,
      title: t.title,
      trade: t.trade,
      zone: t.zone,
      planned_start: start,
      planned_end: addDays(start, Math.max(1, t.duration_days) - 1),
      status: "todo",
      source: t.source,
      sort: i + 1,
    };
  });
  const materialRows = input.materials.map((m) => ({
    project_id: project.id,
    item: m.item,
    trade: m.trade,
    qty: m.qty,
    unit: m.unit,
    lead_time_days: m.lead_time_days,
    need_by: addDays(input.startDate, m.need_day),
    status: "to_order",
    source: m.source,
  }));
  if (taskRows.length) must(await sb.from("tasks").insert(taskRows), "create tasks");
  if (materialRows.length) must(await sb.from("materials").insert(materialRows), "create materials");

  // A supervisor with no site yet reports for this one; one already on a site keeps it and can switch with /site.
  if (input.supervisorId && input.startDate <= addDays(t0, 7)) {
    await sb.from("people").update({ current_project_id: project.id }).eq("id", input.supervisorId).is("current_project_id", null);
  }
  return project;
}

async function templateConfigCopy(templateId: string) {
  const { data } = await db().from("templates").select("phases, task_statuses, trades, zone_labels, project_fields").eq("id", templateId).maybeSingle();
  const cfg = configOf(data);
  return { phases: cfg.phases, task_statuses: cfg.task_statuses, trades: cfg.trades, zone_labels: cfg.zone_labels, project_fields: cfg.project_fields };
}
