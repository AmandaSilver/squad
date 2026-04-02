/**
 * Tests for scripts/registry-query.mjs — the shared query & analysis layer.
 *
 * Uses real .squad/repo-registry.json as fixture data (committed, deterministic).
 * Covers: single file resolution, batch analysis, risk tier computation,
 * owner aggregation, edge cases, and empty/missing input handling.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

// Dynamic import because the module is .mjs (ESM)
let loadRegistry: any;
let resolveFile: any;
let analyzeFiles: any;
let computeRiskTier: any;
let getInvolvedOwners: any;
let registry: any;

beforeAll(async () => {
  const mod = await import('../scripts/registry-query.mjs');
  loadRegistry = mod.loadRegistry;
  resolveFile = mod.resolveFile;
  analyzeFiles = mod.analyzeFiles;
  computeRiskTier = mod.computeRiskTier;
  getInvolvedOwners = mod.getInvolvedOwners;

  registry = loadRegistry(join(ROOT, '.squad', 'repo-registry.json'));
});

// ============================================================================
// loadRegistry
// ============================================================================
describe('loadRegistry', () => {
  it('loads and parses registry from default path', () => {
    expect(registry).toBeDefined();
    expect(registry.modules).toBeDefined();
    expect(registry.criticalFiles).toBeDefined();
    expect(registry.packages).toBeDefined();
    expect(registry.templateFiles).toBeDefined();
  });

  it('throws on missing registry file', () => {
    expect(() => loadRegistry('/nonexistent/path.json')).toThrow();
  });
});

// ============================================================================
// resolveFile — single file resolution
// ============================================================================
describe('resolveFile', () => {
  it('resolves source file in a known module', () => {
    const result = resolveFile('src/adapter/openai/chat.ts', registry);
    expect(result.module).toBe('src/adapter/');
    expect(result.primaryOwner).toBe('EECOM');
    expect(result.secondaryOwner).toBe('CAPCOM');
    expect(result.package).toBe('squad-sdk');
    expect(result.tier).toBe('medium');
    expect(result.impactScore).toBe(2);
    expect(result.isTemplate).toBe(false);
  });

  it('resolves nested module with longest-prefix match', () => {
    // src/cli/shell/components/ should match before src/cli/shell/ or src/cli/
    const result = resolveFile('src/cli/shell/components/StatusBar.tsx', registry);
    expect(result.module).toBe('src/cli/shell/components/');
    expect(result.primaryOwner).toBe('DSKY');
    expect(result.secondaryOwner).toBe('VOX');
  });

  it('resolves src/cli/shell/ files to VOX (not DSKY)', () => {
    const result = resolveFile('src/cli/shell/index.ts', registry);
    expect(result.module).toBe('src/cli/shell/');
    expect(result.primaryOwner).toBe('VOX');
  });

  it('resolves src/cli/ files to EECOM', () => {
    const result = resolveFile('src/cli/commands/spawn.ts', registry);
    expect(result.module).toBe('src/cli/');
    expect(result.primaryOwner).toBe('EECOM');
  });

  it('resolves critical non-module file (.github/workflows)', () => {
    const result = resolveFile('.github/workflows/squad-ci.yml', registry);
    expect(result.tier).toBe('critical');
    expect(result.impactScore).toBe(10);
    expect(result.isTemplate).toBe(true);
  });

  it('resolves template file with high tier', () => {
    const result = resolveFile('.squad/roster.md', registry);
    expect(result.isTemplate).toBe(true);
    expect(result.tier).toBe('high');
    expect(result.impactScore).toBe(5);
  });

  it('resolves unknown file to tier=unknown, impactScore=0', () => {
    const result = resolveFile('README.md', registry);
    expect(result.tier).toBe('unknown');
    expect(result.impactScore).toBe(0);
    expect(result.module).toBeNull();
    expect(result.primaryOwner).toBeNull();
    expect(result.isTemplate).toBe(false);
  });

  it('resolves package.json as critical (convention source)', () => {
    const result = resolveFile('package.json', registry);
    expect(result.tier).toBe('critical');
    expect(result.impactScore).toBe(10);
  });

  it('handles files with package prefix (packages/squad-sdk/...)', () => {
    const result = resolveFile('packages/squad-sdk/src/adapter/client.ts', registry);
    expect(result.module).toBe('src/adapter/');
    expect(result.package).toBe('squad-sdk');
    expect(result.primaryOwner).toBe('EECOM');
  });

  it('normalizes backslashes to forward slashes', () => {
    const result = resolveFile('src\\adapter\\openai\\chat.ts', registry);
    expect(result.module).toBe('src/adapter/');
    expect(result.primaryOwner).toBe('EECOM');
  });

  it('strips leading ./ from paths', () => {
    const result = resolveFile('./src/casting/engine.ts', registry);
    expect(result.module).toBe('src/casting/');
    expect(result.primaryOwner).toBe('EECOM');
  });
});

// ============================================================================
// analyzeFiles — batch analysis
// ============================================================================
describe('analyzeFiles', () => {
  it('produces correct aggregates for a single-module change', () => {
    const files = [
      'src/adapter/openai/chat.ts',
      'src/adapter/openai/completions.ts',
      'src/adapter/client.ts',
    ];
    const result = analyzeFiles(files, registry);

    expect(result.summary.totalFiles).toBe(3);
    expect(result.summary.moduleCount).toBe(1);
    expect(result.summary.modulesTouched).toContain('src/adapter/');
    expect(result.summary.boundariesCrossed).toBe(0);
    expect(result.summary.tierDistribution.medium).toBe(3);
  });

  it('detects cross-module changes', () => {
    const files = [
      'src/adapter/client.ts',
      'src/casting/engine.ts',
      'src/cli/commands/spawn.ts',
    ];
    const result = analyzeFiles(files, registry);

    expect(result.summary.moduleCount).toBe(3);
    expect(result.summary.modulesTouched).toEqual(
      expect.arrayContaining(['src/adapter/', 'src/casting/', 'src/cli/']),
    );
  });

  it('detects cross-package boundary crossing', () => {
    const files = [
      'src/adapter/client.ts',    // squad-sdk
      'src/cli/commands/spawn.ts', // squad-cli
    ];
    const result = analyzeFiles(files, registry);

    expect(result.summary.packageCount).toBe(2);
    expect(result.summary.boundariesCrossed).toBeGreaterThan(0);
  });

  it('tracks critical files touched', () => {
    const files = [
      '.github/workflows/squad-ci.yml',
      'src/adapter/client.ts',
    ];
    const result = analyzeFiles(files, registry);

    expect(result.summary.criticalFilesTouched).toContain(
      '.github/workflows/squad-ci.yml',
    );
  });

  it('tracks template files touched', () => {
    const files = ['.squad/roster.md', '.squad/charter.md'];
    const result = analyzeFiles(files, registry);

    expect(result.summary.templateFilesTouched).toHaveLength(2);
    expect(result.summary.templateFilesTouched).toContain('.squad/roster.md');
  });

  it('builds moduleDetails with file lists and maxTier', () => {
    const files = ['src/adapter/client.ts', 'src/casting/engine.ts'];
    const result = analyzeFiles(files, registry);

    expect(result.moduleDetails['src/adapter/']).toBeDefined();
    expect(result.moduleDetails['src/adapter/'].files).toContain(
      'src/adapter/client.ts',
    );
    expect(result.moduleDetails['src/adapter/'].primaryOwner).toBe('EECOM');
  });

  it('includes both primary and secondary owners in ownersTouched', () => {
    const files = ['src/adapter/client.ts']; // EECOM primary, CAPCOM secondary
    const result = analyzeFiles(files, registry);

    expect(result.summary.ownersTouched).toContain('EECOM');
    expect(result.summary.ownersTouched).toContain('CAPCOM');
  });

  it('handles empty file list gracefully', () => {
    const result = analyzeFiles([], registry);

    expect(result.summary.totalFiles).toBe(0);
    expect(result.summary.moduleCount).toBe(0);
    expect(result.summary.totalImpactScore).toBe(0);
    expect(result.files).toEqual([]);
  });

  it('sums impact scores correctly', () => {
    const files = [
      '.github/workflows/squad-ci.yml',  // critical = 10
      '.squad/roster.md',                 // high = 5
      'src/adapter/client.ts',            // medium = 2
    ];
    const result = analyzeFiles(files, registry);

    expect(result.summary.totalImpactScore).toBe(17);
  });
});

// ============================================================================
// computeRiskTier
// ============================================================================
describe('computeRiskTier', () => {
  it('returns LOW for ≤1 module, ≤5 files, no critical', () => {
    const analysis = analyzeFiles(
      ['src/adapter/client.ts', 'src/adapter/openai/chat.ts'],
      registry,
    );
    const risk = computeRiskTier(analysis);

    expect(risk.tier).toBe('LOW');
    expect(risk.reasons.length).toBeGreaterThan(0);
  });

  it('returns MEDIUM for 2-4 modules', () => {
    const analysis = analyzeFiles(
      [
        'src/adapter/client.ts',
        'src/casting/engine.ts',
        'src/cli/commands/spawn.ts',
      ],
      registry,
    );
    const risk = computeRiskTier(analysis);

    expect(risk.tier).toBe('MEDIUM');
  });

  it('returns MEDIUM for 6-20 files', () => {
    const files = Array.from({ length: 7 }, (_, i) => `src/adapter/file${i}.ts`);
    const analysis = analyzeFiles(files, registry);
    const risk = computeRiskTier(analysis);

    expect(risk.tier).toBe('MEDIUM');
  });

  it('returns HIGH when critical files touched', () => {
    const analysis = analyzeFiles(
      ['.github/workflows/squad-ci.yml', 'src/adapter/client.ts'],
      registry,
    );
    const risk = computeRiskTier(analysis);

    expect(risk.tier).toBe('HIGH');
  });

  it('returns HIGH for 21-50 files', () => {
    const files = Array.from({ length: 25 }, (_, i) => `src/adapter/file${i}.ts`);
    const analysis = analyzeFiles(files, registry);
    const risk = computeRiskTier(analysis);

    expect(risk.tier).toBe('HIGH');
  });

  it('returns CRITICAL for >50 files', () => {
    const files = Array.from({ length: 55 }, (_, i) => `src/adapter/file${i}.ts`);
    const analysis = analyzeFiles(files, registry);
    const risk = computeRiskTier(analysis);

    expect(risk.tier).toBe('CRITICAL');
  });

  it('returns CRITICAL for >10 deletions', () => {
    const analysis = analyzeFiles(['src/adapter/client.ts'], registry);
    const risk = computeRiskTier(analysis, { added: 0, modified: 0, deleted: 15 });

    expect(risk.tier).toBe('CRITICAL');
    expect(risk.reasons.some((r: string) => r.includes('deleted'))).toBe(true);
  });

  it('returns CRITICAL for >8 modules', () => {
    // Touch 9 different modules
    const files = [
      'src/adapter/client.ts',
      'src/agents/base.ts',
      'src/build/index.ts',
      'src/casting/engine.ts',
      'src/cli/commands/spawn.ts',
      'src/client/index.ts',
      'src/config/init.ts',
      'src/coordinator/main.ts',
      'src/hooks/post.ts',
    ];
    const analysis = analyzeFiles(files, registry);
    const risk = computeRiskTier(analysis);

    expect(risk.tier).toBe('CRITICAL');
  });
});

// ============================================================================
// getInvolvedOwners
// ============================================================================
describe('getInvolvedOwners', () => {
  it('returns deduplicated owners with roles and module counts', () => {
    const analysis = analyzeFiles(
      ['src/adapter/client.ts', 'src/casting/engine.ts'],
      registry,
    );
    const owners = getInvolvedOwners(analysis);

    expect(owners.length).toBeGreaterThan(0);
    // EECOM is primary for both adapter and casting
    const eecom = owners.find(
      (o: any) => o.owner === 'EECOM' && o.role === 'primary',
    );
    expect(eecom).toBeDefined();
    expect(eecom.modulesTouched.length).toBe(2);
  });

  it('includes secondary owners', () => {
    const analysis = analyzeFiles(['src/adapter/client.ts'], registry);
    const owners = getInvolvedOwners(analysis);

    const capcom = owners.find(
      (o: any) => o.owner === 'CAPCOM' && o.role === 'secondary',
    );
    expect(capcom).toBeDefined();
  });

  it('ranks owners by module count (most first)', () => {
    const analysis = analyzeFiles(
      [
        'src/adapter/client.ts',     // EECOM primary
        'src/casting/engine.ts',     // EECOM primary
        'src/tools/runner.ts',       // EECOM primary
        'src/coordinator/main.ts',   // Procedures primary
      ],
      registry,
    );
    const owners = getInvolvedOwners(analysis);

    // EECOM (3 modules as primary) should rank above Procedures (1 module as primary)
    const eecomIdx = owners.findIndex(
      (o: any) => o.owner === 'EECOM' && o.role === 'primary',
    );
    const procIdx = owners.findIndex(
      (o: any) => o.owner === 'Procedures' && o.role === 'primary',
    );
    expect(eecomIdx).toBeLessThan(procIdx);
  });

  it('returns empty array for empty analysis', () => {
    const analysis = analyzeFiles([], registry);
    const owners = getInvolvedOwners(analysis);

    expect(owners).toEqual([]);
  });
});
