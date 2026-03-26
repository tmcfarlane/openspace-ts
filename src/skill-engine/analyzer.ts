/**
 * analyzer.ts — Post-execution analysis and skill quality tracking.
 *
 * TypeScript port of openspace/skill_engine/analyzer.py
 *
 * Responsibilities:
 *   1. After each task execution, build an LLM prompt.
 *   2. Obtain an ExecutionAnalysis from the LLM.
 *   3. Persist the analysis and update SkillRecord counters via SkillStore.
 *   4. Surface evolution candidates for downstream processing.
 */

import {
  EvolutionSuggestion,
  EvolutionType,
  ExecutionAnalysis,
  ExecutionAnalysisSchema,
  SkillCategory,
  SkillJudgment,
  parseEvolutionSuggestion,
} from "./types.js";
import { truncate } from "./skill-utils.js";
import type { SkillStore } from "./store.js";
import type { LLMClient } from "../llm/client.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAX_CONVERSATION_CHARS = 80_000;
const SKILL_CONTENT_MAX_CHARS = 8_000;

// ---------------------------------------------------------------------------
// Input types
// ---------------------------------------------------------------------------

export interface TaskExecutionRecord {
  taskId: string;
  taskDescription: string;
  /** Conversation log (formatted as text or JSON) */
  conversationLog: string;
  /** Skills that were selected for this task */
  selectedSkills: Array<{
    skill_id: string;
    name: string;
    content: string;
  }>;
  /** Whether the task produced an output (external signal) */
  taskSucceeded?: boolean;
}

// ---------------------------------------------------------------------------
// ExecutionAnalyzer
// ---------------------------------------------------------------------------

export class ExecutionAnalyzer {
  private llmClient: LLMClient;
  private store: SkillStore;

  constructor(llmClient: LLMClient, store: SkillStore) {
    this.llmClient = llmClient;
    this.store = store;
  }

  /**
   * Analyze a completed task execution.
   * Returns the analysis and persists it to the store.
   */
  async analyzeExecution(record: TaskExecutionRecord): Promise<ExecutionAnalysis> {
    const prompt = buildAnalysisPrompt(record);

    let rawAnalysis: Record<string, unknown>;
    try {
      const resp = await this.llmClient.complete(prompt);
      rawAnalysis = parseAnalysisJson(resp.message.content);
    } catch (e) {
      // Return a minimal analysis on failure
      const analysis = ExecutionAnalysisSchema.parse({
        task_id: record.taskId,
        timestamp: new Date().toISOString(),
        task_completed: record.taskSucceeded ?? false,
        execution_note: `Analysis failed: ${e}`,
        analyzed_by: this.llmClient.model,
      });
      this.store.recordAnalysis(analysis);
      return analysis;
    }

    // Parse skill judgments
    const skillJudgments: SkillJudgment[] = [];
    const judgementsRaw = rawAnalysis["skill_judgments"];
    if (Array.isArray(judgementsRaw)) {
      for (const j of judgementsRaw as unknown[]) {
        if (typeof j === "object" && j !== null) {
          const jObj = j as Record<string, unknown>;
          skillJudgments.push({
            skill_id: String(jObj["skill_id"] ?? ""),
            skill_applied: Boolean(jObj["skill_applied"]),
            note: String(jObj["note"] ?? ""),
          });
        }
      }
    }

    // Parse evolution suggestions
    const evolutionSuggestions: EvolutionSuggestion[] = [];
    const suggestionsRaw = rawAnalysis["evolution_suggestions"];
    if (Array.isArray(suggestionsRaw)) {
      for (const s of suggestionsRaw as unknown[]) {
        try {
          evolutionSuggestions.push(parseEvolutionSuggestion(s));
        } catch {
          // Skip malformed suggestions
        }
      }
    }

    const analysis = ExecutionAnalysisSchema.parse({
      task_id: record.taskId,
      timestamp: new Date().toISOString(),
      task_completed: Boolean(rawAnalysis["task_completed"]) || (record.taskSucceeded ?? false),
      execution_note: String(rawAnalysis["execution_note"] ?? ""),
      tool_issues: Array.isArray(rawAnalysis["tool_issues"])
        ? (rawAnalysis["tool_issues"] as string[]).map(String)
        : [],
      skill_judgments: skillJudgments,
      evolution_suggestions: evolutionSuggestions,
      analyzed_by: this.llmClient.model,
      analyzed_at: new Date().toISOString(),
    });

    this.store.recordAnalysis(analysis);
    return analysis;
  }

  /** Return evolution candidates from an analysis. */
  getEvolutionCandidates(analysis: ExecutionAnalysis): EvolutionSuggestion[] {
    return analysis.evolution_suggestions;
  }
}

// ---------------------------------------------------------------------------
// Prompt builder
// ---------------------------------------------------------------------------

function buildAnalysisPrompt(record: TaskExecutionRecord): string {
  const skillsSection = record.selectedSkills
    .map(
      (s) =>
        `### Skill: ${s.skill_id} (${s.name})\n${truncate(s.content, SKILL_CONTENT_MAX_CHARS)}`
    )
    .join("\n\n---\n\n");

  const conversationSection = truncate(record.conversationLog, MAX_CONVERSATION_CHARS);

  return `You are an expert analyst evaluating an AI agent task execution.

## Task Description
${record.taskDescription}

## Skills Selected for This Task
${skillsSection || "(No skills were selected)"}

## Conversation / Execution Log
${conversationSection}

## Instructions

Analyze the execution and produce a JSON object with the following fields:

1. **task_completed** (boolean): Did the agent successfully complete the task?
2. **execution_note** (string): Brief 1-2 sentence observation about how the task went.
3. **tool_issues** (string[]): Tool names that had errors or issues. Empty if none.
4. **skill_judgments** (array): One object per selected skill:
   - skill_id: exact skill_id string
   - skill_applied: boolean — did the agent actually follow the skill guidance?
   - note: brief observation
5. **evolution_suggestions** (array): Suggested skill improvements. Each:
   - type: "fix" | "derived" | "captured"
   - target_skills: [skill_id, ...] (empty for "captured")
   - category: "workflow" | "tool_guide" | "reference" | null
   - direction: what to improve/create (1-2 sentences)

Return ONLY valid JSON, no markdown fences.

Example:
{
  "task_completed": true,
  "execution_note": "Agent completed the task efficiently using skill guidance.",
  "tool_issues": [],
  "skill_judgments": [{"skill_id": "my-skill__imp_a1b2c3d4", "skill_applied": true, "note": "Followed all steps"}],
  "evolution_suggestions": []
}`;
}

// ---------------------------------------------------------------------------
// JSON parser for analysis response
// ---------------------------------------------------------------------------

function parseAnalysisJson(content: string): Record<string, unknown> {
  // Strip markdown fences
  const fenced = /```(?:json)?\s*\n?([\s\S]*?)\n?```/.exec(content);
  const json = fenced ? (fenced[1] ?? "").trim() : content.trim();

  try {
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    // Try to extract a JSON object from the response
    const match = /\{[\s\S]*\}/.exec(json);
    if (match) {
      try {
        return JSON.parse(match[0]) as Record<string, unknown>;
      } catch {
        // fall through
      }
    }
    return {};
  }
}
