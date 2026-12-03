---
id: T-0055
titulo: Botão "Exportar para o contador" na tela fiscal (exportação contábil mensal por CNPJ)
responsavel: codex
branch: feature/codex-T-0055-exportar-para-o-contador
worktree: ../saude-livre-worktrees/codex-T-0055
base: develop (o do dia; a base antiga já foi juntada)
prompt: .ai/prompts/codex/T-0055-exportar-para-o-contador.md
contrato: "0.32.0 (provisório): GET /fiscal/accounting-export/options e GET /fiscal/accounting-export (fiscal-export.ts)"
escopo: .ai/scope/T-0055.json
depende_de: [C-35, ADR-0032]
criada_em: 2026-12-01
nao_rodar_antes_de: 2026-12-02 12:54
---

# T-0055 — Exportar para o contador

## Objetivo
Na tela fiscal, o botão "Exportar para o contador" abre a escolha do CNPJ e do mês (o mês anterior sugerido) e baixa
o ZIP do contador pela fachada, só para quem tem `fiscal.export` de rede, com as recusas como mensagens claras.

## Arquivos reservados (trava)
`apps/web/src/features/fiscal/**` (menos `data.ts`), `apps/web/src/mocks/fiscal/**`, `apps/web/tests/fiscal/**`.

## Critérios de aceite (resumo)
Botão só com `fiscal.export` de rede; CNPJ e mês das opções da API; o arquivo salvo com o nome da API; o mês em
andamento avisado; recusas (mês futuro, limite por hora, pacote grande demais) claras; acessível, 768 px; lint,
tipos, testes e prettier verdes.

## Histórico
- 2026-12-01 — criada (pending), com a fachada da exportação e os stubs do mock (Claude). Não rodar o Codex antes de
  02/12/2026, às 12h54 (cota do Codex).
- 2026-12-01 — a base passa a ser o `develop` do dia: a `feature/claude-m13-exportacao-contabil` já entrou nele.
- 2026-12-02 — em andamento (worktree `codex-T-0055`), a partir da T-0059, da T-0057 e da T-0053 revisadas (`a49666b`, a caminho do `develop`).
- 2026-12-02 — aprovada na rodada 1 e integrada ao `develop` (parecer em `.ai/reports/T-0055-review.md`).
