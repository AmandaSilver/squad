#!/usr/bin/env node
/**
 * generate-repo-registry.mjs — Reads routing.md + templates.ts + package.json
 * and produces .squad/repo-registry.json.
 *
 * Pattern follows: scripts/sync-templates.mjs (line-by-line file processing)
 */

import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

// ─── 1. Parse routing.md Module Ownership table ────────────────────────

function parseRoutingModules() {
  const content = readFileSync(join(ROOT, '.squad', 'routing.md'), 'utf-8');
  const lines = content.split('\n');
  const modules = {};

  let inModuleTable = false;
  let headerParsed = false;

  for (const line of lines) {
    if (line.startsWith('## Module Ownership')) {
      inModuleTable = true;
      continue;
    }
    if (inModuleTable && line.startsWith('## ')) {
      break;
    }
    if (!inModuleTable) continue;

    // Skip header row and separator row
    if (line.includes('Module') && line.includes('Primary')) {
      headerParsed = true;
      continue;
    }
    if (line.match(/^\|[-\s|]+\|$/)) continue;
    if (!headerParsed) continue;

    // Parse data rows: | `src/adapter/` | EECOM 🔧 | CAPCOM 🕵️ |
    const cells = line.split('|').map(c => c.trim()).filter(Boolean);
    if (cells.length < 2) continue;

    const modulePath = cells[0].replace(/`/g, '').trim();
    const primary = cells[1].replace(/\s*[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}].*$/u, '').trim();
    const secondary = cells.length >= 3
      ? cells[2].replace(/\s*[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}].*$/u, '').trim()
      : null;

    if (!modulePath || !primary) {
      throw new Error(`Malformed routing.md row: "${line}"\n` +
        'routing.md is machine-read by this script. Fix the row format.');
    }

    modules[modulePath] = {
      primary,
      secondary: (secondary === '—' || secondary === '-' || !secondary) ? null : secondary,
      package: resolveModuleToPackage(modulePath),
    };
  }

  if (Object.keys(modules).length === 0) {
    throw new Error('No modules found in routing.md. ' +
      'Expected "## Module Ownership" section with pipe-delimited table.');
  }

  console.log(`  ✅ Parsed ${Object.keys(modules).length} modules from routing.md`);
  return modules;
}

// ─── 2. Extract TEMPLATE_MANIFEST from templates.ts ────────────────────

function parseTemplateManifest() {
  const content = readFileSync(
    join(ROOT, 'packages', 'squad-cli', 'src', 'cli', 'core', 'templates.ts'),
    'utf-8'
  );

  const entries = [];
  const blockRegex = /\{\s*source:\s*'([^']+)',\s*destination:\s*'([^']+)',\s*overwriteOnUpgrade:\s*(true|false)/g;
  let match;
  while ((match = blockRegex.exec(content)) !== null) {
    const source = match[1];
    const destination = match[2];
    const overwrite = match[3] === 'true';

    const target = destination.startsWith('../')
      ? destination.slice(3)
      : `.squad/${destination}`;

    entries.push({
      template: source,
      target,
      overwriteOnUpgrade: overwrite,
      tier: classifyTemplateTier(target, overwrite),
    });
  }

  if (entries.length === 0) {
    throw new Error('No TEMPLATE_MANIFEST entries found in templates.ts. ' +
      'Expected object literals with { source, destination, overwriteOnUpgrade }.');
  }

  console.log(`  ✅ Extracted ${entries.length} template entries from templates.ts`);
  return entries;
}

// ─── 3. Read package.json workspaces ───────────────────────────────────

function parsePackages() {
  const pkgJson = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'));
  const packages = {};

  for (const pattern of pkgJson.workspaces || []) {
    const baseDir = join(ROOT, pattern.replace('/*', ''));
    for (const entry of readdirSync(baseDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        packages[entry.name] = { path: `${pattern.replace('/*', '')}/${entry.name}` };
      }
    }
  }

  // Sort package keys alphabetically for deterministic output
  const sorted = {};
  for (const key of Object.keys(packages).sort()) {
    sorted[key] = packages[key];
  }

  console.log(`  ✅ Found ${Object.keys(sorted).length} workspace packages`);
  return sorted;
}

// ─── 4. Helpers ────────────────────────────────────────────────────────

function resolveModuleToPackage(modulePath) {
  if (modulePath.startsWith('src/')) {
    // Check which package actually contains this path
    const packagesDir = join(ROOT, 'packages');
    for (const pkg of readdirSync(packagesDir, { withFileTypes: true })) {
      if (pkg.isDirectory() && existsSync(join(packagesDir, pkg.name, modulePath))) {
        return pkg.name;
      }
    }
    return null;
  }
  if (modulePath.startsWith('tests/')) return null;
  return null;
}

const CRITICALITY_TIERS = {
  critical: { level: 1, impact: 10, description: 'Breaking changes affect all users' },
  high:     { level: 2, impact: 5,  description: 'Breaking changes affect most workflows' },
  medium:   { level: 3, impact: 2,  description: 'Changes affect specific features' },
  low:      { level: 4, impact: 1,  description: 'Changes are isolated' },
  unknown:  { level: 5, impact: 0,  description: 'Unmapped path — update routing.md' },
};

function classifyTemplateTier(target, overwriteOnUpgrade) {
  if (target.includes('.github/workflows/')) return 'critical';
  if (target.includes('squad.agent.md')) return 'critical';
  if (overwriteOnUpgrade) return 'high';
  return 'medium';
}

function buildCriticalFiles(templateEntries) {
  const files = [];
  for (const entry of templateEntries) {
    if (entry.tier === 'critical' || entry.tier === 'high') {
      files.push({ path: entry.target, tier: entry.tier, source: 'TEMPLATE_MANIFEST' });
    }
  }
  files.push({ path: 'package.json', tier: 'critical', source: 'convention' });
  files.push({ path: 'packages/squad-sdk/package.json', tier: 'critical', source: 'convention' });
  files.push({ path: 'packages/squad-cli/package.json', tier: 'critical', source: 'convention' });
  files.push({ path: '.squad/routing.md', tier: 'high', source: 'convention' });
  files.push({ path: 'tsconfig.json', tier: 'high', source: 'convention' });
  return files;
}

function hashFile(relPath) {
  const content = readFileSync(join(ROOT, relPath), 'utf-8');
  return 'sha256:' + createHash('sha256').update(content).digest('hex').slice(0, 12);
}

// ─── 5. Main: Assemble & Write ────────────────────────────────────────

const modules = parseRoutingModules();
const templateEntries = parseTemplateManifest();
const packages = parsePackages();

const registry = {
  generated: new Date().toISOString(),
  generator: 'scripts/generate-repo-registry.mjs',
  metadata: {
    routing_md_hash: hashFile('.squad/routing.md'),
    templates_ts_hash: hashFile('packages/squad-cli/src/cli/core/templates.ts'),
    package_json_hash: hashFile('package.json'),
  },
  modules,
  criticalFiles: buildCriticalFiles(templateEntries),
  packages,
  templateFiles: templateEntries,
  criticalityTiers: CRITICALITY_TIERS,
};

const outPath = process.argv[2] || join(ROOT, '.squad', 'repo-registry.json');
writeFileSync(outPath, JSON.stringify(registry, null, 2) + '\n');
console.log(`\n📋 Registry written to ${outPath}`);
