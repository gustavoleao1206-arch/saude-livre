---
id: T-0068
titulo: As mães já cadastradas como responsáveis legais — o cartão do administrador e a sugestão no balcão
responsavel: codex
branch: feature/codex-T-0068-maes-como-responsaveis
worktree: ../codex-T-0068
base: feature/claude-maes-responsaveis (contratos 0.43.0)
prompt: .ai/prompts/codex/T-0068-maes-como-responsaveis.md
contrato: 0.43.0 (patients.ts: MotherLinkPreviewSchema, MotherLinkApplyRequestSchema, MotherLinkResultSchema, MotherSuggestionSchema, MOTHER_MATCH_OUTCOME_LABELS; problema patient.mother_links_changed)
depende_de: [ADR-0040]
criada_em: 2026-12-05
---

# T-0068 — As mães já cadastradas como responsáveis legais

## Objetivo

Pedido do proprietário (05/12/2026): "nos cadastros a responsável legal do menor é a mae cadastrada no sistema".
Escolha: "Ligar a mãe já cadastrada (Recomendado)".

A API, os contratos, a fachada (`features/patients/data.ts`: `motherLinksPreview`, `applyMotherLinks` e
`Patient.motherSuggestion`) e o mock (`src/mocks/patients/data.ts`) estão prontos. Esta tarefa faz as telas:
1. o cartão "Mães como responsáveis legais" em Importar planilhas (prévia, "Ligar N mães", resultado);
2. a sugestão no cadastro do menor sem responsável legal;
3. o atalho para o cadastro na aplicação de vacina do menor sem responsável.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0068.json`.

## Critérios de aceite (resumo)

- Administrador da rede: vê as contagens (sem nomes), liga com confirmação e vê o resultado; número mudado → a
  mensagem e a prévia nova, sem ligar nada.
- Cadastro do menor: a sugestão de cada resultado, com a ação certa (ligar, completar a mãe, cadastrar a mãe com o
  nome preenchido ou escolher).
- Aplicação: o menor sem responsável tem o atalho para o cadastro.
- Acessível (rótulos, `role="status"`/`alert`, foco), a 375 px sem cortar.

## Histórico

- 2026-12-05: criada e em andamento (in-progress). Executada da worktree feature/claude-maes-responsaveis, por isso o
  caminho é relativo a ela.
- 2026-12-05: entregue pelo Codex (lint, typecheck e 3.129 testes do web verdes; o E2E dele parou no `EPERM` da
  porta, fora do sandbox).
- 2026-12-05: aprovada na rodada 1, com o singular "Ligar 1 mãe" e "1 mãe ligada." ajustado pelo Claude. Commit do
  Codex 097ff3b, integrado no b893030. Parecer em `.ai/reports/T-0068-review.md`.
