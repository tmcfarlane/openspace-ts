# openspace-ts

**TypeScript port of [HKUDS/OpenSpace](https://github.com/HKUDS/OpenSpace)** with [Cloudflare AI Gateway](https://developers.cloudflare.com/ai-gateway/) instead of LiteLLM.

OpenSpace is a self-evolving skill memory system for AI agents. Skills are markdown files (`SKILL.md`) that agents can discover, inject into context, and automatically improve over time through FIX, DERIVE, and CAPTURE evolution.

---

## Key differences from the original

| Aspect | Original (Python) | This port (TypeScript) |
|---|---|---|
| Language | Python | TypeScript strict |
| LLM routing | LiteLLM | **Cloudflare AI Gateway** via OpenAI SDK |
| Database | SQLite (sqlite3) | **Node.js built-in `node:sqlite`** (requires Node ≥ 22.5) |
| Validation | Pydantic dataclasses | **Zod schemas** |
| Tests | pytest | **Vitest** |
| Embeddings | qwen3-embedding-8b via OpenRouter | BM25 only (embedding re-rank marked BLOCKED) |

---

## Architecture

```
src/
├── skill-engine/
│   ├── types.ts          # Zod schemas: SkillRecord, SkillLineage, ExecutionAnalysis, ...
│   ├── skill-utils.ts    # Frontmatter parsing, safety checks, text helpers
│   ├── store.ts          # SQLite persistence (node:sqlite)
│   ├── registry.ts       # Skill discovery, LLM-based selection, context injection
│   ├── skill-ranker.ts   # BM25 lexical pre-filter
│   ├── evolver.ts        # FIX / DERIVE / CAPTURE skill evolution
│   └── analyzer.ts       # Post-execution analysis, evolution candidates
├── llm/
│   └── client.ts         # Cloudflare AI Gateway LLM client
├── mcp-server.ts         # MCP server with 4 tools
└── index.ts              # Library exports
```

### MCP Tools

| Tool | Description |
|---|---|
| `execute_task` | Run a task with automatic skill injection and post-execution evolution |
| `search_skills` | BM25 search across local skills |
| `fix_skill` | Manually trigger a FIX evolution on a broken skill |
| `upload_skill` | Prepare `.upload_meta.json` for cloud upload (cloud upload itself is BLOCKED — requires platform credentials) |

### Evolution Types

| Type | Description |
|---|---|
| `FIX` | Repair broken/outdated instructions in-place. New `skill_id`, same path. |
| `DERIVED` | Create an enhanced or composed variant. New directory. |
| `CAPTURED` | Extract a brand-new reusable skill from a task execution log. |

---

## Quick start

### Prerequisites

- Node.js ≥ 22.5.0 (for built-in `node:sqlite`)
- A Cloudflare account with [AI Gateway](https://developers.cloudflare.com/ai-gateway/) configured
- An OpenAI or Anthropic API key

### Install

```bash
npm install
cp .env.example .env
# Fill in CF_ACCOUNT_ID, CF_GATEWAY_ID, OPENAI_API_KEY
```

### Run MCP server

```bash
npx tsx src/mcp-server.ts
```

Or after building:

```bash
npm run build
node dist/mcp-server.js
```

### Run tests

```bash
npm test
```

### Add to Claude Code (`~/.claude/claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "openspace-ts": {
      "command": "node",
      "args": ["/path/to/openspace-ts/dist/mcp-server.js"],
      "env": {
        "CF_ACCOUNT_ID": "your_account_id",
        "CF_GATEWAY_ID": "your_gateway_id",
        "OPENAI_API_KEY": "sk-...",
        "OPENSPACE_MODEL": "gpt-4o",
        "OPENSPACE_SKILL_DIRS": "/path/to/your/skills"
      }
    }
  }
}
```

---

## Cloudflare AI Gateway configuration

The Cloudflare AI Gateway acts as a proxy/observability layer between this server and the LLM provider.

```
Your Agent → openspace-ts → Cloudflare AI Gateway → OpenAI / Anthropic
```

Set these environment variables:

```bash
CF_ACCOUNT_ID=your_cloudflare_account_id
CF_GATEWAY_ID=your_gateway_name
OPENAI_API_KEY=sk-...         # for OpenAI models
ANTHROPIC_API_KEY=sk-ant-...  # for Claude models
OPENSPACE_MODEL=gpt-4o        # or claude-sonnet-4-6, etc.
```

If `CF_ACCOUNT_ID` or `CF_GATEWAY_ID` are not set, the client falls back to calling the provider directly.

---

## Skill format

Skills follow the same format as the original OpenSpace:

```markdown
---
name: my-skill-name
description: One-line description of what this skill does
---

## Overview
Brief description.

## Steps
1. Do this first.
2. Then do that.
```

Place skills in directories under `OPENSPACE_SKILL_DIRS`:

```
skills/
  my-skill/
    SKILL.md
    .skill_id        ← auto-generated, do not edit
  another-skill/
    SKILL.md
```

---

## BLOCKED features

Some features from the original are marked BLOCKED in this port:

- **Embedding-based re-ranking** — requires OpenRouter API key for `text-embedding-3-small`. Currently falls back to BM25 only.
- **Cloud skill upload/download** — requires OpenSpace cloud platform credentials.
- **GUI/web/MCP grounding backends** — not ported; this port focuses on the skill memory layer.

---

## License

MIT — same as [HKUDS/OpenSpace](https://github.com/HKUDS/OpenSpace).

---

## Credits

Original project: [HKUDS/OpenSpace](https://github.com/HKUDS/OpenSpace) by the HKU Data Systems Group.
