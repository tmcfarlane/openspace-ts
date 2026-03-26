import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { SkillStore } from "./store.js";
import { SkillRecordSchema, ExecutionAnalysisSchema, SkillOrigin, makeLineage } from "./types.js";

function makeRecord(overrides: Partial<{ skill_id: string; name: string }> = {}) {
  return SkillRecordSchema.parse({
    skill_id: overrides.skill_id ?? "test__imp_12345678",
    name: overrides.name ?? "Test Skill",
    description: "A test skill",
    lineage: makeLineage({ origin: SkillOrigin.IMPORTED }),
  });
}

describe("SkillStore", () => {
  let store: SkillStore;
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "openspace-ts-store-"));
    store = new SkillStore(path.join(tmpDir, "test.db"));
  });

  afterEach(() => {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("upserts and loads a record", () => {
    const record = makeRecord();
    store.upsertRecord(record);

    const loaded = store.loadRecord(record.skill_id);
    expect(loaded).not.toBeNull();
    expect(loaded!.skill_id).toBe(record.skill_id);
    expect(loaded!.name).toBe(record.name);
  });

  it("returns null for unknown skill_id", () => {
    expect(store.loadRecord("does-not-exist")).toBeNull();
  });

  it("syncs from registry, creates new records", () => {
    const skills = [
      { skill_id: "a__imp_1", name: "A", description: "Alpha", path: "/tmp/a/SKILL.md" },
      { skill_id: "b__imp_2", name: "B", description: "Beta", path: "/tmp/b/SKILL.md" },
    ];
    const count = store.syncFromRegistry(skills);
    expect(count).toBe(2);

    // Second sync is idempotent
    const count2 = store.syncFromRegistry(skills);
    expect(count2).toBe(0);
  });

  it("lists active records", () => {
    store.upsertRecord(makeRecord({ skill_id: "r1__imp_1", name: "R1" }));
    store.upsertRecord(makeRecord({ skill_id: "r2__imp_2", name: "R2" }));
    const active = store.listActiveRecords();
    expect(active.length).toBeGreaterThanOrEqual(2);
  });

  it("deactivates a skill", () => {
    const record = makeRecord({ skill_id: "old__imp_1" });
    store.upsertRecord(record);
    store.deactivateSkill(record.skill_id);

    const loaded = store.loadRecord(record.skill_id);
    expect(loaded!.is_active).toBe(false);

    const active = store.listActiveRecords();
    expect(active.find((r) => r.skill_id === record.skill_id)).toBeUndefined();
  });

  it("records analysis and updates counters atomically", () => {
    const record = makeRecord({ skill_id: "counter__imp_1" });
    store.upsertRecord(record);

    const analysis = ExecutionAnalysisSchema.parse({
      task_id: "task_001",
      timestamp: new Date().toISOString(),
      task_completed: true,
      skill_judgments: [
        { skill_id: "counter__imp_1", skill_applied: true, note: "Used" },
      ],
      analyzed_by: "gpt-4o",
    });

    store.recordAnalysis(analysis);

    const loaded = store.loadRecord("counter__imp_1");
    expect(loaded!.total_selections).toBe(1);
    expect(loaded!.total_applied).toBe(1);
    expect(loaded!.total_completions).toBe(1);
    expect(loaded!.total_fallbacks).toBe(0);
  });

  it("getQualitySummary returns stats for all skills", () => {
    store.upsertRecord(makeRecord({ skill_id: "q__imp_1" }));
    const summary = store.getQualitySummary();
    expect(summary["q__imp_1"]).toBeDefined();
    expect(summary["q__imp_1"]!.total_selections).toBe(0);
  });

  it("loads record by path", () => {
    const record = SkillRecordSchema.parse({
      skill_id: "path__imp_1",
      name: "ByPath",
      description: "Look up by path",
      path: "/skills/by-path/SKILL.md",
      lineage: makeLineage({ origin: SkillOrigin.IMPORTED }),
    });
    store.upsertRecord(record);

    const loaded = store.loadRecordByPath("/skills/by-path/SKILL.md");
    expect(loaded).not.toBeNull();
    expect(loaded!.skill_id).toBe("path__imp_1");
  });
});
