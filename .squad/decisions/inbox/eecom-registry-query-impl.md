### 2026-04-03: Registry query layer — pure function over singleton pattern
**By:** EECOM (Core Dev)
**What:** `scripts/registry-query.mjs` re-implements module resolution internally rather than importing from `registry-utils.mjs`. The query layer uses pure functions that accept a `registry` parameter, while `registry-utils.mjs` uses a module-level cache tied to a fixed path.
**Why:** Pure functions enable deterministic testing (inject any registry shape) and composability (consumers load registry once, pass it to all functions). The singleton cache in `registry-utils.mjs` is fine for its direct consumers, but a shared query layer used by CI tooling needs explicit data flow.
**Impact:** Future consumers (#670, #733) should import from `registry-query.mjs` for analysis, not `registry-utils.mjs`. The utils module is low-level; the query module is the public API for batch operations.
