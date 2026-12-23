---
id: T-0104
titulo: Empresas e contratos, com importação do contrato em PDF
branch: feature/claude-empresas-contratos
worktree: ../saude-livre-worktrees/empresas-contratos
base: develop@b8f88b63
contrato: 0.89.0 (companies, company-imports, sales, notifications)
depende_de: []
criada_em: 2026-12-22
---

# T-0104 — Empresas e contratos, com importação do contrato em PDF

## Objetivo
Importar o contrato em PDF e sair com empresa, contrato, prazos e preços conferidos e salvos num fluxo só. ADR-0067.

## Arquivos reservados (trava)
- `packages/contracts/src/{companies,company-terms,company-imports}.ts` e os trechos de convênio em `sales.ts` e `notifications.ts`.
- `apps/api/src/modules/companies/**`, `apps/api/src/core/documents/contract-*.ts`, o preço de contrato em `apps/api/src/modules/sales/**`.
- Migrações `20261223*` de empresas e contratos.
- `apps/web/src/features/companies/**`, `apps/web/src/app/(app)/empresas/**`, `apps/web/src/mocks/commerce/compan*.ts`.

## Telas, estados e permissões
- `/empresas` e `/empresas/contratos`: cabeçalho único, quatro indicadores que filtram, busca e filtros numa linha, cartões no celular.
- `/empresas/importar` e `/empresas/importar/[id]`: anexar e ler, conferir com o PDF ao lado, confirmar. Só `companies.manage`.
- `/empresas/[id]` e `/empresas/contratos/[id]`: dados, contratos, documentos, prazos, tabelas e histórico. `companies.read` na unidade.
- Vendas: convênio pago pelo beneficiário na venda à pessoa (`sales.write`).
- Tela nova por unidade: `COMPANIES_REDESIGN_UNITS` (vazia = tudo como hoje).

## Critérios de aceite
Os seis cenários do pedido, em testes automáticos e no navegador com API e banco de teste.

## Testes
Ver `.ai/reports/T-0104-review.md`.

## Histórico
- 2026-12-22 — criada (in-progress)
- 2026-12-23 — pronta na branch (`e2548232`, CI 51255876102 verde), com o parecer. Falta o OK do proprietário para integrar e publicar (com backup).
- 2026-12-23 — decisão do proprietário: ativar o contrato exige outra pessoa (ADR-0067, item 27), com a migração `20261223110000`.
