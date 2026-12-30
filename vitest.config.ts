import { fileURLToPath } from "node:url"
import react from "@vitejs/plugin-react"
import { configDefaults, defineConfig } from "vitest/config"

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["src/test/setup.ts"],
    // Resource envelope (CP-4, measured 2026-10-01). This suite is jsdom-heavy on a
    // memory-constrained machine (12 logical CPUs, 7.6 GiB total, 2.7-3.1 GiB
    // available). The reproducible failure mode is contention, not the worker count:
    // running two full suites concurrently produced 6-7 failures in each
    // (`Test timed out in 5000ms`, `pointer-events: none`) on specs that all pass in
    // isolation, while a single suite is green. Three sequential non-contended runs
    // with the cap below were green (122 files / 1122 tests); cumulative jsdom
    // `environment` time was 164-172 s warm and 299 s on the first cold run, so a
    // slow first run is expected on this filesystem. Pinning the pool keeps
    // `npm test`, an ad-hoc `npx vitest run` and the documented `--pool=threads`
    // command on one code path. Note: `minWorkers` does not exist in vitest 4.1.10.
    pool: "threads",
    maxWorkers: 4,
    // The defaults (5 s per test, 10 s per hook) are shorter than a cold jsdom render or an
    // exceljs fixture on a busy machine: 42 false failures on 2026-12-28 and 7 files on
    // 2026-12-29, all green alone. A longer limit only delays the report of a real hang.
    testTimeout: 20_000,
    hookTimeout: 60_000,
    // e2e/ holds Playwright specs (@playwright/test's own runner, video
    // recording against the live dev server) — vitest's default glob would
    // otherwise pick them up and fail them (wrong test/expect implementation).
    // .claude/ holds the git worktrees used for parallel work, and each one has
    // its own copy of src/. A positional filter such as `vitest run src` is a
    // substring match on the path, so `X/src/**` inside a worktree matched too
    // and the suite ran once per worktree (measured 2026-11-10: 1h28m and still
    // running, 639 coverage chunks for 416 test files).
    // Spread the built-in defaults too, since setting `exclude` replaces them.
    exclude: [...configDefaults.exclude, "e2e/**", ".claude/**"],
    // En Vitest 4 `coverage` se configura dentro de `test` (no top-level) y la
    // opción `all` fue removida: con `include` definido, los archivos no
    // cubiertos que matcheen los patrones entran al reporte. Scope intencional:
    // código cliente testeable en jsdom.
    coverage: {
      include: [
        "src/lib/**",
        "src/store/**",
        "src/hooks/**",
        "src/components/**",
      ],
      exclude: [
        "**/*.test.{ts,tsx}",
        "**/*.d.ts",
        "src/lib/api/**",
        "src/lib/supabase/**",
        "src/lib/auth/**",
        "src/lib/mock/**",
        "src/lib/db.ts",
        "src/lib/email.ts",
      ],
      reporter: ["text-summary", "html"],
      // Ratchet (E2): the floor is the coverage measured on 2026-10-21 with
      // `npm run test:coverage` (src + scripts, the same scope CI runs). A run
      // below it fails. When coverage rises, autoUpdate rewrites these values
      // upwards (rounded down) and the change is committed with the tests that
      // earned it. Lowering a value is a deliberate, reviewable edit. CI only
      // checks the floor: a rewrite there would be discarded, so it is off.
      thresholds: {
        autoUpdate: process.env.CI ? false : (newThreshold) => Math.floor(newThreshold),
        lines: 74,
        statements: 73,
        functions: 69,
        branches: 65,
      },
    },
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
})