# T-0036 — Relatório de entrega do Codex

## 1. Resumo

Implementados os complementos do M09 na worktree, sem commit: condições comerciais versionadas, duplicação, resumo comercial, aba “Meus pacotes”, extrato para impressão, cobertura na agenda/sala de vacina, descarte no estorno, origem e envio RNDS simulado, pessoas por lote, relatórios e demanda para compras.

**Aceite visual/E2E pendente:** o sandbox recusou `listen` na porta 3200. Há uma limitação de contrato para mostrar a cobertura na agenda a um perfil que tenha **somente** `appointments.read`, descrita nas seções 8 e 9.

## 2. Arquivos criados/alterados

- `.ai/handoffs/T-0036-codex.md`
- `apps/web/src/app/(app)/pacotes/demanda/page.tsx`
- `apps/web/src/app/(app)/pacotes/extrato/[id]/page.tsx`
- `apps/web/src/app/(app)/pacotes/relatorios/page.tsx`
- `apps/web/src/config/navigation.ts`
- `apps/web/src/features/admin/audit-changes.ts`
- `apps/web/src/features/applications/flow.tsx`
- `apps/web/src/features/applications/history.tsx`
- `apps/web/src/features/applications/lot-patients.tsx`
- `apps/web/src/features/applications/official-record.tsx`
- `apps/web/src/features/applications/queue.tsx`
- `apps/web/src/features/applications/record.tsx`
- `apps/web/src/features/appointments/actions.tsx`
- `apps/web/src/features/appointments/list.tsx`
- `apps/web/src/features/appointments/new.tsx`
- `apps/web/src/features/appointments/package-coverage.tsx`
- `apps/web/src/features/appointments/shared.tsx`
- `apps/web/src/features/packages/catalog.tsx`
- `apps/web/src/features/packages/doses.tsx`
- `apps/web/src/features/packages/editor.tsx`
- `apps/web/src/features/packages/pricing.tsx`
- `apps/web/src/features/packages/print-statement.tsx`
- `apps/web/src/features/packages/reports.tsx`
- `apps/web/src/features/packages/shared.tsx`
- `apps/web/src/features/packages/statement.tsx`
- `apps/web/src/features/patients/detail.tsx`
- `apps/web/src/features/stock/lot-actions.tsx`
- `apps/web/src/mocks/applications/data.ts`
- `apps/web/src/mocks/applications/store.ts`
- `apps/web/src/mocks/mocks.test.ts`
- `apps/web/src/mocks/packages/data.ts`
- `apps/web/src/mocks/packages/reads.ts`
- `apps/web/src/mocks/session.ts`
- `apps/web/tests/admin/applications-audit.test.ts`
- `apps/web/tests/admin/audit-revision.test.tsx`
- `apps/web/tests/applications/screens.test.tsx`
- `apps/web/tests/appointments/screens.test.tsx`
- `apps/web/tests/packages/complete.test.tsx`
- `apps/web/tests/packages/screens.test.tsx`

## 3. Componentes

