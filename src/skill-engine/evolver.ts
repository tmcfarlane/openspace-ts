/**
 * evolver.ts — Skill evolution: FIX, DERIVE, and CAPTURE.
 *
 * TypeScript port of openspace/skill_engine/evolver.py
 *
 * Three evolution types:
 *   FIX      — Repair broken/outdated instructions (in-place, same name)
 *   DERIVED  — Create enhanced variant from existing skill(s) (new directory)
 *   CAPTURED — Capture novel reusable pattern from execution (brand new skill)
 *
 * LLM calls are stubbed with BLOCKED comments when no API key is available.
 * All file operations use synchronous Node.js fs APIs.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import {
  EvolutionSuggestion,
  EvolutionType,
  SkillCategory,
  SkillLineage,
  SkillOrigin,
  SkillRecord,
  SkillRecordSchema,
  evolutionTypeToOrigin,
  makeLineage,
} from "./types.js";
import {
  parseFrontmatter,
  setFrontmatterField,
  stripMarkdownFences,
  truncate,
  SKILL_FILENAME,
} from "./skill-utils.js";
import { writeSkillId } from "./registry.js";
import type { SkillMeta } from "./registry.js";
import type { SkillStore } from "./store.js";
import type { LLMClient } from "../llm/client.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const EVOLUTION_COMPLETE = "EVOLUTION_COMPLETE";
const EVOLUTION_FAILED = "EVOLUTION_FAILED";
const MAX_SKILL_NAME_LENGTH = 50;
const SKILL_CONTENT_MAX_CHARS = 12_000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sanitizeSkillName(name: string): string {
  let clean = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-|-$/g, "");

  if (clean.length <= MAX_SKILL_NAME_LENGTH) return clean;

  const truncated = clean.slice(0, MAX_SKILL_NAME_LENGTH);
  const lastHyphen = truncated.lastIndexOf("-");
  if (lastHyphen > MAX_SKILL_NAME_LENGTH / 2) {
    return truncated.slice(0, lastHyphen);
  }
  return truncated.replace(/-$/, "");
}

function generateEvolvedId(name: string, generation: number): string {
  const uuid8 = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  return `${sanitizeSkillName(name)}__v${generation}_${uuid8}`;
}

/** Read all files in a skill directory as a flat snapshot. */
function collectSkillSnapshot(skillDir: string): Record<string, string> {
  const snapshot: Record<string, string> = {};
  if (!fs.existsSync(skillDir)) return snapshot;

  function walk(dir: string, prefix: string): void {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue; // skip .skill_id etc.
      const abs = path.join(dir, entry.name);
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else {
        try {
          snapshot[rel] = fs.readFileSync(abs, "utf-8");
        } catch {
          // skip binary files
        }
      }
    }
  }
  walk(skillDir, "");
  return snapshot;
}

