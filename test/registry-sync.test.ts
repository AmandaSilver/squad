/**
 * Registry sync test — ensures .squad/repo-registry.json stays in sync
 * with its source files (routing.md, templates.ts, package.json).
 *
 * Pattern follows: test/template-sync.test.ts (regenerate + diff freshness guard)
 *
 * How it works:
 *   1. Run `scripts/generate-repo-registry.mjs` and capture its output
 *   2. Read the committed `.squad/repo-registry.json`
 *   3. Normalize the `generated` timestamp in both (replace with fixed value)
 *   4. Deep-compare — fail if they differ (someone edited a source but forgot
 *      to run `npm run registry`)
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, unlinkSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const REGISTRY_PATH = '.squad/repo-registry.json';
const GENERATOR_SCRIPT = 'scripts/generate-repo-registry.mjs';
const TIMESTAMP_PLACEHOLDER = '2000-01-01T00:00:00.000Z';

/** Read a file relative to project root. */
function readFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), 'utf-8');
}

/**
 * Normalize the `"generated"` timestamp in registry JSON so that freshly
 * generated output can be compared to the committed copy without false
 * positives from timestamp drift.
 */
function normalizeTimestamp(json: string): string {
  return json.replace(
    /"generated"\s*:\s*"[^"]*"/,
    `"generated": "${TIMESTAMP_PLACEHOLDER}"`,
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('repo-registry.json freshness (CI sync guard)', () => {
  it('committed registry matches freshly generated output', () => {
    // 1. Read the committed registry
    const committedContent = readFile(REGISTRY_PATH);

    // 2. Regenerate to a temp file (avoids dirtying the working tree)
    const tempPath = resolve(ROOT, '.squad', 'repo-registry.test-output.json');
    try {
      execSync(`node ${GENERATOR_SCRIPT} "${tempPath}"`, {
        cwd: ROOT,
        encoding: 'utf-8',
        timeout: 30_000,
      });

      // 3. Read the freshly generated registry from temp file
      const freshContent = readFileSync(tempPath, 'utf-8');

      // 4. Normalize timestamps and line endings in both
      const normalize = (s: string) =>
        normalizeTimestamp(s.replace(/\r\n/g, '\n').trim());
      const freshNormalized = normalize(freshContent);
      const committedNormalized = normalize(committedContent);

      // 5. Compare — if this fails, a source file was changed without
      //    running `npm run registry` (or `node scripts/generate-repo-registry.mjs`)
      expect(freshNormalized).toBe(committedNormalized);
    } finally {
      try { unlinkSync(tempPath); } catch { /* temp file may not exist */ }
    }
  });

  it('generator script exits with code 0', () => {
    // execSync throws on non-zero exit codes
    const output = execSync(`node ${GENERATOR_SCRIPT}`, {
      cwd: ROOT,
      encoding: 'utf-8',
      timeout: 30_000,
    });
    expect(output).toBeDefined();
  });

  it('committed registry is valid JSON', () => {
    const content = readFile(REGISTRY_PATH);
    expect(() => JSON.parse(content)).not.toThrow();
  });

  it('committed registry contains required top-level keys', () => {
    const registry = JSON.parse(readFile(REGISTRY_PATH));
    expect(registry).toHaveProperty('generated');
    expect(registry).toHaveProperty('generator');
    expect(registry).toHaveProperty('metadata');
    expect(registry).toHaveProperty('modules');
    expect(registry).toHaveProperty('criticalFiles');
    expect(registry).toHaveProperty('packages');
    expect(registry).toHaveProperty('templateFiles');
    expect(registry).toHaveProperty('criticalityTiers');
  });
});
