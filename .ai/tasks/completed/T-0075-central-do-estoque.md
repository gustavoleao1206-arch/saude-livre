---
id: T-0075
titulo: Central do estoque — painel, estoque atual, lotes e vencimentos, mínimo/ideal/máximo
responsavel: codex
branch: feature/codex-T-0075-central-do-estoque
worktree: ../codex-T-0075
base: feature/claude-estoque-inteligente (contratos 0.50.0, ADR-0045)
prompt: .ai/prompts/codex/T-0075-central-do-estoque.md
contrato: 0.50.0 (`packages/contracts/src/stock-center.ts`; `StockMinimum` com ideal e máximo)
depende_de: []
criada_em: 2026-12-08
---

# T-0075 — Central do estoque (etapa 1 do ADR-0045)

## Objetivo

O proprietário pediu em 08/12/2026 a central inteligente do estoque de vacinas. A API da etapa 1 está pronta
(`GET /stock/center` e `GET /stock/center/lots`, fachada e mock). Faltam as telas:
- a **Visão geral** vira o painel com indicadores clicáveis, filtros de unidade e período, gráficos e alertas;
- **Estoque atual** (novo): unidade × vacina, consolidado por vacina, situação, cobertura, ruptura, valores e painel
  lateral;
- **Lotes e vencimentos** (novo): faixas de validade, lote a lote com origem, razão e risco, as ações do lote, os frascos
  abertos e as movimentações (saem da visão geral);
- **Mínimo, ideal e máximo** no lugar de "Mínimos";
- o cartão "Lotes vencendo em 30 dias" da página inicial com dados reais.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0075.json`.

## Critérios de aceite (resumo)

- Os números vêm só da API (`stock.center` e `stock.centerLots`): nenhum cálculo de indicador na tela além de formatar.
- Valores em dinheiro só quando `financial` é verdadeiro; sem ele, as colunas e os cartões de valor não aparecem.
- Cada indicador leva à lista filtrada correspondente.
- Recarga a cada 60 segundos e ao voltar à aba.
- 375, 768 e 1440 px sem rolagem lateral da página; claro e escuro; teclado e leitor de tela.
- `pnpm --filter @sl/web lint`, `typecheck`, `test` e `prettier` verdes.

## Histórico

- 2026-12-08 — criada (pending)
- 2026-12-08 — em andamento (Codex)
- 2026-12-08 — aprovada na rodada 1 com ajustes do Claude (`.ai/reports/T-0075-review.md`); integrada na `feature/claude-estoque-inteligente`
