# Inventário da entrega

[Voltar ao relatório](./README.md)

158 arquivos em relação a `09a46d12`. A relação inclui contratos gerados, migrações, testes, documentação e capturas. Nenhum manifesto de dependências foi alterado.

## `.ai` • 1

| Situação | Arquivo |
| --- | --- |
| Novo | `.ai/handoffs/CCA-vendas-2026-12-17-codex.md` |

## `apps/api/prisma` • 5

| Situação | Arquivo |
| --- | --- |
| Novo | `apps/api/prisma/migrations/20261217121000_vendas_integracoes/migration.sql` |
| Novo | `apps/api/prisma/migrations/20261217122000_vendas_ria_contexto/migration.sql` |
| Novo | `apps/api/prisma/migrations/20261217130000_m05_venda_por_agendamento/migration.sql` |
| Novo | `apps/api/prisma/migrations/20261217131000_ria_complemento_profissional/migration.sql` |
| Alterado | `apps/api/prisma/schema.prisma` |

## `apps/api/src` • 38

| Situação | Arquivo |
| --- | --- |
| Alterado | `apps/api/src/core/audit/masking.ts` |
| Alterado | `apps/api/src/core/config/env.ts` |
| Alterado | `apps/api/src/modules/applications/applications.controller.ts` |
| Alterado | `apps/api/src/modules/applications/applications.service.ts` |
| Alterado | `apps/api/src/modules/appointments/reservations.ts` |
| Alterado | `apps/api/src/modules/fiscal/fiscal-provider.ts` |
| Alterado | `apps/api/src/modules/fiscal/fiscal-queue.service.ts` |
| Alterado | `apps/api/src/modules/fiscal/fiscal-snapshot.ts` |
| Alterado | `apps/api/src/modules/fiscal/fiscal.controller.ts` |
| Alterado | `apps/api/src/modules/fiscal/fiscal.service.ts` |
| Alterado | `apps/api/src/modules/fiscal/national/national-fiscal-provider.ts` |
| Alterado | `apps/api/src/modules/fiscal/national/sefin-api.ts` |
| Novo | `apps/api/src/modules/fiscal/national/sefin-privacy.test.ts` |
| Alterado | `apps/api/src/modules/official-records/official-records.controller.ts` |
| Alterado | `apps/api/src/modules/official-records/official-records.service.ts` |
| Alterado | `apps/api/src/modules/official-records/ria-assembler.ts` |
| Alterado | `apps/api/src/modules/official-records/ria-bundle.test.ts` |
| Alterado | `apps/api/src/modules/official-records/ria-bundle.ts` |
| Novo | `apps/api/src/modules/official-records/rnds-fhir-provider.test.ts` |
| Alterado | `apps/api/src/modules/official-records/rnds-fhir-provider.ts` |
| Alterado | `apps/api/src/modules/official-records/rnds-provider.ts` |
| Alterado | `apps/api/src/modules/official-records/rnds-queue.service.ts` |
| Alterado | `apps/api/src/modules/organization/units.service.ts` |
| Novo | `apps/api/src/modules/sales/sale-appointments.ts` |
| Novo | `apps/api/src/modules/sales/sale-availability.test.ts` |
| Novo | `apps/api/src/modules/sales/sale-availability.ts` |
| Alterado | `apps/api/src/modules/sales/sale-payments.service.ts` |
| Alterado | `apps/api/src/modules/sales/sale-views.ts` |
| Novo | `apps/api/src/modules/sales/sales-desk-settings.ts` |
| Novo | `apps/api/src/modules/sales/sales-desk.controller.ts` |
| Alterado | `apps/api/src/modules/sales/sales.controller.ts` |
| Alterado | `apps/api/src/modules/sales/sales.module.ts` |
| Alterado | `apps/api/src/modules/sales/sales.service.ts` |
| Alterado | `apps/api/src/scripts/platform/tenant-export/build-export.ts` |
| Novo | `apps/api/src/scripts/platform/tenant-export/export-catalog.test.ts` |
| Alterado | `apps/api/src/scripts/platform/tenant-export/export-catalog.ts` |
| Alterado | `apps/api/src/scripts/platform/tenant-export/fingerprint.ts` |
| Alterado | `apps/api/src/scripts/platform/tenant-purge.ts` |

## `apps/api/test` • 13