| Componente | Caminho em apps/web/src | Comportamento | Testes |
| --- | --- | --- | --- |
| PackageEditor / Composition | features/packages/editor.tsx e shared.tsx | Sem prazo/meses, unidades ativas, histórico por versão | packages/complete.test.tsx e screens.test.tsx |
| PackageDetailPage / CommercialSummary | features/packages/catalog.tsx e pricing.tsx | Duplicação, comparação com avulsos, preços ausentes | packages/complete.test.tsx |
| PatientPackages / PackageStatementContent | features/packages/statement.tsx e features/patients/detail.tsx | Aba por permissão, totais, retorno, valores, dose e aplicação completa | packages/complete.test.tsx |
| PackageStatementPrintPage | features/packages/print-statement.tsx | Página protegida, nome sem CPF, portal de impressão, aviso não fiscal | packages/complete.test.tsx |
| PackageReportsPage / ReportContent / DemandContent | features/packages/reports.tsx | Período limitado, filtros, contagens/valores, CRM, falta de estoque | packages/complete.test.tsx |
| PackageTable | features/packages/statement.tsx | Tabela com caption no desktop e linhas como cartões nas larguras menores | packages/complete.test.tsx |
| AppointmentPackageCoverage / NewAppointment | features/appointments/package-coverage.tsx e new.tsx | Selo, paciente/dose pelo link, dose vencida e erros junto ao campo | appointments/screens.test.tsx |
| ApplicationFlow / Queue | features/applications/flow.tsx e queue.tsx | Cobertura, vencimento, erro de unidade, aviso de baixa local | applications/screens.test.tsx |
| ApplicationRecord / OfficialRecord / Reversal | features/applications/record.tsx, official-record.tsx e history.tsx | Origem, descarte, situação oficial, confirmação e reprocessamento | applications/screens.test.tsx |
| LotPatients / LotActions | features/applications/lot-patients.tsx e features/stock/lot-actions.tsx | Consulta auditada, pessoas, origem e estorno por lote | applications/screens.test.tsx |

## 4. Decisões de design

- Resumo de balcão antes dos detalhes: contratadas, aplicadas, disponíveis, pago, a receber e próximo retorno. Datas de agendamento/aplicação usam o fuso da respectiva unidade. Prazo sem horário usa data civil.
- A aba consulta o extrato apenas ao abrir. A impressão tem rota própria `/pacotes/extrato/[id]`, sem nome ou CPF na URL. Renderiza só o nome da pessoa, os pacotes e as doses; nenhum identificador pessoal.
- Formulários, diálogos, erros, foco e tokens reutilizam o design system. Todas as tabelas novas têm `caption`; em telas menores as linhas aparecem como cartões. Valores e cabeçalhos podem quebrar linha.
- O resumo comercial usa somente `pricing`, inclusive para quem tem `packages.read` sem `sales.read`. Nenhum desconto é recalculado pela tela.
- Relatórios não consultam cadastro de pacientes nem exibem pessoas: só contagens e valores, com link para `/crm`. Os filtros de pacote/vacina são obtidos do relatório sem esses dois filtros, dispensando permissões adicionais de catálogo.
- Navegação interna de Pacotes tem os subitens pedidos; o shell existente é plano e apresenta “Pacotes · Relatórios” e “Pacotes · Demanda para compras”, cada um com suas permissões alternativas.
- A agenda recebe `patientId` e `entitlementId`, consulta a pessoa e pré-seleciona a dose. Remarcação abre o agendamento existente. `package.expired` aparece junto da dose mesmo quando a API retorna só o código, sem caminho de campo.
- As situações RNDS, inclusive cancelamento, passam por `officialRecordLabel`. Reprocessar só aparece no erro e com permissão na unidade da aplicação; a confirmação explica que a aplicação não muda.
- Os alertas de vendas já renderizam `alert.message` de forma genérica, incluindo `package_expired`; não foi necessário editar telas de vendas fora do escopo.

## 5. Validação

| Comando | Resultado | Nº de testes |
| --- | --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, sem avisos | — |
| `pnpm --filter @sl/web typecheck` | Aprovado: Next typegen e TypeScript | — |
| `pnpm --filter @sl/web test` | Aprovado: 104 arquivos | 2.054 aprovados |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado | — |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado na inicialização do servidor pelo sandbox | 0 executados |
| `node scripts/scope-guard.mjs --base HEAD --branch feature/codex-T-0036-telas-pacotes-completo` | Aprovado: 39 arquivos | — |
| `git diff --check` | Aprovado | — |

27 testes adicionados em relação à base. Resumos da última execução:

```text
$ eslint .
(saída 0, sem avisos)

$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
(saída 0)

Test Files  104 passed (104)
Tests       2054 passed (2054)
Duration    18.00s

Checking formatting...
All matched files use Prettier code style!

scope-guard: 39 arquivo(s) verificados na branch
feature/codex-T-0036-telas-pacotes-completo — todos no escopo de T-0036.

E2E:
Failed to start server
Error: listen EPERM: operation not permitted 0.0.0.0:3200
Process from config.webServer was not able to start. Exit code: 1
```

