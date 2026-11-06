# apps/api — ÁREA EXCLUSIVA DO CLAUDE

**Codex: proibido editar qualquer arquivo deste diretório.** Se a sua tarefa de frontend precisar de um endpoint, campo ou regra nova, registre o pedido em "Solicitações ao Claude" no relatório da tarefa e use mocks tipados até o contrato existir.

Notas para o Claude:
- NestJS 12 (ESM, `nodenext`): imports relativos terminam em `.js`.
- Validação de entrada: `@Body({ schema })`/`@Query({ schema })` com esquemas de `@sl/contracts` (Standard Schema) + `StandardSchemaValidationPipe` global.
- Respostas documentadas com `standardSchema` em `@ApiOkResponse` etc.; após mudar contratos rode `pnpm contracts:openapi`.
- Prisma 7 (`src/generated/prisma`, gerado no `postinstall`); migrações com `DATABASE_MIGRATION_URL` (papel `sl_owner`); a API usa `DATABASE_URL` (papel `sl_app`).
- Testes: Vitest + SWC (`unplugin-swc`) para metadados de decorators; integração contra `sl_test`.
