/**
 * store.ts — SQLite persistence for skill records and execution analyses.
 *
 * TypeScript port of openspace/skill_engine/store.py
 * Uses Node.js built-in node:sqlite (requires Node >= 22.5.0).
 *
 * Tables:
 *   skill_records          — SkillRecord main table
 *   skill_lineage_parents  — Lineage parent-child relationships
 *   execution_analyses     — ExecutionAnalysis records (one per task)
 *   skill_judgments        — Per-skill judgments within an analysis
 *   skill_tool_deps        — Tool dependencies
 *   skill_tags             — Auxiliary tags
 */

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — node:sqlite types are in @types/node >=22.x
import { DatabaseSync } from "node:sqlite";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  ExecutionAnalysis,
  ExecutionAnalysisSchema,
  EvolutionSuggestion,
  SkillCategory,
  SkillJudgment,
  SkillLineage,
  SkillOrigin,
  SkillRecord,
  SkillRecordSchema,
  SkillVisibility,
  makeLineage,
} from "./types.js";

// ---------------------------------------------------------------------------
// DDL
// ---------------------------------------------------------------------------

const DDL = `
CREATE TABLE IF NOT EXISTS skill_records (
    skill_id               TEXT PRIMARY KEY,
    name                   TEXT NOT NULL,
    description            TEXT NOT NULL DEFAULT '',
    path                   TEXT NOT NULL DEFAULT '',
    is_active              INTEGER NOT NULL DEFAULT 1,
    category               TEXT NOT NULL DEFAULT 'workflow',
    visibility             TEXT NOT NULL DEFAULT 'private',
    creator_id             TEXT NOT NULL DEFAULT '',
    lineage_origin         TEXT NOT NULL DEFAULT 'imported',
    lineage_generation     INTEGER NOT NULL DEFAULT 0,
    lineage_source_task_id TEXT,
    lineage_change_summary TEXT NOT NULL DEFAULT '',
    lineage_content_diff   TEXT NOT NULL DEFAULT '',
    lineage_content_snapshot TEXT NOT NULL DEFAULT '{}',
    lineage_created_at     TEXT NOT NULL,
    lineage_created_by     TEXT NOT NULL DEFAULT '',
    total_selections       INTEGER NOT NULL DEFAULT 0,
    total_applied          INTEGER NOT NULL DEFAULT 0,
    total_completions      INTEGER NOT NULL DEFAULT 0,
    total_fallbacks        INTEGER NOT NULL DEFAULT 0,
    first_seen             TEXT NOT NULL,
    last_updated           TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skill_lineage_parents (
    skill_id        TEXT NOT NULL REFERENCES skill_records(skill_id) ON DELETE CASCADE,
    parent_skill_id TEXT NOT NULL,
    PRIMARY KEY (skill_id, parent_skill_id)
);

CREATE TABLE IF NOT EXISTS execution_analyses (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id         TEXT NOT NULL,
    skill_id        TEXT REFERENCES skill_records(skill_id) ON DELETE CASCADE,
    timestamp       TEXT NOT NULL,
    task_completed  INTEGER NOT NULL DEFAULT 0,
    execution_note  TEXT NOT NULL DEFAULT '',
    tool_issues     TEXT NOT NULL DEFAULT '[]',
    analyzed_by     TEXT NOT NULL DEFAULT '',
    analyzed_at     TEXT NOT NULL,
    evolution_suggestions TEXT NOT NULL DEFAULT '[]'
);

CREATE INDEX IF NOT EXISTS idx_analyses_skill ON execution_analyses(skill_id);
CREATE INDEX IF NOT EXISTS idx_analyses_task  ON execution_analyses(task_id);

CREATE TABLE IF NOT EXISTS skill_judgments (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    analysis_id   INTEGER NOT NULL REFERENCES execution_analyses(id) ON DELETE CASCADE,
    skill_id      TEXT NOT NULL,
    skill_applied INTEGER NOT NULL DEFAULT 0,
    note          TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS skill_tool_deps (
    skill_id    TEXT NOT NULL REFERENCES skill_records(skill_id) ON DELETE CASCADE,
    tool_key    TEXT NOT NULL,
    is_critical INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (skill_id, tool_key)
);

CREATE TABLE IF NOT EXISTS skill_tags (
    skill_id TEXT NOT NULL REFERENCES skill_records(skill_id) ON DELETE CASCADE,
    tag      TEXT NOT NULL,
    PRIMARY KEY (skill_id, tag)
);
`;

const MAX_RECENT_ANALYSES = 50;

// ---------------------------------------------------------------------------
// SkillStore
// ---------------------------------------------------------------------------

