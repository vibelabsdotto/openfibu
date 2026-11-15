import eslintJs from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier';
import eslintPluginPrettier from 'eslint-plugin-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['eslint.config.mjs', 'dist/**', 'coverage/**'] },
  eslintJs.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  eslintConfigPrettier,
  {
    languageOptions: {
      globals: { ...globals.node, ...globals.jest },
      sourceType: 'commonjs',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { prettier: eslintPluginPrettier },
    rules: {
      'prettier/prettier': ['error', { endOfLine: 'auto' }],
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-floating-promises': 'warn',
      '@typescript-eslint/no-unsafe-argument': 'warn',
    },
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
  {
    files: ['**/*.spec.ts', 'scripts/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
    },
  },
);
