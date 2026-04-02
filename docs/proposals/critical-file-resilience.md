# Proposal: Critical File Resilience Framework

**Issue:** bradygaster/squad#732
**Author:** Flight
**Date:** 2026-03-28
**Status:** Proposal

---

## 1. Problem Statement

### What Happened

Issue #730 discovered that `.github/agents/squad.agent.md` — the file GitHub Copilot uses to discover Squad as an agent — silently disappears during CLI operations. Three distinct code paths contribute:

1. **`upgrade.ts:496-504`** — When upgrading a repo already at the current version, the agent file refresh is skipped entirely if the template source is missing. No else clause, no warning, no log entry.

   ```typescript
   // packages/squad-cli/src/cli/core/upgrade.ts, lines 496-504
   const agentSrc = path.join(templatesDir, 'squad.agent.md.template');
   if (storage.existsSync(agentSrc)) {
     storage.mkdirSync(path.dirname(agentDest), { recursive: true });
     storage.copySync(agentSrc, agentDest);
     stampVersion(agentDest, cliVersion);
     success('upgraded squad.agent.md');
     filesUpdated.push('squad.agent.md');
   }
   // ← no else — silent skip
   ```

2. **`init.ts:257-261`** — SDK init stamps the agent file's version, but silently skips the stamp if the file wasn't created by an earlier step. If the earlier step also failed silently, the file simply doesn't exist.

   ```typescript
   // packages/squad-cli/src/cli/core/init.ts, lines 257-261
   const agentPath = path.join(dest, '.github', 'agents', 'squad.agent.md');
   if (storage.existsSync(agentPath)) {
     stampVersion(agentPath, version);
   }
   // ← no else — silent skip
   ```

3. **`doctor.ts:392`** — The health check detects an empty agent file but reports `warn` instead of `fail`. An empty `squad.agent.md` is functionally identical to a missing one — Copilot can't discover the agent — yet doctor reports it as a non-critical issue.

   ```typescript
   // packages/squad-cli/src/cli/commands/doctor.ts, line ~392
   if (content.trim().length === 0) {
     return {
       name: '.github/agents/squad.agent.md',
       status: 'warn',   // ← should be 'fail'
       message: "file is empty — run 'squad upgrade' to restore it",
     };
   }
   ```

### Why It Matters

When `squad.agent.md` silently disappears, Squad stops working on any machine that clones or pulls the repo. There's no error at clone time, no warning from `squad doctor` (it says "warn"), and no indication during `squad upgrade` that something went wrong. The user's experience is: "Squad just doesn't work anymore" with no diagnostic trail.

### The Systemic Pattern: Silent Degradation

These three bugs share a root cause: **silent degradation**. The system appears healthy while critical files are missing or empty. This pattern isn't unique to `squad.agent.md` — it can occur for any file managed by the CLI where:

- A write operation is guarded by a source-existence check with no else clause
- A health check downgrades severity below the actual impact
- No post-operation validation confirms the expected outcome

The `TEMPLATE_MANIFEST` in `templates.ts` defines 33 template files, ~23 marked `overwriteOnUpgrade: true`. Any of these could silently disappear through the same pattern.

---

## 2. Architecture Principles

### 2.1 Critical File Registry

Not all files are equal. A **critical file** is one whose absence or corruption prevents Squad from functioning. The existing `TEMPLATE_MANIFEST` in `templates.ts` already categorizes files as squad-owned (`overwriteOnUpgrade: true`) vs user-owned (`overwriteOnUpgrade: false`), but it lacks an explicit criticality tier.

Proposed tiers:

| Tier | Definition | Examples | On Missing |
|------|-----------|----------|------------|
| **Critical** | Product non-functional without it | `squad.agent.md`, `squad-ci.yml` | `fail` — block operation |
| **Important** | Feature degraded without it | `casting-registry.json`, skill templates | `warn` — continue with warning |
| **Scaffolding** | Convenience, recreatable | `charter.md` template, `history.md` template | `info` — note in log |

Each critical file entry includes:

```typescript
interface CriticalFileEntry {
  path: string;                    // e.g., '.github/agents/squad.agent.md'
  templateSource: string;          // e.g., 'squad.agent.md.template'
  tier: 'critical' | 'important' | 'scaffolding';
  minSizeBytes: number;            // minimum valid size (0 = any non-empty)
  contentMarkers?: string[];       // strings that must appear (e.g., ['Squad', 'agent'])
  validate?: (content: string) => boolean;  // custom validation
}
```

### 2.2 Fail-Loud Policy

**Operations on critical files must NEVER silently skip.** Every code path that writes, copies, or modifies a critical file must have an explicit else clause:

