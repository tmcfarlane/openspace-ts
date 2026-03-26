/**
 * types.ts — Core data types for the OpenSpace skill engine.
 *
 * TypeScript port of openspace/skill_engine/types.py
 * Replaced Python dataclasses with Zod schemas + TypeScript interfaces.
 */

import { z } from "zod";

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export enum SkillCategory {
  TOOL_GUIDE = "tool_guide",
  WORKFLOW = "workflow",
  REFERENCE = "reference",
}

export enum SkillVisibility {
  PRIVATE = "private",
  PUBLIC = "public",
}

export enum EvolutionType {
  FIX = "fix",
  DERIVED = "derived",
  CAPTURED = "captured",
}

export enum SkillOrigin {
  IMPORTED = "imported",
  CAPTURED = "captured",
  DERIVED = "derived",
  FIXED = "fixed",
}

const EVOLUTION_TO_ORIGIN: Record<EvolutionType, SkillOrigin> = {
  [EvolutionType.FIX]: SkillOrigin.FIXED,
  [EvolutionType.DERIVED]: SkillOrigin.DERIVED,
  [EvolutionType.CAPTURED]: SkillOrigin.CAPTURED,
};

export function evolutionTypeToOrigin(t: EvolutionType): SkillOrigin {
  return EVOLUTION_TO_ORIGIN[t];
}

// ---------------------------------------------------------------------------
// Zod schemas
// ---------------------------------------------------------------------------

export const SkillLineageSchema = z.object({
  origin: z.nativeEnum(SkillOrigin),
  generation: z.number().int().default(0),
  parent_skill_ids: z.array(z.string()).default([]),
  source_task_id: z.string().nullable().default(null),
  change_summary: z.string().default(""),
  content_diff: z.string().default(""),
  content_snapshot: z.record(z.string()).default({}),
  created_at: z.string().default(() => new Date().toISOString()),
  created_by: z.string().default(""),
});
export type SkillLineage = z.infer<typeof SkillLineageSchema>;

export function makeLineage(
  overrides: Partial<SkillLineage> & { origin: SkillOrigin }
): SkillLineage {
  return SkillLineageSchema.parse({
    generation: 0,
    parent_skill_ids: [],
    source_task_id: null,
    change_summary: "",
    content_diff: "",
    content_snapshot: {},
    created_at: new Date().toISOString(),
    created_by: "",
    ...overrides,
  });
}

export const SkillJudgmentSchema = z.object({
  skill_id: z.string(),
  skill_applied: z.boolean().default(false),
  note: z.string().default(""),
});
export type SkillJudgment = z.infer<typeof SkillJudgmentSchema>;

export const EvolutionSuggestionSchema = z.object({
  evolution_type: z.nativeEnum(EvolutionType),
  target_skill_ids: z.array(z.string()).default([]),
  category: z.nativeEnum(SkillCategory).nullable().default(null),
  direction: z.string().default(""),
});
export type EvolutionSuggestion = z.infer<typeof EvolutionSuggestionSchema>;

export function primaryTargetSkillId(s: EvolutionSuggestion): string {
  return s.target_skill_ids[0] ?? "";
}

export const ExecutionAnalysisSchema = z.object({
  task_id: z.string(),
  timestamp: z.string(),
  task_completed: z.boolean().default(false),
  execution_note: z.string().default(""),
  tool_issues: z.array(z.string()).default([]),
  skill_judgments: z.array(SkillJudgmentSchema).default([]),
  evolution_suggestions: z.array(EvolutionSuggestionSchema).default([]),
  analyzed_by: z.string().default(""),
  analyzed_at: z.string().default(() => new Date().toISOString()),
});
export type ExecutionAnalysis = z.infer<typeof ExecutionAnalysisSchema>;

export const SkillRecordSchema = z.object({
  skill_id: z.string(),
  name: z.string(),
  description: z.string().default(""),
  path: z.string().default(""),
  is_active: z.boolean().default(true),
  category: z.nativeEnum(SkillCategory).default(SkillCategory.WORKFLOW),
  tags: z.array(z.string()).default([]),
  visibility: z.nativeEnum(SkillVisibility).default(SkillVisibility.PRIVATE),
  creator_id: z.string().default(""),
  lineage: SkillLineageSchema,
  tool_dependencies: z.array(z.string()).default([]),
  critical_tools: z.array(z.string()).default([]),
  total_selections: z.number().int().default(0),
  total_applied: z.number().int().default(0),
  total_completions: z.number().int().default(0),
  total_fallbacks: z.number().int().default(0),
  recent_analyses: z.array(ExecutionAnalysisSchema).default([]),
  first_seen: z.string().default(() => new Date().toISOString()),
  last_updated: z.string().default(() => new Date().toISOString()),
});
export type SkillRecord = z.infer<typeof SkillRecordSchema>;

// ---------------------------------------------------------------------------
// Derived computed properties (pure functions, replacing Python @property)
// ---------------------------------------------------------------------------

export function appliedRate(r: SkillRecord): number {
  return r.total_selections > 0 ? r.total_applied / r.total_selections : 0;
}

export function completionRate(r: SkillRecord): number {
  return r.total_applied > 0 ? r.total_completions / r.total_applied : 0;
}

export function effectiveRate(r: SkillRecord): number {
  return r.total_selections > 0 ? r.total_completions / r.total_selections : 0;
}

export function fallbackRate(r: SkillRecord): number {
  return r.total_selections > 0 ? r.total_fallbacks / r.total_selections : 0;
}

/** Parse JSON LLM evolution suggestion output into a typed object. */
export function parseEvolutionSuggestion(raw: unknown): EvolutionSuggestion {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Invalid evolution suggestion: expected object");
  }
  const obj = raw as Record<string, unknown>;

  // Support both new list format and legacy single-string format
  let target_skill_ids: string[];
  if (Array.isArray(obj["target_skills"])) {
    target_skill_ids = (obj["target_skills"] as string[]).filter(Boolean);
  } else {
    const legacy = typeof obj["target_skill"] === "string" ? obj["target_skill"] : "";
    target_skill_ids = legacy ? [legacy] : [];
  }

  let category: SkillCategory | null = null;
  if (typeof obj["category"] === "string" && obj["category"]) {
    const vals = Object.values(SkillCategory) as string[];
    if (vals.includes(obj["category"])) {
      category = obj["category"] as SkillCategory;
    }
  }

  return EvolutionSuggestionSchema.parse({
    evolution_type: obj["type"],
    target_skill_ids,
    category,
    direction: typeof obj["direction"] === "string" ? obj["direction"] : "",
  });
}
