/**
 * registry-utils.mjs -- Query utilities for .squad/repo-registry.json.
 *
 * Consumers: #670 (file layout manifest), #733 (PR impact analysis)
 * @module scripts/registry-utils
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const REGISTRY_PATH = join(ROOT, '.squad', 'repo-registry.json');

let _cache = null;

/**
 * Load and parse the repo registry. Caches on first call.
 * @returns {object} The parsed registry object
 * @throws {Error} If .squad/repo-registry.json is missing or malformed
 */
export function loadRegistry() {
  if (_cache) return _cache;
  const raw = readFileSync(REGISTRY_PATH, 'utf-8');
  _cache = JSON.parse(raw);
  return _cache;
}

/**
 * Resolve a file path to its owning module using longest-prefix matching.
 *
 * Algorithm:
 *   1. Normalize the input path (forward slashes, no leading ./)
 *   2. Sort module paths by length descending (longest first)
 *   3. Return the first module whose path is a prefix of filePath
 *   4. If no match, return { module: "unknown", primary: "Flight", secondary: null }
 *
 * @param {string} filePath -- Repo-relative path, e.g. "src/adapter/client.ts"
 * @returns {{ module: string, primary: string, secondary: string|null, package: string|null }}
 */
export function resolveFileToModule(filePath) {
  const registry = loadRegistry();
  let normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '');

  // Determine package from file path prefix (e.g. packages/squad-sdk/ ΓåÆ squad-sdk)
  let detectedPackage = null;
  for (const [name, pkg] of Object.entries(registry.packages)) {
    const prefix = pkg.path + '/';
    if (normalized.startsWith(prefix)) {
      detectedPackage = name;
      normalized = normalized.slice(prefix.length);
      break;
    }
  }

  // Sort by path length descending so "src/cli/shell/components/" matches before "src/cli/"
  const sortedModules = Object.keys(registry.modules)
    .sort((a, b) => b.length - a.length);

  for (const modulePath of sortedModules) {
    if (normalized.startsWith(modulePath) || normalized === modulePath.replace(/\/$/, '')) {
      const mod = registry.modules[modulePath];
      return { module: modulePath, primary: mod.primary, secondary: mod.secondary, package: detectedPackage ?? mod.package };
    }
  }

  // Fallback: unknown path
  return { module: 'unknown', primary: 'Flight', secondary: null, package: detectedPackage };
}

/**
 * Get the owner(s) of a module.
 * @param {string} modulePath -- Module path, e.g. "src/adapter/"
 * @returns {{ primary: string, secondary: string|null }} Owner info
 */
export function getModuleOwner(modulePath) {
  const registry = loadRegistry();
  const mod = registry.modules[modulePath];
  if (!mod) return { primary: 'Flight', secondary: null };
  return { primary: mod.primary, secondary: mod.secondary };
}

/**
 * Get the criticality tier for a file.
 * Checks criticalFiles list first, then falls back to module-level default.
 * @param {string} filePath -- Repo-relative path
 * @returns {string} One of: "critical", "high", "medium", "low", "unknown"
 */
export function getFileCriticality(filePath) {
  const registry = loadRegistry();
  const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '');

  const entry = registry.criticalFiles.find(f => f.path === normalized);
  if (entry) return entry.tier;

  const resolved = resolveFileToModule(normalized);
  if (resolved.module === 'unknown') return 'unknown';
  return 'medium';
}

/**
 * Get the workspace package that contains a file.
 * @param {string} filePath -- Repo-relative path
 * @returns {string|null} Package name or null if root-level
 */
export function getPackageForFile(filePath) {
  const registry = loadRegistry();
  const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '');

  for (const [name, pkg] of Object.entries(registry.packages)) {
    if (normalized.startsWith(pkg.path + '/') || normalized.startsWith(pkg.path)) {
      return name;
    }
  }
  return null;
}

/**
 * Reverse lookup: get all modules owned by a given agent.
 * Useful for #733 risk scoring -- "what does this agent own?"
 *
 * @param {string} agentName -- Agent name, e.g. "EECOM"
 * @returns {{ primary: string[], secondary: string[] }} Module paths grouped by role
 */
export function getModulesByOwner(agentName) {
  const registry = loadRegistry();
  const result = { primary: [], secondary: [] };

  for (const [modulePath, mod] of Object.entries(registry.modules)) {
    if (mod.primary === agentName) result.primary.push(modulePath);
    if (mod.secondary === agentName) result.secondary.push(modulePath);
  }

  return result;
}
