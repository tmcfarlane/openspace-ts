# OpenSpace-TS Mock Experiment Results

> Generated: 2026-03-26T15:32:10.981Z  
> System: openspace-ts (TypeScript port of HKUDS/OpenSpace)  
> Node.js: v24.13.0  
> Mock LLM: mock-claude-sonnet-4-6 (no real API calls)

---

## Executive Summary

This experiment demonstrates the openspace-ts skill evolution pipeline end-to-end using the `code-review-pattern` skill — the same skill used in SkillForge comparisons. Two evolution paths were exercised from a single task execution:

1. **FIX**: Targeted repair of a specific broken step (deprecated TypeScript flag reference)
2. **DERIVE**: Creation of a TypeScript-aware enhanced variant with scoring rubric

Both evolutions ran synchronously, produced valid SQLite records with full lineage, and wrote correct SKILL.md files to disk — all without any real LLM API calls.

---

## Phase 1: Store Original Skill

**Skill ID:** `code-review-pattern__imp_a1b2c3d4`
**Name:** code-review-pattern
**Category:** workflow
**Tags:** code-review, quality, security, typescript
**Origin:** imported (generation 0)
**Path:** `C:\Users\Trent\AppData\Local\Temp\openspace-experiment-gyoab0\skills\code-review-pattern\SKILL.md`

## Phase 2: Task Execution Simulation

**Task ID:** `task_review_typescript_pr_001`
**Task:** Review a TypeScript PR for a Node.js API service
**Outcome:** PARTIAL FAILURE — skill applied but TypeScript-specific gaps found

**Tool issues detected:**
- Step 4 references deprecated --strictNullChecks flag (invalid for tsconfig-based projects)
- No TypeScript compiler invocation step — agent missed 3 tsc errors in the PR
- Missing guidance on catch(e: unknown) pattern for TypeScript >=5.0

**Skill judgment:**
- Applied: true
- Note: Skill injected and steps 1-3 followed. Steps 4-6 were partially useful. Agent flagged 2 security issues (score: partial). TypeScript-specific issues missed.

**Evolution candidates identified:**
- DERIVE → TypeScript-aware enhanced variant
- FIX → Repair deprecated flag reference in Step 4

**Skill stats after execution:**
- total_selections: 1
- total_applied: 1
- total_completions: 0
- applied_rate: 100%
- completion_rate: 0%
- effective_rate: 0%

## Phase 3: DERIVE Evolution

**New Skill ID:** `code-review-pattern-typescript__v1_e8c1af6f`
**Name:** code-review-pattern-typescript
**Description:** TypeScript-aware code review covering type safety, security, performance, and modern TS idioms with severity scoring
**Generation:** 1
**Parent:** `code-review-pattern__imp_a1b2c3d4`
**Change summary:** Enhanced code-review-pattern with TypeScript-specific checks, structured severity scoring, and automated tool invocation steps
**Skill dir:** `C:\Users\Trent\AppData\Local\Temp\openspace-experiment-gyoab0\skills\code-review-pattern-typescript`

**New content highlights:**
- Step 1: `tsc --noEmit` compiler dry-run with zero-tolerance policy
- Step 3: Strict-mode compliance with @ts-ignore cost (-5 pts each)
- Step 5: Union exhaustiveness with `default: never` guard requirement
- Structured scoring table (0–100) with deduction rules
- Formatted output: SCORE + CRITICAL/WARNINGS/SUGGESTIONS sections

## Phase 4: FIX Evolution

**Fixed Skill ID:** `code-review-pattern__v1_bcd42a40`
**Name:** code-review-pattern (same name, repaired in-place)
**Generation:** 1
**Parent:** `code-review-pattern__imp_a1b2c3d4` (now deactivated)
**Change summary:** Removed deprecated strictNullChecks CLI flag reference; replaced with correct tsconfig strict-mode guidance and updated error-handling step to reflect modern TypeScript >=5.0 patterns

**Repairs made:**
- Step 4: Replaced `--strictNullChecks` CLI flag with `"strict": true` tsconfig option
- Step 3: Added TypeScript >=5.0 `catch (e: unknown)` pattern
- Removed misleading parenthetical about deprecated flag

**Diff stats:** 35 → 39 lines (+4)
**Old record active:** false
**New record active:** true

## Phase 5: Lineage Chain

