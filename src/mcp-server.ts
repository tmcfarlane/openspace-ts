/**
 * mcp-server.ts — OpenSpace TypeScript MCP Server
 *
 * TypeScript port of openspace/mcp_server.py
 * Uses @modelcontextprotocol/sdk and Cloudflare AI Gateway instead of LiteLLM.
 *
 * Exposes 4 tools to MCP clients:
 *   execute_task   — Delegate a task with skill injection and auto-evolution
 *   search_skills  — Search local skills by query
 *   fix_skill      — Manually fix a broken skill (FIX evolution)
 *   upload_skill   — Prepare skill metadata for cloud upload (stub)
 *
 * Usage:
 *   node dist/mcp-server.js                 # stdio (default)
 *   OPENSPACE_TRANSPORT=sse node dist/mcp-server.js  # SSE
 *
 * Environment:
 *   CF_ACCOUNT_ID, CF_GATEWAY_ID           — Cloudflare AI Gateway
 *   OPENAI_API_KEY or ANTHROPIC_API_KEY    — Provider API key
 *   OPENSPACE_MODEL                        — Model name (default: gpt-4o)
 *   OPENSPACE_SKILL_DIRS                   — Comma-separated skill directories
 *   OPENSPACE_DB_PATH                      — SQLite DB path
 */

import "dotenv/config";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import * as path from "node:path";
import * as fs from "node:fs";
import * as crypto from "node:crypto";

import { SkillRegistry } from "./skill-engine/registry.js";
import { SkillStore } from "./skill-engine/store.js";
import { SkillEvolver } from "./skill-engine/evolver.js";
import { ExecutionAnalyzer } from "./skill-engine/analyzer.js";
import { bm25Search } from "./skill-engine/skill-ranker.js";
import { LLMClient, getLLMConfigFromEnv } from "./llm/client.js";
import {
  EvolutionType,
  SkillCategory,
  parseEvolutionSuggestion,
} from "./skill-engine/types.js";
import { stripFrontmatter } from "./skill-engine/skill-utils.js";

// ---------------------------------------------------------------------------
// Initialization
// ---------------------------------------------------------------------------

const skillDirsEnv = process.env["OPENSPACE_SKILL_DIRS"] ?? "./skills";
const skillDirs = skillDirsEnv
  .split(",")
  .map((d) => path.resolve(d.trim()))
  .filter((d) => fs.existsSync(d));

const dbPath = process.env["OPENSPACE_DB_PATH"] ?? path.join(process.cwd(), ".openspace", "openspace.db");
const llmConfig = getLLMConfigFromEnv();

const store = new SkillStore(dbPath);
const registry = new SkillRegistry(skillDirs);
const llmClient = new LLMClient(llmConfig);
const evolver = new SkillEvolver(llmClient, store, skillDirs[0] ?? "./skills");
const analyzer = new ExecutionAnalyzer(llmClient, store);

// Auto-discover skills on startup
const discovered = registry.discover();
store.syncFromRegistry(
  discovered.map((m) => ({
    skill_id: m.skill_id,
    name: m.name,
    description: m.description,
    path: m.path,
  }))
);

// ---------------------------------------------------------------------------
// MCP Server
// ---------------------------------------------------------------------------

const server = new Server(
  {
    name: "openspace-ts",
    version: "0.1.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// ---------------------------------------------------------------------------
// Tool: list_tools
// ---------------------------------------------------------------------------

server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: [
    {
      name: "execute_task",
      description:
        "Execute a task with automatic skill injection. Skills relevant to the task are selected and injected into the agent context. After execution, the result is analyzed and skills may be evolved.",
      inputSchema: {
        type: "object" as const,
        properties: {
          task: {
            type: "string",
            description: "The task to execute",
          },
          context: {
            type: "string",
            description: "Optional additional context for the task",
          },
          skill_dirs: {
            type: "array",
            items: { type: "string" },
            description: "Optional additional skill directories to register",
          },
          max_skills: {
            type: "number",
            description: "Maximum number of skills to inject (default: 2)",
          },
          auto_evolve: {
            type: "boolean",
            description: "Whether to auto-evolve skills after execution (default: true)",
          },
        },
        required: ["task"],
      },
    },
    {
      name: "search_skills",
      description:
        "Search for skills relevant to a query using BM25 lexical ranking. Returns matching skills with metadata and similarity scores.",
      inputSchema: {
        type: "object" as const,
        properties: {
          query: {
            type: "string",
            description: "Search query",
          },
          limit: {
            type: "number",
            description: "Maximum number of results (default: 5)",
          },
        },
        required: ["query"],
      },
    },
    {
      name: "fix_skill",
      description:
        "Manually trigger a FIX evolution on a skill. The LLM will rewrite the skill to correct issues.",
      inputSchema: {
        type: "object" as const,
        properties: {
          skill_id: {
            type: "string",
            description: "The skill_id to fix",
          },
          issue: {
            type: "string",
            description: "Description of what is broken or outdated",
          },
        },
        required: ["skill_id", "issue"],
      },
    },
    {
      name: "upload_skill",
      description:
        "Prepare a skill for cloud upload by writing .upload_meta.json. (Cloud upload itself is BLOCKED — requires cloud platform credentials.)",
      inputSchema: {
        type: "object" as const,
        properties: {
          skill_id: {
            type: "string",
            description: "The skill_id to upload",
          },
          visibility: {
            type: "string",
            enum: ["private", "public"],
            description: "Cloud visibility (default: private)",
          },
        },
        required: ["skill_id"],
      },
    },
  ],
}));

