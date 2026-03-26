/**
 * registry.ts — Skill discovery, in-memory registry, and LLM-based selection.
 *
 * TypeScript port of openspace/skill_engine/registry.py
 *
 * Skills are directories containing SKILL.md with YAML frontmatter:
 *   name: <human readable name>
 *   description: <one-liner>
 *
 * A .skill_id sidecar stores the persistent unique ID.
 * On first discovery, an ID is generated: `{name}__imp_{uuid8}`
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import {
  checkSkillSafety,
  isSkillSafe,
  parseFrontmatter,
  stripFrontmatter,
  SKILL_FILENAME,
} from "./skill-utils.js";
import { bm25Search } from "./skill-ranker.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SkillMeta {
  skill_id: string;
  name: string;
  description: string;
  /** Absolute path to SKILL.md */
  path: string;
}

// ---------------------------------------------------------------------------
// ID sidecar helpers
// ---------------------------------------------------------------------------

const SKILL_ID_FILENAME = ".skill_id";
const PREFILTER_THRESHOLD = 10;

function readOrCreateSkillId(name: string, skillDir: string): string {
  const idFile = path.join(skillDir, SKILL_ID_FILENAME);
  if (fs.existsSync(idFile)) {
    try {
      const existing = fs.readFileSync(idFile, "utf-8").trim();
      if (existing) return existing;
    } catch {
      // fall through
    }
  }
  const newId = `${name}__imp_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
  try {
    fs.writeFileSync(idFile, newId + "\n", "utf-8");
  } catch {
    // Not fatal — id won't persist
  }
  return newId;
}

export function writeSkillId(skillDir: string, skillId: string): void {
  const idFile = path.join(skillDir, SKILL_ID_FILENAME);
  try {
    fs.writeFileSync(idFile, skillId + "\n", "utf-8");
  } catch {
    // Not fatal
  }
}

// ---------------------------------------------------------------------------
// LLM client interface (duck-typed to avoid circular import)
// ---------------------------------------------------------------------------

export interface LLMClientLike {
  complete(
    messages: string | Array<{ role: string; content: string }>,
    options?: Record<string, unknown>
  ): Promise<{ message: { content: string } }>;
}

// ---------------------------------------------------------------------------
// SkillRegistry
// ---------------------------------------------------------------------------

export class SkillRegistry {
  private skillDirs: string[];
  private skills: Map<string, SkillMeta> = new Map();
  private contentCache: Map<string, string> = new Map();
  private discovered = false;

  constructor(skillDirs: string[] = []) {
    this.skillDirs = skillDirs;
  }

  /** Scan all skill dirs and populate the registry. */
  discover(): SkillMeta[] {
    this.skills.clear();
    this.contentCache.clear();

    for (const skillDir of this.skillDirs) {
      if (!fs.existsSync(skillDir)) continue;
      const entries = fs.readdirSync(skillDir, { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory()) continue;
        const skillFile = path.join(skillDir, entry.name, SKILL_FILENAME);
        if (!fs.existsSync(skillFile)) continue;
        try {
          const content = fs.readFileSync(skillFile, "utf-8");
          const safetyFlags = checkSkillSafety(content);
          if (!isSkillSafe(safetyFlags)) {
            console.warn(`[registry] BLOCKED skill ${entry.name}: safety flags ${safetyFlags.join(", ")}`);
            continue;
          }
          const meta = this._parseSkill(entry.name, path.join(skillDir, entry.name), skillFile, content);
          if (this.skills.has(meta.skill_id)) continue;
          this.skills.set(meta.skill_id, meta);
          this.contentCache.set(meta.skill_id, content);
        } catch (e) {
          console.warn(`[registry] Failed to parse skill ${skillFile}: ${e}`);
        }
      }
    }

    this.discovered = true;
    return Array.from(this.skills.values());
  }

  listSkills(): SkillMeta[] {
    this._ensureDiscovered();
    return Array.from(this.skills.values());
  }

  getSkill(skillId: string): SkillMeta | undefined {
    this._ensureDiscovered();
    return this.skills.get(skillId);
  }

  getSkillByName(name: string): SkillMeta | undefined {
    this._ensureDiscovered();
    for (const meta of this.skills.values()) {
      if (meta.name === name) return meta;
    }
    return undefined;
  }

  updateSkill(oldSkillId: string, newMeta: SkillMeta): void {
    this.skills.delete(oldSkillId);
    this.contentCache.delete(oldSkillId);
    this.skills.set(newMeta.skill_id, newMeta);
    if (fs.existsSync(newMeta.path)) {
      try {
        this.contentCache.set(newMeta.skill_id, fs.readFileSync(newMeta.path, "utf-8"));
      } catch {
        // ignore
      }
    }
  }

  addSkill(meta: SkillMeta): void {
    if (this.skills.has(meta.skill_id)) return;
    this.skills.set(meta.skill_id, meta);
    if (fs.existsSync(meta.path)) {
      try {
        this.contentCache.set(meta.skill_id, fs.readFileSync(meta.path, "utf-8"));
      } catch {
        // ignore
      }
    }
  }

  /** Hot-load skills from additional directories without clearing existing ones. */
  discoverFromDirs(extraDirs: string[]): SkillMeta[] {
    const added: SkillMeta[] = [];
    for (const skillDir of extraDirs) {
      if (!fs.existsSync(skillDir) || !fs.statSync(skillDir).isDirectory()) continue;
      const entries = fs.readdirSync(skillDir, { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory()) continue;
        const skillFile = path.join(skillDir, entry.name, SKILL_FILENAME);
        if (!fs.existsSync(skillFile)) continue;
        try {
          const content = fs.readFileSync(skillFile, "utf-8");
          const safetyFlags = checkSkillSafety(content);
          if (!isSkillSafe(safetyFlags)) continue;
          const meta = this._parseSkill(entry.name, path.join(skillDir, entry.name), skillFile, content);
          if (this.skills.has(meta.skill_id)) continue;
          this.skills.set(meta.skill_id, meta);
          this.contentCache.set(meta.skill_id, content);
          added.push(meta);
        } catch {
          // ignore
        }
      }
    }
    return added;
  }

  loadSkillContent(skillId: string): string | null {
    this._ensureDiscovered();
    const raw = this.contentCache.get(skillId);
    if (!raw) return null;
    return stripFrontmatter(raw);
  }

  // -------------------------------------------------------------------------
  // LLM-based skill selection
  // -------------------------------------------------------------------------

  async selectSkillsWithLLM(
    taskDescription: string,
    llmClient: LLMClientLike,
    options: {
      maxSkills?: number;
      model?: string;
      skillQuality?: Record<
        string,
        {
          total_selections: number;
          total_applied: number;
          total_completions: number;
          total_fallbacks: number;
        }
      >;
    } = {}
  ): Promise<{ skills: SkillMeta[]; selectionRecord: Record<string, unknown> }> {
    this._ensureDiscovered();
    const { maxSkills = 2, skillQuality } = options;

    if (!taskDescription) return { skills: [], selectionRecord: {} };

    let available = Array.from(this.skills.values());
    if (available.length === 0) return { skills: [], selectionRecord: {} };

    // Quality-based pre-filter
    const filteredOut: string[] = [];
    if (skillQuality) {
      const kept: SkillMeta[] = [];
      for (const s of available) {
        const q = skillQuality[s.skill_id];
        if (q) {
          if (q.total_selections >= 2 && q.total_completions === 0) {
            filteredOut.push(s.skill_id);
            continue;
          }
          if (q.total_applied >= 2 && q.total_fallbacks / q.total_applied > 0.5) {
            filteredOut.push(s.skill_id);
            continue;
          }
        }
        kept.push(s);
      }
      available = kept;
    }

    // BM25 pre-filter when too many skills
    let prefilterUsed = false;
    if (available.length > PREFILTER_THRESHOLD) {
      const candidates = available.map((s) => ({
        skill_id: s.skill_id,
        name: s.name,
        description: s.description,
        body: stripFrontmatter(this.contentCache.get(s.skill_id) ?? ""),
      }));
      const topK = Math.max(15, maxSkills * 5);
      const ranked = bm25Search(taskDescription, candidates, topK);
      const rankedIds = new Set(ranked.map((r) => r.skill_id));
      available = available.filter((s) => rankedIds.has(s.skill_id));
      prefilterUsed = true;
    }

    // Build catalog
    const catalogLines: string[] = [];
    for (const s of available) {
      const q = skillQuality?.[s.skill_id];
      if (q && q.total_applied > 0) {
        const rate = q.total_completions / q.total_applied;
        catalogLines.push(
          `- **${s.skill_id}**: ${s.description}  (success ${q.total_completions}/${q.total_applied} = ${(rate * 100).toFixed(0)}%)`
        );
      } else if (q && q.total_selections > 0) {
        catalogLines.push(
          `- **${s.skill_id}**: ${s.description}  (selected ${q.total_selections}x, never succeeded)`
        );
      } else {
        catalogLines.push(`- **${s.skill_id}**: ${s.description}`);
      }
    }
    const skillsCatalog = catalogLines.join("\n");

    const prompt = buildSkillSelectionPrompt(taskDescription, skillsCatalog, maxSkills);

    const selectionRecord: Record<string, unknown> = {
      method: "llm",
      task: taskDescription.slice(0, 500),
      available_skills: available.map((s) => s.skill_id),
      filtered_out: filteredOut,
      prefilter_used: prefilterUsed,
    };

    try {
      const resp = await llmClient.complete(prompt, options.model ? { model: options.model } : {});
      const content = resp.message.content.trim();
      const { skillIds, briefPlan } = parseSkillSelectionResponse(content);

      selectionRecord["llm_response"] = content;
      selectionRecord["parsed_ids"] = skillIds;
      selectionRecord["brief_plan"] = briefPlan;

      const result: SkillMeta[] = [];
      for (const sid of skillIds) {
        if (result.length >= maxSkills) break;
        const meta = this.skills.get(sid);
        if (meta) result.push(meta);
      }

      selectionRecord["selected"] = result.map((s) => s.skill_id);
      return { skills: result, selectionRecord };
    } catch (e) {
      selectionRecord["error"] = String(e);
      selectionRecord["method"] = "llm_failed";
      selectionRecord["selected"] = [];
      return { skills: [], selectionRecord };
    }
  }

  // -------------------------------------------------------------------------
  // Context injection (prompt fragment)
  // -------------------------------------------------------------------------

  buildContextInjection(
    skills: SkillMeta[],
    backends?: string[]
  ): string {
    const parts: string[] = [];
    for (const skill of skills) {
      const content = this.loadSkillContent(skill.skill_id);
      if (!content) continue;
      const skillDir = path.dirname(skill.path);
      const resolved = content.replace(/\{baseDir\}/g, skillDir);
      parts.push(
        `### Skill: ${skill.skill_id}\n**Skill directory**: \`${skillDir}\`\n\n${resolved}`
      );
    }
    if (parts.length === 0) return "";

    const scope = backends ? new Set(backends) : new Set(["gui", "shell", "mcp", "web", "system"]);
    const backendNames: string[] = [];
    if (scope.has("mcp")) backendNames.push("MCP");
    if (scope.has("shell")) backendNames.push("shell");
    if (scope.has("gui")) backendNames.push("GUI");
    const toolHint = backendNames.length > 0 ? backendNames.join(", ") : "available";

    const hasShell = scope.has("shell");
    const resourceTip =
      "Use `read_file` / `list_dir` / `write_file` for file operations" +
      (hasShell ? " and `shell_agent` for running scripts" : "") +
      ". Paths in skill instructions are relative to the skill directory listed under each skill heading.\n\n";

    const header =
      "# Active Skills\n\n" +
      "The following skills provide **domain knowledge and tested procedures** " +
      "relevant to this task.\n\n" +
      "**How to use skills:**\n" +
      "- If a skill contains **step-by-step procedures or commands**, follow them — " +
      "they are verified workflows.\n" +
      "- If a skill provides **reference information, best practices, or tool guides**, " +
      "use it as context to inform your decisions.\n" +
      `- Skills supplement your available tools — you may use **any** tool ` +
      `(${toolHint}) alongside skill guidance. ` +
      "Choose the best tool for each sub-step.\n\n" +
      "**Resource access**: Each skill may include bundled resources " +
      "(scripts, references, assets) in its skill directory. " +
      resourceTip;

    return header + "\n\n---\n\n" + parts.join("\n\n---\n\n");
  }

  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

  private _ensureDiscovered(): void {
    if (!this.discovered) this.discover();
  }

  private _parseSkill(
    dirName: string,
    skillDir: string,
    skillFile: string,
    content: string
  ): SkillMeta {
    const fm = parseFrontmatter(content);
    const name = fm["name"] ?? dirName;
    const description = fm["description"] ?? name;
    const skillId = readOrCreateSkillId(name, skillDir);
    return { skill_id: skillId, name, description, path: skillFile };
  }
}

