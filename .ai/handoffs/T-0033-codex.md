# T-0033 — Frente 1 do financeiro

## O que foi feito

- Meu caixa: receita extra com categorias agrupadas e limite, estado sem categorias, lista de despesas/receitas/sangrias/suprimentos com horário e situação, pedido de estorno com motivo, retirada de pedido e de suprimento, bloqueio de fechamento pendente e mensagens do catálogo. O operador não vê aviso de comprovante duplicado nem saldo esperado.
- Conferência: seção “Estornos do caixa” com contador completo de pendentes, filtro e cursor; aprovação/recusa com resumo, efeito financeiro e nota obrigatória na recusa; botões ausentes para o próprio usuário. Relatório inclui receitas, duplicidade, estornos e transferências canceladas. Fechamento forçado avisa/bloqueia pedidos pendentes e preserva o tratamento de erros da API.
- Financeiro: receita recebida e despesa já paga em um passo, contraparte reaproveitada, categorias de venda e descendentes excluídas da receita, conta ativa do CNPJ/unidade, data validada no fuso da unidade. Conferência posterior no detalhe, filtro de pendentes e link do título para a despesa fixa. Alertas apontam para as listas correspondentes.
- Despesas fixas: páginas protegidas com `requireSession`/`SessionSync`, lista com situação/unidade/cursor, formulário de criação/edição, aviso antes de editar ativo, detalhe com carimbos/motivos e títulos gerados, todas as transições e separação de autor/último editor/aprovador.
- Mocks: substituídos os provisórios pelas regras das operações novas, com versões, autorização, transações, auditoria e razão. A baixa em um passo reutiliza `recordSettlement`, extraído do caminho existente. Geração mensal preserva dia de vencimento, limita meses curtos, respeita período e não duplica modelo/vencimento. Próximo vencimento é recalculado na alteração do calendário.
- Auditoria: rótulos novos de campos. Retirada a exceção dos dois alertas em `companies-finance.test.ts`.
- Interface: componentes e tokens existentes, formulários POST com confirmação, diálogos com título/foco, estados de erro/carregamento/vazio, tabelas com caption e células empilhadas abaixo de 1024 px, links novos com altura mínima de 24 px e botões seguindo o padrão mínimo de 40 px. Carimbos novos das despesas fixas e conferência posterior usam o fuso da unidade do registro.

## Arquivos

### Páginas e telas

- `apps/web/src/app/(app)/financeiro/pagar/page.tsx`
- `apps/web/src/app/(app)/financeiro/despesas-fixas/page.tsx`
- `apps/web/src/app/(app)/financeiro/despesas-fixas/[id]/page.tsx`
- `apps/web/src/features/cash/session.tsx`
- `apps/web/src/features/cash/movements.tsx`
- `apps/web/src/features/cash/reversals.tsx`
- `apps/web/src/features/cash/review.tsx`
- `apps/web/src/features/finance/titles.tsx`
- `apps/web/src/features/finance/recurring.tsx`
- `apps/web/src/features/finance/shared.tsx`
- `apps/web/src/features/finance/table.module.css`
- `apps/web/src/features/finance/dashboard.tsx`
- `apps/web/src/features/sales/shared.tsx`
- `apps/web/src/features/admin/audit-changes.ts`

### Mocks e testes

- `apps/web/src/mocks/commerce/cash.ts`
- `apps/web/src/mocks/commerce/titles.ts`
- `apps/web/src/mocks/commerce/finance.ts`
- `apps/web/src/mocks/commerce/settlements.ts`
- `apps/web/src/mocks/commerce/store.ts`
- `apps/web/src/mocks/commerce/seed.ts`
- `apps/web/src/mocks/commerce/README.md`
- `apps/web/tests/commerce/companies-finance.test.ts`
- `apps/web/tests/commerce/front-one.test.ts`
- `apps/web/tests/commerce/front-one-screens.test.tsx`

Além deste relatório. Nenhuma fachada, contrato, dependência, API, configuração de segurança, arquivo de E2E ou arquivo fora do escopo foi editado. Sem commit ou acesso à rede externa.

## Testes e saída

Executados na worktree em 28/11/2026. Todos os comandos abaixo terminaram com código 0:

```text
pnpm --filter @sl/web lint
$ eslint .
(sem erros ou avisos)

pnpm --filter @sl/web typecheck
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully

pnpm --filter @sl/web test
$ vitest run
Test Files  106 passed (106)
     Tests  2124 passed (2124)
  Duration  19.91s

pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
Checking formatting...
All matched files use Prettier code style!

git diff --check
(sem saída)

node scripts/scope-guard.mjs --branch feature/codex-T-0033 --files <todos os arquivos alterados e novos>
scope-guard: usando escopo específico de T-0033 (.ai/scope/T-0033.json).
scope-guard: 25 arquivo(s) verificados na branch feature/codex-T-0033 — todos no escopo de T-0033.
```

O Vitest emite um aviso preexistente sobre suporte nativo a caminhos do tsconfig no Vite; nenhuma configuração/dependência foi alterada. A primeira execução completa encontrou três regressões na apresentação do suprimento; corrigidas mantendo o texto “valor · situação”. A suíte final acima inclui as correções e os testes novos, inclusive histórico de estorno em ordem inversa, geração mensal sem repetição e recálculo do próximo vencimento.

