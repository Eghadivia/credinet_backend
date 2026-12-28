// eslint.config.mjs
import tseslint from 'typescript-eslint';
import eslintPluginPrettier from 'eslint-plugin-prettier';
import globals from 'globals';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export default tseslint.config(
  {
    ignores: ['eslint.config.mjs'],
  },
  ...tseslint.configs.recommendedTypeChecked,
  {
    plugins: {
      prettier: eslintPluginPrettier,
    },
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      ecmaVersion: 2021,
      sourceType: 'module',
      parserOptions: {
        project: './tsconfig.json',    // corrected from projectService
        tsconfigRootDir: __dirname,    // fixed to actual directory
      },
    },
    rules: {
      // Style and best practices
      // 'max-lines-per-function': ['error', { max: 50, skipComments: true, skipBlankLines: true }],
      'no-multiple-empty-lines': ['error', { max: 2 }],
      'no-undef': 'error',
      'no-console': 'off',
      'comma-dangle': 'off',  // Turn off to let Prettier handle trailing commas
      'eqeqeq': ['error', 'always'],
      'curly': ['error', 'all'],
      'no-var': 'error',
      'prefer-const': 'warn',
      'no-implicit-coercion': 'warn',
      'no-duplicate-imports': 'error',
      'quotes': ['error', 'single', { avoidEscape: true }],
      'semi': ['error', 'always'],
      'object-curly-spacing': ['error', 'always'],

      // Prettier plugin rules — treat prettier errors as errors
      'prettier/prettier': ['error', { trailingComma: 'all' }],

      // Turn off base no-unused-vars to avoid conflicts
      'no-unused-vars': 'off',

      // Enable TS specific no-unused-vars, ignore unused function args without needing underscores
      '@typescript-eslint/no-unused-vars': ['warn', { args: 'none' }],

      // Typescript-eslint other overrides
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-floating-promises': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
    },
  },
);