// ---------------------------------------------------------------------------
// Prompt helpers (module-level, not instance methods)
// ---------------------------------------------------------------------------

function buildSkillSelectionPrompt(
  task: string,
  skillsCatalog: string,
  maxSkills: number
): string {
  return `You are a skill selector for an autonomous agent.

# Task

${task}

# Available Skills

${skillsCatalog}

# Instructions

Follow these steps:

**Step 1 — Plan**: Think about how you would accomplish this task. What are the key deliverables? What tools or libraries would you use?

**Step 2 — Match**: Check which skills directly teach workflows for the deliverables identified in your plan. A skill is relevant ONLY if it provides a tested procedure for a core part of your plan.

**Step 3 — Quality check**: Among matching skills, prefer ones with higher success rates. Avoid skills marked as "never succeeded" or with very low success rates.

**Step 4 — Decide**: Select at most ${maxSkills} skill(s). If no skill closely matches your plan, return an empty list. Selecting an irrelevant skill is **worse than selecting none**.

Return a JSON object:
{"brief_plan": "1-2 sentence plan for this task", "skills": ["skill_id_1"]}

If no skill applies:
{"brief_plan": "1-2 sentence plan", "skills": []}

IMPORTANT: Use the **exact skill_id** from the list above.`;
}

function parseSkillSelectionResponse(content: string): {
  skillIds: string[];
  briefPlan: string;
} {
  // Strip markdown code fences
  const codeBlock = /```(?:json)?\s*\n?([\s\S]*?)\n?```/.exec(content);
  let json = codeBlock ? (codeBlock[1] ?? "").trim() : content;
  if (!codeBlock) {
    const jsonMatch = /\{[\s\S]*\}/.exec(content);
    if (jsonMatch) json = jsonMatch[0];
  }

  try {
    const data = JSON.parse(json) as Record<string, unknown>;
    const briefPlan = typeof data["brief_plan"] === "string" ? data["brief_plan"] : "";
    const ids = Array.isArray(data["skills"])
      ? (data["skills"] as unknown[]).filter((s) => typeof s === "string").map((s) => (s as string).trim())
      : [];
    return { skillIds: ids, briefPlan };
  } catch {
    return { skillIds: [], briefPlan: "" };
  }
}
