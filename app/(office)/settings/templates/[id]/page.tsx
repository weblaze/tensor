import { MANAGERS, requirePage } from "@/lib/auth";
import Link from "next/link";
import { notFound } from "next/navigation";
import { menu } from "@/lib/commands";
import { db } from "@/lib/db";
import { configOf } from "@/lib/templateConfig";
import { loadTemplatePlan } from "@/lib/templatePlan";
import { Flash } from "@/components/ui";
import { Edit } from "@/components/Edit";
import { MenuButton } from "@/components/Workbench";
import { Icon } from "@/components/Icon";
import { deleteTemplateAction } from "../actions";
import { TemplatePlan } from "./TemplatePlan";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { data } = /^[0-9a-f-]{36}$/.test(id) ? await db().from("templates").select("name").eq("id", id).maybeSingle() : { data: null };
  return { title: data?.name ?? "Template" };
}

export default async function TemplatePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ msg?: string }> }) {
  await requirePage(...MANAGERS);
  const { id } = await params;
  const { msg } = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const [plan, used] = await Promise.all([
    loadTemplatePlan(id),
    db().from("projects").select("id", { count: "exact", head: true }).eq("template_id", id),
  ]);
  if (!plan) notFound();
  const { template } = plan;
  const cfg = configOf(template);
  const cmd = { type: "template.patch" as const, id, patch: {} };

  return (
    <main className="page">
      {msg ? <Flash>{msg}</Flash> : null}
      <Link href="/settings/templates" className="tn-btn tn-btn--quiet" style={{ marginLeft: -16, marginBottom: 8 }}><Icon name="back" />Templates</Link>

      <div className="page-head" data-menu={menu(template.name, [
        { label: "Rename", icon: "text", edit: "name" },
        { label: "Plan a project from it", icon: "plus", href: `/projects/new?template=${id}` },
        { label: "Edit setup step by step", icon: "settings", href: `/settings/templates/new?edit=${id}` },
        { label: "Duplicate", icon: "copy", command: { type: "template.duplicate", id } },
        { sep: true },
        { label: "Delete template", icon: "x", danger: true, confirm: true, command: { type: "template.delete", id } },
      ])}>
        <div className="page-head__text">
          <span className="tn-stamp">Template · used by {used.count ?? 0} {used.count === 1 ? "project" : "projects"}</span>
          <h1 className="tn-title"><Edit value={template.name} cmd={cmd} field="name" label="Template name" /></h1>
          <p className="tn-muted">
            <Edit value={template.description} cmd={cmd} field="description" label="Description" placeholder="Add a description" />
            {" · usual length "}
            <Edit value={template.default_days} cmd={cmd} field="default_days" kind="number" min={1} label="Usual length in days" display={`${template.default_days} days`} />
          </p>
        </div>
        <div className="tn-row">
          <Link href={`/settings/templates/new?edit=${id}`} className="tn-btn"><Icon name="settings" />Edit setup</Link>
          <Link href={`/projects/new?template=${id}`} className="tn-btn tn-btn--primary"><Icon name="plus" />Plan a project</Link>
          <MenuButton label="Template actions" />
        </div>
      </div>

      <dl className="kv card" style={{ marginBottom: 24 }}>
        <dt>Phases</dt><dd>{cfg.phases.join(" → ")}</dd>
        <dt>Statuses</dt><dd>{cfg.task_statuses.map((s) => s.label).join(" · ")}</dd>
        <dt>Zones</dt><dd>{cfg.zone_labels.critical} · {cfg.zone_labels.general}</dd>
        <dt>Trades</dt><dd>{cfg.trades.join(", ")}</dd>
        <dt>Project details</dt><dd>{cfg.project_fields.length ? cfg.project_fields.map((f) => `${f.label}${f.required ? " (required)" : ""}`).join(", ") : "None"}</dd>
      </dl>

      <TemplatePlan
        key={plan.tasks.map((t) => `${t.key}${t.start_day}${t.duration_days}${t.title}`).join() + plan.materials.length}
        templateId={id}
        initial={{ tasks: plan.tasks, materials: plan.materials }}
        phases={cfg.phases}
        trades={cfg.trades}
        zones={cfg.zone_labels}
        usualDays={template.default_days}
      />

      <form action={deleteTemplateAction} className="tn-row" style={{ borderTop: "1px solid var(--line)", paddingTop: 12, marginTop: 32 }}>
        <input type="hidden" name="id" value={id} />
        <label className="check"><input type="checkbox" name="confirm" /><span>Yes, delete this template</span></label>
        <button className="tn-btn tn-btn--quiet">Delete</button>
      </form>
    </main>
  );
}
