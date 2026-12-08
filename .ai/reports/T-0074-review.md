# T-0074 — Parecer de revisão (Claude)

**Tarefa:** nova tela da agenda (M07c, ADR-0044) · **Branch:** `feature/codex-T-0074-agenda-nova` · **Data:** 08/12/2026
**Decisão:** ✅ aprovada, sem pedido de correção.

## 1. Escopo

- `node scripts/scope-guard.mjs --files <30 arquivos> --branch feature/codex-T-0074-agenda-nova` → todos dentro de `.ai/scope/T-0074.json`.
- Nenhum arquivo proibido tocado (`data.ts`, mocks, `lib`, `components/ui`, `e2e`, `packages`).
- Removido `calendar/week-view.tsx` (substituído por `agenda/time-grid.tsx`); `month-view.tsx` continua em uso no painel.

## 2. Verificação executada (saída conferida)

| Comando | Resultado |
|---|---|
| `pnpm --filter @sl/web lint` | 0 |
| `pnpm --filter @sl/web typecheck` | 0 |
| `pnpm --filter @sl/web test` | 180 arquivos, **3.201 testes**, todos passando |
| `prettier --check` | 0 |

Os E2E ficam com o Claude (dono de `e2e/`), atualizados na sequência.

## 3. Segurança e LGPD

- **URL:** só identificadores e datas — `?data=AAAA-MM-DD`, `?visao=`, `?startsAt=` (validado com `z.iso.datetime`), `?fromAppointmentId=` (validado com `UuidSchema`, e a pessoa é carregada pela API, nunca lida da URL). Nenhum nome, CPF, telefone ou dado clínico na URL.
- **Armazenamento local:** apenas a preferência de visão (`sl:agenda:view`), com `try/catch`. Nada de paciente.
- **Console / HTML cru:** nenhum `console.*` nem `dangerouslySetInnerHTML`.
- **Sessão:** a rota `/agendamentos` continua com `requireSession()` + `SessionSync`.
- **Formulários:** `method="post"` + `preventDefault` (encaixe e novo agendamento).
- **Permissões na interface** (a API continua sendo a barreira real):
  - encaixe, reagendar por arrastar, "Agendar de novo" e ações da fila → `appointments.manage`;
  - encaixe extraordinário → `appointments.fit_in_extra` (opção desabilitada, com "Precisa do Gerente");
  - iniciar / concluir / saiu sem atendimento → `appointments.attend` e só na unidade ativa;
  - configurar a grade → `appointments.settings`;
  - o seletor de unidades só lista unidades em que a pessoa tem `appointments.read`.
- **Escrita só na unidade ativa:** arrastar, encaixar e atender exigem `entry.unitId === unitId`; outras unidades são somente leitura.
- **Concorrência:** todas as mutações mandam `version`; conflitos aparecem pelo `SupplyError` com "Recarregar". A atualização a cada `AGENDA_REFRESH_SECONDS` (20 s) só roda com a aba visível e não sobrepõe requisições (trava + fila de uma).

## 4. Pontos observados (não bloqueiam)

1. `nextAvailable` não traz o motivo do fechamento; a tela usa `availability` do dia para o aviso. Melhoria possível no contrato (incluir `closedReason`) — fica como sugestão do Claude.
2. A preferência de visão é por navegador, não por usuário. Aceitável (não é dado pessoal).
3. A visão mensal faz uma segunda chamada à agenda do mês para o minicalendário; custo aceitável (uma consulta agregada por atualização).

## 5. Acessibilidade

- Botões de ação com `aria-label` incluindo paciente e horário.
- Diálogos pelo `Modal` do projeto (foco preso e Esc).
- Encaixe com `fieldset`/`legend` e `RadioGroup` rotulado.
- A confirmação de cada ação volta o foco ao resultado.
