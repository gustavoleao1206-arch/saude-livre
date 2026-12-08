---
id: T-0074
titulo: A tela nova da agenda (M07c, ADR-0044, fase 1)
responsavel: codex
branch: feature/codex-T-0074-agenda-nova
worktree: ../codex-T-0074
base: feature/claude-agenda-nova (API, fachada, mocks e API fictícia prontos; contratos 0.49.0)
prompt: .ai/prompts/codex/T-0074-agenda-nova.md
contrato: 0.49.0 (`appointments.ts`, seção M07c; `holidays.ts`)
depende_de: []
criada_em: 2026-12-08
rodada_2: 2026-12-08 (Aplicar em atendimento e no painel; contraste do minicalendário — .ai/prompts/codex/T-0074-r2.md)
---

# T-0074 — A tela nova da agenda

## Objetivo

O proprietário pediu em 08/12/2026 a reformulação completa da agenda (ADR-0044):
- a agenda funciona desde o primeiro acesso (horário padrão da rede; domingo e feriados fechados);
- calendário no estilo do Google Agenda, com dia, semana, mês, lista e fila;
- indicadores do dia, painel lateral, painel de ação, "Próximo horário disponível", encaixe nos três modos;
- fila de atendimento, arrastar e soltar para remarcar (com alternativa por botão);
- a engrenagem com a grade própria como exceção, "Voltar ao padrão da rede", fechamentos e a lista de feriados.

## Arquivos reservados (trava)

Os caminhos `allowed` de `.ai/scope/T-0074.json`.

## Critérios de aceite (resumo)

- Nenhuma tela diz "não tem grade"; a agenda abre com o padrão da rede.
- As 5 visões funcionam com o mock, com os dias fechados explicados (domingo, feriado com o nome, fechamento).
- Indicadores do dia (`C.agendaSummaryOf`) que filtram ao clicar.
- Encaixe (horário livre, extraordinário com permissão e motivo, demanda espontânea) e os erros explicados.
- Fila com as ações por permissão (`appointments.attend`).
- Atualização a cada 20 s só com a aba visível, e depois de cada ação; a visão preferida no `localStorage`.
- Arrastar e soltar para remarcar, com a alternativa por botão.
- Os 4 testes antigos que falham na base, corrigidos; testes novos; 375 px sem rolagem lateral.

## Histórico

- 08/12/2026: criada pelo Claude, com a API, a fachada, os mocks e a API fictícia prontos na
  `feature/claude-agenda-nova`.
