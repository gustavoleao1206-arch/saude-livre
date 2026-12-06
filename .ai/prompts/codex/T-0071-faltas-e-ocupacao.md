# T-0071 — Faltas e ocupação à vista (melhoria A5)

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0071.json`.
- **O contrato é o 0.46.0** (`packages/contracts/src/appointments.ts`, seção "faltas e ocupação"). A API, a fachada
  (`features/appointments/data.ts`) e o mock (`src/mocks/appointments/data.ts`) já estão prontos. Você só faz as telas.

## O pedido

O proprietário aprovou em 06/12/2026 a melhoria **A5** da análise do eAgenda (`docs/analises/eagenda-agendamento.md`,
seção 6). A decisão está no ADR-0041.
- Ao agendar, a tela mostra quantas vezes a pessoa faltou nos últimos 12 meses.
- No dia seguinte à falta, a pessoa entra nas pendências como "Faltou: remarcar".
- O painel mostra a ocupação da grade e a taxa de confirmação.

**Regra de negócio (AG5):** a falta não bloqueia nada e não tem multa. O número é só informação, em tom neutro: nada
de vermelho de erro, de "atenção" nem de bloqueio de botão.

## O que o contrato e a fachada já dão

- **`api.attendance({ unitId, patientId })` → `C.AppointmentPatientAttendance`:**
  - `{ patientId, since, noShows, attended, lastNoShowOn }`;
  - pede `appointments.manage`, e a API registra a leitura na auditoria;
  - o texto pronto é `C.attendanceNote(attendance)`: "Faltou 1 vez nos últimos 12 meses", "Faltou N vezes…" ou `null`
    sem falta.
- **`api.occupancy({ unitId, from, to })` → `C.AppointmentOccupancy`:**
  - até 31 dias;
  - os totais: `capacity`, `occupied`, `confirmed`;
  - as taxas `occupancyRate` (pode passar de 100 com encaixe) e `confirmationRate`, em %, com uma casa, ou `null`;
  - `configured` e `days[]` com `{ date, capacity, occupied, confirmed }`.
- **`api.followUp`:**
  - o motivo novo `no_show`, com o rótulo `C.APPOINTMENT_FOLLOW_UP_REASON_LABELS.no_show` = "Faltou: remarcar";
  - o item de falta tem `appointment.status === "no_show"` e a data do dia que faltou (de ontem até 7 dias atrás);
  - todo item tem `attendance` (`C.AppointmentAttendance`);
  - a lista tem `noShowFrom`.
- **O contato sobre a falta** (`api.registerContact`):
  - aceita só `C.NO_SHOW_CONTACT_OUTCOMES`: `no_answer`, `cancelled`, `wrong_number` e `opted_out`;
  - os rótulos estão em `C.NO_SHOW_CONTACT_OUTCOME_LABELS`. `cancelled` aparece como **"Não quer remarcar"** e não muda
    o horário;
  - "Não atendeu" mantém a falta na lista; os outros três a tiram;
  - `C.contactOutcomeLabel(outcome, status)` dá o rótulo certo do histórico.
- **A falta sai da lista sozinha** quando a pessoa ganha outro horário depois dela.

## O que fazer

### 1. Pendências: "Faltou: remarcar" (`features/appointments/follow-up.tsx` e `actions.tsx`)

- **O filtro "Motivo da pendência"** já lista os motivos do contrato; o novo entra sozinho. Confira a contagem.
- **O item da falta:**
  - a etiqueta "Faltou: remarcar";
  - a linha do horário diz quando faltou: "Faltou ontem, às HH:MM" se a data for ontem (no fuso da unidade), senão
    "Faltou em dd/mm/aaaa, às HH:MM", com o nome da pessoa e o link para o agendamento como hoje.
- **As ações do item da falta.** Hoje `AppointmentActions` mostra "bloqueado" para quem não está marcado ou
  confirmado. Para `no_show`:
  - **"Agendar de novo":** um link para `/agendamentos/novo?patientId=<id da pessoa>`. A tela de novo agendamento já
    abre com a pessoa por esse parâmetro. Só com `appointments.manage`;
  - **"Registrar contato":** quando houver contato (`contact`), com os resultados de
    `C.NO_SHOW_CONTACT_OUTCOMES` e os rótulos de `C.NO_SHOW_CONTACT_OUTCOME_LABELS`. Sem "Confirmou";
  - **sem** "Remarcar", "Cancelar", "Registrar chegada" e "Registrar falta" no item da falta. Não mostre o aviso de
    bloqueado nesse item.
- **O último contato** usa `C.contactOutcomeLabel(i.lastContact.outcome, i.appointment.status)`.
- **As faltas da pessoa, em todos os itens:** quando `C.attendanceNote(i.attendance)` não for `null`, uma linha discreta
  com o texto (por exemplo, abaixo de "Quem atende"). Sem cor de erro.
- **A lista vazia** diz "Nada a resolver: nenhuma falta dos últimos 7 dias e nenhum horário de hoje a 7 dias com
  pendência". Com o filtro, continua "Nenhuma pendência com este motivo.".

### 2. Novo agendamento: as faltas da pessoa (`features/appointments/new.tsx`)

- Depois de escolher a pessoa (`AppointmentForm`), carregue `api.attendance({ unitId, patientId })` junto com as
  próximas doses (a pessoa da tela já é conhecida).
- Com falta, mostre `C.attendanceNote(...)` perto do nome da pessoa, como uma nota informativa: `role="note"` ou
  texto com ícone neutro. Sem falta, nada.
- **Se a leitura falhar** (por exemplo, sem `appointments.manage`, 403), não mostre erro nem bloqueie o formulário:
  simplesmente não mostre a nota.
- Não leve o número para nenhum outro lugar: nem mensagem, nem calendário, nem URL.

### 3. O detalhe do agendamento (`features/appointments/detail.tsx`)

- O histórico de contatos usa `C.contactOutcomeLabel(c.outcome, appointment.status)`, para a falta mostrar "Não quer
  remarcar".
- Se `AppointmentActions` mudar por causa do item 1, confira que o detalhe do horário que faltou não oferece ações que
  a API recusa.

### 4. O painel: a ocupação da grade (`features/dashboard/appointments.tsx`)

- Um terceiro cartão, **"Ocupação da grade · próximos 7 dias"**, ao lado de "Agendamentos de hoje" e "Próximos
  agendamentos":
  - período de hoje até hoje + 6 (no fuso da unidade);
  - `api.occupancy`.
- **O conteúdo:**
  - o número grande: `occupancyRate` com "%" (pt-BR, uma casa só se não for inteiro), e
    "`occupied` de `capacity` vagas" abaixo;
  - uma segunda linha: "Confirmados: `confirmationRate`%" (ou "Confirmados: —" quando `null`).
- **Sem grade** (`configured: false`): "A unidade ainda não tem grade de agendamento", com o link para
  `/agendamentos/grade` só para quem tem `appointments.settings`.
- Os estados de carregando e erro iguais aos dos outros cartões.
- Mesma permissão dos outros cartões (`appointments.read`).

## O que não fazer

- Não mude a fachada (`features/*/data.ts`), os mocks (`src/mocks/**`), `src/lib/**`, os contratos, `public/**` nem os
  E2E (`e2e/**`). São do Claude. Se faltar algo neles, escreva no relatório.
- Não mexa no REL-05 (`/relatorios`): as colunas novas já saem pela definição do contrato.
- Nenhuma dependência nova. Nenhum dado de pessoa em `console`, `localStorage`, `sessionStorage` ou URL (o
  `patientId` do link "Agendar de novo" é o mesmo parâmetro que a tela já usa).

## Testes (Vitest + Testing Library)

Em `tests/appointments/**` e `tests/dashboard/**`, com o mock (`src/mocks/appointments/data.ts`), que já implementa
tudo:
- **Pendências:**
  - um horário que faltou ontem aparece como "Faltou: remarcar" com "Faltou ontem, às HH:MM";
  - o de 3 dias atrás aparece com a data;
  - o de hoje não aparece;
  - "Agendar de novo" aponta para `/agendamentos/novo?patientId=…`;
  - o contato da falta oferece só os 4 resultados, sem "Confirmou";
  - "Não quer remarcar" tira o item da lista;
  - "Não atendeu" mantém o item, com "Último contato: Não atendeu";
  - a nota "Faltou N vezes nos últimos 12 meses" aparece no item;
  - o filtro "Faltou: remarcar" mostra só as faltas.
- **Novo agendamento:**
  - a nota aparece com falta e some sem falta;
  - com a leitura recusada (403), o formulário segue sem a nota e sem erro.
- **Detalhe:** o contato "cancelled" de um horário que faltou aparece como "Não quer remarcar".
- **Painel:**
  - a ocupação com os números do mock;
  - o "—" sem confirmação possível;
  - o aviso sem grade.

Para montar as faltas no mock, use o relógio do teste e `registerContact`/`noShow` da própria API fictícia. Não mude o
mock: se precisar de um dado que ele não dá, escreva no relatório.

**Acessibilidade:**
- os cartões e as notas com texto que se lê sem cor;
- os botões e links com nome acessível único na lista (inclua o nome da pessoa ou a data no `aria-label`, como os
  outros);
- a 375 px nada corta nem rola na lateral.

## Antes de entregar

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Relatório:** `.ai/handoffs/T-0071-codex.md`. Inclua:
- o que mudou;
- as decisões;
- os comandos, com o resultado;
- o que ficou para o Claude (E2E e revisão visual).