Logs locais de apoio: `/tmp/t33-lint.log`, `/tmp/t33-types.log`, `/tmp/t33-tests.log`, `/tmp/t33-prettier.log`, `/tmp/t33-scope.log`, `/tmp/t33-e2e.log`.

## Pendências e dúvidas para o Claude

1. **E2E e inspeção visual em navegador:** o comando exigido foi executado, mas o sandbox recusou abrir a porta local. Não foi possível certificar visualmente as seis combinações de largura (375/768/1440) e tema, nem executar axe `target-size` no build de produção. Não foram criados ou alterados E2E.

   ```text
   WEB_PORT=3200 pnpm --filter @sl/web test:e2e
   Error: listen EPERM: operation not permitted 0.0.0.0:3200
   Error: Process from config.webServer was not able to start. Exit code: 1
   ```

2. **Filtros ausentes do contrato de títulos:** `FinanceTitleListQuery` não aceita conferência posterior nem `recurringPayableId`, e os dois campos não pertencem ao item resumido de lista. A tela usa exclusivamente as fachadas existentes: busca os detalhes da página para os selos; quando esses filtros estão ativos, percorre todas as páginas, consulta os detalhes e só então filtra/pagina. Isso evita omitir títulos de páginas posteriores, mas gera consultas adicionais. Uma futura extensão de contrato/listagem pode eliminar esse custo; nada bloqueia o fluxo atual.
3. **Job do mock:** a geração diária é simulada deterministicamente na aprovação e nas consultas de modelos ativos, usando `commerceMockControls.now`. Não há temporizador em segundo plano. O contrato oferece os últimos carimbos de cada ação; a linha do tempo apresenta esses carimbos, sem inventar histórico de revisões não fornecido pela API.

Não houve necessidade de dependências novas ou alteração de arquivos do Claude.

## Rodada 2

### Correções

- A lista de títulos faz uma chamada `finance.titles({ ...filtros, cursor })` por página. Removidas a leitura de detalhes por linha e a varredura de todas as páginas para filtrar. “Conferência pendente” envia `postReviewPending: "true"`; o parâmetro de URL `recurringId` é repassado como `recurringPayableId`.
- Os selos “Conferência posterior pendente” / “Conferido por …” e o link “Despesa fixa” usam `FinanceTitleListItem`. O mock preserva `postReviewed` e `recurringPayableId` pela projeção no esquema 0.19.5 e aplica ambos os filtros antes da paginação, excluindo cancelados da conferência pendente.
- Despesas e receitas extras estornadas aparecem como “Estornada”. A sangria continua usando o rótulo do contrato. Preservados os demais rótulos exigidos pela revisão, a estrutura visual e os estilos.
- Testes da tela espionam a fachada: nenhuma chamada de detalhe ao abrir, filtrar ou carregar mais; uma chamada de lista por página nos modos normal, conferência pendente e despesa fixa. Verificam selos, vínculo e reinício do cursor ao filtrar. Testes do mock cobrem os dois filtros, sua combinação, paginação, carimbo preenchido/nulo, vínculo e exclusão de cancelados/conferidos.

### Arquivos desta rodada

- `apps/web/src/features/finance/titles.tsx`
- `apps/web/src/features/cash/movements.tsx`
- `apps/web/src/mocks/commerce/titles.ts`
- `apps/web/tests/commerce/front-one-screens.test.tsx`
- `apps/web/tests/commerce/front-one.test.ts`
- `.ai/handoffs/T-0033-codex.md`

### Validação

Executados em 28/11/2026, todos com código 0:

```text
pnpm --filter @sl/web lint
$ eslint .
(sem erros ou avisos)

pnpm --filter @sl/web typecheck
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully

pnpm --filter @sl/web test
Test Files  106 passed (106)
     Tests  2129 passed (2129)
  Duration  19.76s

pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
All matched files use Prettier code style!

git diff --check
(sem saída)

node scripts/scope-guard.mjs --branch feature/codex-T-0033 --files <seis caminhos acima, separados por vírgula>
scope-guard: 6 arquivo(s) verificados na branch feature/codex-T-0033 — todos no escopo de T-0033.
```

Os 43 testes direcionados também passaram. O Vitest mantém o aviso preexistente sobre `vite-tsconfig-paths`. Logs locais: `/tmp/t33-r2-targeted.log`, `/tmp/t33-r2-lint.log`, `/tmp/t33-r2-types.log`, `/tmp/t33-r2-tests.log`, `/tmp/t33-r2-prettier.log` e `/tmp/t33-r2-scope.log`.

### Pendências e solicitações ao Claude

Nenhuma nova solicitação. A pendência de contrato da rodada 1 foi resolvida pela 0.19.5 e por estas alterações. Conforme a revisão, o E2E e a validação visual no build de produção ficaram a cargo do Claude; nenhum E2E foi executado ou editado nesta rodada. Sem commits, rede, dependências novas ou alterações fora do escopo.
