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
  {
    // Isolamento por tenant (ADR-0004): módulos de negócio acessam tabelas de tenant SÓ pelo
    // TenantDb (src/core/tenancy), que abre a transação com app.tenant_id. Tipos do Prisma
    // continuam liberados (import type).
    files: ['src/modules/**/*.ts'],
    ignores: ['src/modules/health/**'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/core/prisma/*', '**/generated/prisma/client.js'],
              allowTypeImports: true,
              message: 'Use o TenantDb (src/core/tenancy) para acessar dados de tenant (ADR-0004).',
            },
          ],
        },
      ],
    },
  },
];
