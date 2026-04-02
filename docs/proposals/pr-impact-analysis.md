# PRD: PR Architectural Impact Analysis

> **Status:** Proposal
> **Author:** Flight 🏗️
> **Date:** 2026-03-28
> **Related Issues:** #670 (file layout manifest), #631 (@copilot deleted 361 files), #291/#292 (doc-impact review)

---

## Problem Statement

When a PR lands, there is no automated way to answer:

- **Which architectural boundaries does this PR cross?** A change touching `packages/squad-sdk/src/runtime/` and `packages/squad-cli/src/cli/commands/` crosses the SDK/CLI package boundary — but nothing flags this.
- **Which modules does it affect, and who owns them?** The `routing.md` Module Ownership table maps 20+ directories to primary and secondary agents — but this knowledge lives in a Markdown file no tool reads.
- **What's the blast radius?** If a change to `src/config/` breaks, it could cascade through `src/cli/`, `src/runtime/`, `src/coordinator/`, and every consumer. Today, no one calculates this.
- **Does this PR introduce new inter-module dependencies?** A new `import` from `src/hooks/` into `src/marketplace/` creates a coupling edge that didn't exist before. Nobody catches this.
- **Should additional reviewers be pulled in?** If a PR touches `src/hooks/` (RETRO 🔒, primary) and `src/tools/` (EECOM 🔧, primary), both owners should review — but reviewer assignment is manual.

Today this is done entirely by human judgment reading the diff. For AI agents making changes (e.g., `@copilot`), there is **no check at all** — they don't know the boundaries they're crossing.

### The Incident That Proves This Is Needed

**Issue #631:** `@copilot` accidentally deleted 361 source files in a single PR. An impact analysis tool would have immediately flagged that PR as:
- Touching **every** module boundary in the repo
- **Critical** risk tier (>100 files changed across >10 modules)
- Requiring **Lead approval** before merge

That PR would never have been mergeable without explicit human sign-off.

---

## Solution: `squad impact` — PR Impact Report

A tool that takes a PR diff (or branch diff against base) and produces an **architectural impact report**.

### Inputs

| Input | Source | Required |
|-------|--------|----------|
| PR number | `gh pr diff <number>` | One of PR or branch |
| Branch name | `git diff <base>...<branch>` | One of PR or branch |
| Module ownership map | `routing.md` Module Ownership table | Yes (auto-detected) |
| File registry | `TEMPLATE_MANIFEST` from `templates.ts` | Optional (enriches report) |
| Package boundaries | `package.json` workspaces field | Yes (auto-detected) |
| File criticality tiers | #670 manifest (when available) | Optional (enriches risk tier) |
| CODEOWNERS | `.github/CODEOWNERS` | Optional (maps to human reviewers) |

### Outputs

A structured impact report containing:

```
╔══════════════════════════════════════════════════════════════╗
║  SQUAD IMPACT REPORT — PR #731                              ║
║  Branch: squad/731-fix-config-migration                      ║
║  Risk Tier: ██████░░░░ MEDIUM                                ║
╚══════════════════════════════════════════════════════════════╝

📦 PACKAGES AFFECTED (1 of 2)
  ├── squad-sdk   — 4 files changed
  └── squad-cli   — 0 files changed

📁 MODULES TOUCHED (3 of 20)
  ├── src/config/          — 2 files (Primary: CONTROL 👩‍💻, Secondary: EECOM 🔧)
  ├── src/runtime/         — 1 file  (Primary: GNC ⚡, Secondary: EECOM 🔧)
  └── src/coordinator/     — 1 file  (Primary: Procedures 🧠, Secondary: Flight 🏗️)

🔀 BOUNDARIES CROSSED
  ├── config → runtime     (existing dependency — OK)
  └── config → coordinator (⚠️ NEW dependency edge — review required)

💥 BLAST RADIUS
  Files changed:            4
  Direct dependents:       12 files import from changed modules
  Transitive dependents:   31 files (2 hops)
  Estimated scope:         MEDIUM (4 changed × 3 modules × 2.6 avg coupling)

👥 RECOMMENDED REVIEWERS
  ├── CONTROL 👩‍💻   — Primary owner of src/config/ (2 files changed)
  ├── GNC ⚡         — Primary owner of src/runtime/ (1 file changed)
  ├── Procedures 🧠  — Primary owner of src/coordinator/ (1 file changed)
  └── Flight 🏗️     — Secondary owner, boundary crossing detected

📊 RISK ASSESSMENT
  Files changed:           4    (low)
  Modules crossed:         3    (medium)
  New dependency edges:    1    (medium)
  Critical files touched:  0    (low)
  Package boundaries:      1    (low — SDK only)
  ─────────────────────────────
  Overall Risk Tier:       MEDIUM
```

