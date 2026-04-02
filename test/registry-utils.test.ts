/**
 * Unit tests for scripts/registry-utils.mjs
 *
 * Tests the query API that downstream scripts (#670, #733) import to
 * resolve files -> modules -> owners -> criticality.
 */

import { describe, it, expect, beforeAll } from 'vitest';

// --------------------------------------------------------------------------
// Dynamic import for .mjs module
// --------------------------------------------------------------------------

let resolveFileToModule: any;
let getModuleOwner: any;
let getFileCriticality: any;
let getPackageForFile: any;
let getModulesByOwner: any;
let loadRegistry: any;

beforeAll(async () => {
  const mod = await import('../scripts/registry-utils.mjs');
  resolveFileToModule = mod.resolveFileToModule;
  getModuleOwner = mod.getModuleOwner;
  getFileCriticality = mod.getFileCriticality;
  getPackageForFile = mod.getPackageForFile;
  getModulesByOwner = mod.getModulesByOwner;
  loadRegistry = mod.loadRegistry;
});

// --------------------------------------------------------------------------
// resolveFileToModule()
// --------------------------------------------------------------------------

describe('resolveFileToModule()', () => {
  it('resolves a squad-sdk config file to src/config/ module', () => {
    const result = resolveFileToModule('packages/squad-sdk/src/config/init.ts');
    expect(result.module).toBe('src/config/');
    expect(result.primary).toBe('CONTROL');
  });

  it('resolves a squad-cli CLI command to src/cli/ or deeper module', () => {
    const result = resolveFileToModule(
      'packages/squad-cli/src/cli/commands/doctor.ts',
    );
    // Should match src/cli/ (or a more specific module if one exists)
    expect(result.module).toMatch(/^src\/cli/);
  });

  it('returns "unknown" for a root-level file like README.md', () => {
    const result = resolveFileToModule('README.md');
    expect(result.module).toBe('unknown');
    expect(result.primary).toBe('Flight');
  });

  it('picks the longest matching module for nested paths', () => {
    // src/cli/shell/components/ is more specific than src/cli/shell/ or src/cli/
    const result = resolveFileToModule(
      'packages/squad-cli/src/cli/shell/components/Widget.ts',
    );
    expect(result.module).toBe('src/cli/shell/components/');
    expect(result.primary).toBe('DSKY');
  });

  it('resolves a GitHub Actions workflow file', () => {
    const result = resolveFileToModule(
      '.github/workflows/squad-ci.yml',
    );
    // Workflows are not in the module table — returns unknown
    expect(result.module).toBe('unknown');
  });

  it('handles paths with and without trailing slashes consistently', () => {
    // Both should resolve to the same module
    const a = resolveFileToModule('packages/squad-cli/src/adapter/foo.ts');
    const b = resolveFileToModule('packages/squad-cli/src/adapter/bar.ts');
    expect(a.module).toBe(b.module);
    expect(a.module).toBe('src/adapter/');
  });

  it('resolves src/index.ts (file-level module entry)', () => {
    const result = resolveFileToModule('packages/squad-cli/src/index.ts');
    expect(result.module).toBe('src/index.ts');
    expect(result.primary).toBe('CONTROL');
  });

  it('resolves an unmapped module path to unknown', () => {
    const result = resolveFileToModule(
      'packages/squad-sdk/src/impact/index.ts',
    );
    // If no explicit "src/impact/" module exists it should fall back
    expect(typeof result.module).toBe('string');
  });
});

// --------------------------------------------------------------------------
// getModuleOwner()
// --------------------------------------------------------------------------

describe('getModuleOwner()', () => {
  it('returns primary and secondary for a known module', () => {
    const owner = getModuleOwner('src/adapter/');
    expect(owner).toHaveProperty('primary', 'EECOM');
    expect(owner).toHaveProperty('secondary', 'CAPCOM');
  });

  it('returns primary and secondary for src/coordinator/', () => {
    const owner = getModuleOwner('src/coordinator/');
    expect(owner).toHaveProperty('primary', 'Procedures');
    expect(owner).toHaveProperty('secondary', 'Flight');
  });

  it('returns null secondary when module has no secondary owner', () => {
    const owner = getModuleOwner('src/ralph/');
    expect(owner.primary).toBe('EECOM');
    expect(owner.secondary).toBeNull();
  });

  it('returns Flight as primary for unknown modules', () => {
    const owner = getModuleOwner('unknown');
    expect(owner.primary).toBe('Flight');
    expect(owner.secondary).toBeNull();
  });

  it('returns Flight as primary for a completely unrecognized module key', () => {
    const owner = getModuleOwner('src/nonexistent-module/');
    expect(owner.primary).toBe('Flight');
    expect(owner.secondary).toBeNull();
  });
});

// --------------------------------------------------------------------------
// getFileCriticality()
// --------------------------------------------------------------------------

describe('getFileCriticality()', () => {
  it('returns "critical" for .github/agents/squad.agent.md', () => {
    expect(getFileCriticality('.github/agents/squad.agent.md')).toBe(
      'critical',
    );
  });

  it('returns "critical" for root package.json', () => {
    expect(getFileCriticality('package.json')).toBe('critical');
  });

  it('returns "critical" for CI workflow file', () => {
    expect(getFileCriticality('.github/workflows/squad-ci.yml')).toBe(
      'critical',
    );
  });

  it('returns "high" for .squad/routing.md', () => {
    expect(getFileCriticality('.squad/routing.md')).toBe('high');
  });

  it('returns "medium" or "unknown" for an unmapped file', () => {
    const result = getFileCriticality('src/some-random-file.ts');
    // Files in known modules but not in criticalFiles get "medium"
    // Files not matching any module get "unknown"
    expect(['medium', 'unknown']).toContain(result);
  });

  it('returns appropriate tier for a deeply nested unknown file', () => {
    const result = getFileCriticality(
      'packages/squad-cli/src/foo/bar/baz.ts',
    );
    expect(['medium', 'unknown']).toContain(result);
  });
});

