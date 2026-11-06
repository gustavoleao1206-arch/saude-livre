import { baseConfig } from '@sl/config/eslint';

export default [
  ...baseConfig({
    tsconfigRootDir: import.meta.dirname,
    ignores: ['src/generated/**', 'prisma/migrations/**'],
  }),
  {
    rules: {
      // NestJS usa classes injetadas como valores em tempo de execução (metadados de DI).
      '@typescript-eslint/consistent-type-imports': 'off',
      '@typescript-eslint/no-extraneous-class': 'off',
    },
  },
];
