---
id: T-0078
titulo: Compras e reposição — sugestão de compra corrigida, cotações, comparativo de fornecedores, mínimo sugerido e sugestão de transferência
responsavel: codex
branch: feature/codex-T-0078-compras-e-reposicao
worktree: ../codex-T-0078
base: feature/claude-estoque-inteligente (contratos 0.53.0, ADR-0045 etapa 3)
prompt: .ai/prompts/codex/T-0078-compras-e-reposicao.md
contrato: 0.53.0 (`packages/contracts/src/stock-intelligence.ts`, `purchase-quotes.ts`, `purchase-suggestions.ts`)
depende_de: [T-0076]
criada_em: 2026-12-09
---

# T-0078 — Compras e reposição (etapa 3 do ADR-0045)

## Objetivo

A metade "compras e reposição" da etapa 3 (pedido do proprietário, §23–28; aprovação de 09/12/2026). A API, as
fachadas e o mock estão prontos. Faltam as telas:
- a **sugestão de compra corrigida** (os campos novos da 0.53.0 e "Pedir cotação");
- as **cotações** (`/compras/cotacoes`): pedir, exportar (CSV e impressão), registrar propostas, comparar, escolher o
  fornecedor de cada item e gerar os rascunhos dos pedidos;
- o **comparativo de fornecedores** (`/compras/comparativo`);
- o **mínimo sugerido** em `/estoque/minimos` (só preenche o formulário);
- a **sugestão de transferência** (`/estoque/transferencias/sugestoes`), que preenche o pedido ou o envio.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0078.json`.

## Critérios de aceite (resumo)

- Nada é comprado, cotado, transferido nem gravado sem a confirmação da pessoa no formulário de sempre.
- Nada de previsão onde a API mandou nulo; a conta sempre à vista.
- Custos só com `financial`; ações pelos `canApply`, `canRequest` e `canDispatch` da resposta.
- 375, 768 e 1440 px sem rolagem lateral da página; claro e escuro; teclado e leitor de tela.
- `pnpm --filter @sl/web lint`, `typecheck`, `test` e `prettier` verdes.

## Histórico

- 2026-12-09 — criada e em andamento (Codex), em paralelo com a T-0079 (escopos sem interseção)
