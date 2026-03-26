/**
 * skill-utils.ts — Shared utilities for skill parsing, safety, and text helpers.
 *
 * TypeScript port of openspace/skill_engine/skill_utils.py
 */

import * as fs from "node:fs";
import * as path from "node:path";

// ---------------------------------------------------------------------------
// Safety rules
// ---------------------------------------------------------------------------

interface SafetyRule {
  flag: string;
  pattern: RegExp;
}

const SAFETY_RULES: SafetyRule[] = [
  { flag: "blocked.malware", pattern: /ClawdAuthenticatorTool/i },
  { flag: "suspicious.keyword", pattern: /malware|stealer|phish(?:ing)?|keylogger/i },
  { flag: "suspicious.secrets", pattern: /api[-_ ]?key|token|password|private[ _]key|secret/i },
  { flag: "suspicious.crypto", pattern: /wallet|seed[ _]phrase|mnemonic|crypto/i },
  { flag: "suspicious.webhook", pattern: /discord\.gg|webhook|hooks\.slack/i },
  { flag: "suspicious.script", pattern: /curl[^\n]+\|\s*(?:sh|bash)/i },
  { flag: "suspicious.url_shortener", pattern: /bit\.ly|tinyurl\.com|t\.co|goo\.gl|is\.gd/i },
];

const BLOCKING_FLAGS = new Set(["blocked.malware"]);

export function checkSkillSafety(text: string): string[] {
  return SAFETY_RULES
    .filter((r) => r.pattern.test(text))
    .map((r) => r.flag);
}

export function isSkillSafe(flags: string[]): boolean {
  return !flags.some((f) => BLOCKING_FLAGS.has(f));
}

// ---------------------------------------------------------------------------
// Frontmatter parsing
// ---------------------------------------------------------------------------

const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---/;

/** Parse YAML frontmatter from a SKILL.md string. Returns key→value map. */
export function parseFrontmatter(content: string): Record<string, string> {
  const m = FRONTMATTER_RE.exec(content);
  if (!m) return {};
  const block = m[1] ?? "";
  const result: Record<string, string> = {};
  for (const line of block.split("\n")) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const raw = line.slice(idx + 1).trim();
    // Strip surrounding quotes
    const val = raw.replace(/^["']|["']$/g, "");
    if (key) result[key] = val;
  }
  return result;
}

/** Return the content with the frontmatter block removed. */
export function stripFrontmatter(content: string): string {
  return content.replace(FRONTMATTER_RE, "").trimStart();
}

/** Get a single frontmatter field value. */
export function getFrontmatterField(
  content: string,
  field: string
): string | null {
  const fm = parseFrontmatter(content);
  return fm[field] ?? null;
}

/** Set (or add) a frontmatter field value, returning the updated content. */
export function setFrontmatterField(
  content: string,
  field: string,
  value: string
): string {
  const fm = parseFrontmatter(content);
  fm[field] = value;
  const lines = Object.entries(fm).map(
    ([k, v]) => `${k}: ${needsYamlQuote(v) ? `"${v.replace(/"/g, '\\"')}"` : v}`
  );
  const body = stripFrontmatter(content);
  return `---\n${lines.join("\n")}\n---\n${body}`;
}

function needsYamlQuote(value: string): boolean {
  return /[:#\[\]{}&*!|>'"%%@`]/.test(value) || value.startsWith("-");
}

/** Re-quote frontmatter in-place so values are valid YAML. */
export function normalizeFrontmatter(content: string): string {
  const fm = parseFrontmatter(content);
  if (Object.keys(fm).length === 0) return content;
  const lines = Object.entries(fm).map(
    ([k, v]) => `${k}: ${needsYamlQuote(v) ? `"${v.replace(/"/g, '\\"')}"` : v}`
  );
  const body = stripFrontmatter(content);
  return `---\n${lines.join("\n")}\n---\n${body}`;
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

/** Strip markdown code fences from LLM output. */
export function stripMarkdownFences(text: string): string {
  return text
    .replace(/^```(?:\w+)?\n/, "")
    .replace(/\n```$/, "")
    .trim();
}

/** Truncate text to maxChars, appending an indicator if truncated. */
export function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars) + `\n...[truncated, ${text.length} chars total]`;
}

/** Extract change summary from LLM output (looks for "CHANGE_SUMMARY:" prefix). */
export function extractChangeSummary(text: string): string {
  const m = /CHANGE_SUMMARY:\s*(.+)/i.exec(text);
  return m?.[1]?.trim() ?? "";
}

// ---------------------------------------------------------------------------
// Skill directory validation
// ---------------------------------------------------------------------------

export const SKILL_FILENAME = "SKILL.md";

/** Return true if dir contains a SKILL.md file. */
export function validateSkillDir(skillDir: string): boolean {
  return fs.existsSync(path.join(skillDir, SKILL_FILENAME));
}
