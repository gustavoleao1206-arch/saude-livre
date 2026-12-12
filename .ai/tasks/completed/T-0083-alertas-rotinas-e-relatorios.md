---
id: T-0083
titulo: Central de alertas, regras, rotinas, relatórios programados e resumo do dia
responsavel: codex
branch: feature/codex-T-0083-alertas-rotinas-e-relatorios
worktree: ../codex-T-0083
base: feature/claude-estoque-inteligente (contratos 0.55.0, ADR-0045 etapa 5)
prompt: .ai/prompts/codex/T-0083-alertas-rotinas-e-relatorios.md
contrato: 0.55.0 (`packages/contracts/src/stock-management.ts`, `stock.ts`)
depende_de: [T-0081, T-0082]
criada_em: 2026-12-12
---

# T-0083 — Alertas, regras, rotinas, relatórios programados e resumo do dia (etapa 5 do ADR-0045)

## Objetivo

As telas da etapa 5 (pedido do proprietário, seções 40, 41 e 43; aprovação de 12/12/2026), menos o histórico (T-0084).
A API, a fachada e o mock estão prontos. Faltam:
- a central de alertas com as quatro prioridades (`/estoque/alertas`);
- as regras dos alertas (`/estoque/alertas/regras`);
- as rotinas automáticas com as execuções e o "Reprocessar" (`/estoque/rotinas`);
- os relatórios programados, com impressão e CSV (`/estoque/relatorios-programados`);
- o resumo do dia e a prioridade no painel do estoque;
- o link do alerta por vacina (`vaccineId`) e a central de avisos, que hoje não compila;
- os links novos na navegação do estoque (incluindo o "Histórico" da T-0084).

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0083.json`.

## Critérios de aceite (resumo)

- Nenhuma tela movimenta estoque, compra, muda preço, descarta ou envia mensagem; "Reprocessar" com confirmação.
- Regras: travados sem edição; desligar com confirmação; só o gestor da rede edita.
- Relatórios: custos escondidos sem `stock.costs.read`; CSV só com `reports.export`.
- 375, 768 e 1440 px sem rolagem lateral da página; claro e escuro; teclado e leitor de tela; impressão.
- `pnpm --filter @sl/web lint`, `typecheck`, `test` e `prettier` verdes.

## Histórico

- 2026-12-12 — criada (Claude), em paralelo com a T-0084 (escopos sem interseção)
- 2026-12-12 — em andamento (Claude): worktree criada da `feature/claude-estoque-inteligente` (camada de dados em 83e04be7)

- 12/12/2026: aprovada pelo Claude (revisão em `.ai/reports/T-0083-review.md`) e integrada em `feature/claude-estoque-inteligente`.