### Risk Tier Calculation

| Tier | Criteria |
|------|----------|
| **LOW** | ≤1 module, 0 new edges, ≤5 files, no critical files |
| **MEDIUM** | 2–4 modules, ≤1 new edge, ≤20 files |
| **HIGH** | 5–8 modules, 2+ new edges, or any critical file touched |
| **CRITICAL** | >8 modules, or >50 files, or cross-package boundary with new edges |

### What #631 Would Have Looked Like

```
╔══════════════════════════════════════════════════════════════╗
║  SQUAD IMPACT REPORT — PR #631                              ║
║  Risk Tier: ██████████ CRITICAL                              ║
╚══════════════════════════════════════════════════════════════╝

📦 PACKAGES AFFECTED (2 of 2)        ← BOTH packages
📁 MODULES TOUCHED (18 of 20)        ← Nearly ALL modules
💥 BLAST RADIUS
  Files DELETED:          361         ← ⚠️ MASS DELETION DETECTED
  Files changed:          361
  Direct dependents:      ALL
  Overall Risk Tier:      CRITICAL

🚨 ALERTS
  ├── MASS DELETION: 361 files deleted (threshold: 10)
  ├── ALL MODULE BOUNDARIES CROSSED
  └── REQUIRES LEAD APPROVAL (Flight 🏗️) — auto-merge BLOCKED
```

---

## Architecture

### Where It Lives

```
packages/squad-cli/src/cli/commands/impact.ts    ← CLI command entry point
packages/squad-sdk/src/impact/                    ← Core analysis engine
  ├── index.ts                                    ← Public API
  ├── diff-parser.ts                              ← Parse git/gh diff output
  ├── module-mapper.ts                            ← Map file paths → modules → owners
  ├── dependency-graph.ts                         ← Build and query import graph
  ├── risk-scorer.ts                              ← Calculate risk tier
  └── report-formatter.ts                         ← Format output (terminal, JSON, Markdown)
```

**Why SDK, not CLI?** The analysis engine belongs in `squad-sdk` so that:
1. CI integrations can use it programmatically (`import { analyzeImpact } from '@bradygaster/squad-sdk'`)
2. The code-review agent can call it during PR review
3. Other tools (VS Code extension, GitHub Actions) can consume it

The CLI command is a thin wrapper that calls the SDK.

### Data Sources — How They Map

```
┌─────────────────────────────────┐
│  Module Ownership Map           │
│  ┌───────────────────────────┐  │
│  │ routing.md                │──┤── .squad/routing.md "Module Ownership" table
│  │ Module Ownership table    │  │   Parsed: regex match on markdown table rows
│  └───────────────────────────┘  │   Format: | src/config/ | CONTROL | EECOM |
│  ┌───────────────────────────┐  │
│  │ TEMPLATE_MANIFEST         │──┤── packages/squad-cli/src/cli/core/templates.ts
│  │ File-level ownership      │  │   Parsed: import + iterate TemplateEntry[]
│  └───────────────────────────┘  │   Format: { destPath, owner, overwriteOnUpgrade }
│  ┌───────────────────────────┐  │
│  │ package.json workspaces   │──┤── Root package.json "workspaces" field
│  │ Package boundaries        │  │   Parsed: JSON parse + glob resolution
│  └───────────────────────────┘  │   Format: ["packages/*"]
│  ┌───────────────────────────┐  │
│  │ tsconfig.json references  │──┤── Root tsconfig.json "references" field
│  │ TypeScript project refs   │  │   Parsed: JSON parse
│  └───────────────────────────┘  │   Format: [{ "path": "packages/squad-sdk" }]
│  ┌───────────────────────────┐  │
│  │ .github/CODEOWNERS        │──┤── Standard GitHub CODEOWNERS (if exists)
│  │ Human reviewer mapping    │  │   Parsed: line-by-line path→@user mapping
│  └───────────────────────────┘  │
│  ┌───────────────────────────┐  │
│  │ #670 File Manifest        │──┤── Future: .squad/manifest.json or similar
│  │ Criticality tiers         │  │   Parsed: JSON with tier: "critical" | "standard"
│  └───────────────────────────┘  │
└─────────────────────────────────┘
```

