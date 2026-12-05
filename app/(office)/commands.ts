"use server";
import { revalidatePath } from "next/cache";
import { canManage, getViewer, type Viewer } from "@/lib/auth";
import type { Command, CommandResult, MaterialState, SearchItem } from "@/lib/commands";
import { headName } from "@/lib/config";
import { addDays, diffDays, fmtShort, isValidDate, plural, today } from "@/lib/dates";
import { db, must } from "@/lib/db";
import { notifyPerson, notifyRole } from "@/lib/notify";
import { sendReport } from "@/lib/report";
import { reopenUpdate, setMaterialStatus, setTaskStatus } from "@/lib/routing";
import { configOf, KIND_HELP, statusLabel, type StatusKind } from "@/lib/templateConfig";
import { deleteSchedule, loadTemplatePlan, saveTemplatePlan } from "@/lib/templatePlan";
import type { Material, MaterialStatus, Person, Project, Task, TaskStatus, Template, Update } from "@/lib/types";

const TASK_STATUSES: TaskStatus[] = ["todo", "doing", "done", "blocked"];
const MATERIAL_STATUSES: MaterialStatus[] = ["to_order", "ordered", "received", "issue"];
const TASK_COLUMNS = ["id", "project_id", "phase", "title", "trade", "zone", "planned_start", "planned_end", "status", "status_label", "done_at", "source", "sort"] as const;
// order_by is worked out by the database, so it is never written.
const MATERIAL_COLUMNS = ["id", "project_id", "item", "trade", "qty", "unit", "lead_time_days", "need_by", "status", "vendor", "note", "ordered_at", "received_at", "alert_sent_at", "escalated_at", "source"] as const;

const text = (v: unknown, max = 120) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

function required(v: unknown, message: string, max = 120): string {
  const s = text(v, max);
  if (!s) throw new Error(message);
  return s;
}

function whole(v: unknown, min: number, max: number, what: string): number {
  const n = Number(String(v ?? "").trim());
  if (String(v ?? "").trim() === "" || !Number.isFinite(n)) throw new Error(`${what} must be a number`);
  return Math.min(max, Math.max(min, Math.round(n)));
}

function date(v: unknown): string {
  const s = String(v ?? "");
  if (!isValidDate(s)) throw new Error("Pick a valid date");
  return s;
}

const signed = (n: number) => `${n > 0 ? "+" : "−"}${plural(Math.abs(n), "day")}`;
const pick = <T extends object>(row: T, columns: readonly string[]) => Object.fromEntries(columns.filter((c) => c in row).map((c) => [c, (row as Record<string, unknown>)[c]]));

async function one<T>(table: string, id: string): Promise<T> {
  const { data } = await db().from(table).select("*").eq("id", String(id)).maybeSingle();
  if (!data) throw new Error("That is no longer there. Reload the page.");
  return data as T;
}

async function tasksOf(projectId: string): Promise<Task[]> {
  return must(await db().from("tasks").select("*").eq("project_id", projectId), "tasks") as Task[];
}

/** Managers do everything; procurement looks after materials; supervisors move tasks on their own sites. */
async function authorise(v: Viewer, c: Command): Promise<void> {
  if (canManage(v)) return;
  if (v.role === "procurement" && (c.type === "material.patch" || c.type === "material.status" || c.type === "material.revert")) return;
  if (v.role === "supervisor" && c.type === "task.status") {
    const task = await one<Task>("tasks", c.id);
    const project = await one<Project>("projects", task.project_id);
    if (project.supervisor_id === v.person?.id || project.id === v.person?.current_project_id) return;
    throw new Error("That task is on someone else's site");
  }
  throw new Error("You don't have access to this");
}

