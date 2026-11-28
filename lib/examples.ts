// Starting points the setup wizard can offer. Tasks say what they follow; the days are worked out.
import type { PlanMaterial, PlanTask } from "./planner";
import { settle } from "./schedule";

const TASKS: PlanTask[] = [
  { key: "ex-t1", phase: "Site setup", title: "Site survey and marking", trade: "Civil", zone: "general", start_day: 0, duration_days: 2, rule: "day", ref: null, lag: 0, source: "template" },
  { key: "ex-t2", phase: "Site setup", title: "Demolition and debris removal", trade: "Civil", zone: "general", start_day: 0, duration_days: 3, rule: "with", ref: "ex-t1", lag: 1, source: "template" },
  { key: "ex-t3", phase: "Services", title: "Electrical conduit rough-in", trade: "Electrical", zone: "general", start_day: 0, duration_days: 5, rule: "after", ref: "ex-t2", lag: 0, source: "template" },
  { key: "ex-t4", phase: "Services", title: "MGPS copper piping", trade: "MGPS", zone: "critical", start_day: 0, duration_days: 5, rule: "with", ref: "ex-t3", lag: 2, source: "template" },
  { key: "ex-t5", phase: "Services", title: "Ducting installation", trade: "HVAC", zone: "critical", start_day: 0, duration_days: 6, rule: "with", ref: "ex-t4", lag: 2, source: "template" },
  { key: "ex-t6", phase: "Build", title: "Gypsum partitions and ceiling", trade: "Civil", zone: "general", start_day: 0, duration_days: 7, rule: "with", ref: "ex-t5", lag: 2, source: "template" },
  { key: "ex-t7", phase: "Build", title: "Modular OT wall panels", trade: "Panelling", zone: "critical", start_day: 0, duration_days: 6, rule: "with", ref: "ex-t6", lag: 6, source: "template" },
  { key: "ex-t8", phase: "Build", title: "Glass partitions, embryology lab", trade: "Glazing", zone: "critical", start_day: 0, duration_days: 3, rule: "with", ref: "ex-t7", lag: 2, source: "template" },
  { key: "ex-t9", phase: "Finishes", title: "Epoxy flooring, OT and lab", trade: "Flooring", zone: "critical", start_day: 0, duration_days: 4, rule: "after", ref: "ex-t7", lag: 0, source: "template" },
  { key: "ex-t10", phase: "Finishes", title: "Vinyl flooring, reception", trade: "Flooring", zone: "general", start_day: 0, duration_days: 3, rule: "with", ref: "ex-t9", lag: 2, source: "template" },
  { key: "ex-t11", phase: "Finishes", title: "Sanitary fittings", trade: "Sanitary", zone: "general", start_day: 0, duration_days: 3, rule: "with", ref: "ex-t10", lag: 2, source: "template" },
  { key: "ex-t12", phase: "Finishes", title: "Hermetic doors", trade: "Doors", zone: "critical", start_day: 0, duration_days: 2, rule: "with", ref: "ex-t11", lag: 2, source: "template" },
  { key: "ex-t13", phase: "HVAC", title: "AHU installation", trade: "HVAC", zone: "critical", start_day: 0, duration_days: 5, rule: "with", ref: "ex-t10", lag: 0, source: "template" },
  { key: "ex-t14", phase: "HVAC", title: "HEPA filters and validation", trade: "HVAC", zone: "critical", start_day: 0, duration_days: 3, rule: "after", ref: "ex-t13", lag: 5, source: "template" },
  { key: "ex-t15", phase: "Handover", title: "Cryostorage room fit-out", trade: "Panelling", zone: "critical", start_day: 0, duration_days: 4, rule: "after", ref: "ex-t12", lag: 2, source: "template" },
  { key: "ex-t16", phase: "Handover", title: "Deep clean and snag list", trade: "Civil", zone: "general", start_day: 0, duration_days: 3, rule: "after", ref: "ex-t15", lag: 4, source: "template" },
  { key: "ex-t17", phase: "Handover", title: "Handover to client", trade: "Coordination", zone: "general", start_day: 0, duration_days: 1, rule: "after", ref: "ex-t16", lag: 1, source: "template" },
];