### How It Works for Non-Squad Repos

The tool must degrade gracefully for repos that don't use Squad:

| Data Source | Squad Repo | Non-Squad Repo |
|------------|------------|----------------|
| `routing.md` | ✅ Full module→agent mapping | ❌ Skip — no agent ownership |
| `TEMPLATE_MANIFEST` | ✅ File-level ownership | ❌ Skip — not available |
| `package.json` workspaces | ✅ Package boundaries | ✅ Works if monorepo |
| `tsconfig.json` references | ✅ TS project boundaries | ✅ Works if TypeScript |
| `.github/CODEOWNERS` | ✅ Human reviewer mapping | ✅ Works for any GitHub repo |
| Directory heuristics | ✅ `src/*/` as module boundary | ✅ Fallback — infer modules from top-level dirs |

**Minimum viable analysis** (any git repo): Parse diff → group changed files by top-level directory → count boundary crossings → estimate risk.

**Rich analysis** (Squad repo): All of the above + agent ownership mapping + recommended reviewers + TEMPLATE_MANIFEST criticality.

### Integration with Existing Systems

**Code Review Agent:** The `code-review` agent type (defined in the Squad framework) should call `analyzeImpact()` as part of its review workflow. If impact is HIGH or CRITICAL, the review should flag it explicitly.

**CI Gate (Phase 3):** A GitHub Action that runs `squad impact` on every PR and:
- Posts the impact report as a PR comment
- Sets a `squad/impact` status check (pass/warn/fail based on tier)
- Auto-requests reviewers based on module ownership
- Blocks merge for CRITICAL PRs without Lead approval

**Routing Integration:** The coordinator can use impact data when routing work — if a task will cross multiple module boundaries, it should be routed to Flight for architectural review rather than directly to a domain agent.

---

## Implementation Phases

### Phase 1: Static Diff Analysis (MVP)

**Goal:** Map changed files to module owners, report boundaries crossed, calculate basic risk tier.

**Scope:**
- `squad impact <PR#>` CLI command
- `squad impact --branch <name>` for local branch diff
- Parse `gh pr diff` or `git diff` output
- Build module ownership map from:
  - `routing.md` Module Ownership table (20 entries)
  - `package.json` workspaces (2 packages)
  - `tsconfig.json` references (2 project refs)
  - `.github/CODEOWNERS` (if present)
- Map each changed file to its owning module(s) and agent(s)
- Detect boundary crossings (file in module A imports from module B)
- Calculate risk tier from static signals (file count, module count, deletion count)
- Output: terminal report (colored), JSON (`--json`), Markdown (`--markdown`)

**Key Functions:**