| Situação | Arquivo |
| --- | --- |
| Alterado | `apps/api/test/applications/official-records-panel.e2e.test.ts` |
| Alterado | `apps/api/test/applications/rnds-fhir.e2e.test.ts` |
| Alterado | `apps/api/test/commerce/other-unit.e2e.test.ts` |
| Alterado | `apps/api/test/commerce/payments.e2e.test.ts` |
| Novo | `apps/api/test/commerce/sale-context.e2e.test.ts` |
| Novo | `apps/api/test/commerce/sale-family.e2e.test.ts` |
| Alterado | `apps/api/test/fiscal/fiscal-description.e2e.test.ts` |
| Alterado | `apps/api/test/fiscal/fiscal-national-settings.e2e.test.ts` |
| Alterado | `apps/api/test/fiscal/fiscal-national.e2e.test.ts` |
| Alterado | `apps/api/test/isolation/routes.ts` |
| Alterado | `apps/api/test/packages/package-official-record.e2e.test.ts` |
| Alterado | `apps/api/test/perf/dashboard.perf.test.ts` |
| Alterado | `apps/api/test/platform/tenant-purge.e2e.test.ts` |

## `apps/web` • 1

| Situação | Arquivo |
| --- | --- |
| Alterado | `apps/web/playwright.config.ts` |

## `apps/web/e2e` • 5

| Situação | Arquivo |
| --- | --- |
| Novo | `apps/web/e2e/quick-sale.spec.ts` |
| Alterado | `apps/web/e2e/support/fake-commerce-api.ts` |
| Novo | `apps/web/e2e/vendas-balcao-real.spec.ts` |
| Novo | `apps/web/e2e/vendas-balcao.spec.ts` |
| Novo | `apps/web/e2e/vendas-tempo.spec.ts` |

## `apps/web/src` • 40

| Situação | Arquivo |
| --- | --- |
| Alterado | `apps/web/src/app/(app)/layout.tsx` |
| Alterado | `apps/web/src/app/(app)/vendas/[id]/page.tsx` |
| Alterado | `apps/web/src/app/(app)/vendas/caixa/page.tsx` |
| Alterado | `apps/web/src/features/admin/organization.tsx` |
| Alterado | `apps/web/src/features/applications/data.ts` |
| Alterado | `apps/web/src/features/applications/flow.tsx` |
| Alterado | `apps/web/src/features/applications/official-record.tsx` |
| Alterado | `apps/web/src/features/applications/official-records.tsx` |
| Novo | `apps/web/src/features/applications/ria-context.tsx` |
| Alterado | `apps/web/src/features/appointments/detail.tsx` |
| Alterado | `apps/web/src/features/appointments/new.tsx` |
| Alterado | `apps/web/src/features/cash/session.tsx` |
| Alterado | `apps/web/src/features/fiscal/data.ts` |
| Alterado | `apps/web/src/features/fiscal/detail.tsx` |
| Alterado | `apps/web/src/features/fiscal/national-settings.tsx` |
| Alterado | `apps/web/src/features/fiscal/shared.tsx` |
| Alterado | `apps/web/src/features/packages/statement.tsx` |
| Alterado | `apps/web/src/features/patients/detail.tsx` |
| Novo | `apps/web/src/features/sales/desk-filters.tsx` |
| Novo | `apps/web/src/features/sales/desk-model.ts` |
| Novo | `apps/web/src/features/sales/desk-panel.tsx` |
| Novo | `apps/web/src/features/sales/desk-queue.tsx` |
| Novo | `apps/web/src/features/sales/desk-shell.tsx` |
| Alterado | `apps/web/src/features/sales/detail.tsx` |
| Alterado | `apps/web/src/features/sales/form.tsx` |
| Alterado | `apps/web/src/features/sales/list.tsx` |
| Alterado | `apps/web/src/features/sales/other-unit-data.ts` |
| Alterado | `apps/web/src/features/sales/other-unit.tsx` |
| Alterado | `apps/web/src/features/sales/payment.tsx` |
| Novo | `apps/web/src/features/sales/quick-sale-data.ts` |
| Novo | `apps/web/src/features/sales/quick-sale-items.tsx` |
| Novo | `apps/web/src/features/sales/quick-sale-model.ts` |
| Novo | `apps/web/src/features/sales/quick-sale-people.tsx` |
| Novo | `apps/web/src/features/sales/quick-sale-shortcut.tsx` |
| Novo | `apps/web/src/features/sales/quick-sale-summary.tsx` |
| Novo | `apps/web/src/features/sales/quick-sale.tsx` |
| Novo | `apps/web/src/features/sales/rollout.tsx` |
| Alterado | `apps/web/src/features/sales/shared.tsx` |
| Novo | `apps/web/src/features/sales/use-sale-draft.ts` |
| Alterado | `apps/web/src/mocks/applications/data.ts` |