export async function runCommand(command: Command): Promise<CommandResult> {
  try {
    const viewer = await getViewer();
    if (!viewer) return { ok: false, message: "Your session ended. Sign in again." };
    await authorise(viewer, command);
    const result = await execute(command);
    revalidatePath("/", "layout");
    return { ok: true, ...result };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

type Done = Omit<CommandResult, "ok">;

/** A project's phases in order, including any its tasks use that the list doesn't have. */
async function phasesOf(projectId: string): Promise<{ project: Project; tasks: Task[]; phases: string[] }> {
  const [project, tasks] = await Promise.all([one<Project>("projects", projectId), tasksOf(projectId)]);
  return { project, tasks, phases: [...new Set([...configOf(project).phases, ...tasks.map((t) => t.phase)])] };
}

async function saveProject(id: string, row: Record<string, unknown>) {
  must(await db().from("projects").update(row).eq("id", id), "save project");
}

async function insertTask(row: Record<string, unknown>): Promise<Task> {
  return must(await db().from("tasks").insert(row).select("*").single(), "add task") as Task;
}

async function insertMaterial(row: Record<string, unknown>): Promise<Material> {
  return must(await db().from("materials").insert(row).select("*").single(), "add material") as Material;
}

async function execute(c: Command): Promise<Done> {
  const sb = db();
  switch (c.type) {
    case "task.patch": {
      const t = await one<Task>("tasks", c.id);
      const p = c.patch;
      const set: Record<string, string> = {};
      if (p.title !== undefined) set.title = required(p.title, "A task needs a name");
      if (p.phase !== undefined) set.phase = required(p.phase, "Choose a phase", 80);
      if (p.trade !== undefined) set.trade = required(p.trade, "Choose a trade", 80);
      if (p.zone !== undefined) set.zone = p.zone === "critical" ? "critical" : "general";
      let start = t.planned_start;
      let end = t.planned_end;
      // Moving the start keeps the length.
      if (p.planned_start !== undefined) { start = date(p.planned_start); end = addDays(start, diffDays(t.planned_end, t.planned_start)); }
      if (p.planned_end !== undefined) end = date(p.planned_end);
      if (p.duration !== undefined) end = addDays(start, whole(p.duration, 1, 730, "Days") - 1);
      if (end < start) throw new Error("The end date is before the start date");
      const moved = start !== t.planned_start || end !== t.planned_end;
      if (moved) Object.assign(set, { planned_start: start, planned_end: end });
      if (!Object.keys(set).length) return {};
      must(await sb.from("tasks").update(set).eq("id", t.id), "save task");

      const was = Object.fromEntries(Object.keys(set).map((k) => [k, (t as unknown as Record<string, string>)[k]]));
      const result: Done = {
        message: moved ? `${set.title ?? t.title}: ${fmtShort(start)} – ${fmtShort(end)}` : `Saved: ${set.title ?? t.title}`,
        undo: { type: "task.patch", id: t.id, patch: was },
      };
      // If this task now ends on a different day, offer to move what was planned after it.
      const delta = diffDays(end, t.planned_end);
      if (delta !== 0 && t.status !== "done") {
        const [tasks, mats] = await Promise.all([
          tasksOf(t.project_id),
          sb.from("materials").select("id, need_by").eq("project_id", t.project_id).in("status", ["to_order", "issue"]),
        ]);
        const later = tasks.filter((x) => x.id !== t.id && x.status !== "done" && x.planned_start > t.planned_end).map((x) => x.id);
        const materialIds = ((mats.data ?? []) as { id: string; need_by: string }[]).filter((m) => m.need_by > t.planned_end).map((m) => m.id);
        if (later.length) {
          result.follow = {
            label: `Move ${plural(later.length, "later task")} ${signed(delta)} too`,
            command: { type: "plan.shift", taskIds: later, materialIds, days: delta },
          };
        }
      }
      return result;
    }

    case "task.status": {
      if (!TASK_STATUSES.includes(c.status)) throw new Error("Unknown status");
      const t = await one<Task>("tasks", c.id);
      const project = await one<Project>("projects", t.project_id);
      const label = c.label ? text(c.label, 40) : null;
      await setTaskStatus(t.id, c.status, label);
      // Undo puts back the original completion time.
      if (c.status === "done" && c.doneAt) must(await sb.from("tasks").update({ done_at: c.doneAt }).eq("id", t.id), "restore task");
      return {
        message: `${t.title}: ${statusLabel(configOf(project), c.status, label)}`,
        undo: { type: "task.status", id: t.id, status: t.status, label: t.status_label ?? null, doneAt: t.done_at },
      };
    }

    case "task.add": {
      const { project, tasks, phases } = await phasesOf(c.projectId);
      const phase = required(c.phase, "Choose a phase", 80);
      const title = required(c.title, "Give the task a name");
      const latest = (list: Task[]) => [...list].sort((a, b) => b.planned_end.localeCompare(a.planned_end))[0];
      // It follows the chosen task, else the last one in the phase, else the work before the phase.
      const before = (c.afterId ? tasks.find((t) => t.id === c.afterId) : undefined)
        ?? latest(tasks.filter((t) => t.phase === phase))
        ?? latest(tasks.filter((t) => phases.indexOf(t.phase) < phases.indexOf(phase)));
      const start = before ? addDays(before.planned_end, 1) : project.start_date;
      const row = await insertTask({
        project_id: project.id, phase, title, trade: before?.trade ?? configOf(project).trades[0], zone: before?.zone ?? "general",
        planned_start: start, planned_end: start, status: "todo", source: "manual", sort: before ? before.sort : 999,
      });
      return { message: `Added: ${title} on ${fmtShort(start)}. Change anything on its row.`, undo: { type: "task.delete", id: row.id } };
    }

    case "task.duplicate": {
      const t = await one<Task>("tasks", c.id);
      const row = await insertTask({
        ...pick(t, TASK_COLUMNS.filter((k) => k !== "id")), title: text(`${t.title} (copy)`), status: "todo", status_label: null, done_at: null, source: "manual",
      });
      return { message: `Copied: ${t.title}`, undo: { type: "task.delete", id: row.id } };
    }

    case "task.delete": {
      const t = await one<Task>("tasks", c.id);
      must(await sb.from("tasks").delete().eq("id", t.id), "delete task");
      return { message: `Deleted task: ${t.title}`, undo: { type: "task.restore", rows: [t] } };
    }

    case "task.restore": {
      const rows = c.rows.slice(0, 400).map((r) => pick(r, TASK_COLUMNS));
      if (rows.length) must(await sb.from("tasks").upsert(rows), "restore tasks");
      return { message: `Restored ${plural(rows.length, "task")}` };
    }

    case "plan.shift": {
      const days = whole(c.days, -730, 730, "Days");
      const taskIds = c.taskIds.slice(0, 400);
      const materialIds = (c.materialIds ?? []).slice(0, 400);
      const [tr, mr] = await Promise.all([
        taskIds.length ? sb.from("tasks").select("id, title, planned_start, planned_end").in("id", taskIds) : Promise.resolve({ data: [] }),
        materialIds.length ? sb.from("materials").select("id, need_by").in("id", materialIds) : Promise.resolve({ data: [] }),
      ]);
      const tasks = (tr.data ?? []) as Pick<Task, "id" | "title" | "planned_start" | "planned_end">[];
      const mats = (mr.data ?? []) as Pick<Material, "id" | "need_by">[];
      const results = await Promise.all([
        ...tasks.map((t) => sb.from("tasks").update({ planned_start: addDays(t.planned_start, days), planned_end: addDays(t.planned_end, days) }).eq("id", t.id)),
        ...mats.map((m) => sb.from("materials").update({ need_by: addDays(m.need_by, days) }).eq("id", m.id)),
      ]);
      results.forEach((r) => must(r, "move plan"));
      const what = tasks.length === 1 && !mats.length ? tasks[0].title : [plural(tasks.length, "task"), mats.length ? plural(mats.length, "material") : null].filter(Boolean).join(" and ");
      return { message: `Moved ${what} ${signed(days)}`, undo: { type: "plan.shift", taskIds, materialIds, days: -days } };
    }

    case "phase.rename": {
      const { project, phases } = await phasesOf(c.projectId);
      const to = required(c.to, "A phase needs a name", 80);
      if (to === c.from) return {};
      if (!phases.includes(c.from)) throw new Error("That phase is no longer there. Reload the page.");
      if (phases.some((p) => p !== c.from && p.toLowerCase() === to.toLowerCase())) throw new Error(`There is already a phase called ${to}`);
      await saveProject(project.id, { phases: phases.map((p) => (p === c.from ? to : p)) });
      must(await sb.from("tasks").update({ phase: to }).eq("project_id", project.id).eq("phase", c.from), "rename phase");
      // Waiting suggestions that mention the old name follow it.
      const { data } = await sb.from("updates").select("id, suggested_action").eq("project_id", project.id).eq("status", "pending");
      await Promise.all(((data ?? []) as Pick<Update, "id" | "suggested_action">[])
        .filter((u) => u.suggested_action?.type === "phase_done" && u.suggested_action.phase === c.from)
        .map((u) => sb.from("updates").update({ suggested_action: { type: "phase_done", phase: to } }).eq("id", u.id)));
      return { message: `Phase renamed to ${to}`, undo: { type: "phase.rename", projectId: project.id, from: to, to: c.from } };
    }

    case "phase.add": {
      const { project, phases } = await phasesOf(c.projectId);
      const name = required(c.name, "A phase needs a name", 80);
      if (phases.some((p) => p.toLowerCase() === name.toLowerCase())) throw new Error(`There is already a phase called ${name}`);
      await saveProject(project.id, { phases: [...phases, name] });
      return { message: `Phase added: ${name}`, undo: { type: "phase.remove", projectId: project.id, name } };
    }

    case "phase.remove": {
      const { project, tasks, phases } = await phasesOf(c.projectId);
      if (phases.length < 2) throw new Error("A project needs at least one phase");
      const inside = tasks.filter((t) => t.phase === c.name).map((t) => t.id);
      if (inside.length) {
        if (!c.moveTo || c.moveTo === c.name || !phases.includes(c.moveTo)) throw new Error("Choose where its tasks should go");
        must(await sb.from("tasks").update({ phase: c.moveTo }).in("id", inside), "move tasks");
      }
      await saveProject(project.id, { phases: phases.filter((p) => p !== c.name) });
      return {
        message: `Phase removed: ${c.name}${inside.length ? ` · ${plural(inside.length, "task")} moved to ${c.moveTo}` : ""}`,
        undo: { type: "phase.restore", projectId: project.id, phases, name: c.name, taskIds: inside },
      };
    }

    case "phase.restore": {
      await saveProject(c.projectId, { phases: c.phases.map((p) => text(p, 80)).filter(Boolean) });
      if (c.taskIds.length) must(await sb.from("tasks").update({ phase: text(c.name, 80) }).eq("project_id", c.projectId).in("id", c.taskIds), "restore phase");
      return { message: `Phase restored: ${c.name}` };
    }

    case "phase.move": {
      const { project, phases } = await phasesOf(c.projectId);
      const i = phases.indexOf(c.name);
      const j = i + Math.sign(c.by);
      if (i < 0 || j < 0 || j >= phases.length) return {};
      [phases[i], phases[j]] = [phases[j], phases[i]];
      await saveProject(project.id, { phases });
      return { message: `Moved ${c.name}`, undo: { type: "phase.move", projectId: project.id, name: c.name, by: -Math.sign(c.by) } };
    }

    case "phase.done": {
      const open = (await tasksOf(c.projectId)).filter((t) => t.phase === c.name && t.status !== "done");
      if (!open.length) return { message: `${c.name} is already done` };
      must(await sb.from("tasks").update({ status: "done", status_label: null, done_at: new Date().toISOString() }).in("id", open.map((t) => t.id)), "finish phase");
      return { message: `${c.name}: ${plural(open.length, "task")} marked done`, undo: { type: "task.restore", rows: open } };
    }

    case "list.add": {
      const project = await one<Project>("projects", c.projectId);
      const cfg = configOf(project);
      const name = required(c.name, "Type a name", 40);
      const taken = c.list === "trades" ? cfg.trades : cfg.task_statuses.map((s) => s.label);
      if (taken.some((x) => x.toLowerCase() === name.toLowerCase())) throw new Error(`${name} is already there`);
      const kind: StatusKind = c.kind && c.kind in KIND_HELP ? c.kind : "doing";
      await saveProject(project.id, c.list === "trades" ? { trades: [...cfg.trades, name] } : { task_statuses: [...cfg.task_statuses, { label: name, kind }] });
      return { message: `Added: ${name}`, undo: { type: "list.remove", projectId: project.id, list: c.list, name } };
    }

    case "list.rename": {
      const project = await one<Project>("projects", c.projectId);
      const cfg = configOf(project);
      const to = required(c.to, "Type a name", 40);
      if (to === c.from) return {};
      const names = c.list === "trades" ? cfg.trades : cfg.task_statuses.map((s) => s.label);
      if (names.some((x) => x !== c.from && x.toLowerCase() === to.toLowerCase())) throw new Error(`${to} is already there`);
      if (c.list === "trades") {
        await saveProject(project.id, { trades: [...new Set([...cfg.trades, c.from])].map((x) => (x === c.from ? to : x)) });
        const results = await Promise.all((["tasks", "materials", "updates"] as const).map((table) => sb.from(table).update({ trade: to }).eq("project_id", project.id).eq("trade", c.from)));
        results.forEach((r) => must(r, "rename trade"));
      } else {
        await saveProject(project.id, { task_statuses: cfg.task_statuses.map((s) => (s.label === c.from ? { ...s, label: to } : s)) });
        must(await sb.from("tasks").update({ status_label: to }).eq("project_id", project.id).eq("status_label", c.from), "rename status");
      }
      return { message: `Renamed to ${to}`, undo: { type: "list.rename", projectId: project.id, list: c.list, from: to, to: c.from } };
    }

    case "list.remove": {
      const project = await one<Project>("projects", c.projectId);
      const cfg = configOf(project);
      if (c.list === "trades") {
        const [t, m] = await Promise.all((["tasks", "materials"] as const).map((table) => sb.from(table).select("id").eq("project_id", project.id).eq("trade", c.name)));
        const used = (t.data?.length ?? 0) + (m.data?.length ?? 0);
        if (used) throw new Error(`${c.name} is used by ${plural(used, "row")}. Rename it, or move them to another trade first.`);
        if (cfg.trades.length < 2) throw new Error("Keep at least one trade");
        await saveProject(project.id, { trades: cfg.trades.filter((x) => x !== c.name) });
        return { message: `Removed: ${c.name}`, undo: { type: "list.restore", projectId: project.id, trades: cfg.trades } };
      }
      const gone = cfg.task_statuses.find((s) => s.label === c.name);
      if (!gone) return {};
      const rest = cfg.task_statuses.filter((s) => s !== gone);
      if (!rest.some((s) => s.kind === "todo") || !rest.some((s) => s.kind === "done")) throw new Error("Keep one “not started” and one “finished” status");
      // Tasks in this state need another word for it to show.
      if (!rest.some((s) => s.kind === gone.kind)) {
        const { data: using } = await sb.from("tasks").select("id").eq("project_id", project.id).eq("status", gone.kind);
        if (using?.length) throw new Error(`${plural(using.length, "task")} ${using.length === 1 ? "is" : "are"} “${c.name}” and no other status means the same. Add one first, or rename this one.`);
      }
      const { data: labelled } = await sb.from("tasks").select("id").eq("project_id", project.id).eq("status_label", c.name);
      await saveProject(project.id, { task_statuses: rest });
      // Tasks keep what the status meant and show the first remaining word for it.
      must(await sb.from("tasks").update({ status_label: null }).eq("project_id", project.id).eq("status_label", c.name), "remove status");
      return {
        message: `Removed: ${c.name}`,
        undo: { type: "list.restore", projectId: project.id, statuses: cfg.task_statuses, label: c.name, taskIds: ((labelled ?? []) as { id: string }[]).map((x) => x.id) },
      };
    }

    case "list.restore": {
      if (c.trades) await saveProject(c.projectId, { trades: c.trades.map((x) => text(x, 40)).filter(Boolean) });
      if (c.statuses) {
        const statuses = c.statuses.filter((x) => x && x.kind in KIND_HELP).map((x) => ({ label: text(x.label, 40), kind: x.kind })).filter((x) => x.label);
        await saveProject(c.projectId, { task_statuses: statuses });
        if (c.label && c.taskIds?.length) must(await sb.from("tasks").update({ status_label: text(c.label, 40) }).eq("project_id", c.projectId).in("id", c.taskIds.slice(0, 400)), "restore status");
      }
      return { message: "Restored" };
    }

    case "material.patch": {
      const m = await one<Material>("materials", c.id);
      const p = c.patch;
      const set: Record<string, string | number | null> = {};
      if (p.item !== undefined) set.item = required(p.item, "A material needs a name");
      if (p.trade !== undefined) set.trade = required(p.trade, "Choose a trade", 80);
      if (p.qty !== undefined) set.qty = String(p.qty ?? "").trim() === "" ? null : whole(p.qty, 0, 1_000_000, "Quantity");
      if (p.unit !== undefined) set.unit = text(p.unit, 20) || null;
      if (p.lead_time_days !== undefined) set.lead_time_days = whole(p.lead_time_days, 0, 730, "Lead time");
      if (p.need_by !== undefined) set.need_by = date(p.need_by);
      if (p.vendor !== undefined) set.vendor = text(p.vendor) || null;
      if (p.note !== undefined) set.note = text(p.note, 300) || null;
      // Quantities such as 2.5 are allowed.
      if (p.qty !== undefined && set.qty !== null) set.qty = Math.max(0, Number(p.qty));
      if (!Object.keys(set).length) return {};
      must(await sb.from("materials").update(set).eq("id", m.id), "save material");
      const was = Object.fromEntries(Object.keys(set).map((k) => [k, (m as unknown as Record<string, string | number | null>)[k]]));
      return { message: `Saved: ${set.item ?? m.item}`, undo: { type: "material.patch", id: m.id, patch: was } };
    }

    case "material.status": {
      if (!MATERIAL_STATUSES.includes(c.status)) throw new Error("Unknown status");
      const before = await one<Material>("materials", c.id);
      const note = c.note === undefined ? undefined : text(c.note, 300) || null;
      const m = await setMaterialStatus(before.id, c.status, note);
      if (c.status === "issue") {
        const p = await one<Project>("projects", m.project_id);
        await notifyRole("procurement", "material_issue", `Issue · ${p.code} ${p.name}, ${p.city}\n${m.item}${note ? `: ${note}` : ""}\nPlease sort out a replacement.`, { projectId: p.id });
      }
      const state: MaterialState = {
        status: before.status, note: before.note, ordered_at: before.ordered_at, received_at: before.received_at,
        alert_sent_at: before.alert_sent_at, escalated_at: before.escalated_at,
      };
      const word = { to_order: "back to To order", ordered: "marked ordered", received: "marked received", issue: "marked as a problem" }[c.status];
      return { message: `${m.item} ${word}`, undo: { type: "material.revert", id: m.id, state } };
    }

    case "material.revert": {
      if (!MATERIAL_STATUSES.includes(c.state.status)) throw new Error("Unknown status");
      const m = await one<Material>("materials", c.id);
      must(await sb.from("materials").update(pick(c.state, ["status", "note", "ordered_at", "received_at", "alert_sent_at", "escalated_at"])).eq("id", m.id), "undo");
      return { message: `Undone: ${m.item}` };
    }

    case "material.add": {
      const project = await one<Project>("projects", c.projectId);
      const item = required(c.item, "Name the material");
      const t0 = today();
      const needBy = addDays(project.start_date > t0 ? project.start_date : t0, 14);
      const row = await insertMaterial({ project_id: project.id, item, trade: configOf(project).trades[0], qty: null, unit: null, lead_time_days: 7, need_by: needBy, status: "to_order", source: "manual" });
      return { message: `Added: ${item}, needed ${fmtShort(needBy)}. Set the date and lead time on its row.`, undo: { type: "material.delete", id: row.id } };
    }

    case "material.duplicate": {
      const m = await one<Material>("materials", c.id);
      const row = await insertMaterial({
        ...pick(m, ["project_id", "trade", "qty", "unit", "lead_time_days", "need_by"]), item: text(`${m.item} (copy)`), status: "to_order", source: "manual",
      });
      return { message: `Copied: ${m.item}`, undo: { type: "material.delete", id: row.id } };
    }

    case "material.delete": {
      const m = await one<Material>("materials", c.id);
      must(await sb.from("materials").delete().eq("id", m.id), "delete material");
      return { message: `Deleted material: ${m.item}`, undo: { type: "material.restore", rows: [m] } };
    }

    case "material.restore": {
      const rows = c.rows.slice(0, 400).map((r) => pick(r, MATERIAL_COLUMNS));
      if (rows.length) must(await sb.from("materials").upsert(rows), "restore materials");
      return { message: `Restored ${plural(rows.length, "material")}` };
    }

    case "material.escalate": {
      const m = await one<Material>("materials", c.id);
      const p = await one<Project>("projects", m.project_id);
      await notifyRole("head", "escalation", `Escalated by the office · ${p.code} ${p.name}, ${p.city}\n${m.item} still not ordered. Order-by was ${fmtShort(m.order_by)}.`, { projectId: p.id });
      must(await sb.from("materials").update({ escalated_at: new Date().toISOString() }).eq("id", m.id), "escalate");
      return { message: `${m.item} escalated to ${await headName()}` };
    }

    case "project.patch": return patchProject(c.id, c.patch);

    case "project.remind": {
      const p = await one<Project>("projects", c.id);
      if (!p.supervisor_id) throw new Error("This site has no supervisor yet");
      const person = await one<Person>("people", p.supervisor_id);
      const res = await notifyPerson(person, "reminder", `${person.name}, please send today's photo and one line for ${p.city}.\n${p.city} साइट की आज की फ़ोटो और एक लाइन भेजें।`, { projectId: p.id });
      return { message: res.status === "sent" ? `Reminder sent to ${person.name}` : `Reminder logged; ${res.error ?? "not sent"}` };
    }

    case "project.report": {
      const r = await sendReport(String(c.id), { force: true });
      if (r.status === "sent") return { message: `Report sent to the doctor on WhatsApp (${plural(r.count, "update")})` };
      if (r.status === "no_doctor") throw new Error("Assign a doctor to this project first");
      return r.share
        ? { message: "WhatsApp only lets VeriHO message the doctor within 24 hours of their last message. Send it from your WhatsApp instead.", link: { label: "Open WhatsApp", href: r.share } }
        : { message: "The doctor has no WhatsApp number saved. Copy the report link and send it." };
    }

    case "update.reopen": {
      await reopenUpdate(String(c.id));
      return { message: "Moved back to the inbox" };
    }

    case "person.patch": {
      const p = await one<Person>("people", c.id);
      const set: Record<string, string | null> = {};
      if (c.patch.name !== undefined) set.name = required(c.patch.name, "A person needs a name", 80);
      if (c.patch.phone !== undefined) set.phone = text(c.patch.phone, 30) || null;
      if (!Object.keys(set).length) return {};
      must(await sb.from("people").update(set).eq("id", p.id), "save person");
      return { message: `Saved: ${set.name ?? p.name}`, undo: { type: "person.patch", id: p.id, patch: Object.fromEntries(Object.keys(set).map((k) => [k, (p as unknown as Record<string, string | null>)[k]])) } };
    }

    case "person.test": {
      const p = await one<Person>("people", c.id);
      const r = await notifyPerson(p, "test", `Test from VeriHO. ${p.name}, you are linked as ${p.role}.`);
      return { message: r.status === "sent" ? `Test message sent to ${p.name}` : `Not sent: ${r.error}` };
    }

    case "person.unlink": {
      const p = await one<Person>("people", c.id);
      must(await sb.from("people").update({ whatsapp_id: null, whatsapp_last_in: null }).eq("id", p.id), "disconnect");
      return { message: `WhatsApp disconnected for ${p.name}` };
    }

    case "template.patch": {
      const t = await one<Template>("templates", c.id);
      const set: Record<string, string | number | null> = {};
      if (c.patch.name !== undefined) set.name = required(c.patch.name, "A template needs a name");
      if (c.patch.description !== undefined) set.description = text(c.patch.description, 200) || null;
      if (c.patch.default_days !== undefined) set.default_days = whole(c.patch.default_days, 1, 730, "Days");
      if (!Object.keys(set).length) return {};
      must(await sb.from("templates").update(set).eq("id", t.id), "save template");
      return { message: "Template saved", undo: { type: "template.patch", id: t.id, patch: Object.fromEntries(Object.keys(set).map((k) => [k, (t as unknown as Record<string, string | number | null>)[k]])) } };
    }

    case "template.duplicate": {
      const source = await loadTemplatePlan(String(c.id));
      if (!source) throw new Error("That template is no longer there");
      const { id: _id, created_at: _created, ...rest } = source.template as Template & { created_at?: string };
      const copy = must(await sb.from("templates").insert({ ...rest, name: text(`${rest.name} (copy)`) }).select("id").single(), "copy template") as { id: string };
      const keys = new Map([...source.tasks, ...source.materials].map((r) => [r.key, crypto.randomUUID()]));
      await saveTemplatePlan(
        copy.id,
        source.tasks.map((t) => ({ ...t, key: keys.get(t.key)!, ref: t.ref ? keys.get(t.ref) : null })),
        source.materials.map((m) => ({ ...m, key: keys.get(m.key)!, ref: m.ref ? keys.get(m.ref) : null })),
      );
      return { message: "Template copied", href: `/settings/templates/${copy.id}` };
    }

    case "template.delete": {
      const t = await one<Template>("templates", c.id);
      const { count } = await sb.from("projects").select("id", { count: "exact", head: true }).eq("template_id", t.id);
      if (count) throw new Error(`${plural(count, "project")} use this template, so it stays. Rename it instead.`);
      must(await sb.from("templates").delete().eq("id", t.id), "delete template");
      await deleteSchedule(t.id);
      return { message: `Deleted template: ${t.name}`, href: "/settings/templates" };
    }

    default:
      throw new Error("Unknown action");
  }
}

async function patchProject(id: string, patch: Extract<Command, { type: "project.patch" }>["patch"]): Promise<Done> {
  const sb = db();
  const p = await one<Project>("projects", id);
  const cfg = configOf(p);
  const set: Record<string, unknown> = {};
  const was: Record<string, unknown> = {};
  const change = (column: keyof Project, value: unknown) => { set[column] = value; was[column] = p[column]; };

  if (patch.name !== undefined) change("name", required(patch.name, "A project needs a name"));
  if (patch.city !== undefined) change("city", required(patch.city, "A project needs a city", 80));
  if (patch.planned_days !== undefined) change("planned_days", whole(patch.planned_days, 1, 730, "Planned days"));
  if (patch.order_notes !== undefined) change("order_notes", String(patch.order_notes ?? "").trim().slice(0, 2000) || null);
  if (patch.status !== undefined) {
    if (!["active", "handover", "closed"].includes(patch.status)) throw new Error("Unknown status");
    change("status", patch.status);
  }
  for (const [column, role] of [["supervisor_id", "supervisor"], ["doctor_id", "doctor"], ["coordinator_id", "coordinator"]] as const) {
    const value = patch[column];
    if (value === undefined) continue;
    if (value && (await one<Person>("people", value)).role !== role) throw new Error(`That person is not a ${role}`);
    change(column, value || null);
  }
  if (patch.detail) {
    const field = cfg.project_fields.find((f) => f.key === patch.detail!.key);
    if (!field) throw new Error("That detail is not part of this project");
    const value = String(patch.detail.value ?? "").trim().slice(0, 300);
    if (!value && field.required) throw new Error(`${field.label} is required`);
    set.details = { ...(p.details ?? {}), [field.key]: value };
  }
  if (patch.zone_critical !== undefined || patch.zone_general !== undefined) {
    set.zone_labels = {
      critical: patch.zone_critical === undefined ? cfg.zone_labels.critical : required(patch.zone_critical, "Name the zone", 30),
      general: patch.zone_general === undefined ? cfg.zone_labels.general : required(patch.zone_general, "Name the zone", 30),
    };
  }

  // Moving the start moves the work still to be done with it.
  let shift = 0;
  if (patch.start_date !== undefined) {
    change("start_date", date(patch.start_date));
    shift = diffDays(patch.start_date, p.start_date);
  }
  if (!Object.keys(set).length) return {};
  await saveProject(p.id, set);

  let message = "Saved";
  if (shift !== 0) {
    const [tr, mr] = await Promise.all([
      sb.from("tasks").select("id").eq("project_id", p.id).neq("status", "done"),
      sb.from("materials").select("id").eq("project_id", p.id).in("status", ["to_order", "issue"]),
    ]);
    const ids = (r: { data: unknown }) => ((r.data ?? []) as { id: string }[]).map((x) => x.id);
    const moved = await execute({ type: "plan.shift", taskIds: ids(tr), materialIds: ids(mr), days: shift });
    message = `Start is now ${fmtShort(patch.start_date!)}. ${moved.message}`;
  }
  // The bot's "current site" follows the assignment.
  if ("supervisor_id" in set) {
    if (p.supervisor_id && p.supervisor_id !== set.supervisor_id) {
      await sb.from("people").update({ current_project_id: null }).eq("id", p.supervisor_id).eq("current_project_id", p.id);
    }
    if (set.supervisor_id) await sb.from("people").update({ current_project_id: p.id }).eq("id", set.supervisor_id as string).is("current_project_id", null);
  }

  const undo: Command | undefined = patch.detail
    ? { type: "project.patch", id: p.id, patch: { detail: { key: patch.detail.key, value: p.details?.[patch.detail.key] ?? "" } } }
    : set.zone_labels
      ? { type: "project.patch", id: p.id, patch: { zone_critical: cfg.zone_labels.critical, zone_general: cfg.zone_labels.general } }
      : { type: "project.patch", id: p.id, patch: was };
  return { message, undo };
}

/** Everything the search box (Ctrl+K) can jump to. */
export async function searchIndex(): Promise<SearchItem[]> {
  const viewer = await getViewer();
  if (!canManage(viewer)) return [];
  const sb = db();
  const [pr, tr, mr, pe, tp] = await Promise.all([
    sb.from("projects").select("id, code, name, city, status"),
    sb.from("tasks").select("id, project_id, title, phase, status"),
    sb.from("materials").select("id, project_id, item, status"),
    sb.from("people").select("id, name, role"),
    sb.from("templates").select("id, name"),
  ]);
  const projects = (pr.data ?? []) as Pick<Project, "id" | "code" | "name" | "city" | "status">[];
  const open = new Map(projects.filter((p) => p.status !== "closed").map((p) => [p.id, p]));
  return [
    ...projects.map((p): SearchItem => ({ group: "Projects", label: p.name, detail: `${p.city} · ${p.code}`, href: `/projects/${p.id}` })),
    ...((tr.data ?? []) as Task[]).filter((t) => open.has(t.project_id)).map((t): SearchItem => ({
      group: "Tasks", label: t.title, detail: `${open.get(t.project_id)!.city} · ${t.phase}`, href: `/projects/${t.project_id}?tab=tasks#t-${t.id}`,
    })),
    ...((mr.data ?? []) as Material[]).filter((m) => open.has(m.project_id)).map((m): SearchItem => ({
      group: "Materials", label: m.item, detail: open.get(m.project_id)!.city, href: `/projects/${m.project_id}?tab=materials#m-${m.id}`,
    })),
    ...((pe.data ?? []) as Pick<Person, "id" | "name" | "role">[]).map((p): SearchItem => ({ group: "People", label: p.name, detail: p.role, href: `/people?edit=${p.id}` })),
    ...((tp.data ?? []) as Pick<Template, "id" | "name">[]).map((t): SearchItem => ({ group: "Templates", label: t.name, href: `/settings/templates/${t.id}` })),
  ];
}
