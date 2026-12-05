"use client";
// Change a value where it is shown: click it, type, Enter (or click away) saves, Esc cancels.
// Server pages pass the command to run as data; the new value is filled in here.
import { useEffect, useRef, useState } from "react";
import type { Command } from "@/lib/commands";
import { useBench } from "./Workbench";
import { Icon } from "./Icon";

type Kind = "text" | "number" | "date" | "select" | "textarea";

interface Option { value: string; label: string }

/** Put the value into the command: patch commands get patch[field], others get command[field]. */
function fill(cmd: Command, field: string, value: string): Command {
  const c = cmd as Command & { patch?: Record<string, unknown> };
  if (c.patch) {
    if (field.startsWith("detail:")) return { ...c, patch: { ...c.patch, detail: { key: field.slice(7), value } } } as Command;
    return { ...c, patch: { ...c.patch, [field]: value } } as Command;
  }
  return { ...c, [field]: value } as Command;
}

export function Edit({
  value, cmd, field, kind = "text", options, display, placeholder = "Add", label, min, max, readOnly, className, width,
}: {
  value: string | number | null;
  cmd: Command;
  field: string;
  kind?: Kind;
  options?: Option[];
  /** What to show when not editing; defaults to the value. */
  display?: React.ReactNode;
  placeholder?: string;
  label: string;
  min?: number;
  max?: number;
  readOnly?: boolean;
  className?: string;
  /** Input width in characters. */
  width?: number;
}) {
  const { run } = useBench();
  const current = value === null || value === undefined ? "" : String(value);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(current);
  const [saving, setSaving] = useState<string | null>(null);
  const input = useRef<HTMLInputElement & HTMLTextAreaElement & HTMLSelectElement>(null);
  const done = useRef(false);

  // Once the page shows the saved value, stop showing the pending one.
  useEffect(() => { setSaving(null); }, [current]);
  useEffect(() => {
    if (!editing) return;
    done.current = false;
    const el = input.current;
    el?.focus();
    if (el && "select" in el && kind !== "select" && kind !== "date") el.select();
  }, [editing, kind]);

  const shown = saving ?? current;
  const optionLabel = (v: string) => options?.find((o) => o.value === v)?.label ?? v;
  const text = saving !== null ? (kind === "select" ? optionLabel(saving) : saving) : display ?? (kind === "select" ? optionLabel(current) : current);

  if (readOnly) return <span className={className}>{text || <span className="tn-muted">{placeholder}</span>}</span>;

  async function commit(next: string) {
    if (done.current) return;
    done.current = true;
    setEditing(false);
    const v = kind === "textarea" ? next.trim() : next.replace(/\s+/g, " ").trim();
    if (v === current) return;
    setSaving(v);
    const res = await run(fill(cmd, field, v), { quiet: true });
    // The refreshed page shows the stored value (which may be rounded or unchanged).
    setSaving(null);
    if (!res.ok) { setDraft(v); setEditing(true); }
  }

  if (editing) {
    const common = {
      ref: input,
      className: `tn-input edit__input${kind === "textarea" ? " edit__input--area" : ""}`,
      "aria-label": label,
      value: draft,
      onBlur: () => void commit(draft),
      onKeyDown: (e: React.KeyboardEvent) => {
        if (e.key === "Escape") { e.preventDefault(); done.current = true; setEditing(false); setDraft(current); }
        if (e.key === "Enter" && (kind !== "textarea" || e.ctrlKey || e.metaKey)) { e.preventDefault(); void commit(draft); }
      },
      style: width ? { width: `${width + 3}ch` } : undefined,
    };
    if (kind === "select") {
      return (
        <select {...common} onChange={(e) => { setDraft(e.target.value); void commit(e.target.value); }}>
          {!options?.some((o) => o.value === draft) ? <option value={draft}>{draft || "Not set"}</option> : null}
          {options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    }
    if (kind === "textarea") return <textarea {...common} onChange={(e) => setDraft(e.target.value)} />;
    return <input {...common} type={kind === "number" ? "number" : kind} min={min} max={max} inputMode={kind === "number" ? "numeric" : undefined} onChange={(e) => setDraft(e.target.value)} />;
  }

  return (
    <button
      type="button"
      className={`edit${saving !== null ? " edit--saving" : ""}${shown ? "" : " edit--empty"}${className ? ` ${className}` : ""}`}
      data-edit={field}
      aria-label={`${label}: ${(shown && text) || "not set"}. Click to change`}
      title="Click to change"
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); setDraft(current); setEditing(true); }}
    >
      {text || <span className="edit__placeholder">{placeholder}</span>}
    </button>
  );
}

/** A one-tap button that runs a command (with the undo bar), for links like Mark ordered. */
export function Do({ cmd, children, tone, icon, title, confirm }: { cmd: Command; children: React.ReactNode; tone?: "primary" | "quiet" | "alert"; icon?: string; title?: string; confirm?: string }) {
  const { run } = useBench();
  const [pending, setPending] = useState(false);
  const [armed, setArmed] = useState(false);
  return (
    <button
      type="button"
      title={title}
      className={`tn-btn${tone ? ` tn-btn--${tone}` : ""}`}
      disabled={pending}
      onClick={async () => {
        if (confirm && !armed) { setArmed(true); setTimeout(() => setArmed(false), 4000); return; }
        setPending(true);
        await run(cmd);
        setPending(false);
        setArmed(false);
      }}
    >
      {icon ? <Icon name={icon} /> : null}
      {armed ? confirm : children}
    </button>
  );
}

/** Type a name and press Enter to add a row; the box stays ready for the next one. */
export function QuickAdd({ cmd, field, placeholder, id, label }: { cmd: Command; field: string; placeholder: string; id?: string; label: string }) {
  const { run } = useBench();
  const [v, setV] = useState("");
  const [pending, setPending] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  async function add() {
    const name = v.trim();
    if (!name || pending) return;
    setPending(true);
    const res = await run(fill(cmd, field, name));
    setPending(false);
    if (res.ok) setV("");
    box.current?.focus();
  }
  return (
    <form className="quickadd" onSubmit={(e) => { e.preventDefault(); void add(); }}>
      <Icon name="plus" size="sm" />
      <input ref={box} id={id} className="quickadd__input" value={v} onChange={(e) => setV(e.target.value)} placeholder={placeholder} aria-label={label} readOnly={pending} aria-busy={pending} maxLength={120} />
      {v.trim() ? <button className="tn-btn tn-btn--quiet" disabled={pending}>{pending ? "Adding" : "Add"}</button> : <span className="quickadd__hint">Enter to add</span>}
    </form>
  );
}
