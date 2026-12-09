---
id: T-0079
titulo: Rentabilidade do estoque — custos, margens por CNPJ, simulador de preço e curva ABC
responsavel: codex
branch: feature/codex-T-0079-rentabilidade-e-curva-abc
worktree: ../codex-T-0079
base: feature/claude-estoque-inteligente (contratos 0.53.0, ADR-0045 etapa 3)
prompt: .ai/prompts/codex/T-0079-rentabilidade-e-curva-abc.md
contrato: 0.53.0 (`packages/contracts/src/stock-intelligence.ts`)
depende_de: [T-0076]
criada_em: 2026-12-09
---

# T-0079 — Rentabilidade, margens, simulador e curva ABC (etapa 3 do ADR-0045)

## Objetivo

A metade financeira da etapa 3 (pedido do proprietário, §29–34; aprovação de 09/12/2026). A API, a fachada e o mock
estão prontos. Faltam as telas:
- a **rentabilidade** (`/estoque/rentabilidade`): resumo do período, tabela por vacina, recortes e notas;
- o **simulador de preço** (com `C.simulatePrice`; não grava);
- as **margens e tributos por CNPJ** (`/estoque/margens`);
- a **curva ABC** (`/estoque/curva-abc`);
- o grupo "Resultados" na navegação do estoque.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0079.json`.

## Critérios de aceite (resumo)

- Nenhum preço muda: o simulador só simula; o link para a tabela de preços aparece só com `sales.prices.manage`.
- Estimativas marcadas; o que veio nulo fica vazio com o motivo das `notes`.
- Nenhum texto que sugira aplicar vacina para evitar perda.
- 375, 768 e 1440 px sem rolagem lateral da página; claro e escuro; teclado e leitor de tela.
- `pnpm --filter @sl/web lint`, `typecheck`, `test` e `prettier` verdes.

## Histórico

- 2026-12-09 — criada e em andamento (Codex), em paralelo com a T-0078 (escopos sem interseção)
