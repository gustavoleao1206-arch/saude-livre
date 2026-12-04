---
id: T-0065
titulo: Conferência do estoque físico — as telas da conferência do dia, dos avisos e do frasco aberto
responsavel: codex
branch: feature/codex-T-0065-conferencia-do-estoque
worktree: ../codex-T-0065
base: feature/claude-conferencia-estoque (contratos 0.40.0)
prompt: .ai/prompts/codex/T-0065-conferencia-do-estoque.md
contrato: 0.40.0 (stock.ts: scope/day/dayLots/closed, dayApplications, StockOpenVial, avisos novos; notifications.ts: rotinas novas; applications.ts: openVial)
depende_de: [ADR-0038]
criada_em: 2026-12-04
---

# T-0065 — Conferência do estoque físico: as telas

## Objetivo

O pedido do proprietário, de 03/12/2026: "Isso mesmo minha preocupação é o estoque físico não bater com o do sistema".

Ele escolheu "As duas de uma vez":
- a conferência do dia, com os avisos ao gerente e o lembrete de contar;
- o controle do frasco multidose aberto.

A API, os contratos, a fachada e a API fictícia estão prontos (ADR-0038). Esta tarefa faz as telas:
- "Conferir o dia" e a contagem com os lotes do dia primeiro;
- as pistas da falta para quem aprova;
- a seção "Frascos abertos", com a perda já preenchida;
- os links dos avisos novos;
- as rotinas novas da central;
- o selo do frasco aberto na escolha do lote.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0065.json`.

## Critérios de aceite (resumo)

- **A conferência do dia exige os lotes do dia.** Ela fecha sozinha ("Conferido sem diferença") quando tudo bate. Com
  diferença, espera quem aprova. Quem conta nunca vê o esperado.
- **Quem aprova vê:**
  - as aplicações do dia por lote;
  - o link para as pessoas vacinadas com o lote;
  - o link para a fila.

  Só quem aprova (e não contou) cancela a contagem enviada.
- **O frasco aberto aparece com as doses e a hora.** Vencido com sobra, mostra "Registrar perda" já preenchido (com o
  `openVialId`). A perda é sempre um clique de uma pessoa.
- **`alertHref` atende `stock_inventory`, `unit` e `stock_open_vial`.** As três rotinas novas aparecem, e o prazo do
  inventário atrasado é editável.
- **Na escolha do lote,** o lote com frasco aberto tem o selo.

## Histórico

- 2026-12-04: criada e em andamento (in-progress). Executada da worktree feature/claude-conferencia-estoque, por isso
  o caminho é relativo a ela.
- 2026-12-04: aprovada na rodada 1 (`.ai/reports/T-0065-review.md`): commit 66befaf na branch do Codex e junção na
  feature/claude-conferencia-estoque (b914a5d). O Claude pôs o E2E de ponta a ponta da conferência do dia no
  `supplies-real.spec.ts`.
