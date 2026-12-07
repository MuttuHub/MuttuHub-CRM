import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // formato-fechas S5 (cleanup plan L3): dates are written only by src/lib/format/fechas.ts, never through the
  // runtime's ICU wording. Numbers stay free: Intl.NumberFormat and toLocaleString without date options are allowed.
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/format/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "MemberExpression[object.name='Intl'][property.name=/^(DateTimeFormat|RelativeTimeFormat)$/]",
          message: "Format dates with src/lib/format/fechas.ts (formato-fechas S5), not Intl.",
        },
        {
          selector: "CallExpression[callee.property.name=/^toLocale(Date|Time)String$/]",
          message: "Format dates with src/lib/format/fechas.ts (formato-fechas S5), not toLocale*String.",
        },
        {
          selector:
            "CallExpression[callee.property.name='toLocaleString'] > ObjectExpression > Property[key.name=/^(weekday|era|year|month|day|hour|minute|second|timeZone|timeZoneName|dateStyle|timeStyle|dayPeriod|hourCycle|hour12)$/]",
          message: "Format dates with src/lib/format/fechas.ts (formato-fechas S5), not toLocaleString.",
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Generated artifacts
    "coverage/**",
    // Local-only artifacts that are not tracked but break a local lint run:
    // Next moves an outdated build aside as `.next-stale-<timestamp>`,
    // the Supabase CLI caches into `supabase/.temp`, and the design
    // handoff prototype lives outside the app.
    ".next-*/**",
    "supabase/.temp/**",
    "Web app views creation/**",
  ]),
]);

export default eslintConfig;
