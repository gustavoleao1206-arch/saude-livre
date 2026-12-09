# T-0078 — Revisão do Claude

## Rodada 1 (09/12/2026)

**Parecer:** aprovada, com um ajuste preventivo do Claude. Não houve pedido de correção ao Codex.

A base é a `feature/claude-estoque-inteligente`. Ela já trazia:
- a API da etapa 3 (ADR-0045, contratos 0.53.0), no f6fcbc16;
- as fachadas `createPurchaseQuotesData` (com `quoteCsv`), `stock.minimumSuggestions`, `stock.transferSuggestions` e
  `stock.supplierComparison`, com os mocks;
- os campos novos da sugestão de compra.

### O pedido

Etapa 3 do pedido do proprietário para o estoque (§23 a §28):
- a sugestão de compra corrigida;
- as cotações com vários fornecedores;
- o comparativo de fornecedores;
- o mínimo, o ideal e o máximo sugeridos;
- as transferências sugeridas entre unidades.

O sistema não compra, não transfere e não muda o mínimo sozinho.

### Escopo

`node scripts/scope-guard.mjs --base feature/claude-estoque-inteligente`: os 32 arquivos estão no escopo de
`.ai/scope/T-0078.json`.

- **Rotas novas:**
  - `compras/cotacoes`, `compras/cotacoes/nova` e `compras/cotacoes/[id]`;
  - `compras/comparativo`;
  - `estoque/transferencias/sugestoes`.
- **Rotas alteradas:** `estoque/transferencias/pedir` e `enviar` leem os parâmetros de preenchimento.
- **Componentes novos:**
  - `purchases/quotes/`: `common`, `create`, `list`, `detail`, `response`, `comparison` e `quotes.css`;
  - `purchases/comparison/page.tsx`;
  - `stock/replenishment/`: `minimums.tsx`, `transfers.tsx` e `prefill.ts`.
- **Telas que já existiam:**
  - `purchases/list.tsx` e `suggestions/page.tsx` e `table.tsx`;
  - `stock/operations.tsx`;
  - `stock/transfers/create.tsx` e `list.tsx`.
- **Testes:**
  - novos: `quotes-workflow`, `quotes-accessibility`, `supplier-comparison` e `replenishment-transfers`;
  - ajustados: `suggestions/page`, `minimums` e `transfers/screens`.

### O que foi conferido no diff

**Nada é gravado sem a confirmação da pessoa**
- **Sugestão de compra:** a única escrita continua sendo "Criar rascunho do pedido" (`purchases.create`). O pedido
  nasce como rascunho e segue a alçada de sempre. "Pedir cotação" só abre o diálogo preenchido; quem grava é "Criar
  cotação".
- **Cotação:**
  - "Salvar proposta" grava a resposta com a versão.
  - Os atalhos "Menor preço de cada item" e "Tudo com …" só mudam a escolha na tela.
  - "Gerar rascunhos dos pedidos" abre uma confirmação. Ela diz quantos pedidos, para quais fornecedores, que a alçada
    é a de sempre e que nada é enviado ao fornecedor. Só "Confirmar e gerar rascunhos" chama `placeOrders`.
  - O cancelamento exige o motivo.
  - O 409 (`resource.version_conflict` ou `purchase_quote.closed`) recarrega a cotação e avisa.
- **Mínimos:**
  - A sugestão (GET) não grava nada.
  - "Usar a sugestão" e "Usar todas as sugestões" copiam os três números para o formulário (`setValue`).
  - Quem grava é o "Salvar" de sempre, com a confirmação.
  - Os atalhos só aparecem com o `canApply` da API.
- **Transferências:**
  - "Pedir estas doses" e "Enviar estes lotes" só levam ao formulário, com ids e doses na URL.
  - O formulário aceita só ids das listas já carregadas (unidades, apresentações, lotes) e doses inteiras positivas,
    no máximo `STOCK_TRANSFER_MAX_LINES` linhas (`prefill.ts`). O que for ignorado é avisado.
  - A gravação continua sendo "Confirmar pedido" ou "Revisar envio" seguido de "Confirmar envio".
  - Com a unidade ativa errada, o botão fica desabilitado e diz para qual unidade trocar.
- **Comparativo:** só lê os recebimentos.

**Números da API, sem conta na tela**
- A sugestão mostra a conta que a API devolve:
  - a demanda é a maior entre a média e o comprometido;
  - os usáveis não contam o que vence antes do uso;
  - os pedidos ficam à parte do físico;
  - o que dá para transferir aparece em linha própria.
- O histórico curto e a falta de saída em 90 dias aparecem como avisos.
- O "mesmo período do ano passado" é só informação e não entra na conta.
- O prazo desconhecido aparece como "Prazo de entrega desconhecido". A tela não inventa um número.

**Dinheiro só com permissão**
- Os custos da sugestão e das transferências aparecem só com o `financial` da API.
- A "Compra evitada" é marcada como estimativa.
- O comparativo exige `stock.costs.read`.

**Impressão e CSV**
- A impressão mostra só o pedido de cotação: apresentação, fabricante, doses por embalagem, embalagens e doses.
  Preços e custos não aparecem.
- O CSV vem da fachada `quoteCsv`, que protege contra fórmula (testada na API de dados).

**Outros**
- Nada em `localStorage`, `sessionStorage` ou `console`. Nenhum dado de paciente.

### Ajuste do Claude na revisão

- **Contêiner das tabelas com rolagem** (`ScrollTable`, em `quotes/common.tsx`): agora é `relative`.
- **Por quê:** a T-0079 mostrou, no E2E, que textos `sr-only` (posição absoluta) dentro de uma tabela com rolagem
  escapam do contêiner quando nenhum ancestral está posicionado, e alargam a página. A mudança é preventiva.

### Verificação

- **Testes do Codex**, no handoff: lint, typecheck, 195 arquivos e 3.360 testes do web, e o Prettier passaram. O
  E2E não rodou no sandbox (EPERM na porta 3200).
- **Depois do ajuste**, os 7 arquivos de teste da tarefa passaram (74 testes), além do eslint, do
  `prettier --check apps/web` e do `tsc --noEmit`.
- **E2E (API fictícia)**, em `e2e/supplies.spec.ts`:
  - "etapa 3: compras e reposição — axe e responsividade": cotações, nova cotação, comparativo, sugestões de
    transferência e mínimos, nas três larguras e nos dois temas. O teste falha se a tela cair num estado de erro.
    Nos mínimos, "Usar a sugestão" preenche o formulário sem gravar.
  - "etapa 3: da cotação aos rascunhos dos pedidos": cria a cotação, registra a proposta, usa o atalho, confirma a
    geração e abre o rascunho, em 375 e 1.440 px.
  - A sugestão de compra não tem rota na API fictícia (desde a T-0054). O "Pedir cotação" dela fica com o E2E
    completo. O resultado está no relatório da etapa 3.
- **Segredos:** o `gitleaks` do pre-commit passou no bb69f98a.

### Observações (sem bloqueio)

- **Guarda das telas de cotação:** as três telas exigem `purchases.write`, como a API. Quem só lê compras não vê
  as cotações. Isso segue a decisão 5 da etapa 3.
- **Lista de vacinas nas sugestões de transferência:** o filtro lê o catálogo inteiro (`allPages`). Isso é pouco
  hoje e é candidato a filtro leve na etapa 5.
