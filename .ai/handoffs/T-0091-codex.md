# T-0091 · Pacotes de vacinação · 17/12/2026

## 1. Entrega

Em `feature/cca-pacotes-20261217`, base `e0ecedfc`, a área de Pacotes reúne catálogo, assistente, proposta, venda, retorno, termo, relatórios e demanda. O vínculo entre contrato, beneficiário e versão é o item original da venda. Cada dose continua identificada pelo direito existente. A entrega está na árvore de trabalho local, sem commit, envio remoto ou publicação.

## 2. Arquivos criados e alterados

- `.ai/handoffs/T-0091-codex.md`
- `.github/workflows/ci.yml`
- `apps/api/prisma/migrations/20261217192000_m09_vigencia_proposta/migration.sql`
- `apps/api/prisma/schema.prisma`
- `apps/api/src/core/audit/masking.ts`
- `apps/api/src/modules/crm/crm.service.ts`
- `apps/api/src/modules/packages/package-amounts.ts`
- `apps/api/src/modules/packages/package-coverage.test.ts`
- `apps/api/src/modules/packages/package-coverage.ts`
- `apps/api/src/modules/packages/package-demand.ts`
- `apps/api/src/modules/packages/package-journey.controller.ts`
- `apps/api/src/modules/packages/package-offers.ts`
- `apps/api/src/modules/packages/package-reports.service.ts`
- `apps/api/src/modules/packages/package-statement.service.ts`
- `apps/api/src/modules/packages/packages.controller.ts`
- `apps/api/src/modules/packages/packages.module.ts`
- `apps/api/src/modules/packages/packages.service.ts`
- `apps/api/src/modules/reports/definitions/package-reports.ts`
- `apps/api/src/modules/sales/sale-availability.ts`
- `apps/api/src/modules/sales/sale-packages.ts`
- `apps/api/src/modules/sales/sale-views.ts`
- `apps/api/src/modules/sales/sales.service.ts`
- `apps/api/test/isolation/routes.ts`
- `apps/api/test/packages/package-conditions.e2e.test.ts`
- `apps/api/test/packages/package-reports.e2e.test.ts`
- `apps/api/test/packages/package-sale.e2e.test.ts`
- `apps/api/test/packages/package-statement.e2e.test.ts`
- `apps/api/test/platform/tenant-purge.e2e.test.ts`
- `apps/web/e2e/packages-coverage.spec.ts`
- `apps/web/e2e/packages-plan.spec.ts`
- `apps/web/e2e/packages-workspace.spec.ts`
- `apps/web/e2e/packages.spec.ts`
- `apps/web/e2e/pacotes-real.spec.ts`
- `apps/web/e2e/support/fake-commerce-api.ts`
- `apps/web/playwright.config.ts`
- `apps/web/src/app/(app)/crm/page.tsx`
- `apps/web/src/app/(app)/layout.tsx`
- `apps/web/src/app/(app)/pacotes/vendidos/page.tsx`
- `apps/web/src/components/shell/app-shell.tsx`
- `apps/web/src/features/crm/contact-list.tsx`
- `apps/web/src/features/crm/package-contacts.tsx`
- `apps/web/src/features/crm/register-contact.tsx`
- `apps/web/src/features/packages/area-memory.ts`
- `apps/web/src/features/packages/catalog-model.ts`
- `apps/web/src/features/packages/catalog-offer.tsx`
- `apps/web/src/features/packages/catalog-workspace.tsx`
- `apps/web/src/features/packages/catalog.tsx`
- `apps/web/src/features/packages/coverage-transfer.tsx`
- `apps/web/src/features/packages/data.ts`
- `apps/web/src/features/packages/doses.tsx`
- `apps/web/src/features/packages/editor.tsx`
- `apps/web/src/features/packages/journey-data.ts`
- `apps/web/src/features/packages/journey-detail.tsx`
- `apps/web/src/features/packages/journey-model.ts`
- `apps/web/src/features/packages/journey.tsx`
- `apps/web/src/features/packages/offer-checkout.tsx`
- `apps/web/src/features/packages/plan-fields.tsx`
- `apps/web/src/features/packages/plan-model.ts`
- `apps/web/src/features/packages/plan-store.ts`
- `apps/web/src/features/packages/plan-wizard.tsx`
- `apps/web/src/features/packages/price-transfer.ts`
- `apps/web/src/features/packages/pricing.tsx`
- `apps/web/src/features/packages/refund.tsx`
- `apps/web/src/features/packages/report-demand.tsx`
- `apps/web/src/features/packages/report-export.tsx`
- `apps/web/src/features/packages/report-summary.tsx`
- `apps/web/src/features/packages/report-workspace.tsx`
- `apps/web/src/features/packages/reports.tsx`
- `apps/web/src/features/packages/rollout.tsx`
- `apps/web/src/features/packages/shared.tsx`
- `apps/web/src/features/packages/statement.tsx`
- `apps/web/src/features/packages/terms.tsx`
- `apps/web/src/features/packages/use-package-dose.tsx`
- `apps/web/src/features/purchases/suggestions/package-review.tsx`
- `apps/web/src/features/purchases/suggestions/page.tsx`
- `apps/web/src/features/sales/form.tsx`
- `apps/web/src/features/sales/prices.tsx`
- `apps/web/src/features/sales/quick-sale-model.ts`
- `apps/web/src/features/sales/quick-sale-shortcut.tsx`
- `apps/web/src/features/sales/quick-sale-summary.tsx`
- `apps/web/src/features/sales/quick-sale.tsx`
- `apps/web/src/mocks/crm/data.ts`
- `apps/web/src/mocks/packages/data.ts`
- `apps/web/src/mocks/packages/journey.ts`
- `apps/web/src/mocks/packages/reads.ts`
- `apps/web/tests/crm/screens.test.tsx`
- `apps/web/tests/packages/catalog-fixture.ts`
- `apps/web/tests/packages/catalog-model.test.ts`
- `apps/web/tests/packages/catalog-workspace.test.tsx`
- `apps/web/tests/packages/coverage-workspace.test.tsx`
- `apps/web/tests/packages/journey.test.tsx`
- `apps/web/tests/packages/plan-model.test.ts`
- `infra/production/supervise.sh`
- `packages/contracts/openapi/openapi.json`
- `packages/contracts/src/audit.ts`
- `packages/contracts/src/crm.ts`
- `packages/contracts/src/generated/openapi.ts`
- `packages/contracts/src/index.ts`
- `packages/contracts/src/package-journey.ts`
- `packages/contracts/src/package-offers.ts`
- `packages/contracts/src/packages.ts`
- `packages/contracts/src/reports.ts`
- `packages/contracts/src/sales.ts`

