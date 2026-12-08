# T-0075 — Revisão do Claude

## Rodada 1 (08/12/2026)

**Parecer:** aprovada, com ajustes do Claude em testes fora do escopo do Codex e uma correção de acessibilidade no
cartão do lote (descritos abaixo).

Commits na branch do Codex:
- 328e439: o trabalho do Codex, como ele entregou;
- d55896b e 2a67342: os ajustes do Claude.

A base é a `feature/claude-estoque-inteligente` (ADR-0045, contratos 0.50.0, API da central do estoque). A tarefa foi
aberta no 32dd1d2; a base andou depois disso com as correções dos erros 1 a 5 da análise (2d9171d, bf91c90, 4666d66),
todas na API, sem tocar nos arquivos da tarefa.

### O pedido

Etapa 1 do pedido do proprietário para o estoque ("central inteligente de gestão de imunobiológicos"): o painel do
estoque, o estoque atual por unidade e consolidado, os lotes e vencimentos em ordem FEFO, o físico, reservado e
disponível separados, o mínimo, ideal e máximo por vacina, e o cartão de vencimentos na página inicial.

### Escopo

`node scripts/scope-guard.mjs --files <os 23 arquivos do Codex>`: todos no escopo de `.ai/scope/T-0075.json`.

- **Rotas:**
  - `estoque/page.tsx`: o painel; um `?lote=<uuid>` antigo vai para `/estoque/lotes?lote=`.
  - `estoque/atual/page.tsx` e `estoque/lotes/page.tsx` (novas).
  - `estoque/minimos/page.tsx`.
- **Telas** (`features/stock/center/`):
  - `url.ts`, `common.tsx`, `dashboard.tsx`, `charts.tsx`;
  - `current.tsx`, `lot-card.tsx`, `lots.tsx`;
  - `movements.tsx`, `alert-href.ts`.
- **Ajustes em telas que já existiam:**
  - `overview.tsx`, `shared.tsx` (navegação em grupos) e `operations.tsx` (mínimo, ideal e máximo);
  - `notifications/items.tsx`;
  - `dashboard/dashboard.tsx` e o novo `dashboard/stock-expiring.tsx`.
- **Testes:**
  - `tests/stock/center-screens.test.tsx` e `tests/stock/minimums.test.tsx` (novos);
  - `dashboard/dashboard.test.tsx`.
- **Handoff:** `.ai/handoffs/T-0075-codex.md`.

O `scope-guard --branch` sozinho aponta só os 8 arquivos de teste que o Claude ajustou (abaixo).

### O que mudou

- **Navegação do estoque** em quatro grupos, com `aria-current` na página aberta:
  - Visão: visão geral, estoque atual, lotes e vencimentos.
  - Entradas e saídas.
  - Controle.
  - Configurações: "Mínimo, ideal e máximo".
- **Painel (`/estoque`):**
  - **Cartões:** quantidades, valores e gestão (giro, cobertura, ruptura, sem movimentação, pedidos e transferências
    pendentes) e os alertas.
  - **Gráficos:** validade por faixa, mais e menos saída, e comparação das unidades. Cada gráfico tem uma tabela
    visível ao lado.
  - **Links:** cada indicador abre a lista que o explica, já filtrada (tabela de destinos no handoff).
  - **Números:** vêm da API. A tela não recalcula nenhum; a única soma é a quantidade de lotes das três faixas do
    cartão inicial.
  - **Sem custo ou sem preço:** o aviso diz quantas doses ficaram de fora do valor, em vez de contar como zero.
  - **Margem de contribuição:** aparece vazia, com "Aguardando tributos e taxas", sem número inventado.
- **Estoque atual (`/estoque/atual`):**
  - Filtros: busca, situação (várias de uma vez), ordem, e visão por unidade ou da rede.
  - Uma tabela no computador e cartões no celular.
  - Um painel lateral com o resumo, os lotes e os atalhos; o foco volta ao botão quando o painel fecha.
- **Lotes e vencimentos (`/estoque/lotes`):**
  - Filtros: faixas de validade, vacina, unidade e risco de vencer antes do uso. A ordem FEFO vem da API.
  - O cartão mostra físico, reservado, bloqueado e disponível, a origem, o livro-razão, o recolhimento e os valores.
  - As ações de lote, os frascos abertos e o livro-razão continuam operando só na unidade ativa, e a tela diz isso.
- **Mínimo, ideal e máximo:** três campos por vacina. O erro do contrato aparece no campo certo, e o ideal ou o
  máximo exigem o mínimo. Zerar uma vacina mantém os três valores das outras.
- **Página inicial:** o cartão "Vencem em até 30 dias" (doses e lotes, sem dinheiro). Ele só aparece com
  `stock.read` na unidade ativa.
- **Atualização:** a cada 60 s com a aba visível e ao voltar para a aba, mantendo a resposta anterior durante a
  recarga.

### Segurança, LGPD e regras

- **Valores:**
  - Só aparecem com `scope.financial` e com `money` ou `financial` na resposta. O aplicador não vê cartões de
    valor, "Valores" nem "R$" (conferido no E2E novo).
  - A API continua sendo quem decide: as respostas sem permissão financeira já chegam sem esses campos.
- **URL:** os filtros na URL são só identificadores (unidade, vacina, lote), o nome da vacina na busca, o período e
  enums. Nenhum dado de pessoa vai para a URL.
- **Navegador e console:** nada vai para `localStorage`, `sessionStorage` ou `console`. Não há `dangerouslySetInnerHTML`
  nem chamada de rede fora da fachada `features/stock/data`.
