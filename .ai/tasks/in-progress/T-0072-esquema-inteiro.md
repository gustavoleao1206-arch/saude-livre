---
id: T-0072
titulo: Agendar o esquema inteiro (melhoria A2 da análise do eAgenda)
responsavel: codex
branch: feature/codex-T-0072-esquema-inteiro
worktree: ../codex-T-0072
base: feature/claude-esquema-inteiro (com a A5, contratos 0.47.0)
prompt: .ai/prompts/codex/T-0072-esquema-inteiro.md
contrato: 0.47.0 (`appointments.ts`: a proposta do esquema e a marcação em lote)
depende_de: [T-0071]
criada_em: 2026-12-06
---

# T-0072 — Agendar o esquema inteiro

## Objetivo

O proprietário aprovou em 06/12/2026 a melhoria A2 da análise do eAgenda (resposta à pergunta E2; ADR-0042).
- Ao marcar uma dose, a tela propõe as doses seguintes do esquema (ou do pacote), cada uma no próximo dia aberto com
  vaga.
- A recepção confere, muda o dia e a hora de qualquer uma e marca todas de uma vez.
- O mesmo no detalhe de um agendamento aberto, sob demanda.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0072.json`.

## Critérios de aceite (resumo)

- **O componente** `features/appointments/series.tsx` ("Próximas doses do esquema"): a lista das doses propostas, com o
  estado, quem paga, a escolha de cada dose e a mudança de dia e hora; o botão "Agendar as N doses"; o resultado.
- **Novo agendamento:** a seção aparece no resultado "Agendamento criado" e carrega sozinha.
- **Detalhe:** a seção aparece no agendamento aberto, para quem tem `appointments.manage`, só depois do clique em "Ver
  as próximas doses do esquema".
- **Os erros** do lote aparecem na dose certa (`appointments.N.…`).
- **Testes, acessibilidade e 375 px** como no prompt.

## Histórico

- 06/12/2026: criada pelo Claude, com a API, a fachada e o mock prontos na `feature/claude-esquema-inteiro`.