```typescript
// ❌ Current pattern — silent degradation
if (storage.existsSync(source)) {
  storage.copySync(source, dest);
}

// ✅ Required pattern — fail-loud
if (storage.existsSync(source)) {
  storage.copySync(source, dest);
} else {
  warn(`Template source missing for critical file: ${dest}`);
  warnings.push({ file: dest, reason: 'template-source-missing' });
}
```

For `critical` tier files, missing source should be an error, not a warning. For `important` and `scaffolding` tiers, a warning suffices.

### 2.3 Post-Operation Validation

After any operation that modifies the repo structure (`init`, `upgrade`, `migrate`), validate all critical files:

```typescript
function validateCriticalFiles(projectRoot: string): ValidationResult {
  const results: FileValidation[] = [];
  for (const entry of CRITICAL_FILE_REGISTRY) {
    const fullPath = path.join(projectRoot, entry.path);
    const exists = storage.existsSync(fullPath);
    const content = exists ? storage.readSync(fullPath) : null;
    const nonEmpty = content !== null && content.trim().length > 0;
    const markersPresent = entry.contentMarkers?.every(m => content?.includes(m)) ?? true;
    const sizeOk = content !== null && Buffer.byteLength(content) >= entry.minSizeBytes;

    results.push({
      path: entry.path,
      tier: entry.tier,
      exists,
      nonEmpty,
      markersPresent,
      sizeOk,
      valid: exists && nonEmpty && markersPresent && sizeOk,
    });
  }
  return { results, allValid: results.every(r => r.valid) };
}
```

This runs as a final step in `init`, `upgrade`, and `migrate` — after all file operations complete.

### 2.4 Recovery Cascade

When post-operation validation fails for a critical file, attempt recovery before erroring:

1. **Try restore from template** — re-copy from template source
2. **Try restore from git** — `git show HEAD:<path>` to recover from last commit
3. **Error with clear message** — if both fail, surface a specific, actionable error

```typescript
async function recoverCriticalFile(entry: CriticalFileEntry, projectRoot: string): Promise<boolean> {
  const dest = path.join(projectRoot, entry.path);

  // Attempt 1: Restore from template
  const templatePath = resolveTemplatePath(entry.templateSource);
  if (templatePath && storage.existsSync(templatePath)) {
    storage.copySync(templatePath, dest);
    warn(`Recovered ${entry.path} from template`);
    return true;
  }

  // Attempt 2: Restore from git
  try {
    const content = execSync(`git show HEAD:${entry.path}`, { cwd: projectRoot });
    if (content.toString().trim().length > 0) {
      storage.writeSync(dest, content.toString());
      warn(`Recovered ${entry.path} from git history`);
      return true;
    }
  } catch { /* file not in git history */ }

  // Attempt 3: Error with actionable message
  error(`Critical file missing and unrecoverable: ${entry.path}`);
  error(`  → Reinstall Squad or manually create this file`);
  return false;
}
```

### 2.5 Invariant: Doctor Severity = Actual Impact

`squad doctor` severity must match actual user impact:

| Condition | Correct Severity | Rationale |
|-----------|-----------------|-----------|
| File missing, product broken | `fail` | User can't use Squad |
| File empty, product broken | `fail` | Functionally identical to missing |
| File exists but malformed | `warn` | May partially work |
| File missing, product works | `warn` | Degraded but functional |
| File missing, convenience only | `info` | No impact on core functionality |

The current bug (empty `squad.agent.md` → `warn`) violates this: empty agent file = Squad invisible to Copilot = product broken = `fail`.

---

## 3. Test Principles

### 3.1 Negative Path Coverage Mandate

Every function that writes a critical file must have a corresponding test for **"what happens when the source is missing?"** This is the exact class of test that would have caught all three bugs in #730.

Pattern:

```typescript
it('should warn when template source is missing during upgrade', () => {
  // Arrange: set up a valid project, then hide the template source
  removeTemplateSource('squad.agent.md.template');

  // Act: run upgrade
  const result = upgrade(projectDir, { force: false });

  // Assert: warning surfaced, not silent skip
  expect(result.warnings).toContainEqual(
    expect.objectContaining({ file: 'squad.agent.md', reason: 'template-source-missing' })
  );
});
```

### 3.2 Empty File Detection

Every test that checks "file exists" must also verify "file is non-empty." Existence without content is a false positive.

```typescript
// ❌ Insufficient — passes for empty files
expect(storage.existsSync(agentPath)).toBe(true);

// ✅ Required — catches empty files
expect(storage.existsSync(agentPath)).toBe(true);
const content = storage.readSync(agentPath);
expect(content.trim().length).toBeGreaterThan(0);
```