```typescript
// packages/squad-sdk/src/impact/index.ts
export interface ImpactReport {
  pr?: number;
  branch?: string;
  base: string;
  riskTier: 'low' | 'medium' | 'high' | 'critical';
  packagesAffected: PackageImpact[];
  modulesTouched: ModuleImpact[];
  boundariesCrossed: BoundaryCrossing[];
  recommendedReviewers: ReviewerRecommendation[];
  alerts: Alert[];
  stats: {
    filesChanged: number;
    filesAdded: number;
    filesDeleted: number;
    filesModified: number;
    modulesChanged: number;
    newDependencyEdges: number;
  };
}

export interface ModuleImpact {
  path: string;              // e.g., "src/config/"
  primaryOwner: string;      // e.g., "CONTROL"
  secondaryOwner?: string;   // e.g., "EECOM"
  filesChanged: number;
  fileList: string[];
}

export interface BoundaryCrossing {
  from: string;              // source module
  to: string;                // target module
  isNew: boolean;            // true = dependency didn't exist before
  files: string[];           // files involved
}

export async function analyzeImpact(options: {
  pr?: number;
  branch?: string;
  base?: string;
  repoRoot?: string;
}): Promise<ImpactReport>;
```

**Files to Create/Modify:**

| File | Action | Owner |
|------|--------|-------|
| `packages/squad-sdk/src/impact/index.ts` | Create | EECOM 🔧 |
| `packages/squad-sdk/src/impact/diff-parser.ts` | Create | EECOM 🔧 |
| `packages/squad-sdk/src/impact/module-mapper.ts` | Create | EECOM 🔧 |
| `packages/squad-sdk/src/impact/risk-scorer.ts` | Create | EECOM 🔧 |
| `packages/squad-sdk/src/impact/report-formatter.ts` | Create | EECOM 🔧 |
| `packages/squad-cli/src/cli/commands/impact.ts` | Create | EECOM 🔧 |
| `packages/squad-sdk/src/index.ts` | Modify — add export | CONTROL 👩‍💻 |
| `test/impact/` | Create — full test suite | FIDO 🧪 |

**Estimated effort:** 2–3 sessions for EECOM + FIDO.

---

### Phase 2: Import Graph Analysis

**Goal:** Trace which modules depend on changed code, calculate true blast radius.

**Scope:**
- Build import/require graph for the repo (TypeScript `import` statements + `require()`)
- For each changed file, walk the graph to find:
  - **Direct dependents:** files that import the changed file
  - **Transitive dependents:** files that import the direct dependents (up to N hops, configurable)
- Detect **new dependency edges:** imports in the diff that didn't exist in the base branch
- Enhanced blast radius formula: `files_changed × import_depth × module_coupling_factor`
- Cache the import graph (invalidate on file change) for performance

**Key Functions:**

```typescript
// packages/squad-sdk/src/impact/dependency-graph.ts
export interface DependencyGraph {
  nodes: Map<string, FileNode>;
  edges: Map<string, Set<string>>;  // file → files that import it
}

export interface FileNode {
  path: string;
  module: string;
  imports: string[];
  importedBy: string[];
}

export async function buildDependencyGraph(
  repoRoot: string,
  options?: { include?: string[]; exclude?: string[] }
): Promise<DependencyGraph>;

export function getBlastRadius(
  graph: DependencyGraph,
  changedFiles: string[],
  maxHops?: number
): BlastRadius;

export function detectNewEdges(
  baseDiff: string,
  graph: DependencyGraph
): BoundaryCrossing[];
```

**Performance considerations:**
- Import graph for Squad (currently ~200 source files) builds in <2 seconds
- For large repos (>10k files), use incremental build — only re-scan changed directories
- Cache graph to `.squad/.cache/import-graph.json` (gitignored)

**Estimated effort:** 2 sessions for EECOM + GNC (performance).

---

### Phase 3: CI Integration & Automation

**Goal:** Automated reviewer routing, merge gating, PR commenting.

