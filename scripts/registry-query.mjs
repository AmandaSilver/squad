/**
 * registry-query.mjs — Query & analysis layer for .squad/repo-registry.json.
 *
 * Provides pure functions over a passed-in registry object to perform batch
 * file analysis, risk tier computation, and owner aggregation. Includes a
 * small convenience helper to load the registry JSON from disk. Shared
 * foundation consumed by #670 (layout manifest) and #733 (PR impact analysis).
 *
 * @module scripts/registry-query
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DEFAULT_REGISTRY_PATH = join(ROOT, '.squad', 'repo-registry.json');

/**
 * Impact scores per criticality tier — sourced from criticalityTiers in registry.
 * Hardcoded fallback in case the registry doesn't include them.
 */
const TIER_SCORES = { critical: 10, high: 5, medium: 2, low: 1, unknown: 0 };

/**
 * Tier ordering for maxTier comparison.
 */
const TIER_RANK = { critical: 0, high: 1, medium: 2, low: 3, unknown: 4 };

// ---------------------------------------------------------------------------
// loadRegistry
// ---------------------------------------------------------------------------

/**
 * Load and parse the repo registry from disk.
 * @param {string} [registryPath] - Path to repo-registry.json (defaults to .squad/repo-registry.json)
 * @returns {object} Parsed registry object
 * @throws {Error} If the registry file is missing or malformed
 */
export function loadRegistry(registryPath) {
  const target = registryPath ?? DEFAULT_REGISTRY_PATH;
  const raw = readFileSync(target, 'utf-8');
  return JSON.parse(raw);
}

// ---------------------------------------------------------------------------
// resolveFile
// ---------------------------------------------------------------------------

/**
 * Resolve a single file path to its module, owner, package, and criticality.
 * Uses longest-prefix match against module directories.
 * Falls back to criticalFiles/templateFiles lookup for non-module paths.
 *
 * @param {string} filePath - Relative file path (e.g., 'src/adapter/openai/chat.ts')
 * @param {object} registry - Parsed registry
 * @returns {object} FileResolution
 */
export function resolveFile(filePath, registry) {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '');

  // Check if this file is a template-managed file
  const templateEntry = (registry.templateFiles ?? []).find(
    (t) => t.target === normalized,
  );
  const isTemplate = !!templateEntry;

  // Check criticalFiles for an explicit tier
  const criticalEntry = (registry.criticalFiles ?? []).find(
    (f) => f.path === normalized,
  );

  // Resolve module via longest-prefix match
  const moduleResolution = resolveFileToModuleInternal(normalized, registry);

  // Determine tier: criticalFiles > templateFiles > module-level default
  let tier;
  if (criticalEntry) {
    tier = criticalEntry.tier;
  } else if (templateEntry) {
    tier = templateEntry.tier ?? 'medium';
  } else if (moduleResolution.module) {
    tier = 'medium'; // module-level default
  } else {
    tier = 'unknown';
  }

  const scores = registry.criticalityTiers
    ? Object.fromEntries(
        Object.entries(registry.criticalityTiers).map(([k, v]) => [k, v.impact]),
      )
    : TIER_SCORES;
  const impactScore = scores[tier] ?? 0;

  return {
    filePath: normalized,
    module: moduleResolution.module,
    primaryOwner: moduleResolution.primary,
    secondaryOwner: moduleResolution.secondary,
    package: moduleResolution.package,
    tier,
    impactScore,
    isTemplate,
  };
}

/**
 * Internal longest-prefix module resolution. Does NOT use registry-utils.mjs's
 * cached singleton — instead operates on the passed-in registry for purity.
 */
function resolveFileToModuleInternal(normalizedPath, registry) {
  // Strip package prefix if present
  let workingPath = normalizedPath;
  let detectedPackage = null;

  for (const [name, pkg] of Object.entries(registry.packages ?? {})) {
    const prefix = pkg.path + '/';
    if (workingPath.startsWith(prefix)) {
      detectedPackage = name;
      workingPath = workingPath.slice(prefix.length);
      break;
    }
  }

  // Sort by path length descending for longest-prefix match
  const sortedModules = Object.keys(registry.modules ?? {}).sort(
    (a, b) => b.length - a.length,
  );

  for (const modulePath of sortedModules) {
    if (
      workingPath.startsWith(modulePath) ||
      workingPath === modulePath.replace(/\/$/, '')
    ) {
      const mod = registry.modules[modulePath];
      return {
        module: modulePath,
        primary: mod.primary,
        secondary: mod.secondary ?? null,
        package: detectedPackage ?? mod.package ?? null,
      };
    }
  }

  return {
    module: null,
    primary: null,
    secondary: null,
    package: detectedPackage,
  };
}

