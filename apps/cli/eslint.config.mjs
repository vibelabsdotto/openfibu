import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/**'] },
  {
    files: ['**/*.js', '**/*.mjs'],
    ...js.configs.recommended,
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: { ...globals.node } },
    rules: { ...js.configs.recommended.rules, 'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }] },
  },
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
];