// ---------------------------------------------------------------------------
// Tool: call_tool
// ---------------------------------------------------------------------------

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case "execute_task":
        return await handleExecuteTask(args as ExecuteTaskArgs);
      case "search_skills":
        return await handleSearchSkills(args as SearchSkillsArgs);
      case "fix_skill":
        return await handleFixSkill(args as FixSkillArgs);
      case "upload_skill":
        return handleUploadSkill(args as UploadSkillArgs);
      default:
        return { content: [{ type: "text" as const, text: `Unknown tool: ${name}` }], isError: true };
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { content: [{ type: "text" as const, text: `Error: ${msg}` }], isError: true };
  }
});

// ---------------------------------------------------------------------------
// execute_task handler
// ---------------------------------------------------------------------------

interface ExecuteTaskArgs {
  task: string;
  context?: string;
  skill_dirs?: string[];
  max_skills?: number;
  auto_evolve?: boolean;
}

async function handleExecuteTask(args: ExecuteTaskArgs): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  const { task, context, skill_dirs: extraDirs, max_skills = 2, auto_evolve = true } = args;

  // Register any extra skill dirs
  if (extraDirs && extraDirs.length > 0) {
    const newMetas = registry.discoverFromDirs(extraDirs.map((d) => path.resolve(d)));
    store.syncFromRegistry(newMetas.map((m) => ({ skill_id: m.skill_id, name: m.name, description: m.description, path: m.path })));
  }

  // Select relevant skills
  const qualitySummary = store.getQualitySummary();
  const { skills, selectionRecord } = await registry.selectSkillsWithLLM(task, llmClient, {
    maxSkills: max_skills,
    skillQuality: qualitySummary,
  });

  // Build context injection
  const skillContext = registry.buildContextInjection(skills);
  const fullTask = context
    ? `${skillContext}\n\n# Task\n${task}\n\n# Additional Context\n${context}`
    : `${skillContext}\n\n# Task\n${task}`;

  // Execute the task via LLM
  const taskId = `task_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const resp = await llmClient.complete(fullTask);
  const result = resp.message.content;

  // Post-execution analysis
  let analysisNote = "";
  if (auto_evolve) {
    try {
      const analysis = await analyzer.analyzeExecution({
        taskId,
        taskDescription: task,
        conversationLog: fullTask + "\n\n[AGENT RESPONSE]\n" + result,
        selectedSkills: skills.map((s) => ({
          skill_id: s.skill_id,
          name: s.name,
          content: registry.loadSkillContent(s.skill_id) ?? "",
        })),
        taskSucceeded: true, // Optimistically mark as succeeded; real signal would come from grounding
      });

      // Auto-evolve if suggestions exist
      const candidates = analyzer.getEvolutionCandidates(analysis);
      if (candidates.length > 0) {
        analysisNote = `\n\n---\n**Auto-evolution triggered** — ${candidates.length} suggestion(s) queued.`;
        for (const suggestion of candidates.slice(0, 1)) {
          // Gather parent contents
          const parentContents: Record<string, string> = {};
          for (const pid of suggestion.target_skill_ids) {
            const meta = registry.getSkill(pid);
            if (meta) {
              parentContents[pid] = registry.loadSkillContent(pid) ?? "";
            }
          }

          const evoResult = await evolver.evolve({
            suggestion,
            parentContents,
            taskLog: fullTask + "\n\n[AGENT RESPONSE]\n" + result,
            taskId,
            createdBy: llmConfig.model,
            skillsBaseDir: skillDirs[0] ?? "./skills",
          });

          if (evoResult.success && evoResult.newMeta) {
            registry.addSkill(evoResult.newMeta);
            analysisNote += `\n- Evolved skill \`${evoResult.skillId}\` (${suggestion.evolution_type})`;
          }
        }
      }
    } catch {
      // Evolution failure is non-fatal
    }
  }

  const skillsNote =
    skills.length > 0
      ? `\n\n---\n**Skills used**: ${skills.map((s) => `\`${s.skill_id}\``).join(", ")}`
      : "";

  return {
    content: [
      {
        type: "text",
        text: result + skillsNote + analysisNote,
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// search_skills handler
// ---------------------------------------------------------------------------

interface SearchSkillsArgs {
  query: string;
  limit?: number;
}

async function handleSearchSkills(args: SearchSkillsArgs): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  const { query, limit = 5 } = args;

  const allSkills = registry.listSkills();
  const candidates = allSkills.map((s) => ({
    skill_id: s.skill_id,
    name: s.name,
    description: s.description,
    body: stripFrontmatter(registry.loadSkillContent(s.skill_id) ?? ""),
  }));

  const ranked = bm25Search(query, candidates, limit);

  if (ranked.length === 0) {
    return { content: [{ type: "text", text: "No matching skills found." }] };
  }

  const lines = ranked.map((r, i) => {
    const rec = store.loadRecord(r.skill_id);
    const stats = rec
      ? `selections=${rec.total_selections}, applied=${rec.total_applied}, completions=${rec.total_completions}`
      : "no stats";
    return `${i + 1}. **${r.skill_id}** — ${r.description}\n   Score: ${r.bm25Score.toFixed(3)} | ${stats}`;
  });

  return {
    content: [
      {
        type: "text",
        text: `Found ${ranked.length} skill(s) matching "${query}":\n\n${lines.join("\n\n")}`,
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// fix_skill handler
// ---------------------------------------------------------------------------

interface FixSkillArgs {
  skill_id: string;
  issue: string;
}

async function handleFixSkill(args: FixSkillArgs): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  const { skill_id, issue } = args;

  const meta = registry.getSkill(skill_id);
  if (!meta) {
    return {
      content: [{ type: "text", text: `Skill not found: ${skill_id}` }],
    };
  }

  const parentContent = registry.loadSkillContent(skill_id) ?? "";
  const result = await evolver.evolve({
    suggestion: {
      evolution_type: EvolutionType.FIX,
      target_skill_ids: [skill_id],
      category: null,
      direction: issue,
    },
    parentContents: { [skill_id]: parentContent },
    skillsBaseDir: skillDirs[0] ?? "./skills",
  });

  if (!result.success) {
    return {
      content: [{ type: "text", text: `Failed to fix skill: ${result.error ?? "unknown error"}` }],
    };
  }

  // Update registry
  if (result.newMeta) {
    registry.updateSkill(skill_id, result.newMeta);
  }

  return {
    content: [
      {
        type: "text",
        text: `Skill fixed successfully!\n- Old ID: \`${skill_id}\`\n- New ID: \`${result.skillId}\`\n- Changes: ${result.changeSummary}`,
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// upload_skill handler (STUB — cloud platform not implemented)
// ---------------------------------------------------------------------------

