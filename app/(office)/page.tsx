import { MANAGERS, requirePage } from "@/lib/auth";
import Link from "next/link";
import { exceptionsFor, loadSnapshot, progressOf, type Exception } from "@/lib/insights";
import { fmtDate, fmtWhen, plural, today } from "@/lib/dates";
import { Clear, DayCounter, Flash, StatusTag } from "@/components/ui";
import { Icon } from "@/components/Icon";
import { Do } from "@/components/Edit";
import { MenuButton } from "@/components/Workbench";
import { menu, type MenuItem } from "@/lib/commands";
import { headName } from "@/lib/config";
import { db } from "@/lib/db";

export const metadata = { title: "Today" };

function ExceptionAction({ e }: { e: Exception }) {
  if (e.kind === "order_overdue" || e.kind === "order_soon" || e.kind === "material_issue") {
    return (
      <div className="tn-exc__action">
        <Do cmd={{ type: "material.status", id: e.materialId!, status: "ordered" }}>{e.kind === "material_issue" ? "Mark reordered" : "Mark ordered"}</Do>
        {e.kind === "order_overdue" && !e.escalated ? <Do cmd={{ type: "material.escalate", id: e.materialId! }} tone="alert">Escalate</Do> : null}
        <MenuButton label={`More for ${e.what}`} />
      </div>
    );
  }
  if (e.kind === "quiet_site") {
    return (
      <div className="tn-exc__action">
        <Do cmd={{ type: "project.remind", id: e.projectId }}>Remind {e.person ?? "site"}</Do>
        <MenuButton label={`More for ${e.site}`} />
      </div>
    );
  }
  return (
    <div className="tn-exc__action">
      <Link className="tn-btn tn-btn--quiet" href={`/projects/${e.projectId}?tab=${e.kind === "decision" ? "report" : "tasks"}`}>
        {e.kind === "decision" ? "Open report" : "Open tasks"}
      </Link>
      <MenuButton label={`More for ${e.what}`} />
    </div>
  );
}

function exceptionMenu(e: Exception, head: string): string {
  const project = `/projects/${e.projectId}`;
  const items: (MenuItem | null)[] = e.materialId ? [
    { label: e.kind === "material_issue" ? "Mark reordered" : "Mark ordered", icon: "check", command: { type: "material.status", id: e.materialId, status: "ordered" } },
    e.kind === "order_overdue" && !e.escalated ? { label: `Escalate to ${head}`, icon: "alert", command: { type: "material.escalate", id: e.materialId } } : null,
    { label: "Open the material", icon: "external", href: `${project}?tab=materials#m-${e.materialId}` },
  ] : e.kind === "quiet_site" ? [
    { label: `Remind ${e.person ?? "the supervisor"}`, icon: "send", command: { type: "project.remind", id: e.projectId } },
    { label: "Open updates", icon: "external", href: project },
  ] : e.kind === "decision" ? [
    { label: "Open the doctor's report tab", icon: "external", href: `${project}?tab=report` },
  ] : [
    { label: "Open tasks", icon: "external", href: `${project}?tab=tasks` },
  ];
  return menu(`${e.site} · ${e.projectCode}`, [...items, { sep: true }, { label: "Open project", href: project }, { label: "Copy", icon: "copy", copy: `${e.tag}: ${e.what} (${e.site})` }]);
}