## `apps/web/tests` • 6

| Situação | Arquivo |
| --- | --- |
| Alterado | `apps/web/tests/applications/official-records.test.tsx` |
| Alterado | `apps/web/tests/applications/screens.test.tsx` |
| Novo | `apps/web/tests/commerce/quick-sale-agenda.test.tsx` |
| Novo | `apps/web/tests/commerce/quick-sale-screens.test.tsx` |
| Novo | `apps/web/tests/commerce/quick-sale.test.ts` |
| Alterado | `apps/web/tests/fiscal/national-screens.test.tsx` |

## `docs/vendas-cca` • 8

| Situação | Arquivo |
| --- | --- |
| Novo | `docs/vendas-cca/README.md` |
| Novo | `docs/vendas-cca/arquivos.md` |
| Novo | `docs/vendas-cca/conferencia-fiscal.csv` |
| Novo | `docs/vendas-cca/conferencia.csv` |
| Novo | `docs/vendas-cca/integracoes.md` |
| Novo | `docs/vendas-cca/nova-venda.md` |
| Novo | `docs/vendas-cca/regras-venda.md` |
| Novo | `docs/vendas-cca/testes.md` |

## `docs/vendas-cca/telas` • 29

| Situação | Arquivo |
| --- | --- |
| Novo | `docs/vendas-cca/telas/antes-balcao-1280.png` |
| Novo | `docs/vendas-cca/telas/antes-balcao-1366.png` |
| Novo | `docs/vendas-cca/telas/antes-balcao-390.png` |
| Novo | `docs/vendas-cca/telas/antes-balcao-768.png` |
| Novo | `docs/vendas-cca/telas/antes-caixa-1280.png` |
| Novo | `docs/vendas-cca/telas/antes-caixa-1366.png` |
| Novo | `docs/vendas-cca/telas/antes-caixa-390.png` |
| Novo | `docs/vendas-cca/telas/antes-caixa-768.png` |
| Novo | `docs/vendas-cca/telas/antes-nova-1280.png` |
| Novo | `docs/vendas-cca/telas/antes-nova-1366.png` |
| Novo | `docs/vendas-cca/telas/antes-nova-390.png` |
| Novo | `docs/vendas-cca/telas/antes-nova-768.png` |
| Novo | `docs/vendas-cca/telas/depois-balcao-1280.png` |
| Novo | `docs/vendas-cca/telas/depois-balcao-1366.png` |
| Novo | `docs/vendas-cca/telas/depois-balcao-390.png` |
| Novo | `docs/vendas-cca/telas/depois-balcao-768.png` |
| Novo | `docs/vendas-cca/telas/depois-caixa-1280.png` |
| Novo | `docs/vendas-cca/telas/depois-caixa-1366.png` |
| Novo | `docs/vendas-cca/telas/depois-caixa-390.png` |
| Novo | `docs/vendas-cca/telas/depois-caixa-768.png` |
| Novo | `docs/vendas-cca/telas/depois-carrinho-real.png` |
| Novo | `docs/vendas-cca/telas/depois-escuro-1280.png` |
| Novo | `docs/vendas-cca/telas/depois-historico-1280.png` |
| Novo | `docs/vendas-cca/telas/depois-nova-1280.png` |
| Novo | `docs/vendas-cca/telas/depois-nova-1366.png` |
| Novo | `docs/vendas-cca/telas/depois-nova-390.png` |
| Novo | `docs/vendas-cca/telas/depois-nova-768.png` |
| Novo | `docs/vendas-cca/telas/depois-recebimento-real.png` |
| Novo | `docs/vendas-cca/telas/index.html` |

## `infra` • 1

| Situação | Arquivo |
| --- | --- |
| Alterado | `infra/production/supervise.sh` |

## `packages/contracts` • 10

| Situação | Arquivo |
| --- | --- |
| Alterado | `packages/contracts/openapi/openapi.json` |
| Alterado | `packages/contracts/src/applications.ts` |
| Alterado | `packages/contracts/src/audit.ts` |
| Alterado | `packages/contracts/src/fiscal.ts` |
| Alterado | `packages/contracts/src/generated/openapi.ts` |
| Alterado | `packages/contracts/src/index.ts` |
| Alterado | `packages/contracts/src/official-records.ts` |
| Alterado | `packages/contracts/src/organization.ts` |
| Novo | `packages/contracts/src/sales-desk.ts` |
| Alterado | `packages/contracts/src/sales.ts` |

## `scripts` • 1

| Situação | Arquivo |
| --- | --- |
| Alterado | `scripts/e2e-seed.sh` |