**Scope:**
- **GitHub Action:** `squad-impact.yml` workflow triggered on `pull_request`
  - Runs `squad impact --pr ${{ github.event.pull_request.number }} --json`
  - Posts impact report as PR comment (updates on push, doesn't spam)
  - Sets `squad/impact` commit status check
- **Auto-reviewer assignment:**
  - Map module owners from `routing.md` to GitHub usernames (via `.squad/team.md` or CODEOWNERS)
  - Call `gh pr edit --add-reviewer <users>` for all primary owners of touched modules
- **Merge gating:**
  - LOW: Auto-approve impact check
  - MEDIUM: Warning comment, no block
  - HIGH: Require at least one reviewer from each touched module's primary owner
  - CRITICAL: Block merge, require Lead (Flight) approval
- **CODEOWNERS generation:** `squad impact --generate-codeowners` — auto-generate `.github/CODEOWNERS` from `routing.md` Module Ownership table
- **Mass deletion alert:** Special handling for PRs that delete >10 files — always CRITICAL tier, always require Lead

**Workflow Template:**

```yaml
# .github/workflows/squad-impact.yml
name: Squad Impact Analysis
on:
  pull_request:
    types: [opened, synchronize, reopened]

jobs:
  impact:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0  # Full history for accurate diff
      - uses: actions/setup-node@v4
        with:
          node-version: '22'
      - run: npm install -g @bradygaster/squad-cli
      - run: squad impact --pr ${{ github.event.pull_request.number }} --json > impact.json
      - run: squad impact --pr ${{ github.event.pull_request.number }} --markdown > impact.md
      - name: Post impact report
        uses: actions/github-script@v7
        with:
          script: |
            const fs = require('fs');
            const report = fs.readFileSync('impact.md', 'utf8');
            // Find existing comment or create new one
            // ...
      - name: Set status check
        # Set commit status based on risk tier
```

**Estimated effort:** 2 sessions for Booster (CI) + EECOM (action wiring).

---

## Open Questions

1. **Agent → GitHub user mapping:** `routing.md` maps modules to agent names (CONTROL, EECOM). For reviewer assignment in Phase 3, we need a mapping from agent names to GitHub usernames. Options:
   - Add a column to `team.md` member table: `| CONTROL | TypeScript Engineer | ... | @github-user |`
   - Use CODEOWNERS as the source of truth for human reviewers
   - Generate CODEOWNERS from routing.md + a username map

2. **Import graph scope:** Should we only analyze TypeScript imports, or also handle:
   - `require()` calls (CJS compat)
   - Dynamic `import()` expressions
   - JSON imports (`import config from './config.json'`)
   - CSS/asset imports (for non-Squad repos using bundlers)

3. **Threshold tuning:** The risk tier thresholds (5 files for LOW, 20 for MEDIUM, etc.) are initial guesses. Should we make them configurable in `squad.config.ts`?

4. **Integration with #670:** When the file layout manifest from #670 lands, it will provide file criticality tiers. The `risk-scorer.ts` should accept an optional manifest and boost the risk tier when critical files are touched. Design the interface now so #670 can plug in without refactoring.

---

## Risks and Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| Import graph is slow on large repos | Phase 2 unusable for big monorepos | Incremental build + caching + configurable depth limit |
| `routing.md` parsing breaks on format changes | Module mapping fails silently | Schema validation + fallback to directory heuristics |
| False positives annoy developers | Impact reports ignored | Tunable thresholds in `squad.config.ts` + "snooze" per-module |
| Mass deletion heuristic too aggressive | Legitimate refactors blocked | Allow `squad impact --allow-mass-deletion` override flag |
| Non-Squad repos get poor reports | Adoption barrier for generic use | Ensure minimum viable analysis works with just `package.json` + directory structure |

---

## Success Metrics

- **Phase 1:** `squad impact` runs successfully on 100% of PRs in bradygaster/squad
- **Phase 2:** Blast radius estimate matches actual breakage in ≥80% of cases (validated against test suite)
- **Phase 3:** CRITICAL PRs require Lead approval before merge; reviewer assignment matches routing.md ownership

---

## References

- **#670** — File layout manifest (provides file→module registry this builds on)
- **#631** — @copilot deleted 361 files (the incident that proves this is needed)
- **#291 / #292** — Doc-impact review (narrow precursor — only docs, not architecture)
- **`routing.md`** — Module Ownership table (20 entries mapping directories to agents)
- **`TEMPLATE_MANIFEST`** — 30 file entries with ownership flags in `templates.ts`
- **`package.json`** — Workspace configuration defining `packages/*` boundary
- **`tsconfig.json`** — Project references defining SDK/CLI build boundary
- **`docs/proposals/critical-file-resilience.md`** — Related PRD for file criticality tiers