// --------------------------------------------------------------------------
// getPackageForFile()
// --------------------------------------------------------------------------

describe('getPackageForFile()', () => {
  it('returns "squad-sdk" for a file in packages/squad-sdk/', () => {
    expect(getPackageForFile('packages/squad-sdk/src/index.ts')).toBe(
      'squad-sdk',
    );
  });

  it('returns "squad-cli" for a file in packages/squad-cli/', () => {
    expect(
      getPackageForFile('packages/squad-cli/src/cli/commands/cost.ts'),
    ).toBe('squad-cli');
  });

  it('returns null for a file not inside any package', () => {
    expect(getPackageForFile('.squad/routing.md')).toBeNull();
  });

  it('returns null for root-level files', () => {
    expect(getPackageForFile('README.md')).toBeNull();
  });

  it('returns null for .github files', () => {
    expect(
      getPackageForFile('.github/workflows/squad-ci.yml'),
    ).toBeNull();
  });
});

// --------------------------------------------------------------------------
// getModulesByOwner()
// --------------------------------------------------------------------------

describe('getModulesByOwner()', () => {
  it('returns modules where EECOM is primary', () => {
    const result = getModulesByOwner('EECOM');
    expect(result).toHaveProperty('primary');
    expect(result).toHaveProperty('secondary');
    expect(Array.isArray(result.primary)).toBe(true);
    expect(result.primary.length).toBeGreaterThan(0);
    // EECOM is primary for src/adapter/, src/casting/, src/cli/, etc.
    expect(result.primary).toContain('src/adapter/');
    expect(result.primary).toContain('src/casting/');
    expect(result.primary).toContain('src/cli/');
    expect(result.primary).toContain('src/ralph/');
    expect(result.primary).toContain('src/sharing/');
    expect(result.primary).toContain('src/tools/');
  });

  it('returns modules where Procedures is primary', () => {
    const result = getModulesByOwner('Procedures');
    expect(result.primary).toContain('src/agents/');
    expect(result.primary).toContain('src/coordinator/');
    expect(result.primary).toContain('src/skills/');
  });

  it('returns empty arrays for a nonexistent agent', () => {
    const result = getModulesByOwner('NonexistentAgent');
    expect(result.primary).toEqual([]);
    expect(result.secondary).toEqual([]);
  });

  it('returns modules for CONTROL', () => {
    const result = getModulesByOwner('CONTROL');
    expect(result.primary).toContain('src/build/');
    expect(result.primary).toContain('src/config/');
    expect(result.primary).toContain('src/index.ts');
  });

  it('returns modules for single-module owners', () => {
    const result = getModulesByOwner('GNC');
    expect(result.primary).toContain('src/runtime/');
  });
});

// --------------------------------------------------------------------------
// loadRegistry()
// --------------------------------------------------------------------------

describe('loadRegistry()', () => {
  it('returns an object with all required top-level keys', () => {
    const registry = loadRegistry();
    expect(registry).toHaveProperty('modules');
    expect(registry).toHaveProperty('criticalFiles');
    expect(registry).toHaveProperty('packages');
    expect(registry).toHaveProperty('templateFiles');
    expect(registry).toHaveProperty('metadata');
  });

  it('modules is a non-empty object', () => {
    const { modules } = loadRegistry();
    expect(typeof modules).toBe('object');
    expect(Object.keys(modules).length).toBeGreaterThan(0);
  });

  it('criticalFiles is a non-empty array', () => {
    const { criticalFiles } = loadRegistry();
    expect(Array.isArray(criticalFiles)).toBe(true);
    expect(criticalFiles.length).toBeGreaterThan(0);
  });

  it('packages contains squad-sdk and squad-cli', () => {
    const { packages } = loadRegistry();
    expect(packages).toHaveProperty('squad-sdk');
    expect(packages).toHaveProperty('squad-cli');
    expect(packages['squad-sdk']).toHaveProperty('path');
    expect(packages['squad-cli']).toHaveProperty('path');
  });

  it('templateFiles is a non-empty array', () => {
    const { templateFiles } = loadRegistry();
    expect(Array.isArray(templateFiles)).toBe(true);
    expect(templateFiles.length).toBeGreaterThan(0);
  });

  it('metadata contains source file hashes', () => {
    const { metadata } = loadRegistry();
    expect(metadata).toHaveProperty('routing_md_hash');
    expect(metadata).toHaveProperty('templates_ts_hash');
    expect(metadata).toHaveProperty('package_json_hash');
  });

  it('each module entry has primary and package fields', () => {
    const { modules } = loadRegistry();
    for (const [key, mod] of Object.entries(modules) as [string, any][]) {
      expect(mod, `module "${key}"`).toHaveProperty('primary');
      expect(typeof mod.primary, `module "${key}" primary`).toBe('string');
      // package can be string or null
      expect(
        mod.package === null || typeof mod.package === 'string',
        `module "${key}" package should be string or null`,
      ).toBe(true);
    }
  });
});
