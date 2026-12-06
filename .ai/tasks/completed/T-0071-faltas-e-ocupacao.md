---
id: T-0071
titulo: Faltas e ocupação à vista (melhoria A5 da análise do eAgenda)
responsavel: codex
branch: feature/codex-T-0071-faltas-e-ocupacao
worktree: ../codex-T-0071
base: feature/claude-faltas-ocupacao (develop 53b7302, contratos 0.46.0)
prompt: .ai/prompts/codex/T-0071-faltas-e-ocupacao.md
contrato: 0.46.0 (`appointments.ts`: as faltas, a ocupação, o motivo `no_show` e o contato sobre a falta)
depende_de: []
criada_em: 2026-12-06
---

# T-0071 — Faltas e ocupação à vista

## Objetivo

O proprietário aprovou em 06/12/2026 a melhoria A5 da análise do eAgenda (resposta à pergunta E2; ADR-0041).
- Ao agendar, a nota "Faltou N vezes nos últimos 12 meses".
- Na lista de pendências, "Faltou: remarcar" do dia seguinte à falta até 7 dias depois, com "Agendar de novo" e o
  contato sobre a falta.
- No painel, a ocupação da grade e a taxa de confirmação dos próximos 7 dias.
- Sem bloqueio nem multa (AG5).

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0071.json`.

## Critérios de aceite (resumo)

- **Pendências:**
  - a etiqueta e a linha "Faltou ontem / em dd/mm/aaaa, às HH:MM";
  - "Agendar de novo" para `/agendamentos/novo?patientId=…`;
  - o contato só com `C.NO_SHOW_CONTACT_OUTCOMES`;
  - o último contato com `C.contactOutcomeLabel`;
  - a nota das faltas em todos os itens.
- **Novo agendamento:** a nota de `C.attendanceNote`, sem erro quando a leitura é recusada.
- **Detalhe:** o histórico com `C.contactOutcomeLabel`.
- **Painel:** o cartão "Ocupação da grade · próximos 7 dias", com o aviso sem grade.
- **Testes, acessibilidade e 375 px** como no prompt.

## Histórico

- 06/12/2026: criada pelo Claude, com a API, a fachada e o mock prontos na `feature/claude-faltas-ocupacao`.