// ---------------------------------------------------------------------------
// analyzeFiles
// ---------------------------------------------------------------------------

/**
 * Analyze a batch of file paths — the core query both #670 and #733 need.
 *
 * @param {string[]} filePaths - List of file paths
 * @param {object} registry - Parsed registry
 * @returns {object} AnalysisResult
 */
export function analyzeFiles(filePaths, registry) {
  const files = (filePaths ?? []).map((fp) => resolveFile(fp, registry));

  // Aggregate summary
  const modulesSet = new Set();
  const packagesSet = new Set();
  const ownersSet = new Set();
  const criticalFiles = [];
  const templateFiles = [];
  let totalImpactScore = 0;
  const tierDistribution = {};

  /** @type {Record<string, {files: string[], primaryOwner: string, secondaryOwner: string|null, package: string|null, maxTier: string}>} */
  const moduleDetails = {};

  for (const f of files) {
    // Modules
    if (f.module) {
      modulesSet.add(f.module);
      if (!moduleDetails[f.module]) {
        moduleDetails[f.module] = {
          files: [],
          primaryOwner: f.primaryOwner,
          secondaryOwner: f.secondaryOwner,
          package: f.package,
          maxTier: f.tier,
        };
      }
      moduleDetails[f.module].files.push(f.filePath);
      // Update maxTier (lower rank = more critical)
      if (
        (TIER_RANK[f.tier] ?? 4) <
        (TIER_RANK[moduleDetails[f.module].maxTier] ?? 4)
      ) {
        moduleDetails[f.module].maxTier = f.tier;
      }
    }

    // Packages
    if (f.package) packagesSet.add(f.package);

    // Owners
    if (f.primaryOwner) ownersSet.add(f.primaryOwner);
    if (f.secondaryOwner) ownersSet.add(f.secondaryOwner);

    // Critical & template files
    if (f.tier === 'critical') criticalFiles.push(f.filePath);
    if (f.isTemplate) templateFiles.push(f.filePath);

    // Impact
    totalImpactScore += f.impactScore;

    // Tier distribution
    tierDistribution[f.tier] = (tierDistribution[f.tier] ?? 0) + 1;
  }

  const modulesTouched = [...modulesSet];
  const packagesTouched = [...packagesSet];

  // Boundary crossing: modules spanning >1 package
  const boundariesCrossed =
    packagesTouched.length > 1 ? packagesTouched.length - 1 : 0;

  return {
    files,
    summary: {
      totalFiles: files.length,
      modulesTouched,
      moduleCount: modulesTouched.length,
      packagesTouched,
      packageCount: packagesTouched.length,
      ownersTouched: [...ownersSet],
      boundariesCrossed,
      criticalFilesTouched: criticalFiles,
      templateFilesTouched: templateFiles,
      totalImpactScore,
      tierDistribution,
    },
    moduleDetails,
  };
}

// ---------------------------------------------------------------------------
// computeRiskTier
// ---------------------------------------------------------------------------

/**
 * Compute the risk tier for an analysis result.
 * Uses #733's risk tier criteria (LOW/MEDIUM/HIGH/CRITICAL).
 *
 * @param {object} analysis - Output from analyzeFiles()
 * @param {object} [diffStats] - Optional: {added, modified, deleted} counts
 * @returns {object} { tier: string, reasons: string[] }
 */