export class SkillStore {
  private db: InstanceType<typeof DatabaseSync>;
  private dbPath: string;
  closed = false;

  constructor(dbPath?: string) {
    this.dbPath = dbPath ?? path.join(process.cwd(), ".openspace", "openspace.db");
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA journal_mode=WAL;");
    this.db.exec("PRAGMA foreign_keys=ON;");
    this.db.exec(DDL);
  }

  close(): void {
    if (!this.closed) {
      this.db.close();
      this.closed = true;
    }
  }

  // -------------------------------------------------------------------------
  // Upsert skill record
  // -------------------------------------------------------------------------

  upsertRecord(record: SkillRecord): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO skill_records (
        skill_id, name, description, path, is_active, category, visibility,
        creator_id, lineage_origin, lineage_generation, lineage_source_task_id,
        lineage_change_summary, lineage_content_diff, lineage_content_snapshot,
        lineage_created_at, lineage_created_by,
        total_selections, total_applied, total_completions, total_fallbacks,
        first_seen, last_updated
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
      ON CONFLICT(skill_id) DO UPDATE SET
        name=excluded.name,
        description=excluded.description,
        path=excluded.path,
        is_active=excluded.is_active,
        category=excluded.category,
        visibility=excluded.visibility,
        creator_id=excluded.creator_id,
        lineage_origin=excluded.lineage_origin,
        lineage_generation=excluded.lineage_generation,
        lineage_source_task_id=excluded.lineage_source_task_id,
        lineage_change_summary=excluded.lineage_change_summary,
        lineage_content_diff=excluded.lineage_content_diff,
        lineage_content_snapshot=excluded.lineage_content_snapshot,
        lineage_created_at=excluded.lineage_created_at,
        lineage_created_by=excluded.lineage_created_by,
        last_updated=excluded.last_updated
    `);
    stmt.run(
      record.skill_id,
      record.name,
      record.description,
      record.path,
      record.is_active ? 1 : 0,
      record.category,
      record.visibility,
      record.creator_id,
      record.lineage.origin,
      record.lineage.generation,
      record.lineage.source_task_id ?? null,
      record.lineage.change_summary,
      record.lineage.content_diff,
      JSON.stringify(record.lineage.content_snapshot),
      record.lineage.created_at,
      record.lineage.created_by,
      record.total_selections,
      record.total_applied,
      record.total_completions,
      record.total_fallbacks,
      record.first_seen,
      now
    );

    // Sync tags
    this.db.prepare("DELETE FROM skill_tags WHERE skill_id=?").run(record.skill_id);
    const tagStmt = this.db.prepare(
      "INSERT OR IGNORE INTO skill_tags(skill_id,tag) VALUES(?,?)"
    );
    for (const tag of record.tags) {
      tagStmt.run(record.skill_id, tag);
    }

    // Sync tool deps
    this.db
      .prepare("DELETE FROM skill_tool_deps WHERE skill_id=?")
      .run(record.skill_id);
    const depStmt = this.db.prepare(
      "INSERT OR IGNORE INTO skill_tool_deps(skill_id,tool_key,is_critical) VALUES(?,?,?)"
    );
    for (const t of record.tool_dependencies) {
      depStmt.run(record.skill_id, t, 0);
    }
    for (const t of record.critical_tools) {
      depStmt.run(record.skill_id, t, 1);
    }

    // Sync lineage parents
    this.db
      .prepare("DELETE FROM skill_lineage_parents WHERE skill_id=?")
      .run(record.skill_id);
    const parentStmt = this.db.prepare(
      "INSERT OR IGNORE INTO skill_lineage_parents(skill_id,parent_skill_id) VALUES(?,?)"
    );
    for (const pid of record.lineage.parent_skill_ids) {
      parentStmt.run(record.skill_id, pid);
    }
  }

  // -------------------------------------------------------------------------
  // Sync newly-discovered skills (from registry) into the DB
  // -------------------------------------------------------------------------

  syncFromRegistry(
    skills: Array<{ skill_id: string; name: string; description: string; path: string }>
  ): number {
    let created = 0;
    for (const s of skills) {
      const existing = this.loadRecord(s.skill_id);
      if (existing) continue;
      const now = new Date().toISOString();
      const record: SkillRecord = SkillRecordSchema.parse({
        skill_id: s.skill_id,
        name: s.name,
        description: s.description,
        path: s.path,
        lineage: makeLineage({ origin: SkillOrigin.IMPORTED }),
        first_seen: now,
        last_updated: now,
      });
      this.upsertRecord(record);
      created++;
    }
    return created;
  }

  // -------------------------------------------------------------------------
  // Load a record by skill_id
  // -------------------------------------------------------------------------

  loadRecord(skillId: string): SkillRecord | null {
    const row = this.db
      .prepare("SELECT * FROM skill_records WHERE skill_id=?")
      .get(skillId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this._rowToRecord(row);
  }

  loadRecordByPath(skillPath: string): SkillRecord | null {
    const row = this.db
      .prepare("SELECT * FROM skill_records WHERE path=? AND is_active=1 LIMIT 1")
      .get(skillPath) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this._rowToRecord(row);
  }

  // -------------------------------------------------------------------------
  // List all active records
  // -------------------------------------------------------------------------

  listActiveRecords(): SkillRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM skill_records WHERE is_active=1 ORDER BY name")
      .all() as Record<string, unknown>[];
    return rows.map((r) => this._rowToRecord(r));
  }

  // -------------------------------------------------------------------------
  // Record an execution analysis and update counters atomically
  // -------------------------------------------------------------------------

  recordAnalysis(analysis: ExecutionAnalysis): void {
    // Insert analysis row
    const stmt = this.db.prepare(`
      INSERT INTO execution_analyses
        (task_id, timestamp, task_completed, execution_note,
         tool_issues, analyzed_by, analyzed_at, evolution_suggestions)
      VALUES (?,?,?,?,?,?,?,?)
    `);
    const info = stmt.run(
      analysis.task_id,
      analysis.timestamp,
      analysis.task_completed ? 1 : 0,
      analysis.execution_note,
      JSON.stringify(analysis.tool_issues),
      analysis.analyzed_by,
      analysis.analyzed_at,
      JSON.stringify(analysis.evolution_suggestions)
    );
    const analysisId = (info as { lastInsertRowid: number | bigint }).lastInsertRowid;

    // Insert per-skill judgments and update counters
    const judgStmt = this.db.prepare(`
      INSERT INTO skill_judgments(analysis_id, skill_id, skill_applied, note)
      VALUES(?,?,?,?)
    `);

    for (const j of analysis.skill_judgments) {
      judgStmt.run(analysisId, j.skill_id, j.skill_applied ? 1 : 0, j.note);

      // Atomically update counters on the skill record
      this.db.prepare(`
        UPDATE skill_records SET
          total_selections  = total_selections + 1,
          total_applied     = total_applied + ?,
          total_completions = total_completions + ?,
          total_fallbacks   = total_fallbacks + ?,
          last_updated      = ?
        WHERE skill_id = ?
      `).run(
        j.skill_applied ? 1 : 0,
        j.skill_applied && analysis.task_completed ? 1 : 0,
        !j.skill_applied && !analysis.task_completed ? 1 : 0,
        new Date().toISOString(),
        j.skill_id
      );
    }

    // Prune old analyses beyond rolling window
    this.db.prepare(`
      DELETE FROM execution_analyses
      WHERE id NOT IN (
        SELECT id FROM execution_analyses ORDER BY id DESC LIMIT ?
      )
    `).run(MAX_RECENT_ANALYSES);
  }

  // -------------------------------------------------------------------------
  // Quality summary (for skill selection filtering)
  // -------------------------------------------------------------------------

  getQualitySummary(): Record<
    string,
    {
      total_selections: number;
      total_applied: number;
      total_completions: number;
      total_fallbacks: number;
    }
  > {
    const rows = this.db
      .prepare(
        "SELECT skill_id, total_selections, total_applied, total_completions, total_fallbacks FROM skill_records"
      )
      .all() as Array<{
      skill_id: string;
      total_selections: number;
      total_applied: number;
      total_completions: number;
      total_fallbacks: number;
    }>;

    const result: Record<string, typeof rows[number]> = {};
    for (const row of rows) {
      result[row.skill_id] = {
        total_selections: row.total_selections,
        total_applied: row.total_applied,
        total_completions: row.total_completions,
        total_fallbacks: row.total_fallbacks,
      };
    }
    return result;
  }

  // -------------------------------------------------------------------------
  // Deactivate old skill versions (for FIX evolution)
  // -------------------------------------------------------------------------

  deactivateSkill(skillId: string): void {
    this.db
      .prepare("UPDATE skill_records SET is_active=0, last_updated=? WHERE skill_id=?")
      .run(new Date().toISOString(), skillId);
  }

  // -------------------------------------------------------------------------
  // Internal row → SkillRecord
  // -------------------------------------------------------------------------

  private _rowToRecord(row: Record<string, unknown>): SkillRecord {
    const tags = (
      this.db
        .prepare("SELECT tag FROM skill_tags WHERE skill_id=?")
        .all(row["skill_id"]) as Array<{ tag: string }>
    ).map((r) => r.tag);

    const toolDeps = (
      this.db
        .prepare("SELECT tool_key, is_critical FROM skill_tool_deps WHERE skill_id=?")
        .all(row["skill_id"]) as Array<{ tool_key: string; is_critical: number }>
    );

    const parents = (
      this.db
        .prepare("SELECT parent_skill_id FROM skill_lineage_parents WHERE skill_id=?")
        .all(row["skill_id"]) as Array<{ parent_skill_id: string }>
    ).map((r) => r.parent_skill_id);

    const lineage: SkillLineage = {
      origin: (row["lineage_origin"] as SkillOrigin) ?? SkillOrigin.IMPORTED,
      generation: (row["lineage_generation"] as number) ?? 0,
      parent_skill_ids: parents,
      source_task_id: (row["lineage_source_task_id"] as string | null) ?? null,
      change_summary: (row["lineage_change_summary"] as string) ?? "",
      content_diff: (row["lineage_content_diff"] as string) ?? "",
      content_snapshot: JSON.parse(
        (row["lineage_content_snapshot"] as string) ?? "{}"
      ) as Record<string, string>,
      created_at: (row["lineage_created_at"] as string) ?? new Date().toISOString(),
      created_by: (row["lineage_created_by"] as string) ?? "",
    };

    // Load recent analyses
    const analyses: ExecutionAnalysis[] = (
      this.db
        .prepare(
          `SELECT ea.*, GROUP_CONCAT(sj.skill_id || '|' || sj.skill_applied || '|' || sj.note, ';;') as judgments_raw
           FROM execution_analyses ea
           LEFT JOIN skill_judgments sj ON sj.analysis_id = ea.id
           WHERE ea.skill_id=? OR EXISTS (
             SELECT 1 FROM skill_judgments sj2 WHERE sj2.analysis_id=ea.id AND sj2.skill_id=?
           )
           GROUP BY ea.id
           ORDER BY ea.id DESC LIMIT ?`
        )
        .all(row["skill_id"], row["skill_id"], MAX_RECENT_ANALYSES) as Record<
        string,
        unknown
      >[]
    ).map((r) => this._rowToAnalysis(r));

    return SkillRecordSchema.parse({
      skill_id: row["skill_id"],
      name: row["name"],
      description: row["description"],
      path: row["path"],
      is_active: row["is_active"] === 1,
      category: (row["category"] as SkillCategory) ?? SkillCategory.WORKFLOW,
      tags,
      visibility: (row["visibility"] as SkillVisibility) ?? SkillVisibility.PRIVATE,
      creator_id: row["creator_id"] ?? "",
      lineage,
      tool_dependencies: toolDeps.filter((t) => !t.is_critical).map((t) => t.tool_key),
      critical_tools: toolDeps.filter((t) => t.is_critical).map((t) => t.tool_key),
      total_selections: row["total_selections"] ?? 0,
      total_applied: row["total_applied"] ?? 0,
      total_completions: row["total_completions"] ?? 0,
      total_fallbacks: row["total_fallbacks"] ?? 0,
      recent_analyses: analyses,
      first_seen: row["first_seen"] ?? new Date().toISOString(),
      last_updated: row["last_updated"] ?? new Date().toISOString(),
    });
  }

  private _rowToAnalysis(row: Record<string, unknown>): ExecutionAnalysis {
    const judgementsRaw = typeof row["judgments_raw"] === "string"
      ? row["judgments_raw"]
      : "";

    const skill_judgments: Array<{ skill_id: string; skill_applied: boolean; note: string }> = [];
    if (judgementsRaw) {
      for (const part of judgementsRaw.split(";;")) {
        const [sid, applied, note] = part.split("|");
        if (sid) {
          skill_judgments.push({
            skill_id: sid,
            skill_applied: applied === "1",
            note: note ?? "",
          });
        }
      }
    }

    let evolution_suggestions: EvolutionSuggestion[] = [];
    try {
      evolution_suggestions = JSON.parse(
        (row["evolution_suggestions"] as string) ?? "[]"
      ) as EvolutionSuggestion[];
    } catch {
      // ignore parse errors
    }

    return ExecutionAnalysisSchema.parse({
      task_id: row["task_id"],
      timestamp: row["timestamp"],
      task_completed: row["task_completed"] === 1,
      execution_note: row["execution_note"] ?? "",
      tool_issues: JSON.parse((row["tool_issues"] as string) ?? "[]") as string[],
      skill_judgments,
      evolution_suggestions,
      analyzed_by: row["analyzed_by"] ?? "",
      analyzed_at: row["analyzed_at"] ?? new Date().toISOString(),
    });
  }
}