/** Compute a simple unified diff between old and new content. */
function computeUnifiedDiff(oldContent: string, newContent: string, filename = "SKILL.md"): string {
  const oldLines = oldContent.split("\n");
  const newLines = newContent.split("\n");
  const lines: string[] = [
    `--- a/${filename}`,
    `+++ b/${filename}`,
  ];
  // Simple line-by-line diff (not a full Myers diff, but sufficient for display)
  const maxLen = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < maxLen; i++) {
    const o = oldLines[i];
    const n = newLines[i];
    if (o === n) {
      if (o !== undefined) lines.push(` ${o}`);
    } else {
      if (o !== undefined) lines.push(`-${o}`);
      if (n !== undefined) lines.push(`+${n}`);
    }
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Evolution context
// ---------------------------------------------------------------------------

export interface EvolutionContext {
  suggestion: EvolutionSuggestion;
  /** Full content of each parent skill (skill_id → SKILL.md content) */
  parentContents: Record<string, string>;
  /** Task conversation log (for CAPTURED) */
  taskLog?: string;
  /** Task ID that triggered evolution */
  taskId?: string;
  /** Model that produced this evolution */
  createdBy?: string;
  /** Target directory for new/fixed skills */
  skillsBaseDir: string;
}

export interface EvolutionResult {
  success: boolean;
  skillId: string;
  skillDir: string;
  newMeta?: SkillMeta;
  record?: SkillRecord;
  changeSummary: string;
  error?: string;
}

// ---------------------------------------------------------------------------
// SkillEvolver
// ---------------------------------------------------------------------------

export class SkillEvolver {
  private llmClient: LLMClient;
  private store: SkillStore;
  private skillsBaseDir: string;

  constructor(
    llmClient: LLMClient,
    store: SkillStore,
    skillsBaseDir: string
  ) {
    this.llmClient = llmClient;
    this.store = store;
    this.skillsBaseDir = skillsBaseDir;
  }

  // -------------------------------------------------------------------------
  // Public: evolve a skill based on an EvolutionSuggestion
  // -------------------------------------------------------------------------

  async evolve(ctx: EvolutionContext): Promise<EvolutionResult> {
    switch (ctx.suggestion.evolution_type) {
      case EvolutionType.FIX:
        return this._fixSkill(ctx);
      case EvolutionType.DERIVED:
        return this._deriveSkill(ctx);
      case EvolutionType.CAPTURED:
        return this._captureSkill(ctx);
      default:
        return {
          success: false,
          skillId: "",
          skillDir: "",
          changeSummary: "",
          error: `Unknown evolution type: ${String(ctx.suggestion.evolution_type)}`,
        };
    }
  }

  // -------------------------------------------------------------------------
  // FIX — repair in-place
  // -------------------------------------------------------------------------

  private async _fixSkill(ctx: EvolutionContext): Promise<EvolutionResult> {
    const parentId = ctx.suggestion.target_skill_ids[0];
    if (!parentId) {
      return { success: false, skillId: "", skillDir: "", changeSummary: "", error: "FIX requires a target skill_id" };
    }

    const parentRecord = this.store.loadRecord(parentId);
    if (!parentRecord) {
      return { success: false, skillId: "", skillDir: "", changeSummary: "", error: `Parent skill ${parentId} not found` };
    }

    const parentContent = ctx.parentContents[parentId] ?? "";
    const skillDir = path.dirname(parentRecord.path);

    // Snapshot before mutation
    const snapshotBefore = collectSkillSnapshot(skillDir);

    // Call LLM to generate fixed content
    const prompt = buildFixPrompt(parentRecord.name, truncate(parentContent, SKILL_CONTENT_MAX_CHARS), ctx.suggestion.direction);

    let newContent: string;
    let changeSummary: string;
    try {
      const resp = await this.llmClient.complete(prompt);
      newContent = stripMarkdownFences(resp.message.content);
      changeSummary = extractChangeSummaryFromContent(newContent) || ctx.suggestion.direction;
    } catch (e) {
      return { success: false, skillId: "", skillDir, changeSummary: "", error: `LLM call failed: ${e}` };
    }

    // Write fixed content to disk
    try {
      fs.writeFileSync(parentRecord.path, newContent, "utf-8");
    } catch (e) {
      return { success: false, skillId: "", skillDir, changeSummary: "", error: `File write failed: ${e}` };
    }

    // Generate new skill_id for the fixed version
    const generation = parentRecord.lineage.generation + 1;
    const newSkillId = generateEvolvedId(parentRecord.name, generation);
    writeSkillId(skillDir, newSkillId);

    const snapshotAfter = collectSkillSnapshot(skillDir);
    const diff = computeUnifiedDiff(parentContent, newContent);

    const lineage: SkillLineage = makeLineage({
      origin: SkillOrigin.FIXED,
      generation,
      parent_skill_ids: [parentId],
      source_task_id: ctx.taskId ?? null,
      change_summary: changeSummary,
      content_diff: diff,
      content_snapshot: snapshotAfter,
      created_by: ctx.createdBy ?? "openspace-ts",
    });

    // Deactivate old record
    this.store.deactivateSkill(parentId);

    const newRecord: SkillRecord = SkillRecordSchema.parse({
      skill_id: newSkillId,
      name: parentRecord.name,
      description: parentRecord.description,
      path: parentRecord.path,
      is_active: true,
      category: parentRecord.category,
      tags: parentRecord.tags,
      lineage,
    });
    this.store.upsertRecord(newRecord);

    const newMeta: SkillMeta = {
      skill_id: newSkillId,
      name: parentRecord.name,
      description: parentRecord.description,
      path: parentRecord.path,
    };

    return { success: true, skillId: newSkillId, skillDir, newMeta, record: newRecord, changeSummary };
  }

  // -------------------------------------------------------------------------
  // DERIVED — create a new skill from one or more parents
  // -------------------------------------------------------------------------

  private async _deriveSkill(ctx: EvolutionContext): Promise<EvolutionResult> {
    const parentIds = ctx.suggestion.target_skill_ids;
    if (parentIds.length === 0) {
      return { success: false, skillId: "", skillDir: "", changeSummary: "", error: "DERIVED requires at least one parent" };
    }

    // Gather parent contents
    const parentDetails: Array<{ id: string; name: string; content: string }> = [];
    for (const pid of parentIds) {
      const rec = this.store.loadRecord(pid);
      if (rec) {
        parentDetails.push({
          id: pid,
          name: rec.name,
          content: truncate(ctx.parentContents[pid] ?? "", SKILL_CONTENT_MAX_CHARS),
        });
      }
    }

    const prompt = buildDerivePrompt(parentDetails, ctx.suggestion.direction, ctx.suggestion.category);

    let newContent: string;
    let suggestedName: string;
    let changeSummary: string;
    try {
      const resp = await this.llmClient.complete(prompt);
      const raw = resp.message.content;
      newContent = stripMarkdownFences(raw);
      const fm = parseFrontmatter(newContent);
      suggestedName = fm["name"] ?? sanitizeSkillName(ctx.suggestion.direction || "derived-skill");
      changeSummary = extractChangeSummaryFromContent(raw) || ctx.suggestion.direction;
    } catch (e) {
      return { success: false, skillId: "", skillDir: "", changeSummary: "", error: `LLM call failed: ${e}` };
    }

    // Create new skill directory
    const dirName = sanitizeSkillName(suggestedName);
    const skillDir = path.join(this.skillsBaseDir, dirName);
    if (fs.existsSync(skillDir)) {
      return { success: false, skillId: "", skillDir, changeSummary: "", error: `Skill directory already exists: ${skillDir}` };
    }
    fs.mkdirSync(skillDir, { recursive: true });

    const skillFile = path.join(skillDir, SKILL_FILENAME);
    fs.writeFileSync(skillFile, newContent, "utf-8");

    // Determine parent generation
    const maxParentGen = parentDetails.reduce((max, p) => {
      const rec = this.store.loadRecord(p.id);
      return Math.max(max, rec?.lineage.generation ?? 0);
    }, 0);
    const generation = maxParentGen + 1;

    const newSkillId = generateEvolvedId(suggestedName, generation);
    writeSkillId(skillDir, newSkillId);

    const snapshot = collectSkillSnapshot(skillDir);
    const lineage: SkillLineage = makeLineage({
      origin: SkillOrigin.DERIVED,
      generation,
      parent_skill_ids: parentIds,
      source_task_id: ctx.taskId ?? null,
      change_summary: changeSummary,
      content_diff: parentIds.length === 1
        ? computeUnifiedDiff(ctx.parentContents[parentIds[0]!] ?? "", newContent)
        : "",
      content_snapshot: snapshot,
      created_by: ctx.createdBy ?? "openspace-ts",
    });

    const fm = parseFrontmatter(newContent);
    const record: SkillRecord = SkillRecordSchema.parse({
      skill_id: newSkillId,
      name: fm["name"] ?? suggestedName,
      description: fm["description"] ?? suggestedName,
      path: skillFile,
      is_active: true,
      category: ctx.suggestion.category ?? SkillCategory.WORKFLOW,
      lineage,
    });
    this.store.upsertRecord(record);

    const newMeta: SkillMeta = {
      skill_id: newSkillId,
      name: record.name,
      description: record.description,
      path: skillFile,
    };

    return { success: true, skillId: newSkillId, skillDir, newMeta, record, changeSummary };
  }

  // -------------------------------------------------------------------------
  // CAPTURED — extract a brand-new skill from a task log
  // -------------------------------------------------------------------------

  private async _captureSkill(ctx: EvolutionContext): Promise<EvolutionResult> {
    const prompt = buildCapturePrompt(ctx.taskLog ?? "", ctx.suggestion.direction, ctx.suggestion.category);

    let newContent: string;
    let suggestedName: string;
    let changeSummary: string;
    try {
      const resp = await this.llmClient.complete(prompt);
      const raw = resp.message.content;
      newContent = stripMarkdownFences(raw);
      const fm = parseFrontmatter(newContent);
      suggestedName = fm["name"] ?? sanitizeSkillName(ctx.suggestion.direction || "captured-skill");
      changeSummary = extractChangeSummaryFromContent(raw) || ctx.suggestion.direction;
    } catch (e) {
      return { success: false, skillId: "", skillDir: "", changeSummary: "", error: `LLM call failed: ${e}` };
    }

    // Create new skill directory
    const dirName = sanitizeSkillName(suggestedName);
    const skillDir = path.join(this.skillsBaseDir, dirName);
    if (fs.existsSync(skillDir)) {
      return { success: false, skillId: "", skillDir, changeSummary: "", error: `Skill directory already exists: ${skillDir}` };
    }
    fs.mkdirSync(skillDir, { recursive: true });

    const skillFile = path.join(skillDir, SKILL_FILENAME);
    fs.writeFileSync(skillFile, newContent, "utf-8");

    const newSkillId = `${dirName}__v0_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
    writeSkillId(skillDir, newSkillId);

    const snapshot = collectSkillSnapshot(skillDir);
    // Add-all diff for root node
    const addAllDiff = newContent
      .split("\n")
      .map((l) => `+${l}`)
      .join("\n");

    const lineage: SkillLineage = makeLineage({
      origin: SkillOrigin.CAPTURED,
      generation: 0,
      parent_skill_ids: [],
      source_task_id: ctx.taskId ?? null,
      change_summary: changeSummary,
      content_diff: addAllDiff,
      content_snapshot: snapshot,
      created_by: ctx.createdBy ?? "openspace-ts",
    });

    const fm = parseFrontmatter(newContent);
    const record: SkillRecord = SkillRecordSchema.parse({
      skill_id: newSkillId,
      name: fm["name"] ?? suggestedName,
      description: fm["description"] ?? suggestedName,
      path: skillFile,
      is_active: true,
      category: ctx.suggestion.category ?? SkillCategory.WORKFLOW,
      lineage,
    });
    this.store.upsertRecord(record);

    const newMeta: SkillMeta = {
      skill_id: newSkillId,
      name: record.name,
      description: record.description,
      path: skillFile,
    };

    return { success: true, skillId: newSkillId, skillDir, newMeta, record, changeSummary };
  }
}

// ---------------------------------------------------------------------------
// Prompt builders
// ---------------------------------------------------------------------------

function buildFixPrompt(name: string, content: string, direction: string): string {
  return `You are an expert at improving AI agent skill documentation.

## Skill to fix: "${name}"

### Current SKILL.md content:
${content}

## What needs to be fixed:
${direction || "Repair any broken or outdated instructions. Ensure steps are accurate and actionable."}

## Instructions:
1. Rewrite the SKILL.md with corrected, working instructions.
2. Keep the same YAML frontmatter structure (name, description).
3. Preserve the general purpose of the skill.
4. Include a CHANGE_SUMMARY line at the top (outside frontmatter): "CHANGE_SUMMARY: <what you changed>"
5. Return ONLY the complete SKILL.md content — no extra commentary.

Return the full SKILL.md content now:`;
}

function buildDerivePrompt(
  parents: Array<{ id: string; name: string; content: string }>,
  direction: string,
  category: SkillCategory | null
): string {
  const parentSection = parents
    .map((p) => `### Parent skill: "${p.name}" (${p.id})\n${p.content}`)
    .join("\n\n---\n\n");

  return `You are an expert at composing and enhancing AI agent skills.

## Parent Skills:
${parentSection}

## Evolution direction:
${direction || "Create an enhanced or combined skill based on the parent(s)."}

## Desired category: ${category ?? "workflow"}

## Instructions:
1. Create a new SKILL.md that builds on the parent skill(s).
2. The YAML frontmatter must have: name (kebab-case), description (one line).
3. Include a CHANGE_SUMMARY line (outside frontmatter): "CHANGE_SUMMARY: <what this new skill does>"
4. Return ONLY the complete SKILL.md content.

Return the full SKILL.md content now:`;
}

function buildCapturePrompt(
  taskLog: string,
  direction: string,
  category: SkillCategory | null
): string {
  return `You are an expert at extracting reusable skill documentation from agent task logs.

## Task execution log:
${truncate(taskLog, 8_000)}

## What to capture:
${direction || "Identify and document the reusable pattern or procedure from this task."}

## Desired category: ${category ?? "workflow"}

## Instructions:
1. Extract the reusable procedure or knowledge from the task log.
2. Write a SKILL.md with YAML frontmatter: name (kebab-case), description (one line).
3. Write clear step-by-step instructions that another agent could follow.
4. Include a CHANGE_SUMMARY line (outside frontmatter): "CHANGE_SUMMARY: <what this skill captures>"
5. Return ONLY the complete SKILL.md content.

Return the full SKILL.md content now:`;
}

function extractChangeSummaryFromContent(content: string): string {
  const m = /CHANGE_SUMMARY:\s*(.+)/i.exec(content);
  return m?.[1]?.trim() ?? "";
}