- **Escrita:** a central só lê. Todas as escritas continuam nas ações que já existiam (`LotActions`, frascos,
  aprovações, mínimos), com as mesmas permissões, confirmações e `Idempotency-Key` da fachada.
- **Indicadores:** não há indicador fictício. A margem de contribuição e as doses sem custo ou sem preço aparecem
  como ausentes, com o motivo.

### Ajustes do Claude

- **Acessibilidade no `center/lot-card.tsx` (arquivo do Codex):**
  - O aviso "Sem custo de entrada registrado" era um `<p>` dentro do `<dl>` dos valores, e o axe acusou
    `definition-list` nos lotes sem custo.
  - O aviso saiu do `<dl>` e fica logo abaixo dele, sem mudança visual.
- **Acessibilidade no `center/common.tsx` (arquivo do Codex):** o esqueleto de carregamento tinha `aria-label` sem
  papel (axe: `aria-prohibited-attr` no cartão da página inicial). Ganhou `role="status"`.
- **Abas do painel gerencial (`dashboard/management.tsx`, fora do escopo):**
  - Enquanto o painel carregava, a aba ativa apontava (`aria-controls`) para um painel que ainda não existia (axe:
    `aria-valid-attr-value`).
  - O erro já existia, mas o axe do `design-system.spec.ts` só o pegava quando o painel demorava, e o cartão novo
    da página inicial mudou esse tempo.
  - O esqueleto agora fica dentro do painel da aba ativa.
- **Testes antigos que seguem as telas novas** (fora do escopo; o Codex pediu no handoff, sem pôr fallback no código
  de produção):
  - `tests/api/supplies-data-layer.test.ts`: os casos `stock.center` e `stock.centerLots`, com o `periodDays: "90"`
    que a fachada completa.
  - `tests/notifications/screens.test.tsx` e `tests/stock/transfer-alerts.test.tsx`: os destinos `/estoque/lotes#…`.
  - `tests/stock/record-actions.test.tsx`: zerar o mínimo manda também o `idealDoses` e o `maxDoses`.
  - `tests/stock/open-vials.test.tsx` e `tests/stock/screens.test.tsx`: os cartões de lote estão na `StockLotsPage`.
- **E2E:**
  - `e2e/stock.spec.ts`:
    - os testes de lote abrem `/estoque/lotes`;
    - a navegação usa os nomes novos;
    - o teste novo "central do estoque: painel, estoque atual com o painel lateral e lotes (ADR-0045)" passa nas
      três larguras e nos dois temas, com o axe e sem rolagem horizontal;
    - o mesmo teste confere que o aplicador não vê valores.
  - `e2e/supplies-real.spec.ts`: a perda abre `/estoque/lotes`.
  - `e2e/design-system.spec.ts`: o painel inicial não tem mais o aviso "Estoque de vacinas (M04) … for implantado"
    (erro 8). O teste confere o cartão "Lotes vencendo em 30 dias" e o link dele.

### Observações (sem bloqueio)

- **Consulta extra para a lista de unidades:** a opção "Todas as unidades" lê uma central consolidada só para pegar
  `scope.units`. São uma consulta a mais por tela e um endpoint leve candidato na Etapa 5.
- **Eixo do gráfico de validade:** o eixo X esconde os rótulos no celular; a tabela ao lado dá os nomes das faixas.
- **Linhas da tabela do estoque atual:** recebem foco e têm `aria-label`, e o Enter abre o painel lateral.
- **Link antigo no inventário:** "Pessoas vacinadas com este lote" ainda aponta para `/estoque?lote=`, que agora
  redireciona para `/estoque/lotes?lote=`. Funciona; o ajuste do link fica para a próxima tarefa de tela.

### Verificação

- **Web:**
  - 182 arquivos e 3.198 testes passaram.
  - lint, typecheck e `prettier --check .` sem erro.
- **E2E do estoque (API fictícia):**
  - A primeira rodada achou o `definition-list` (corrigido acima).
  - Depois, 63 de 66 passaram.
  - Os 3 restantes são telas que a tarefa não mexeu (inventário, conferência do dia, leitura fora da faixa) e
    falharam por tempo no primeiro acesso do servidor de desenvolvimento. Rodados de novo, os 18 casos desses
    testes passaram.
- **E2E completo com a API fictícia (350 casos):**
  - **Primeira rodada:** 338 passaram, 10 falharam e 2 foram pulados.
  - **Corrigidos:**
    - 8 falhas no painel inicial: o `role="status"`, as abas do painel gerencial e o cartão no lugar do aviso;
    - 1 falha no Firefox (`sessao.spec.ts`), por uma recarga do servidor de desenvolvimento no meio da rodada.
  - **Rodados de novo:** `design-system`, `sessao`, `stock` e `finance-front-one`, com 132 passando.
    - O menu por perfil falhou uma vez por `ERR_ABORTED` na navegação. Repetido 3 vezes junto com os do painel, os
      12 casos passaram.
  - **Falha que já existia:** `finance-front-one.spec.ts:94`.
    - Ao enviar a despesa fixa para aprovação, o "Confirmar ação" não manda o pedido.
    - A mesma falha acontece na `feature/claude-estoque-inteligente`, sem a T-0075, e é fora do estoque.
    - A CI do `develop` de 07/12 passou com o build de produção.
    - Fica registrada para o financeiro.
- **Segredos e dependências:**
  - `gitleaks` nos arquivos da tarefa: só achados em `.next/` (saída local do servidor de desenvolvimento, fora do
    Git). O `gitleaks` do pre-commit passou nos commits 328e439, d55896b e 2a67342.
  - `pnpm audit --prod --audit-level high`: só 1 aviso de severidade baixa.