## 3. Componentes e cobertura

Os caminhos da interface são relativos a `apps/web/src/features`.

| Componente | Caminho principal | Variações | Teste principal |
| --- | --- | --- | --- |
| Catálogo | `packages/catalog-workspace.tsx` | Lista, grade, comparação e proposta | `packages-workspace.spec.ts` |
| Assistente | `packages/plan-wizard.tsx` | Cadastro, cópia, versão e retomada | `packages-plan.spec.ts` |
| Venda | `packages/offer-checkout.tsx` | Proposta vigente, alterada ou vencida | `pacotes-real.spec.ts` |
| Retorno | `packages/journey.tsx` | Fila e detalhe por dose | `journey.test.tsx` |
| CRM | `crm/package-contacts.tsx` | Canais comuns e resultado individual | `tests/crm/screens.test.tsx` |
| Relatórios | `packages/report-workspace.tsx` | Período e pendências atuais | `coverage-workspace.test.tsx` |
| Demanda | `packages/report-demand.tsx` | Cobertura atual e projeção | `packages-coverage.spec.ts` |
| Compras | `purchases/suggestions/package-review.tsx` | Conferência da sugestão | `package-reports.e2e.test.ts` e `packages-coverage.spec.ts` |

## 4. Decisões de design

O catálogo separa situação, venda e disponibilidade para hoje. O assistente reutiliza a tabela do caixa e explicita a diferença entre vigência da proposta e prazo de uso. No retorno, o destaque é a ação da dose e a informação financeira vem em linha separada. O menu lembra a última área permitida na aba e preserva links diretos. Há uma visão clássica por unidade e usuário. A ficha identifica registros incompletos para revisão.