export default async function TodayPage({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  await requirePage(...MANAGERS);
  const { msg } = await searchParams;
  const [snap, head, tplCount] = await Promise.all([
    loadSnapshot(),
    headName(),
    db().from("templates").select("id", { count: "exact", head: true }).then((r) => r.count ?? 0),
  ]);
  const t0 = today();
  const exceptions = exceptionsFor(snap, t0);
  const active = snap.projects.filter((p) => p.status !== "closed");
  const overdue = exceptions.filter((e) => e.severity === "overdue").length;
  const toOrderSoon = exceptions.filter((e) => e.kind === "order_soon").length;
  const quiet = exceptions.filter((e) => e.kind === "quiet_site").length;
  const sitesWithIssues = new Set(exceptions.map((e) => e.projectId));
  const healthy = active.filter((p) => !sitesWithIssues.has(p.id));
  const siteMenu = (p: (typeof active)[number]) => menu(`${p.code} · ${p.city}`, [
    { label: "Open", href: `/projects/${p.id}` },
    { label: "Tasks", href: `/projects/${p.id}?tab=tasks` },
    { label: "Materials", href: `/projects/${p.id}?tab=materials` },
    { label: "Doctor's report", href: `/projects/${p.id}?tab=report` },
    { sep: true },
    { label: "Remind the supervisor", icon: "send", command: { type: "project.remind", id: p.id }, disabled: !p.supervisor_id },
    { label: "Send the doctor's report now", icon: "send", command: { type: "project.report", id: p.id } },
  ]);

  return (
    <main className="page">
      {msg ? <Flash>{msg}</Flash> : null}
      {tplCount === 0 ? (
        <div className="card stack-4" style={{ marginBottom: 24, borderColor: "var(--scrub)" }}>
          <span className="tn-stamp">Welcome to Tensor</span>
          <h2 className="tn-heading">First, set up how your office works</h2>
          <p className="tn-muted">A short guided setup: your phases, the words you use for a task&apos;s status, trades, project contacts, and the tasks and materials you usually need. Then plan your first project.</p>
          <div><Link href="/settings/templates/new?tutorial=1" className="tn-btn tn-btn--primary"><Icon name="bolt" />Start setup</Link></div>
        </div>
      ) : null}
      <div className="page-head">
        <div className="page-head__text">
          <span className="tn-stamp">{fmtDate(t0)}</span>
          <h1 className="tn-title">{exceptions.length ? "Needs you today" : "Nothing needs you today"}</h1>
        </div>
        <Link href="/projects/new" className="tn-btn tn-btn--primary">
          <Icon name="plus" />
          New project
        </Link>
      </div>

      <div className="stats">
        <Link href="/inbox" className={`stat${snap.pendingTotal ? " stat--attention" : ""}`}>
          <span className="tn-stamp">To review</span>
          <span className="tn-data-lg">{snap.pendingTotal}</span>
          <span className="tn-caption">site updates waiting</span>
        </Link>
        <div className={`stat${overdue ? " stat--overdue" : ""}`}>
          <span className="tn-stamp">Overdue</span>
          <span className="tn-data-lg">{overdue}</span>
          <span className="tn-caption">orders or issues</span>
        </div>
        <div className={`stat${toOrderSoon ? " stat--attention" : ""}`}>
          <span className="tn-stamp">Order soon</span>
          <span className="tn-data-lg">{toOrderSoon}</span>
          <span className="tn-caption">within 2 days</span>
        </div>
        <div className={`stat${quiet ? " stat--attention" : ""}`}>
          <span className="tn-stamp">Quiet sites</span>
          <span className="tn-data-lg">{quiet}</span>
          <span className="tn-caption">of {plural(active.length, "active site")}</span>
        </div>
      </div>

      <section className="section">
        <div className="section__head">
          <h2 className="tn-heading">Exceptions</h2>
          <span className="tn-caption">Overdue first, then oldest</span>
        </div>
        <div className="tn-list">
          {exceptions.length === 0 ? (
            <Clear>All sites are on track. Nothing needs you.</Clear>
          ) : (
            exceptions.map((e) => (
              <div key={e.key} className="tn-exc" data-menu={exceptionMenu(e, head)}>
                <StatusTag tone={e.severity}>{e.tag}</StatusTag>
                <div className="tn-exc__main">
                  <p className="tn-exc__what">{e.what}</p>
                  <p className="tn-exc__meta">
                    {e.site}
                    {e.person ? ` · ${e.person}` : ""} · <span className="tn-data">{e.projectCode}</span>
                    {e.escalated ? ` · escalated to ${head}` : ""}
                  </p>
                </div>
                <ExceptionAction e={e} />
              </div>
            ))
          )}
          {snap.pendingTotal > 0 ? (
            <div className="tn-exc">
              <StatusTag tone="attention" icon="inbox">{plural(snap.pendingTotal, "update")}</StatusTag>
              <div className="tn-exc__main">
                <p className="tn-exc__what">Site updates waiting for review</p>
                <p className="tn-exc__meta">Nothing reaches the doctor until approved</p>
              </div>
              <div className="tn-exc__action">
                <Link href="/inbox" className="tn-btn">Review</Link>
              </div>
            </div>
          ) : null}
        </div>
      </section>

      <section className="section">
        <div className="section__head">
          <h2 className="tn-heading">Sites</h2>
          <Link href="/projects" className="tn-caption">All projects</Link>
        </div>
        <div className="grid grid--2">
          {active.filter((p) => sitesWithIssues.has(p.id)).map((p) => {
            const tasks = snap.tasks.filter((t) => t.project_id === p.id);
            const ex = exceptions.filter((e) => e.projectId === p.id);
            const last = snap.lastUpdate.get(p.id);
            const sup = p.supervisor_id ? snap.people.get(p.supervisor_id)?.name : null;
            return (
              <Link key={p.id} href={`/projects/${p.id}`} className="card pcard" data-menu={siteMenu(p)}>
                <div className="pcard__top">
                  <div className="stack-2" style={{ gap: 2 }}>
                    <span className="tn-data tn-muted">{p.code}</span>
                    <span className="pcard__name">{p.name}</span>
                    <span className="tn-caption">{p.city}{sup ? ` · ${sup}` : ""}</span>
                  </div>
                </div>
                <DayCounter progress={progressOf(p, tasks, t0)} />
                <div className="pcard__flags">
                  {ex.some((e) => e.severity === "overdue") ? <StatusTag tone="overdue">{plural(ex.filter((e) => e.severity === "overdue").length, "overdue")}</StatusTag> : null}
                  {ex.some((e) => e.severity === "attention") ? <StatusTag tone="attention">{plural(ex.filter((e) => e.severity === "attention").length, "to watch", "to watch")}</StatusTag> : null}
                  {snap.pendingByProject.get(p.id) ? <StatusTag icon="inbox">{snap.pendingByProject.get(p.id)} to review</StatusTag> : null}
                </div>
                <span className="tn-caption">Last update {last ? fmtWhen(last) : "none yet"}</span>
              </Link>
            );
          })}
        </div>
        {healthy.length ? (
          <div className="rows" style={{ marginTop: 16 }}>
            {healthy.map((p) => {
              const prog = progressOf(p, snap.tasks.filter((t) => t.project_id === p.id), t0);
              return (
                <Link key={p.id} href={`/projects/${p.id}`} className="healthy" data-menu={siteMenu(p)}>
                  <Icon name="check" />
                  <span style={{ flex: 1 }}>
                    <span className="tn-body-strong">{p.city}</span>
                    <span className="tn-muted"> — nothing needs you</span>
                  </span>
                  <span className="tn-data tn-muted">{prog.day < 1 ? `Starts ${fmtDate(p.start_date)}` : `Day ${prog.day} / ${prog.planned}`}</span>
                </Link>
              );
            })}
          </div>
        ) : null}
        {active.length === 0 ? (
          <div className="card empty">
            <span>No active projects.</span>
            <Link href="/projects/new" className="tn-btn">Plan a project</Link>
          </div>
        ) : null}
      </section>
    </main>
  );
}
