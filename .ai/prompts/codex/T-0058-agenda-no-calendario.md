# T-0058 — A agenda no calendário (M07)

Você é o especialista de frontend do SAÚDE LIVRE CRM. Leia `AGENTS.md` antes de começar; ele prevalece sobre este prompt.

## 1. Identificação

| | |
|---|---|
| **Tarefa** | T-0058 |
| **Worktree** | `saude-livre-worktrees/codex-T-0058` |
| **Branch** | `feature/codex-T-0058-agenda-no-calendario` |
| **Base** | o `develop` com a T-0053 (o Dashboard é dela) |
| **Escopo** | `.ai/scope/T-0058.json` |
| **Revisor** | Claude |

**Regras:**
- Trabalhe só nos caminhos `allowed`.
- Sem commits, sem rede e sem dependências novas.
- Tudo em português.
- Acessibilidade WCAG 2.2 AA.
- **Não rode antes de 02/12/2026, às 12h54.**

## 2. Leitura obrigatória

- **`.ai/architecture/M07-calendario-externo.md`:** sobretudo as seções 2 e 4 e as decisões CE1 a CE5. Os pontos de LGPD desta tarefa vêm de lá.
- **As fachadas.** São do Claude: importe, não edite.
  - `features/appointments/calendar-data.ts`:
    - `createAppointmentCalendarData(session).month({ unitId, from, to })`: até 42 dias, só contagens;
    - `monthGrid("yyyy-mm")`: a grade de domingo a sábado, com `from` e `to` para a consulta;
    - `dayCount(calendar, date)`.
  - `features/profile/calendar-feeds-data.ts`:
    - `createCalendarFeedsData(session)`, com `list`, `create(unitId, key?)`, `renew(id, key?)`, `revoke(id, key?)`, `networkList()` e `networkRevoke(id, key?)`;
    - `feedState(feed, now)` e `CALENDAR_FEED_STATE_LABELS`;
    - `CALENDAR_FEED_RENEW_WARNING_DAYS`.
  - A semana e o dia usam a lista de sempre: `createAppointmentsData(session).list({ unitId, from, to })`, até 31 dias.
  - Os testes estão ao lado de cada fachada.
- **Os contratos, só leitura:**
  - `packages/contracts/src/calendar.ts`: `AppointmentCalendar`, `CalendarFeed`, `CalendarFeedCreated` e `CalendarFeedAdminItem`;
  - as constantes `CALENDAR_FEED_*` e `APPOINTMENT_CALENDAR_MAX_DAYS`;
  - os rótulos das situações em `appointments.ts`.
- **As telas atuais:**
  - `features/appointments/list.tsx` (a "Agenda");
  - `features/dashboard/dashboard.tsx` e `appointments.tsx`;
  - `features/profile/components/profile-screen.tsx`.
- **Next.js 16:** `apps/web/node_modules/next/dist/docs/` antes de criar a rota.

## 3. Agendamentos: mês e semana

- **O seletor "Visão":** em `/agendamentos`, com "Lista" (a de hoje), "Semana" e "Mês". A escolha vai para a URL (`?visao=semana|mes`), sem dado pessoal.
- **"Mês":**
  - a grade de `monthGrid`, com o mês anterior e o próximo;
  - em cada dia, só o total de horários ativos e, se quiser, as situações em texto curto ("3 agendados, 1 confirmado"). **Nenhum nome**;
  - dias de outro mês ficam esmaecidos, e o dia de hoje fica marcado (sem depender só de cor);
  - clicar num dia abre a "Semana" desse dia, ou o dia, à sua escolha.
- **"Semana":**
  - de domingo a sábado, com os horários de cada dia e os nomes, como na lista de hoje;
  - clicar num horário abre o detalhe (`/agendamentos/[id]`);
  - a semana anterior e a próxima.
- **Telas estreitas:** o mês vira uma lista de dias com contagem, e a semana, uma lista por dia, sem rolagem horizontal.
- **Estados:** carregando, erro com "Tentar de novo" e "Nenhum agendamento".

## 4. Dashboard: o mês sem nomes

- **Onde e para quem:** um cartão **"Agenda do mês"** em `features/dashboard/month-calendar.tsx`, posto em `dashboard.tsx` (só esse trecho), para quem tem `appointments.read` na unidade ativa.
- **O conteúdo:** só as contagens, como no mês de Agendamentos, e o link "Abrir a agenda". **Nenhum nome, nenhuma vacina.**

