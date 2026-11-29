# T-0030 — Relatório de entrega do Codex

## 1. Resumo do que foi entregue

Removidos os campos, valores iniciais, filtro, selos e avisos de AFE/licença sanitária das telas de fornecedores, compras e recebimentos. O componente `LicenseBadge` foi removido. Mocks alinhados aos contratos 0.12.1: fornecedores sem os campos removidos, compras sem recusa por licença, opções e alertas sem licença, recebimentos novos com `quarantine: false` e sem bloqueio automático de quarentena.

Preservadas as recusas por fornecedor inativo, as demais validações de pedidos e estoque e a quarentena histórica. Nenhum E2E ou fachada de dados foi alterado.

## 2. Arquivos criados/alterados

- `apps/web/src/features/purchases/detail.tsx`
- `apps/web/src/features/purchases/form.tsx`
- `apps/web/src/features/stock/receipt-form.tsx`
- `apps/web/src/features/suppliers/suppliers.tsx`
- `apps/web/src/mocks/supplies/README.md`
- `apps/web/src/mocks/supplies/purchases.ts`
- `apps/web/src/mocks/supplies/stock-receipts.ts`
- `apps/web/src/mocks/supplies/stock.ts`
- `apps/web/src/mocks/supplies/store.ts`
- `apps/web/src/mocks/supplies/suppliers.ts`
- `apps/web/tests/stock/domain.test.ts`
- `apps/web/tests/stock/final-review.test.ts`
- `apps/web/tests/stock/options.test.ts`
- `apps/web/tests/stock/screens.test.tsx`
- `apps/web/tests/supplies/data.test.ts`
- `apps/web/tests/supplies/round2-screens.test.tsx`
- `apps/web/tests/supplies/round3-screens.test.tsx`
- `apps/web/tests/supplies/screens.test.tsx`
- `.ai/handoffs/T-0030-codex.md` (este relatório).

## 3. Componentes

| Componente | Caminho em apps/web/src | Variantes | Testes |
| --- | --- | --- | --- |
| SuppliersPage / SupplierDetailPage / SupplierForm | features/suppliers/suppliers.tsx | Lista, detalhe, criação, edição | Campos e filtro ausentes; contato, situação e busca preservados |
| PurchaseForm / PurchaseFormPage | features/purchases/form.tsx | Novo pedido e rascunho | Fornecedor ativo permite criar; inatividade após carga retorna erro acessível; observações preservadas |
| PurchaseDetailPage | features/purchases/detail.tsx | Estados e transições de pedido | Aprovação ativa; recusa de fornecedor inativo; ações e permissões existentes |
| ReceiptFormPage | features/stock/receipt-form.tsx | XML e manual | Recebimento por Aplicador, fornecedor ausente/inativo, demais avisos |
| ReceiptsPage (sem alteração de implementação) | features/stock/receipts.tsx | Histórico | Selo Quarentena visível quando o recebimento histórico tem `quarantine: true` |

## 4. Decisões de design e justificativas

- Lista de fornecedores com duas colunas de filtros a partir de `md` (768 px), acompanhando os dois controles restantes. Mantidos rótulos, foco e componentes existentes.
- Texto de apoio passou a “Cadastro e contato dos fornecedores”.
- Detalhe do pedido deixou de consultar fornecedores separadamente: a consulta existia somente para o selo removido. O nome continua vindo do próprio pedido.
- Mantida a regra anterior de editar observações do rascunho com fornecedor atual inativo, com aviso. Criar, trocar para inativo, submeter e aprovar continuam sujeitos à recusa `supplier.inactive`.
- O teste de encerramento de recolhimento agora simula explicitamente um recebimento histórico em quarentena; não usa campos removidos para gerar uma entrada nova em quarentena.

## 5. Comandos e resultados

| Comando | Resultado | Nº de testes |
| --- | --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado; execução final sem avisos | — |
| `pnpm --filter @sl/web typecheck` | Aprovado; tipos de rotas gerados e TypeScript sem erros | — |
| `pnpm --filter @sl/web test` | Aprovado; 95 arquivos | 1.856 |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado | — |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Impedido pelo sandbox antes dos testes: `listen EPERM: operation not permitted 0.0.0.0:3200` | 0 |
| `git diff --check` | Aprovado | — |
| `node scripts/scope-guard.mjs --base HEAD --branch feature/codex-T-0030` | Aprovado; 19 arquivos no escopo da tarefa | — |

Resumos das verificações finais:

```text
$ eslint .
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
Checking formatting...
All matched files use Prettier code style!

Test Files  95 passed (95)
     Tests  1856 passed (1856)
  Duration  18.17s

scope-guard: 19 arquivo(s) verificados na branch feature/codex-T-0030 — todos no escopo de T-0030.
```

A primeira execução da suíte teve 1 falha em 1.856: o novo teste de inatividade esperava uma redação diferente da mensagem real. Corrigido para conferir `problemCodeInfo("supplier.inactive").message`. A execução adicional com `pnpm --filter @sl/web test -- tests/supplies tests/stock` executou novamente a suíte completa (95 arquivos, 1.856 testes aprovados; os argumentos não restringiram a execução).

Não foi observada falha intermitente em `tests/supplies/round2-screens.test.tsx` nas execuções realizadas.

Busca `rg -n 'license|afeNumber|LicenseBadge' apps/web/src apps/web/tests`: nenhuma ocorrência. A busca pelos textos em português encontra apenas comentários históricos na fachada `features/suppliers/data.ts`, pertencente ao Claude e não alterada, além dos testes negativos que verificam a ausência dos textos.

## 6. Capturas de tela

Não produzidas: o servidor local do Playwright foi impedido de abrir a porta 3200. Não há validação visual em navegador para declarar.

## 7. Desvios do escopo

Nenhum. Alterações restritas à política `.ai/scope/T-0030.json` e a este relatório. Sem commits, dependências novas ou acesso à rede externa.

## 8. Limitações e pendências conhecidas

Verificação visual em tablet de 768 px e E2E pendentes por bloqueio da porta no sandbox. Responsividade revisada no código; testes de componentes não comprovam layout real ou contraste no navegador.

## 9. Solicitações ao Claude

Executar os E2E existentes e conferir as telas em 768 px em ambiente que permita iniciar o servidor local. Nenhuma solicitação de dependência, contrato, endpoint ou alteração de configuração.

## 10. Riscos percebidos

Nenhuma mudança em autenticação, autorização real, CSP ou tratamento de dados pessoais. Mocks usam somente dados sintéticos. Bloqueios por chegada fora da faixa e recolhimento permanecem; quarentena histórica permanece legível e coberta por testes. A limitação de evidência visual está registrada acima.
