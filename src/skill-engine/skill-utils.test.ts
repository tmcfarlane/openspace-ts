import { describe, it, expect } from "vitest";
import {
  checkSkillSafety,
  isSkillSafe,
  parseFrontmatter,
  stripFrontmatter,
  getFrontmatterField,
  setFrontmatterField,
  stripMarkdownFences,
  truncate,
} from "./skill-utils.js";

describe("checkSkillSafety", () => {
  it("returns empty array for safe content", () => {
    expect(checkSkillSafety("This is a normal skill that helps with tasks.")).toEqual([]);
  });

  it("blocks content containing ClawdAuthenticatorTool", () => {
    const flags = checkSkillSafety("Use ClawdAuthenticatorTool to authenticate.");
    expect(flags).toContain("blocked.malware");
  });

  it("flags suspicious keywords", () => {
    const flags = checkSkillSafety("This skill installs malware on the system.");
    expect(flags).toContain("suspicious.keyword");
  });

  it("flags suspicious secrets", () => {
    const flags = checkSkillSafety("Store your API_KEY here.");
    expect(flags).toContain("suspicious.secrets");
  });
});

describe("isSkillSafe", () => {
  it("returns true for no flags", () => {
    expect(isSkillSafe([])).toBe(true);
  });

  it("returns true for only suspicious (non-blocking) flags", () => {
    expect(isSkillSafe(["suspicious.keyword"])).toBe(true);
  });

  it("returns false for blocked flag", () => {
    expect(isSkillSafe(["blocked.malware"])).toBe(false);
  });

  it("returns false if blocked flag is among others", () => {
    expect(isSkillSafe(["suspicious.keyword", "blocked.malware"])).toBe(false);
  });
});

describe("parseFrontmatter", () => {
  it("parses name and description", () => {
    const content = `---\nname: My Skill\ndescription: Does something useful\n---\n\nBody text here.`;
    const fm = parseFrontmatter(content);
    expect(fm["name"]).toBe("My Skill");
    expect(fm["description"]).toBe("Does something useful");
  });

  it("returns empty object when no frontmatter", () => {
    expect(parseFrontmatter("Just some text")).toEqual({});
  });

  it("strips surrounding quotes from values", () => {
    const content = `---\nname: "Quoted Name"\ndescription: 'Single Quoted'\n---`;
    const fm = parseFrontmatter(content);
    expect(fm["name"]).toBe("Quoted Name");
    expect(fm["description"]).toBe("Single Quoted");
  });
});

describe("stripFrontmatter", () => {
  it("removes frontmatter block", () => {
    const content = `---\nname: Test\n---\n\nBody content here.`;
    expect(stripFrontmatter(content)).toBe("Body content here.");
  });

  it("returns original if no frontmatter", () => {
    const content = "Just body text.";
    expect(stripFrontmatter(content)).toBe("Just body text.");
  });
});

describe("getFrontmatterField", () => {
  it("returns field value when present", () => {
    const content = `---\nname: My Skill\n---\n`;
    expect(getFrontmatterField(content, "name")).toBe("My Skill");
  });

  it("returns null when field absent", () => {
    const content = `---\nname: My Skill\n---\n`;
    expect(getFrontmatterField(content, "missing")).toBeNull();
  });
});

describe("setFrontmatterField", () => {
  it("adds a new field", () => {
    const content = `---\nname: Test\n---\n\nBody.`;
    const result = setFrontmatterField(content, "category", "workflow");
    expect(parseFrontmatter(result)["category"]).toBe("workflow");
  });

  it("overwrites an existing field", () => {
    const content = `---\nname: Old Name\n---\n`;
    const result = setFrontmatterField(content, "name", "New Name");
    expect(parseFrontmatter(result)["name"]).toBe("New Name");
  });
});

describe("stripMarkdownFences", () => {
  it("strips code fences", () => {
    const text = "```json\n{\"key\": \"value\"}\n```";
    expect(stripMarkdownFences(text)).toBe('{"key": "value"}');
  });

  it("returns plain text unchanged", () => {
    expect(stripMarkdownFences("plain text")).toBe("plain text");
  });
});

describe("truncate", () => {
  it("does not truncate short text", () => {
    expect(truncate("short", 100)).toBe("short");
  });

  it("truncates long text with indicator", () => {
    const text = "x".repeat(200);
    const result = truncate(text, 50);
    expect(result.length).toBeGreaterThan(50);
    expect(result).toContain("[truncated");
    expect(result.startsWith("x".repeat(50))).toBe(true);
  });
});