Consider a test utility: `expectFileNonEmpty(path)` that combines both checks.

### 3.3 Template-Missing Simulation

Create a standard test utility for temporarily hiding template files, so every test author uses the same pattern:

```typescript
function withTemplateMissing(templateName: string, fn: () => void): void {
  const templatePath = resolveTemplatePath(templateName);
  const backupPath = templatePath + '.bak';
  fs.renameSync(templatePath, backupPath);
  try {
    fn();
  } finally {
    fs.renameSync(backupPath, templatePath);
  }
}
```

### 3.4 Upgrade Round-Trip Tests

Test the full lifecycle: `init` → corrupt/delete critical file → `upgrade` → verify recovered. This catches the exact scenario from #730 where a user upgrades and the agent file doesn't come back.

```typescript
it('should recover squad.agent.md after deletion during upgrade', () => {
  // init creates the file
  init(projectDir);
  expect(storage.existsSync(agentPath)).toBe(true);

  // simulate corruption
  storage.deleteSync(agentPath);

  // upgrade should restore it
  upgrade(projectDir);
  expect(storage.existsSync(agentPath)).toBe(true);
  expect(storage.readSync(agentPath).trim().length).toBeGreaterThan(0);
});
```

### 3.5 Cross-Path Consistency

If two code paths perform the same operation (e.g., full upgrade vs version-current upgrade both refresh `squad.agent.md`), both must have identical test coverage. PR #731's tests revealed that the "version-current" path had zero coverage for the agent file refresh — while the "full upgrade" path was tested.

Rule: **For every test on the happy path, there must be a mirror test on every alternative path that touches the same files.**

---

## 4. CI Gates

### 4.1 Critical File Presence Gate

Add a CI step that runs after build and verifies all critical files exist and are non-empty. This catches regressions where a code change accidentally removes a template or breaks a copy path.

```yaml
# .github/workflows/squad-ci.yml — new job
critical-file-check:
  name: Critical File Presence
  runs-on: ubuntu-latest
  steps:
    - uses: actions/checkout@v4
    - uses: actions/setup-node@v4
      with: { node-version: 22 }
    - run: npm ci --ignore-scripts
    - run: npx squad init --ci-check /tmp/squad-test-project
    - run: node scripts/check-critical-files.js /tmp/squad-test-project
```

The `check-critical-files.js` script imports `CRITICAL_FILE_REGISTRY` and validates every entry against the scaffolded project.

### 4.2 Silent-Skip Lint Rule

A targeted code review check (or custom ESLint rule) that flags the pattern:

```
if (exists(source)) { write(dest) }  // ← no else clause on critical file path
```

This could be implemented as:
- A custom ESLint rule scanning for `existsSync` + `copySync`/`writeSync` patterns without else clauses
- A simpler grep-based CI check that flags `if.*existsSync.*\{` blocks in `upgrade.ts`, `init.ts`, and `migrate.ts` that don't have a corresponding `else`
- A code review checklist item (lowest friction, least automation)

Recommendation: Start with a grep-based check in CI. Promote to ESLint rule if the pattern recurs.

### 4.3 Template Coverage Check

Every entry in `TEMPLATE_MANIFEST` with `overwriteOnUpgrade: true` must have a corresponding "template missing" test. This is enforced by a CI script that:

1. Reads `TEMPLATE_MANIFEST` and extracts all `overwriteOnUpgrade: true` entries
2. Searches test files for a matching test name pattern (e.g., `template missing.*squad.agent.md`)
3. Fails if any entry lacks coverage

This prevents new templates from being added without negative-path tests.

### 4.4 Doctor Severity Audit

A CI test that verifies `squad doctor` reports `fail` (not `warn`) for any condition where the product can't function:

```typescript
it('should report fail for empty critical files', () => {
  // Create a project with an empty squad.agent.md
  init(projectDir);
  storage.writeSync(agentPath, '');

  const result = doctor(projectDir);
  const agentCheck = result.checks.find(c => c.name.includes('squad.agent.md'));

  expect(agentCheck.status).toBe('fail');  // NOT 'warn'
});
```

### 4.5 Integration with Existing Gates

The existing `squad-ci.yml` already has a **Source Tree Canary** (lines 147-165) and **Large Deletion Guard** (lines 167-182). The critical file presence gate extends this pattern — it validates the *output* of CLI operations, not just the source tree.

All new gates follow the existing skip-label pattern:
- `skip-critical-file-check` — bypass critical file presence gate
- Feature flag: `vars.SQUAD_CRITICAL_FILE_CHECK` (default: enabled)

---