Cobertura adicionada: condições e histórico, duplicação e preços ausentes; extrato e prazo pela versão vendida, mesmo CNPJ, valores, aplicações, retorno, ações por perfil e aba escondida; impressão sem CPF; cobertura na agenda/fila, vínculo pelo link e erros junto à dose; descarte obrigatório com motivo e recuperação da dose; envio pendente, erro, simulação, reprocessamento e cancelamento; pessoas do lote e auditoria; filtros, limite do período, CRM e falta para compras. As fachadas são substituídas no próprio arquivo de teste.

## 6. Capturas de tela

Nenhuma captura gerada. A inicialização do servidor local foi recusada pelo sandbox (`listen EPERM 0.0.0.0:3200`). Não declaro conferência visual, contraste medido, impressão paginada ou ausência de rolagem horizontal comprovados em navegador. Os componentes usam quebra de texto, grids com `min-w-0` e tabela/cartões, mas ainda precisam da conferência em 375, 768 e 1440 px, claro e escuro.

## 7. Escopo

Sem desvios. Fachadas `features/*/data.ts`, contratos, API, bibliotecas de segurança, mocks de comércio, telas de caixa/financeiro/fiscal, E2E, dependências e configurações não foram modificados. Nenhum commit, push ou acesso externo à rede.

## 8. Limitações e pendências conhecidas

- **Agenda com permissão exclusiva de leitura:** `AppointmentItem` não informa origem/nome do pacote. O selo usa `sales.entitlements`, autorizado pela API apenas a `sales.read` ou `applications.write`. Para perfis com essas permissões, a cobertura funciona na agenda e no detalhe; para um perfil somente `appointments.read`, a consulta adicional não é feita. Não foram ampliadas permissões para contornar o contrato.
- **Mocks de comércio preservados:** continuam gerando `usableUntil: null` e `expired: false` no seu próprio retorno de direitos. Os novos leitores de pacotes calculam o prazo a partir da confirmação e da versão gravada no item, sem alterar vendas/doses. Se a versão não estiver disponível, o prazo fica nulo. A aplicação mock também consulta essa versão quando disponível. A integração do retorno original do mock de vendas permanece com sua sessão responsável.
- **Leitura do mock de agenda:** como não há getter público e seu diretório está fora do escopo, os leitores usam o método existente `list`, em blocos de até 31 dias, após validar a permissão pública do extrato/relatório/demanda. A sessão interna de leitura é limitada à unidade consultada. O extrato consulta desde a confirmação até hoje + 366 dias (a grade admite no máximo 365 dias de antecedência). Testes com agenda isolada podem informar `packageReadControls.appointments`.
- **RNDS exclusivamente simulado:** novas aplicações mock começam pendentes; `processOfficialRecords(store?, outcome?)` permite confirmação/erro determinísticos, e `RNDSFALHA…` falha no primeiro envio. Não há transmissor real nem automação de envio externa.
- A auditoria dos leitores mock é observável em `packageReadControls.reads` e `applicationsStore.lotReads`; a auditoria real permanece responsabilidade da API.

## 9. Solicitações ao Claude

1. Executar E2E e a conferência visual nas seis combinações de largura/tema em ambiente que permita abrir a porta 3200. Ajustar os E2E/API fictícia sob sua responsabilidade aos textos e endpoints novos, se necessário.
2. Para completar a cobertura da agenda com `appointments.read` isolado, incluir origem/nome do pacote em `AppointmentItem` ou fornecer uma consulta de cobertura autorizada à agenda. A implementação atual respeita as permissões dos endpoints existentes.
3. Integrar prazo/unidades ao retorno de `mocks/commerce/sales` quando a sessão responsável liberar esse trabalho. Os leitores novos já usam a versão vendida sem gravar no estado de comércio.

Nenhuma dependência adicional solicitada.

## 10. Riscos percebidos