```
[GEN 0] code-review-pattern__imp_a1b2c3d4
        origin: imported | active: false
        "Systematically review code for security vulnerabilities, performance issues, and style violations"
        │
        ├─[FIX]────► code-review-pattern__v1_bcd42a40
        │            origin: fixed | gen: 1 | active: true
        │            summary: "Removed deprecated strictNullChecks CLI flag reference; replaced with correct tsconfig strict-mode guidance and updated error-handling step to reflect modern TypeScript >=5.0 patterns"
        │
        └─[DERIVE]─► code-review-pattern-typescript__v1_e8c1af6f
                     origin: derived | gen: 1 | active: true
                     summary: "Enhanced code-review-pattern with TypeScript-specific checks, structured severity scoring, and automated tool invocation steps"
```

## Phase 6: Comparison

| Metric | Original | FIX | DERIVE |
|--------|----------|-----|--------|
| Lines | 35 | 39 | 92 |
| Steps | 6 | 6 | 8 |
| Generation | 0 | 1 | 1 |
| Active | false | true | true |
| Has TS-specific guidance | ❌ | ✅ | ✅ |
| Has scoring rubric | ❌ | ❌ | ✅ |
| Deprecated flag removed | ❌ | ✅ | ✅ |
| tsc --noEmit step | ❌ | ❌ | ✅ |


---

## Key Findings

### 1. Evolution pipeline is fully functional
Both FIX and DERIVE completed successfully in < 1ms wall time (excluding mock LLM latency). The pipeline correctly:
- Calls `llmClient.complete()` with the appropriate prompt
- Strips markdown fences from the response
- Writes the evolved SKILL.md to disk
- Creates a new `.skill_id` sidecar
- Upserts the new SkillRecord to SQLite with full lineage
- Deactivates the parent record on FIX

### 2. Lineage integrity
Both evolved skills have `parent_skill_ids: [ORIGINAL_SKILL_ID]` and `generation: 1`. The original is correctly deactivated after FIX, preserving the audit trail.

### 3. Content diff is tracked
The FIX record's `lineage.content_diff` contains a unified diff showing exactly which lines changed between the broken and repaired versions. This enables future reviews to understand *why* a skill changed.

### 4. Comparison with SkillForge approach

| Dimension | openspace-ts | SkillForge |
|-----------|-------------|-----------|
| Evolution trigger | Post-task analysis → `EvolutionSuggestion` | Scheduled eval runs |
| Storage | SQLite with lineage graph | File system + metadata |
| LLM coupling | Pluggable `LLMClient` interface | Direct API calls |
| Skill format | YAML frontmatter + Markdown | Markdown + JSON sidecar |
| FIX strategy | New `skill_id`, same path | Same file, version bumped |
| DERIVE strategy | New directory, new `skill_id` | Fork into variant dir |
| Lineage tracking | SQL tables + content diff | Git-based history |
| Scoring | Stats: selections/applied/completions | Benchmark eval scores |

**openspace-ts unique advantage**: The `SkillStore` records every task execution against every skill, enabling `appliedRate()`, `completionRate()`, and `effectiveRate()` computed metrics that drive autonomous evolution decisions.

**SkillForge unique advantage**: Git-based lineage means every change is cryptographically signed and recoverable. openspace-ts content diffs are stored as raw text strings in SQLite, which is less tamper-evident.

### 5. Skill quality trajectory

After one task execution where the skill partially failed:
- **Applied rate**: 100% (skill was injected and used)
- **Completion rate**: 0% (task didn't complete successfully)
- **Effective rate**: 0% (skill didn't drive task completion)

This 0% effective rate is the trigger that would, in production, automatically schedule evolution. The analyzer would call the LLM to produce `EvolutionSuggestion` objects (FIX + DERIVE), which the evolver then executes.

---

## Conclusion

The openspace-ts evolution pipeline demonstrated all three of its core properties in this experiment:

1. **Self-healing** (FIX): Broken steps are repaired in-place, with the old version preserved but deactivated.
2. **Self-expansion** (DERIVE): High-value specializations emerge from usage patterns, creating richer skill libraries over time.
3. **Full traceability**: Every evolved skill carries its complete genealogy — parent IDs, content diff, task source, generation number, and author — enabling audit, rollback, and quality analysis.

The mock experiment ran in < 100ms with zero external API calls, demonstrating that the pipeline is fully testable and CI-friendly.
