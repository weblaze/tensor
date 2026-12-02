// Every change that can be made in place (inline edits, quick-add rows, right-click menus, one-tap
// buttons) is one of these commands. app/(office)/commands.ts checks who is asking, carries it out,
// and answers with a message and, where it makes sense, the command that undoes it.
import type { Material, MaterialStatus, Task, TaskStatus } from "./types";
import type { StatusKind } from "./templateConfig";

export interface TaskPatch {
  title?: string;
  phase?: string;
  trade?: string;
  zone?: string;
  planned_start?: string;
  planned_end?: string;
  /** Length in days; moves the end date. */
  duration?: number | string;
}

export interface MaterialPatch {
  item?: string;
  trade?: string;
  qty?: number | string | null;
  unit?: string | null;
  lead_time_days?: number | string;
  need_by?: string;
  vendor?: string | null;
  note?: string | null;
}

export interface ProjectPatch {
  name?: string;
  city?: string;
  planned_days?: number | string;
  start_date?: string;
  status?: string;
  supervisor_id?: string | null;
  doctor_id?: string | null;
  coordinator_id?: string | null;
  order_notes?: string | null;
  zone_critical?: string;
  zone_general?: string;
  /** One of the template's project detail fields. */
  detail?: { key: string; value: string };
}

export type MaterialState = Pick<Material, "status" | "note" | "ordered_at" | "received_at" | "alert_sent_at" | "escalated_at">;

export type Command =
  | { type: "task.patch"; id: string; patch: TaskPatch }
  | { type: "task.status"; id: string; status: TaskStatus; label?: string | null; doneAt?: string | null }
  | { type: "task.add"; projectId: string; phase: string; title: string; afterId?: string }
  | { type: "task.duplicate"; id: string }
  | { type: "task.delete"; id: string }
  | { type: "task.restore"; rows: Task[] }
  | { type: "plan.shift"; taskIds: string[]; materialIds?: string[]; days: number }
  | { type: "phase.rename"; projectId: string; from: string; to: string }
  | { type: "phase.add"; projectId: string; name: string }
  | { type: "phase.remove"; projectId: string; name: string; moveTo?: string }
  | { type: "phase.restore"; projectId: string; phases: string[]; name: string; taskIds: string[] }
  | { type: "phase.move"; projectId: string; name: string; by: number }
  | { type: "phase.done"; projectId: string; name: string }
  | { type: "list.add"; projectId: string; list: "trades" | "statuses"; name: string; kind?: StatusKind }
  | { type: "list.rename"; projectId: string; list: "trades" | "statuses"; from: string; to: string }
  | { type: "list.remove"; projectId: string; list: "trades" | "statuses"; name: string }
  | { type: "list.restore"; projectId: string; trades?: string[]; statuses?: { label: string; kind: StatusKind }[]; label?: string; taskIds?: string[] }
  | { type: "material.patch"; id: string; patch: MaterialPatch }
  | { type: "material.status"; id: string; status: MaterialStatus; note?: string }
  | { type: "material.revert"; id: string; state: MaterialState }
  | { type: "material.add"; projectId: string; item: string }
  | { type: "material.duplicate"; id: string }
  | { type: "material.delete"; id: string }
  | { type: "material.restore"; rows: Material[] }
  | { type: "material.escalate"; id: string }
  | { type: "project.patch"; id: string; patch: ProjectPatch }
  | { type: "project.remind"; id: string }
  | { type: "project.report"; id: string }
  | { type: "update.reopen"; id: string }
  | { type: "person.patch"; id: string; patch: { name?: string; phone?: string | null } }
  | { type: "person.test"; id: string }
  | { type: "person.unlink"; id: string }
  | { type: "template.patch"; id: string; patch: { name?: string; description?: string | null; default_days?: number | string } }
  | { type: "template.duplicate"; id: string }
  | { type: "template.delete"; id: string };

export interface CommandResult {
  ok: boolean;
  message?: string;
  undo?: Command;
  /** A sensible next step offered beside the message, e.g. moving the tasks that follow. */
  follow?: { label: string; command: Command };
  /** Where to go afterwards. */
  href?: string;
  /** A link offered beside the message, opened in a new tab (e.g. WhatsApp with the text typed). */
  link?: { label: string; href: string };
}

/** One line of a right-click menu. Server pages describe menus as plain data (data-menu). */
export interface MenuItem {
  label?: string;
  sep?: boolean;
  icon?: string;
  hint?: string;
  href?: string;
  newTab?: boolean;
  copy?: string;
  command?: Command;
  /** Start editing the element inside the row marked data-edit="…". */
  edit?: string;
  /** Click the element inside the row matching this selector. */
  click?: string;
  /** Client components only. */
  run?: () => void;
  items?: MenuItem[];
  /** Needs a second click. */
  confirm?: boolean;
  danger?: boolean;
  checked?: boolean;
  disabled?: boolean;
}

export interface MenuSpec {
  title: string;
  items: MenuItem[];
}

export interface SearchItem {
  group: "Pages" | "Projects" | "Tasks" | "Materials" | "People" | "Templates";
  label: string;
  detail?: string;
  href: string;
}

/** Right-click menu for an element: put the result in its data-menu attribute. */
export function menu(title: string, items: (MenuItem | false | null | undefined)[]): string {
  return JSON.stringify({ title, items: items.filter((x): x is MenuItem => !!x) } satisfies MenuSpec);
}
