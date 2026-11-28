import Link from "next/link";
import { MANAGERS, requirePage } from "@/lib/auth";
import { configOf } from "@/lib/templateConfig";
import { loadTemplatePlan } from "@/lib/templatePlan";
import { Icon } from "@/components/Icon";
import type { WizardTemplate } from "../actions";
import { Wizard } from "./Wizard";

export const metadata = { title: "Set up a template" };

/** The wizard's answers for an existing template, so its setup can be edited step by step. */
async function loadForEdit(id: string): Promise<WizardTemplate | null> {
  const plan = await loadTemplatePlan(id);
  if (!plan) return null;
  const tpl = plan.template;
  const cfg = configOf(tpl);
  return {
    name: tpl.name,
    description: tpl.description ?? "",
    days: tpl.default_days,
    phases: cfg.phases,
    statuses: cfg.task_statuses,
    trades: cfg.trades,
    zones: cfg.zone_labels,
    fields: cfg.project_fields.map((f) => ({ label: f.label, kind: f.kind, required: f.required, help: f.help })),
    tasks: plan.tasks,
    materials: plan.materials,
  };
}

export default async function NewTemplatePage({ searchParams }: { searchParams: Promise<{ tutorial?: string; name?: string; edit?: string }> }) {
  await requirePage(...MANAGERS);
  const { tutorial, name, edit } = await searchParams;
  const initial = edit && /^[0-9a-f-]{36}$/.test(edit) ? await loadForEdit(edit) : null;
  return (
    <main className="page page--narrow" style={{ maxWidth: 960 }}>
      <Link href={initial ? `/settings/templates/${edit}` : "/settings/templates"} className="tn-btn tn-btn--quiet" style={{ marginLeft: -16, marginBottom: 8 }}><Icon name="back" />{initial ? initial.name : "Templates"}</Link>
      <Wizard
        tutorial={tutorial ? tutorial !== "0" : !initial}
        initialName={initial ? "" : (name ?? "").slice(0, 120)}
        templateId={initial ? edit : undefined}
        initial={initial ?? undefined}
      />
    </main>
  );
}