export function computeRiskTier(analysis, diffStats) {
  const reasons = [];
  let tier = 'LOW';

  const { moduleCount, totalFiles, criticalFilesTouched } =
    analysis?.summary ?? {};
  const deleted = diffStats?.deleted ?? 0;

  // CRITICAL checks (highest priority)
  if (moduleCount > 8) {
    reasons.push(`${moduleCount} modules touched (>8 → CRITICAL)`);
    tier = 'CRITICAL';
  }
  if (totalFiles > 50) {
    reasons.push(`${totalFiles} files changed (>50 → CRITICAL)`);
    tier = 'CRITICAL';
  }
  if (deleted > 10) {
    reasons.push(`${deleted} files deleted (>10 → CRITICAL)`);
    tier = 'CRITICAL';
  }

  // HIGH checks
  if (tier !== 'CRITICAL') {
    if (moduleCount >= 5 && moduleCount <= 8) {
      reasons.push(`${moduleCount} modules touched (5-8 → HIGH)`);
      if (rankOf(tier) > rankOf('HIGH')) tier = 'HIGH';
    }
    if (totalFiles >= 21 && totalFiles <= 50) {
      reasons.push(`${totalFiles} files changed (21-50 → HIGH)`);
      if (rankOf(tier) > rankOf('HIGH')) tier = 'HIGH';
    }
    if (criticalFilesTouched?.length > 0) {
      reasons.push(
        `${criticalFilesTouched.length} critical file(s) touched → HIGH`,
      );
      if (rankOf(tier) > rankOf('HIGH')) tier = 'HIGH';
    }
  }

  // MEDIUM checks
  if (tier !== 'CRITICAL' && tier !== 'HIGH') {
    if (moduleCount >= 2 && moduleCount <= 4) {
      reasons.push(`${moduleCount} modules touched (2-4 → MEDIUM)`);
      if (rankOf(tier) > rankOf('MEDIUM')) tier = 'MEDIUM';
    }
    if (totalFiles >= 6 && totalFiles <= 20) {
      reasons.push(`${totalFiles} files changed (6-20 → MEDIUM)`);
      if (rankOf(tier) > rankOf('MEDIUM')) tier = 'MEDIUM';
    }
  }

  // LOW (default)
  if (reasons.length === 0) {
    reasons.push(
      `${moduleCount ?? 0} module(s), ${totalFiles ?? 0} file(s) — within LOW thresholds`,
    );
  }

  return { tier, reasons };
}

const RISK_RANK = { LOW: 3, MEDIUM: 2, HIGH: 1, CRITICAL: 0 };
function rankOf(tier) {
  return RISK_RANK[tier] ?? 3;
}

// ---------------------------------------------------------------------------
// getInvolvedOwners
// ---------------------------------------------------------------------------

/**
 * Get all unique owners who should be notified for a set of changes.
 * Deduplicates and ranks by number of modules touched.
 *
 * @param {object} analysis - Output from analyzeFiles()
 * @returns {object[]} OwnerSummary[] sorted by involvement (most modules first)
 */
export function getInvolvedOwners(analysis) {
  /** @type {Map<string, {role: string, modules: Set<string>, fileCount: number}>} */
  const ownerMap = new Map();

  for (const [modulePath, detail] of Object.entries(
    analysis?.moduleDetails ?? {},
  )) {
    // Primary owner
    if (detail.primaryOwner) {
      const key = `${detail.primaryOwner}:primary`;
      if (!ownerMap.has(key)) {
        ownerMap.set(key, {
          owner: detail.primaryOwner,
          role: 'primary',
          modules: new Set(),
          fileCount: 0,
        });
      }
      const entry = ownerMap.get(key);
      entry.modules.add(modulePath);
      entry.fileCount += detail.files.length;
    }

    // Secondary owner
    if (detail.secondaryOwner) {
      const key = `${detail.secondaryOwner}:secondary`;
      if (!ownerMap.has(key)) {
        ownerMap.set(key, {
          owner: detail.secondaryOwner,
          role: 'secondary',
          modules: new Set(),
          fileCount: 0,
        });
      }
      const entry = ownerMap.get(key);
      entry.modules.add(modulePath);
      entry.fileCount += detail.files.length;
    }
  }

  return [...ownerMap.values()]
    .map((e) => ({
      owner: e.owner,
      role: e.role,
      modulesTouched: [...e.modules],
      fileCount: e.fileCount,
    }))
    .sort((a, b) => b.modulesTouched.length - a.modulesTouched.length || b.fileCount - a.fileCount);
}