- Autorização permanece na API; esconder ações não substitui a validação. Os mocks não são usados pelas fachadas de produção.
- Leituras de extrato e lote contêm dados pessoais/de saúde e continuam auditadas pela API. Relatórios mostram só agregados; não há CPF nos componentes novos, nomes em URL, logs de pessoas ou armazenamento local.
- A consulta complementar de cobertura pode gerar uma chamada paginada por atendimento exibido na agenda. Uma origem incorporada ao contrato de agendamento eliminaria essas chamadas e resolveria a limitação de permissão acima.
- Acessibilidade visual, foco em navegador e layout impresso ainda exigem a validação impedida pelo sandbox.

## Rodada 2

Correções da revisão concluídas sobre o contrato 0.19.4, sem commit. As seções anteriores preservam o histórico da rodada 1: a limitação do selo para `appointments.read` (seção 8), a solicitação de contrato correspondente (item 2 da seção 9) e o risco de consultas por atendimento (seção 10) estão resolvidos nesta rodada.

### Alterações

- `AppointmentPackageCoverage` renderiza exclusivamente `AppointmentItem.package`: “Coberto pelo pacote · {packageName}”, ou nada quando nulo. Foram removidos hooks, paginação, consulta `sales.entitlements` e dependência de permissões comerciais.
- O selo fica junto da respectiva vacina na lista e no detalhe, permanece após registrar chegada e aparece também nas doses do diálogo de remarcação.
- O mock de agendamentos lê a dose correspondente em `getCommerceStore(session).entitlements` ao montar o item e copia somente `packageId` e `packageName`. Dose avulsa ou vacina a vender recebe `package: null`. Nenhum arquivo de `mocks/commerce` foi editado; a leitura não altera seu estado.
- `ApplicationFlow` não usa mais `packages.statement`. O aviso obtém o nome em `session.units` ou exibe “Dose vendida em outra unidade: o lote baixado é o desta unidade.”

### Arquivos desta rodada

- `apps/web/src/features/appointments/package-coverage.tsx`
- `apps/web/src/features/appointments/list.tsx`
- `apps/web/src/features/appointments/actions.tsx`
- `apps/web/src/features/applications/flow.tsx`
- `apps/web/src/mocks/appointments/data.ts`
- `apps/web/tests/appointments/screens.test.tsx`
- `apps/web/tests/appointments/mock.test.ts`
- `apps/web/tests/applications/screens.test.tsx`
- `.ai/handoffs/T-0036-codex.md`

### Testes e verificações

Oito casos adicionados e testes existentes ajustados. Cobertura: lista/detalhe com e sem pacote para administrador e perfil exclusivamente `appointments.read`; ausência de consultas de doses; selo na remarcação e após chegada; mock com pacote, avulsa e vacina a vender, preservando o estado de comércio em criação/lista/detalhe/remarcação/chegada; sala de vacina com nome conhecido ou ausente na sessão, sem leitura auditada do extrato. O teste de recusa de outra pessoa jurídica foi mantido.

| Comando | Resultado final |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, saída 0 |
| `pnpm --filter @sl/web typecheck` | Aprovado: Next typegen e TypeScript, saída 0 |
| `pnpm --filter @sl/web test` | 104 arquivos e 2.062 testes aprovados, saída 0 |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado, saída 0 |
| `node scripts/scope-guard.mjs --base HEAD --branch feature/codex-T-0036-telas-pacotes-completo` | Aprovado: 9 arquivos no escopo |
| `git diff --check` | Aprovado, saída 0 |

A primeira execução de typecheck identificou `null` em uma fixture de `DoseEntitlement.package`, cujo contrato usa ausência (`undefined`); a fixture foi corrigida e as quatro verificações foram repetidas com sucesso. `AppointmentItem.package` continua usando `null`, conforme seu contrato.

E2E e conferência visual não executados nesta rodada, conforme atribuição expressa ao Claude. Sem novas dependências, mudanças de contrato, alterações fora do escopo ou solicitações adicionais.
