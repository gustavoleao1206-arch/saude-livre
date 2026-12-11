---
id: T-0082
titulo: Perdas, descartes, arquivos, rastreio do lote e relatório do recolhimento
responsavel: codex
branch: feature/codex-T-0082-perdas-descartes-e-rastreio
worktree: ../codex-T-0082
base: feature/claude-estoque-inteligente (contratos 0.54.0, ADR-0045 etapa 4)
prompt: .ai/prompts/codex/T-0082-perdas-descartes-e-rastreio.md
contrato: 0.54.0 (`packages/contracts/src/stock-sanitary.ts`, `purchase-suggestions.ts`)
depende_de: [T-0076, T-0078]
criada_em: 2026-12-09
---

# T-0082 — Perdas, descartes, arquivos, rastreio e recolhimento (etapa 4 do ADR-0045)

## Objetivo

A segunda metade das telas da etapa 4 (pedido do proprietário, seções 36 e 39; aprovação de 09/12/2026). A API, a
fachada e o mock estão prontos. Faltam:
- a central de perdas (`/estoque/perdas`);
- os descartes (`/estoque/descartes`): aguardando destinação, registrar, listar e cancelar;
- o componente de arquivos (`features/stock/attachments/`), reutilizável;
- o rastreio do lote (`/estoque/lotes/[id]/rastreio`) e o relatório do recolhimento
  (`/estoque/recolhimentos/[id]/relatorio`), com impressão;
- a perda por vencimento na sugestão de compra;
- "Perdas" e "Descartes" na navegação do estoque.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0082.json`.

## Critérios de aceite (resumo)

- O descarte só com a escolha das perdas e a confirmação; o cancelamento com motivo e `stock.adjust`.
- Pessoas só quando a API manda, com as mensagens de restrição; nenhum botão de enviar mensagem.
- Arquivo baixado como arquivo, nunca exibido inline; nada do conteúdo em URL, storage ou `console`.
- 375, 768 e 1440 px sem rolagem lateral da página; claro e escuro; teclado e leitor de tela; impressão.
- `pnpm --filter @sl/web lint`, `typecheck`, `test` e `prettier` verdes.

## Histórico

- 2026-12-09 — criada (Claude), em paralelo com a T-0081 (escopos sem interseção)
- 2026-12-11 — em andamento (Claude): worktree criada da `feature/claude-estoque-inteligente` (camada de dados em e4c4f949)
- 2026-12-11 — aprovada e integrada (Claude), parecer em `.ai/reports/T-0082-review.md`
