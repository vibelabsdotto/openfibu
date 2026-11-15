import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([".next/**", "coverage/**", "next-env.d.ts"]),
  {
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      'no-warning-comments': ['error', { terms: ['workaround', 'hack', 'quick fix', 'temporary', 'for now'], location: 'anywhere' }],
      'no-restricted-imports': ['error', { patterns: [{ group: ['@openfibu/*', '**/apps/*', '**/apps/**'], message: 'Apps importieren sich nicht gegenseitig. Gemeinsames in die eigene App legen oder über API/CLI-Vertrag (docs/CONTRACT.md) gehen.' }] }],
      'no-restricted-syntax': [
        'error',
        { selector: 'Literal[value=/\\b(CREATE|DROP)\\s+DATABASE\\b/i]', message: 'Keine zusätzlichen Datenbanken anlegen oder löschen. Testdaten in der bestehenden Dev-DB über ein test-eigenes Schema oder Transaktions-Rollback abgrenzen (AGENTS.md, Lokale Entwicklung).' },
        { selector: 'TemplateElement[value.raw=/\\b(CREATE|DROP)\\s+DATABASE\\b/i]', message: 'Keine zusätzlichen Datenbanken anlegen oder löschen. Testdaten in der bestehenden Dev-DB über ein test-eigenes Schema oder Transaktions-Rollback abgrenzen (AGENTS.md, Lokale Entwicklung).' },
      ],
    },
  },
]);