interface UploadSkillArgs {
  skill_id: string;
  visibility?: "private" | "public";
}

function handleUploadSkill(args: UploadSkillArgs): { content: Array<{ type: "text"; text: string }> } {
  const { skill_id, visibility = "private" } = args;

  const meta = registry.getSkill(skill_id);
  if (!meta) {
    return { content: [{ type: "text", text: `Skill not found: ${skill_id}` }] };
  }

  const rec = store.loadRecord(skill_id);
  const uploadMeta = {
    skill_id,
    name: meta.name,
    description: meta.description,
    visibility,
    origin: rec?.lineage.origin ?? "imported",
    parent_skill_ids: rec?.lineage.parent_skill_ids ?? [],
    change_summary: rec?.lineage.change_summary ?? "",
    created_by: rec?.lineage.created_by ?? "openspace-ts",
    tags: rec?.tags ?? [],
  };

  // Write .upload_meta.json sidecar
  const skillDir = path.dirname(meta.path);
  const metaPath = path.join(skillDir, ".upload_meta.json");
  try {
    fs.writeFileSync(metaPath, JSON.stringify(uploadMeta, null, 2), "utf-8");
  } catch (e) {
    return { content: [{ type: "text", text: `Failed to write upload metadata: ${e}` }] };
  }

  // BLOCKED: actual cloud upload requires platform credentials
  return {
    content: [
      {
        type: "text",
        text:
          `Upload metadata written to: ${metaPath}\n\n` +
          `**BLOCKED**: Actual cloud upload requires cloud platform credentials.\n` +
          `Metadata prepared:\n\`\`\`json\n${JSON.stringify(uploadMeta, null, 2)}\n\`\`\``,
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Start server
// ---------------------------------------------------------------------------

const transport = new StdioServerTransport();
await server.connect(transport);