const MATERIALS: PlanMaterial[] = [
  { key: "ex-m1", item: "Gypsum boards", trade: "Civil", qty: 120, unit: "sheets", lead_time_days: 4, need_day: 0, ref: "ex-t6", offset: 0, source: "template" },
  { key: "ex-m2", item: "MGPS copper pipes", trade: "MGPS", qty: 1, unit: "set", lead_time_days: 10, need_day: 0, ref: "ex-t4", offset: 0, source: "template" },
  { key: "ex-m3", item: "GI ducting", trade: "HVAC", qty: 1, unit: "set", lead_time_days: 7, need_day: 0, ref: "ex-t5", offset: 0, source: "template" },
  { key: "ex-m4", item: "Modular OT wall panels", trade: "Panelling", qty: 1, unit: "set", lead_time_days: 21, need_day: 0, ref: "ex-t7", offset: 0, source: "template" },
  { key: "ex-m5", item: "Glass partition panels", trade: "Glazing", qty: 6, unit: "panels", lead_time_days: 10, need_day: 0, ref: "ex-t8", offset: 0, source: "template" },
  { key: "ex-m6", item: "Cleanroom LED lights", trade: "Electrical", qty: 24, unit: "fixtures", lead_time_days: 12, need_day: 0, ref: "ex-t9", offset: 2, source: "template" },
  { key: "ex-m7", item: "Epoxy flooring kit", trade: "Flooring", qty: 1, unit: "kit", lead_time_days: 7, need_day: 0, ref: "ex-t9", offset: 0, source: "template" },
  { key: "ex-m8", item: "Vinyl flooring", trade: "Flooring", qty: 80, unit: "sqm", lead_time_days: 7, need_day: 0, ref: "ex-t10", offset: 0, source: "template" },
  { key: "ex-m9", item: "AHU unit", trade: "HVAC", qty: 1, unit: "unit", lead_time_days: 28, need_day: 0, ref: "ex-t13", offset: 0, source: "template" },
  { key: "ex-m10", item: "Sanitary fittings", trade: "Sanitary", qty: 1, unit: "set", lead_time_days: 5, need_day: 0, ref: "ex-t11", offset: 0, source: "template" },
  { key: "ex-m11", item: "Hermetic doors", trade: "Doors", qty: 3, unit: "doors", lead_time_days: 18, need_day: 0, ref: "ex-t12", offset: 0, source: "template" },
  { key: "ex-m12", item: "HEPA filters", trade: "HVAC", qty: 8, unit: "filters", lead_time_days: 14, need_day: 0, ref: "ex-t14", offset: 0, source: "template" },
];

export const IVF_EXAMPLE = {
  name: "IVF clinic — standard fit-out",
  description: "Turnkey IVF clinic: OT, embryology lab, cryostorage, collection room plus reception and consult.",
  days: 45,
  zones: { critical: "Critical", general: "General" },
  ...settle(TASKS, MATERIALS),
  fields: [
    { label: "Client contact person", kind: "text" as const, required: true, help: "Who decides on the client side" },
    { label: "Client contact phone", kind: "phone" as const, required: true },
    { label: "Site address", kind: "text" as const, required: false },
  ],
};

export const PHASE_SUGGESTIONS = ["Site setup", "Services", "Build", "Finishes", "HVAC", "Handover", "Design", "Approvals", "Civil work", "Interiors", "Testing", "Validation"];
export const TRADE_SUGGESTIONS = ["Civil", "Electrical", "MGPS", "HVAC", "Panelling", "Glazing", "Flooring", "Sanitary", "Doors", "Plumbing", "Carpentry", "Painting", "Fire safety", "Coordination"];
export const FIELD_SUGGESTIONS = ["Client contact person", "Client contact phone", "Architect", "Hospital administrator", "Site address", "Purchase order number", "Billing contact"];