## 5. Meu perfil → Calendários

Em `profile-screen.tsx`, entra a seção **"Calendários"**, com os componentes em `features/profile/calendars/**`. Ela aparece só para quem tem `appointments.read` em alguma unidade.

- **A lista dos links** (`list()`):
  - unidade, criação, validade, situação (`feedState`, com o rótulo em texto), "Última busca do calendário" (ou "Ainda não buscado") e a contagem;
  - **"Vence em breve"** pede para renovar.
- **"Gerar link de assinatura":**
  - escolhe a unidade (as unidades da sessão em que a pessoa tem `appointments.read`);
  - antes de gerar, a confirmação diz: **"Os horários desta unidade vão para o Google Agenda ou o Calendário da Apple, sem o nome do paciente: só 'Agendamento · Unidade', o horário e o link do detalhe no sistema, que pede login. Quem tiver o endereço vê os horários: não o compartilhe."**;
  - um link por unidade: se já houver um em vigor, ofereça "Renovar".
- **O endereço gerado** (`create` ou `renew`):
  - aparece **uma única vez**, num painel com o endereço, o botão **"Copiar"** e as instruções;
  - **Google Agenda:** "Outras agendas → + → Do URL", colar o endereço;
  - **Calendário da Apple:** "Arquivo → Nova Assinatura de Calendário" no Mac, ou "Ajustes → Calendário → Contas → Adicionar Conta → Outra → Adicionar Calendário Assinado" no iPhone (nas versões novas do iOS, "Ajustes → Apps → Calendário");
  - o aviso: **"Este endereço não aparece de novo. Se perder, gere outro."**;
  - ao fechar o painel, o endereço sai da memória da tela;
  - nunca vai a `localStorage`, `sessionStorage`, `console` ou URL.
- **"Renovar":** o atual deixa de valer, e o novo aparece no mesmo painel.
- **"Revogar":** a confirmação diz que o calendário assinado para de receber os horários.
- **A chave do pedido:** gere a `Idempotency-Key` uma vez por clique e use a mesma numa nova tentativa do mesmo pedido.

## 6. Agendamentos → Calendários assinados (administrador)

- **A página:** `/agendamentos/calendarios-assinados`, só com `admin.users.manage`.
- **O link na Agenda:** um link discreto, **"Calendários assinados"**, com a mesma regra. Não mexa no menu principal (`config/navigation.ts` é de outra tarefa).
- **A tabela** (`networkList()`): pessoa, unidade, criação, validade, situação, última busca e contagem, com **"Revogar"** (`networkRevoke`) e a confirmação "A pessoa deixa de receber os horários no calendário dela".
- **Estados:** vazio, "Nenhum link em vigor", e erro.

## 7. Testes (Vitest)

Use `tests/appointments/calendar/**` e `tests/profile/calendars/**`. Troque as fachadas com `vi.mock(...)`. Cubra:
- **Mês:** só contagens, sem nome, mesmo quando a fachada da lista tem nomes; a navegação de meses; o clique no dia.
- **Semana:** os horários com nomes e o clique que abre o detalhe.
- **Dashboard:** o cartão "Agenda do mês", só com contagens, e só com `appointments.read`.
- **Calendários:**
  - o aviso de LGPD antes de gerar;
  - o endereço uma vez só, com "Copiar";
  - o painel fechado tira o endereço da tela;
  - "Renovar" e "Revogar" com as confirmações;
  - "Vence em breve";
  - nada em `localStorage` (espione).
- **Administrador:** a página só com `admin.users.manage`; "Revogar" chama `networkRevoke`.
- **Acessibilidade:** a grade do mês navegável por teclado, os rótulos e o foco nos diálogos.

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**O E2E é do Claude:** não rode nem edite `e2e/**`. Mantenha exatos os rótulos desta tarefa:
- "Visão", "Lista", "Semana" e "Mês";
- "Agenda do mês" e "Abrir a agenda";
- "Calendários" e "Gerar link de assinatura";
- "Copiar", "Renovar" e "Revogar";
- "Vence em breve" e "Calendários assinados".

**Relatório:** escreva `.ai/handoffs/T-0058-codex.md` com o que fez, as decisões, os testes e o que ficou de fora.
