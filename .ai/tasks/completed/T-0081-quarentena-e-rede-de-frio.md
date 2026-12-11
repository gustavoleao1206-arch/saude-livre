---
id: T-0081
titulo: Quarentena, avaliação técnica e rede de frio
responsavel: codex
branch: feature/codex-T-0081-quarentena-e-rede-de-frio
worktree: ../codex-T-0081
base: feature/claude-estoque-inteligente (contratos 0.54.0, ADR-0045 etapa 4)
prompt: .ai/prompts/codex/T-0081-quarentena-e-rede-de-frio.md
contrato: 0.54.0 (`packages/contracts/src/stock-sanitary.ts`, `stock.ts`)
depende_de: [T-0076, T-0079]
criada_em: 2026-12-09
---

# T-0081 — Quarentena, avaliação técnica e rede de frio (etapa 4 do ADR-0045)

## Objetivo

A primeira metade das telas da etapa 4 (pedido do proprietário, seções 10, 37 e 38; aprovação de 09/12/2026). A API, a
fachada e o mock estão prontos. Faltam:
- pôr em quarentena com o motivo, e a lista de bloqueios com "Aguardando avaliação técnica";
- o detalhe do bloqueio (`/estoque/bloqueios/[id]`) com os agendamentos afetados e a avaliação técnica;
- a rede de frio: cadastro completo, registro manual, próximas datas, ocorrências, lotes no equipamento, gráfico e a
  quarentena dos lotes depois de uma leitura fora da faixa;
- o link do alerta `stock_block` e o link "Relatório" na lista de recolhimentos.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0081.json`.

## Critérios de aceite (resumo)

- A tela nunca sugere liberar nem pré-marca a decisão; a liberação pede confirmação com o texto do prompt.
- "Registro manual" e a última medição; nada de "tempo real".
- O nome da pessoa só quando a API manda.
- 375, 768 e 1440 px sem rolagem lateral da página; claro e escuro; teclado e leitor de tela.
- `pnpm --filter @sl/web lint`, `typecheck`, `test` e `prettier` verdes.

## Histórico

- 2026-12-09 — criada (Claude), em paralelo com a T-0082 (escopos sem interseção)
- 2026-12-11 — em andamento (Claude): worktree criada da `feature/claude-estoque-inteligente` (camada de dados em e4c4f949)
- 2026-12-11 — aprovada e integrada (Claude), parecer em `.ai/reports/T-0081-review.md`
