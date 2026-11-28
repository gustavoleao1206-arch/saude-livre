# T-0033 — Revisão do Claude (telas da frente 1 do financeiro)

**Parecer: aprovada na rodada 2** (28/11/2026). Na `feature/claude-financeiro-gerencial`: commit único das telas `a23583e` (squash das rodadas `7979fb5` e `8711b7f` da `feature/codex-T-0033-telas-caixa-despesas`) e o E2E do Claude em `0efc96b`.

## O que foi entregue

Telas das decisões 35 a 37 (27/11/2026), sobre a API das C-22a e C-22b (contratos 0.16.0 e 0.16.1) e a 0.19.5 desta revisão:
- **Meu caixa (`/vendas/caixa`):**
  - a receita extra, com o limite da unidade e as categorias de receita que não são de venda (o aviso quando não há nenhuma);
  - a lista dos lançamentos da sessão (despesas, receitas extras, sangrias e suprimentos) com a hora e a situação;
  - pedir o estorno da despesa, da receita extra e da sangria a receber; retirar o próprio pedido; retirar o suprimento ainda não entregue;
  - o aviso e a recusa do fechamento com pedido pendente (`cash.reversal_pending`).
- **Conferência e aprovações (`/vendas/aprovacoes`):**
  - a seção **Estornos do caixa**, com o contador dos pendentes, o filtro e o cursor;
  - aprovar (nota opcional) e recusar (motivo obrigatório), com o efeito no dinheiro; os botões escondidos no próprio pedido;
  - no relatório da sessão, as receitas extras (com o aviso do comprovante repetido) e os pedidos de estorno.
- **Financeiro:**
  - **Receita recebida** e **Despesa já paga** num passo só (título e baixa), sem as categorias de venda na receita;
  - o selo da **conferência posterior**, o botão **Conferir** (escondido para quem lançou) e o filtro **Conferência pendente**;
  - o vínculo do título com a despesa fixa; os alertas novos levam às listas certas.
- **Despesas fixas (`/financeiro/despesas-fixas`):** a lista, o formulário (com o aviso de que o ativo alterado volta para a aprovação), o detalhe com a linha do tempo e todas as transições, com a separação entre quem cria ou altera e quem aprova.
- **Mocks:** as regras da API no caixa e nos títulos; a baixa em um passo reaproveita o caminho da baixa do mock. A exceção provisória dos alertas saiu de `tests/commerce/companies-finance.test.ts`.

## Rodada 1 (`7979fb5`)

- **Conferido pelo Claude:**
  - escopo verde (25 arquivos);
  - 718 testes de componente e de dados do web na branch, já com a 0.19.5;
  - o mock do caixa conferido contra a API: um pedido pendente por lançamento, a decisão por outra pessoa, a aprovação só com a sessão aberta, o estorno da sangria cancelando a transferência, a recusa do fechamento e do recebimento no cofre com pedido pendente.
- **Segurança e LGPD:**
  - nenhum CPF;
  - nada em `localStorage`/`console`;
  - a URL leva só a situação, a marca da conferência e o id do modelo.
- **Achados:**
  1. **A lista de títulos lia o detalhe de cada título** da página para os selos e, com os filtros novos, lia todas as páginas e todos os detalhes. A causa estava no contrato: a lista não trazia a conferência posterior nem o modelo. Correção do Claude, **contratos 0.19.5** (`4cf2c40`):
     - `FinanceTitleListItem` passou a trazer `postReviewed` e `recurringPayableId`;
     - a lista ganhou os filtros `postReviewPending` e `recurringPayableId`, com o teste da API.
  2. Texto: "Estornado" na despesa e na receita extra → "Estornada".

## Rodada 2 (`8711b7f`)

- A lista de títulos faz uma leitura por página, com os filtros da 0.19.5, e os selos saem do item.
- Os testes espionam a fachada: nenhuma leitura de detalhe ao abrir, filtrar ou carregar mais.
- O mock aplica os dois filtros antes da paginação.
- Escopo verde. O único aviso do scope guard é `packages/contracts/src/generated/openapi.ts`, que veio do commit do Claude (`4cf2c40`) e não foi tocado pelo Codex.

## Testes executados pelo Claude

- **API (contrato 0.19.5):** `finance-settled-recurring.e2e.test.ts` e os testes dos títulos, 7 de 7, no banco próprio `sl_fin_test` (com as migrações dos Pacotes e da NFS-e aplicadas).
- **E2E novo com mocks** (`e2e/finance-front-one.spec.ts`), **no build de produção** (`CI=1`):
  - o caixa: receita extra, pedido de estorno e aprovação por outra pessoa;
  - o financeiro: despesa já paga com a conferência posterior por outra pessoa e a despesa fixa aprovada por outra pessoa;
  - axe e largura em 375, 768 e 1440 px, nos temas claro e escuro.
  - Resultado da rodada 1: **8 de 8**. As duas falhas iniciais eram do próprio E2E (o endereço lido antes da navegação e o nome do botão "Confirmar").
- **`pnpm check --e2e`** e os **E2E de ponta a ponta**: ver "Verificação final".

## Verificação final (28/11/2026, na `feature/claude-financeiro-gerencial` depois do squash)

- **`pnpm check --e2e`:**
  - passaram contratos (build), prettier, lint, tipos, OpenAPI em dia, scope guard, gitleaks e auditoria de dependências;
  - testes: contratos 212, web 2.129, API 1.162 (2 pulados);
  - E2E com o servidor de desenvolvimento: 247 de 255. As 8 falhas eram todas na espera do "Carregando…" sumir (5 s), seis delas em telas fora desta tarefa (pacotes e consentimentos): lentidão do `next dev` sob carga.
- **E2E com mocks no build de produção (`CI=1`, como a CI):**
  - suíte completa: 253 passaram, 1 instável (`commerce-4b`, depósito, passou na repetição) e 1 falhou (`commerce.spec.ts:283`). Nas duas tentativas, o `page.goto` foi abortado logo depois de `useProfile`: uma leitura da tela anterior voltou 401 com os cookies trocados e levou ao login.
  - O teste é anterior a esta tarefa, e a tela do caixa não ganhou leitura nova (as ações usam o mesmo `done`). Isolado passou 4 de 4.
  - O E2E novo tinha o mesmo risco: ele agora sai da tela (`about:blank`) antes de cada troca de perfil (`944b2e6`).
  - Depois disso, `commerce`, `commerce-4b` e `finance-front-one` três vezes seguidas em paralelo: **102 de 102**.
- **E2E de ponta a ponta** (`CI=1 pnpm test:e2e:fullstack`, API real em produção, banco próprio `sl_fin_e2e_test` zerado e semeado pelo script): **60 de 60**.
- **Não executado:** HawkScan (sem `HAWK_API_KEY`).

## Pendências

- O `commerce.spec.ts:283` pode falhar de novo sob carga pela mesma disputa na troca de perfil. A correção geral (esperar as leituras da tela em `useProfile`, ou sair da tela antes) vale para todos os E2E e fica para uma tarefa do Claude, fora desta.
- As migrações das C-22a e C-22b já estão no `sl_dev` (integração da sessão principal); a 0.19.5 não tem migração.
