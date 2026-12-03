---
id: T-0058
titulo: 'A agenda no calendário — mês e semana em Agendamentos, o mês no Dashboard e os links .ics para o Google e a Apple (M07)'
responsavel: codex
branch: feature/codex-T-0058-agenda-no-calendario
worktree: ../saude-livre-worktrees/codex-T-0058
base: develop@<o develop com a T-0053>
prompt: .ai/prompts/codex/T-0058-agenda-no-calendario.md
contrato: "@sl/contracts (calendar.ts, 0.31.0; appointments.ts)"
escopo: .ai/scope/T-0058.json
depende_de: [T-0053]
criada_em: 2026-12-01
nao_rodar_antes_de: 2026-12-02 12:54
---

# T-0058 — A agenda no calendário

## Objetivo
O backend do calendário (M07, `.ai/architecture/M07-calendario-externo.md`, decisões CE1 a CE5) está no `develop`, com as
fachadas `features/appointments/calendar-data.ts` e `features/profile/calendar-feeds-data.ts` testadas. Faltam quatro telas:
1. **Agendamentos:**
   - a visão de **mês**, só com a contagem de cada dia;
   - a de **semana**, com os horários e os nomes, como a lista de hoje;
   - clicar num dia abre o dia, e clicar num horário abre o detalhe.
2. **Dashboard:** o **mês só com as contagens, sem nomes**. O Dashboard fica aberto à vista de quem passa.
3. **Meu perfil → Calendários:**
   - gerar o link de assinatura da unidade, com o aviso de LGPD;
   - o endereço aparece **uma única vez**;
   - renovar e revogar;
   - o aviso de vencimento.
4. **Agendamentos → Calendários assinados:** só com `admin.users.manage`. Mostra os links em vigor das unidades do administrador, com quem gerou, a última busca e "Revogar".

## Base
O `develop` com a T-0053. O `features/dashboard/**` é dela: rode a T-0058 depois. Não rodar antes de 02/12/2026, às 12h54.

## Arquivos reservados (trava)
Os caminhos `allowed` de `.ai/scope/T-0058.json`.

## Critérios de aceite (resumo)
- **Sem nomes:** o mês, em Agendamentos e no Dashboard, só mostra contagens.
- **O endereço do link:**
  - aparece só na resposta de gerar ou renovar, com "Copiar" e as instruções do Google e da Apple;
  - nunca vai a `localStorage`, `console` ou URL;
  - some ao sair da tela.
- **Permissões:**
  - o link exige `appointments.read` na unidade;
  - a lista da rede exige `admin.users.manage`.
- **Qualidade:** acessibilidade WCAG 2.2 AA, 375, 768 e 1440 px, temas claro e escuro, e os testes em `tests/appointments/calendar/**` e `tests/profile/calendars/**`.

## Histórico
- 2026-12-01 — criada (pending), com o backend do M07 no `develop` e as fachadas prontas.
- 2026-12-02 — em andamento (worktree `codex-T-0058`), a partir das tarefas anteriores revisadas, com a T-0053 (`7e9046b`, a caminho do `develop`).
- 2026-12-02 — aprovada na rodada 1 e integrada ao `develop` (parecer em `.ai/reports/T-0058-review.md`).