## 5. Verificação local

| Comando ou conjunto | Resultado verificado |
| --- | --- |
| `pnpm contracts:openapi` | Compilou e regenerou arquivos idênticos |
| `pnpm -r typecheck`, `pnpm -r lint`, `pnpm format:check` | Aprovados |
| `pnpm --filter @sl/contracts test` | 480 passaram |
| `pnpm --filter @sl/web exec vitest run --maxWorkers=3` | 3.820 passaram |
| `TZ=UTC pnpm --filter @sl/api exec vitest run --shard=N/3 --no-cache` | 1.064, 431 e 445 passaram em bases independentes |
| `SL_PERF=1` com `test/perf` | 31 passaram, separados da regressão |
| API de pacotes, disponibilidade, isolamento e eliminação de rede após a última revisão | 101 passaram, incluindo recolhimento e promessa imediata |
| Playwright com dados de demonstração | 401 passaram na visão anterior. Com recursos ativos passaram 50 de Pacotes e Caixa e 25 de Estoque e Caixa, com sobreposição. |
| `bash scripts/e2e-fullstack.sh` em bancos descartáveis | 98 passaram na regressão e 21 com as novas áreas. Três condicionais de e-mail passaram na rodada de desenvolvimento com 13 casos. Um cenário de unidade fechada depende da data e foi coberto por API e tela em relógio controlado. |
| Migração com histórico | Mesmas contagens e assinaturas em 21 tabelas nas duas amostras. Reversão, reaplicação e bloqueio da remoção após uso verificados. |

As contagens têm interseções. Os registros detalhados estão em `continuidade-pacotes-2026-12-17/testes.md` ao lado do checkpoint do projeto.

## 6. Capturas

Na pasta `/Users/luisamorim/CLAUDE/SAUDE LIVRE/continuidade-pacotes-2026-12-17`, abra `Relatorio-Pacotes.html`. As imagens em `antes/` e `depois/` foram obtidas no navegador com dados fictícios. Há 18 etapas na galeria, incluindo a ficha com duas de cinco doses aplicadas, uma agendada e duas a agendar.

## 7. Escopo

O pedido do proprietário abrangeu a implementação integral em ambiente isolado. Inclui API, contratos e esquema, supervisor e verificação em CI, além do escopo usual de interface do Codex. Não houve troca de dependências. O fluxo de CI mantém o nome do trabalho de Vendas e Caixa. A etapa opcional agora testa Pacotes também. O supervisor apenas repassa a configuração.

## 8. Limitações

O rascunho comercial permanece no navegador, separado por usuário, rede, unidade e origem. A simulação de preço requer cadastro e confirmação na tabela de vendas. O modelo empresarial continua sujeito às restrições atuais. Disponibilidade para hoje pressupõe uma dose livre por vacina, sem antecipar decisões clínicas. Mensagens, RNDS e fiscal ficaram em ambiente de teste. A equipe ainda precisa validar usabilidade, regras locais e credenciais em homologação.

## 9. Retomada no Claude

Leia `CHECKPOINT-PACOTES-CCA-2026-12-17.md`, `testes.md` e o inventário completo na pasta de continuidade. Revise as rotas `GET /api/v1/vaccine-packages/offers` e `POST /api/v1/package-journeys/query`, a migração `20261217192000_m09_vigencia_proposta` e os cenários concorrentes no caixa. Para homologação isolada, use `PACKAGE_WORKSPACE_UNITS` na Web e alinhe a configuração de Vendas. O valor padrão deixa a interface anterior disponível. Não aplicar o patch sobre os arquivos já modificados. A integração e a publicação dependem de nova autorização.

## 10. Riscos e cuidados

- Manter os campos de vigência em caso de retorno à visão anterior. O SQL de ensaio recusa remover colunas com dados.
- A busca de pessoas usa o corpo da requisição, com auditoria sem o termo digitado. Verificar as permissões da unidade de venda e da unidade de uso ao alterar esses contratos.
- Preservar a recusa da API após alteração de preço, termo ou composição. Não trocar ou dispensar doses automaticamente.
- Acompanhar o tempo das consultas com a distribuição de dados da homologação. A carga local não mede latência externa. Manter teclado e contraste nos dois temas.
