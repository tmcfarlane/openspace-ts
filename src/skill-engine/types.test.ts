import { describe, it, expect } from "vitest";
import {
  SkillCategory,
  SkillOrigin,
  SkillVisibility,
  EvolutionType,
  evolutionTypeToOrigin,
  SkillLineageSchema,
  SkillRecordSchema,
  ExecutionAnalysisSchema,
  makeLineage,
  appliedRate,
  completionRate,
  effectiveRate,
  fallbackRate,
  parseEvolutionSuggestion,
} from "./types.js";

describe("evolutionTypeToOrigin", () => {
  it("maps FIX → FIXED", () => {
    expect(evolutionTypeToOrigin(EvolutionType.FIX)).toBe(SkillOrigin.FIXED);
  });
  it("maps DERIVED → DERIVED", () => {
    expect(evolutionTypeToOrigin(EvolutionType.DERIVED)).toBe(SkillOrigin.DERIVED);
  });
  it("maps CAPTURED → CAPTURED", () => {
    expect(evolutionTypeToOrigin(EvolutionType.CAPTURED)).toBe(SkillOrigin.CAPTURED);
  });
});

describe("makeLineage", () => {
  it("creates lineage with defaults", () => {
    const l = makeLineage({ origin: SkillOrigin.IMPORTED });
    expect(l.origin).toBe(SkillOrigin.IMPORTED);
    expect(l.generation).toBe(0);
    expect(l.parent_skill_ids).toEqual([]);
    expect(l.source_task_id).toBeNull();
  });

  it("allows overrides", () => {
    const l = makeLineage({
      origin: SkillOrigin.FIXED,
      generation: 3,
      parent_skill_ids: ["parent__imp_abc"],
      created_by: "gpt-4o",
    });
    expect(l.generation).toBe(3);
    expect(l.parent_skill_ids).toContain("parent__imp_abc");
    expect(l.created_by).toBe("gpt-4o");
  });
});

describe("SkillRecordSchema", () => {
  it("parses a minimal record", () => {
    const record = SkillRecordSchema.parse({
      skill_id: "test__imp_12345678",
      name: "test",
      lineage: makeLineage({ origin: SkillOrigin.IMPORTED }),
    });
    expect(record.skill_id).toBe("test__imp_12345678");
    expect(record.is_active).toBe(true);
    expect(record.category).toBe(SkillCategory.WORKFLOW);
    expect(record.total_selections).toBe(0);
  });
});

describe("computed rate properties", () => {
  const baseRecord = SkillRecordSchema.parse({
    skill_id: "r__imp_1",
    name: "r",
    lineage: makeLineage({ origin: SkillOrigin.IMPORTED }),
    total_selections: 10,
    total_applied: 8,
    total_completions: 6,
    total_fallbacks: 2,
  });

  it("appliedRate = applied / selections", () => {
    expect(appliedRate(baseRecord)).toBeCloseTo(0.8);
  });

  it("completionRate = completions / applied", () => {
    expect(completionRate(baseRecord)).toBeCloseTo(0.75);
  });

  it("effectiveRate = completions / selections", () => {
    expect(effectiveRate(baseRecord)).toBeCloseTo(0.6);
  });

  it("fallbackRate = fallbacks / selections", () => {
    expect(fallbackRate(baseRecord)).toBeCloseTo(0.2);
  });

  it("returns 0 when denominator is 0", () => {
    const zero = SkillRecordSchema.parse({
      skill_id: "z__imp_1",
      name: "z",
      lineage: makeLineage({ origin: SkillOrigin.IMPORTED }),
    });
    expect(appliedRate(zero)).toBe(0);
    expect(completionRate(zero)).toBe(0);
  });
});

describe("parseEvolutionSuggestion", () => {
  it("parses new format with target_skills list", () => {
    const raw = {
      type: "fix",
      target_skills: ["my-skill__imp_abc"],
      category: "workflow",
      direction: "Fix broken step 3",
    };
    const s = parseEvolutionSuggestion(raw);
    expect(s.evolution_type).toBe(EvolutionType.FIX);
    expect(s.target_skill_ids).toContain("my-skill__imp_abc");
    expect(s.category).toBe(SkillCategory.WORKFLOW);
  });

  it("parses legacy format with target_skill string", () => {
    const raw = {
      type: "derived",
      target_skill: "old-skill__imp_xyz",
      direction: "Enhance",
    };
    const s = parseEvolutionSuggestion(raw);
    expect(s.evolution_type).toBe(EvolutionType.DERIVED);
    expect(s.target_skill_ids).toContain("old-skill__imp_xyz");
  });

  it("parses captured (no parents)", () => {
    const raw = {
      type: "captured",
      target_skills: [],
      direction: "Capture PDF generation workflow",
    };
    const s = parseEvolutionSuggestion(raw);
    expect(s.evolution_type).toBe(EvolutionType.CAPTURED);
    expect(s.target_skill_ids).toHaveLength(0);
  });
});
