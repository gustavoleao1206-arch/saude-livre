# ADR-0010 — Livro-razão de estoque com função única de lançamento

- **Status:** aceito (12/11/2026, com a aprovação das fases A–C do M03/M04 pelo proprietário; `.ai/architecture/M03-M04-suprimentos-estoque.md`, seções 2.4.7, 3.1 e 3.2). Implementado na C-08 (migração `20261112230000_m03_m04_suprimentos_estoque`).

## Contexto

O estoque de vacinas precisa de três garantias:
- o saldo de cada unidade × lote é sempre igual à soma dos movimentos;
- nenhuma dose sai sem rastro: vencida, bloqueada ou além do disponível;
- operações simultâneas (duas perdas do último frasco, perda × bloqueio, recebimento × recolhimento) não deixam saldo negativo.

A fundação (`ARCHITECTURE.md` §5) já previa um livro-razão imutável com saldo materializado. A revisão adversarial da proposta (R1–R22) mostrou o que faltava para isso valer também contra erro da própria API:
- o saldo pode ser alterado por fora do razão;
- uma dose bloqueada pode não pertencer a bloqueio nenhum;
- o vencido é conferido só na aplicação.

## Decisão

### 1. Três colunas e tipos fechados

- **Cada movimento** (`stock_movements`) grava `on_hand_delta`, `reserved_delta` e `blocked_delta`.
- **Tipos:** `entry`, `opening`, `adjust_in`, `reversal`, `return_to_supplier`, `loss`, `adjust_out`, `block`, `unblock`, `reserve`, `release`, `consume`, `transfer_out` e `transfer_in`.
- **CHECK de sinais por tipo** (a mesma tabela de `STOCK_MOVEMENT_SIGNS` em `@sl/contracts`), mais um CHECK das referências obrigatórias:
  - entrada → item do recebimento;
  - estorno, devolução e saldo inicial → pedido aprovado;
  - estorno → movimento estornado;
  - ajuste → inventário;
  - perda → motivo.
- **No saldo** (`stock_balances`): CHECK de colunas não negativas e de `reserved + blocked ≤ on_hand`.

### 2. Um único escritor: `stock_post()`

- **Função** `SECURITY DEFINER`, dona `sl_owner`, `search_path` fixo, EXECUTE só para o `sl_app`.
- **Dentro da função o RLS continua valendo:** `FORCE` e política sem papel, então ela só enxerga o tenant de `app.tenant_id`. Sem `app.tenant_id`, recusa.
- **Privilégios do `sl_app`:** SELECT em `stock_balances` e `stock_movements`, nada mais. A coluna `stock_blocks.doses_remaining` também só muda pela função.
- **Passos da função:**
  1. trava o lote (`FOR SHARE`);
  2. confere o vencido no fuso da unidade (o "hoje" vem do banco, não da API);
  3. cria e trava o saldo (`FOR UPDATE`);
  4. confere o invariante;
  5. enche ou esvazia o bloqueio apontado;
  6. grava o movimento e o saldo.
- **Recusas:** saem com um código estável no início da mensagem, porque o adaptador do driver só repassa a mensagem: `stock_insufficient_available`, `stock_lot_expired`, `stock_block_mismatch` e `stock_post_not_found`. A API traduz para o `Problem`.

### 3. Cada dose bloqueada pertence a um bloqueio

- **Movimento:** com `blocked_delta ≠ 0`, ele aponta `stock_blocks` (CHECK).
- **Bloqueio:**
  - nasce vazio (gatilho);
  - a função enche até as doses iniciais e esvazia;
  - encerra no zero;
  - encerrado não muda.
- **Origem:** decide quem libera (`STOCK_BLOCK_RELEASE_PERMISSION`). O recolhimento é o bloqueio de rede.

### 4. Dupla barreira nos livros-razão

- Movimentos, itens e lotes do recebimento, recusas e leituras de temperatura: só INSERT/SELECT para o `sl_app`, e um gatilho recusa UPDATE/DELETE também para o dono.
- **Registros que só fecham uma vez** (recolhimento, recebimento estornado, pedido do estoque decidido, bloqueio): o gatilho aceita só as colunas do fechamento, e uma vez.

### 5. Ordem global das travas

- **Ordem para todas as operações:** pedido → itens do pedido → lote → recolhimento → saldo → bloqueio → inventário.
- **Na `stock_post`:** lote `FOR SHARE` e saldo/bloqueio `FOR UPDATE`. Recolhimento e correção de validade travam o lote `FOR UPDATE`.
- **Vários lotes numa transação:** lance em ordem crescente de `(lot_id, unit_id)`.

### 6. Correção sempre por movimento novo

- Estorno (`reversal` com `reverses_id`) e ajuste de inventário; nunca alteração.
- A validade do lote só muda pela correção aprovada (controle duplo), com privilégio de coluna.

### 7. Conferência

- `stock_ledger_divergences()` (SECURITY INVOKER) devolve as divergências entre o saldo, a soma do razão e a soma dos bloqueios.
- Usada pelo job diário (C-10) e pelos testes depois de cada caso de estoque.

### 8. Controle duplo também no banco

- **Quem aprova o pedido de compra:** não está entre o criador, os editores (`editor_ids`, só crescem) e quem submeteu (CHECK).
- **Pedido do estoque:** não é decidido por quem pediu (CHECK).
- **Inventário:** não é aprovado por quem contou (gatilho).

## Mudanças em relação à proposta (registradas aqui)

- **Uma tabela `stock_requests`, com `kind`:**
  - substitui `stock_loss_requests`, `stock_returns` e as aprovações soltas de estorno, saldo inicial e correção de validade;
  - as linhas ficam em `lines` (jsonb validado na API);
  - é uma fila de aprovação só para quem tem `stock.adjust`.
- **FKs para `tenants`, `units` e `users` só na migração** (seção MANUAL), como os índices parciais: os modelos `Tenant`, `Unit` e `User` do Prisma não ganham dezenas de campos de volta. Um diff gerado pelo Prisma a partir do banco vai propor apagá-las: essa parte não se aplica.

## Consequências

- **A API nunca escreve saldo diretamente:** todo lançamento passa pela função (wrapper `StockLedger` na C-10). Os testes chamam a mesma função (`test/support/stock.ts`).
- **Erro de programação na API** (sinal trocado, bloqueio esquecido, vencido aplicado) **vira recusa do banco**, não divergência silenciosa.
- **O consumo (M08), a reserva (M07) e a transferência (M10)** usam os tipos que já existem, sem migração do razão.
- **Custo:** a função trava o lote em modo compartilhado em cada lançamento. Operações de rede (recolhimento) esperam os lançamentos em andamento daquele lote, o que é o comportamento desejado.
