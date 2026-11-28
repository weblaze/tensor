"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { PlanEditor, type PlanValue } from "@/components/PlanEditor";
import { useBench } from "@/components/Workbench";
import { Icon } from "@/components/Icon";
import type { ZoneLabels } from "@/lib/templateConfig";
import { saveTemplatePlanAction } from "../actions";

export function TemplatePlan({ templateId, initial, phases, trades, zones, usualDays }: {
  templateId: string;
  initial: PlanValue;
  phases: string[];
  trades: string[];
  zones: ZoneLabels;
  usualDays: number;
}) {
  const { say } = useBench();
  const router = useRouter();
  const [plan, setPlan] = useState(initial);
  const [dirty, setDirty] = useState(false);
  const [saving, start] = useTransition();

  // Don't lose unsaved changes by closing the tab.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function save() {
    start(async () => {
      const res = await saveTemplatePlanAction(templateId, plan.tasks, plan.materials);
      say(res.message, res.ok ? "ok" : "error");
      if (res.ok) { setDirty(false); router.refresh(); }
    });
  }

  return (
    <div className="stack-4">
      <PlanEditor value={plan} onChange={(v) => { setPlan(v); setDirty(true); }} phases={phases} trades={trades} zones={zones} usualDays={usualDays} />
      <div className={`savebar${dirty ? " savebar--on" : ""}`} role="region" aria-label="Unsaved changes">
        <span>{dirty ? "You have unsaved changes to this plan." : "All changes saved."}</span>
        <div className="tn-row">
          <button type="button" className="tn-btn tn-btn--quiet" disabled={!dirty || saving} onClick={() => { setPlan(initial); setDirty(false); }}>Discard</button>
          <button type="button" className="tn-btn tn-btn--primary" disabled={!dirty || saving} onClick={save}><Icon name="check" />{saving ? "Saving" : "Save plan"}</button>
        </div>
      </div>
    </div>
  );
}