## 5. Tiered Implementation Plan

### Tier 1 — Immediate: Make #731 Tests Pass

**Goal:** Fix the 3 specific bugs discovered in #730.

**Changes:**

| File | Change | Lines |
|------|--------|-------|
| `upgrade.ts` | Add else clause with `warn()` when `squad.agent.md.template` is missing | ~504 |
| `init.ts` | Add else clause with `warn()` when agent file doesn't exist after SDK init | ~261 |
| `doctor.ts` | Change empty-file severity from `warn` to `fail` | ~392 |

**Scope:**
- 3 surgical code changes (add else clauses + severity fix)
- PR #731's 4 failing tests should pass
- No new abstractions, no framework changes

**Estimated effort:** 1 agent session

---

### Tier 2 — Framework: Prevent Recurrence

**Goal:** Create the infrastructure that makes silent degradation structurally impossible for critical files.

**Changes:**

1. **`CriticalFileRegistry`** — Extend `TEMPLATE_MANIFEST` in `templates.ts` with a `tier` field and validation metadata. No new file needed; augment the existing `TemplateFile` interface.

2. **`validateCriticalFiles()`** — New function in a `critical-files.ts` module. Called as the final step in `init()`, `upgrade()`, and `migrate()`. Returns a `ValidationResult` with per-file pass/fail.

3. **Recovery cascade** — `recoverCriticalFile()` function implementing template-restore → git-restore → error. Invoked by `validateCriticalFiles()` when a critical-tier file fails validation.

4. **`UpgradeResult.warnings`** — Add a `warnings: Warning[]` array to the upgrade return type so callers (CLI output, tests) can inspect non-fatal issues. Same for `InitResult`.

5. **Doctor alignment** — Refactor `doctor.ts` to use `CriticalFileRegistry` for its file checks, ensuring severity is derived from the tier, not hardcoded per-check.

**Estimated effort:** 2–3 agent sessions

---

### Tier 3 — Prevention: CI Enforcement

**Goal:** Automated gates that block PRs from introducing new silent-skip patterns.

**Changes:**

1. **`check-critical-files` CI job** — New job in `squad-ci.yml` that inits a test project and validates all critical files exist and are non-empty. Follows existing gate pattern (skip label, feature flag).

2. **Silent-skip grep check** — CI script that scans `upgrade.ts`, `init.ts`, `migrate.ts` for `if (existsSync) { copy/write }` blocks without else clauses. Fails if found.

3. **Template coverage test generator** — Script that reads `TEMPLATE_MANIFEST`, identifies `overwriteOnUpgrade: true` entries, and verifies each has a "template missing" test in the test suite.

4. **Doctor severity test** — Automated test that creates broken states for each critical-tier file and verifies doctor reports `fail`, not `warn`.

**Estimated effort:** 2 agent sessions

---

## 6. Success Criteria

| Criterion | Tier | Measurable |
|-----------|------|------------|
| All #731 tests pass | 1 | CI green on PR #731 |
| No critical file can silently disappear during any CLI operation | 2 | `validateCriticalFiles()` runs after every init/upgrade/migrate |
| `squad doctor` accurately reports all broken states as `fail` | 2 | Doctor severity derived from `CriticalFileRegistry` tier |
| CI blocks PRs that introduce new silent-skip patterns | 3 | `check-critical-files` job in squad-ci.yml |
| Every `overwriteOnUpgrade: true` template has a "template missing" test | 3 | Template coverage check passes |
| Recovery cascade restores critical files from template or git | 2 | Round-trip tests (init → delete → upgrade → verify) pass |

---

## 7. Out of Scope

- **User-owned files** (`overwriteOnUpgrade: false`): team.md, routing.md, decisions.md, agent histories, identity files. These are user content — the framework doesn't overwrite or validate them.
- **Runtime behavior**: This proposal covers CLI file operations only (init, upgrade, migrate, doctor). Agent runtime behavior is a separate concern.
- **Backward compatibility with `.ai-team/`**: Migration from the legacy directory is handled by existing migration logic and is not revisited here.
- **Non-file invariants**: Config validation, schema enforcement, and other non-filesystem concerns are outside this proposal's scope.

---

## References

- **Issue #730:** Investigation of squad.agent.md silent deletion
- **PR #731:** Failing tests proving the 3 bugs
- **Issue #732:** This proposal's tracking issue
- **`templates.ts`:** `TEMPLATE_MANIFEST` — existing file registry
- **`squad-ci.yml`:** Existing CI gates (Source Tree Canary, Large Deletion Guard)
- **`docs/proposals/error-recovery.md`:** Related proposal for agent-level error recovery (complements this file-level proposal)
