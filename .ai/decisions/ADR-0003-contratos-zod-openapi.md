# ADR-0003 — Contratos em Zod (Standard Schema) com OpenAPI gerado

- **Status:** aceito (06/11/2026) — validado no setup
- **Decisão:** `packages/contracts` define esquemas Zod 4 (fonte única). Na API, o NestJS 12 valida entradas com `@Body({ schema })`/`@Query({ schema })` e o `StandardSchemaValidationPipe` global; respostas são documentadas com `standardSchema` nos decorators do `@nestjs/swagger` 12, que converte via Standard JSON Schema (`target: openapi-3.0`). `pnpm contracts:openapi` exporta `packages/contracts/openapi/openapi.json` e gera `src/generated/openapi.ts` (openapi-typescript); o frontend usa `openapi-fetch` tipado (`@/lib/api/server` e `@/lib/api/browser`).
- **Garantias:** o CI regenera o OpenAPI e falha se houver diferença não commitada; esquemas com `.meta({ id })` viram componentes nomeados.
- **Consequências:** regras de validação idênticas no frontend (formulários) e no backend; mudanças de contrato são visíveis no diff e registradas em `.ai/contracts/CHANGELOG.md`.
