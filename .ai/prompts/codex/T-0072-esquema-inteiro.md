# T-0072 — Agendar o esquema inteiro (melhoria A2)

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0072.json`.
- **O contrato é o 0.47.0** (`packages/contracts/src/appointments.ts`, seção "o esquema inteiro"). A API, a fachada
  (`features/appointments/data.ts`) e o mock (`src/mocks/appointments/data.ts`) já estão prontos. Você só faz as telas.

## O pedido

O proprietário aprovou em 06/12/2026 a melhoria **A2** da análise do eAgenda (`docs/analises/eagenda-agendamento.md`,
seção 6). A decisão está no ADR-0042.
- Hoje a tela marca **uma dose por vez**. As 2ª e 3ª doses (HPV, meningo B, pacotes) são as que mais se perdem.
- Agora, ao marcar uma dose, o sistema **propõe as doses seguintes** do esquema (pelo calendário do cartão ou pelo
  intervalo do pacote), cada uma no próximo dia aberto da grade com vaga.
- A recepção confere, muda o dia e a hora de qualquer uma, desmarca as que não quer e **marca todas de uma vez**.

**Regras que a tela não pode quebrar:**
- a proposta é só sugestão: quem decide é a recepção, e a API aplica as regras de sempre (grade, vaga, encaixe com
  motivo, dose vendida, reserva a 7 dias);
- a dose sem dose vendida é **a vender na chegada** (AG2): a tela não vende nada;
- nenhuma data proposta vai para URL, mensagem, `console` ou storage.

## O que o contrato e a fachada já dão

- **`api.seriesPlan(appointmentId)` → `C.AppointmentSeriesPlan`:**
  - `{ appointmentId, unitId, timezone, evaluatedOn, horizon, unavailable, items }`;
  - pede `appointments.manage`, e a API registra a leitura na auditoria (por isso, no detalhe, só sob demanda);
  - recusa o agendamento que não está aberto (`appointment.invalid_transition`; aberto = marcado, confirmado ou com a
    chegada registrada, `C.APPOINTMENT_ACTIVE_STATUSES`) e a unidade sem grade (`appointment.schedule_not_configured`);
  - `unavailable: "no_birth_date"`: sem a data de nascimento, só as doses de pacote têm proposta.
- **Cada dose (`C.AppointmentSeriesDose`):**
  - `vaccine { id, name }`, `group`, `dose` (`C.APPLICATION_DOSE_LABELS[dose]`: "2ª dose"; nula na dose de pacote);
  - `basis`: `schedule` (pelo calendário) ou `package` (pelo intervalo do pacote);
  - `dueFrom`: a partir de quando a dose pode ser tomada;
  - `state` (`C.APPOINTMENT_SERIES_STATE_LABELS`):
    - `proposed`: com `startsAt`, `date`, `time` e `available` (vagas livres no horário);
    - `beyond_horizon`: a data passa do limite da agenda (`plan.horizon`), sem dia e hora;
    - `no_slot`: nenhum dia com vaga até o limite, sem dia e hora;
  - quem paga: `entitlementId` (a dose já vendida) e `package { packageId, packageName }` quando ela é de pacote; com
    `entitlementId` nulo, a vacina é a vender na chegada.
  - Doses de vacinas diferentes que caem no mesmo horário vão no mesmo agendamento.
- **`api.createSeries(appointmentId, { appointments })` → `{ items: C.AppointmentDetail[] }`:**
  - monte o corpo com **`C.seriesEntries(doses)`**: recebe as doses escolhidas (`startsAt`, `entitlementId`,
    `vaccine.id` e, se a recepção escolheu encaixe, `overbookReason`), junta as do mesmo horário e deixa de fora as sem
    horário;
  - de 1 a `C.APPOINTMENT_SERIES_MAX_APPOINTMENTS` (8) agendamentos;
  - **tudo ou nada**: uma recusa desfaz o lote, e o erro aponta o agendamento: `appointments.N.startsAt`,
    `appointments.N.items.M.entitlementId` etc. (N = a posição no resultado de `seriesEntries`);
  - cada horário tem de ser depois do agendamento de origem;
  - a fachada já manda a `Idempotency-Key`.

## O que fazer

### 1. O componente "Próximas doses do esquema" (`features/appointments/series.tsx`, novo)

Recebe o agendamento de origem (`C.AppointmentDetail`) e carrega `api.seriesPlan(id)`.
- **O título:** "Próximas doses do esquema".
- **Carregando e erro:** como os outros blocos (`Loading`). Com 403, não mostre nada (a seção some). Com
  `appointment.invalid_transition`, "Este agendamento não está mais aberto.".
- **Sem a data de nascimento** (`unavailable: "no_birth_date"`): uma nota neutra, "Sem a data de nascimento no
  cadastro, só as doses de pacote têm proposta.".
- **Sem dose a propor** (`items` vazio): "Nenhuma dose seguinte a agendar: o esquema destas vacinas termina aqui ou as
  próximas já têm horário.".
- **Cada dose**, em ordem (a da API):
  - a vacina e a dose ("Vacina X · 2ª dose"; na dose de pacote, "Vacina X · próxima dose do pacote");
  - "A partir de dd/mm/aaaa" e a base ("Pelo calendário" ou "Pelo intervalo do pacote");
  - quem paga: "Dose já vendida" (com " · nome do pacote" quando houver) ou "A vender na chegada";
  - **`proposed`:** uma caixa de seleção, **marcada por padrão**, com o rótulo "Vacina X · 2ª dose · dd/mm/aaaa às
    HH:MM", e "N vagas livres" (ou "Lotado: só com encaixe" quando `available` for 0). O botão "Mudar dia e hora"
    abre o `SlotPicker` (com `vaccineId` da dose, começando no dia proposto). A escolha troca o dia e a hora da dose
    e guarda o `overbookReason` quando houver encaixe;
  - **`beyond_horizon`:** sem caixa de seleção: "Fora do prazo da agenda (até dd/mm/aaaa). Marque mais perto da data.";
  - **`no_slot`:** "Sem vaga até dd/mm/aaaa", com "Escolher dia e hora" (o `SlotPicker`, que permite encaixe com
    motivo). Depois da escolha, a dose fica marcada como as propostas.
- **O botão** "Agendar 1 dose" / "Agendar as N doses" (N = as doses marcadas com horário):
  - desabilitado com 0 doses ou com mais de 8 horários diferentes (com a explicação "Marque no máximo 8 horários de
    uma vez");
  - chama `api.createSeries` com `C.seriesEntries(...)` das doses marcadas, já com o dia e a hora escolhidos;
  - use `useMutation` (`shared.tsx`), que trava o duplo clique.
- **Os erros:** o campo `appointments.N.…` aparece (`FieldError`) **na dose (ou nas doses) do horário N**. O erro
  geral, como nos outros formulários.
- **O resultado:**
  - "1 agendamento criado" / "N agendamentos criados" (`role="status"`, com o foco no título do resultado);
  - para cada um: o dia e a hora, as doses (`AppointmentDoses`), os avisos (`AppointmentWarnings`: dose antes da data
    e encaixe) e o link "Ver agendamento" (com o dia e a hora no `aria-label`, para o nome ser único);
  - depois, a proposta é **recarregada** (o que falta do esquema: por exemplo, a 3ª dose fora do prazo da agenda).

### 2. Novo agendamento (`features/appointments/new.tsx`)

- No resultado "Agendamento criado", depois das doses e antes de "Ver agendamento", o componente do item 1, carregado
  na hora. Só com `appointments.manage` (quem acabou de agendar tem).
- O resto da tela não muda.

### 3. O detalhe do agendamento (`features/appointments/detail.tsx`)

- No agendamento aberto (`C.APPOINTMENT_ACTIVE_STATUSES`) e só com `appointments.manage`: o botão "Ver as próximas
  doses do esquema". O componente do item 1 só carrega **depois do clique** (cada leitura vai para a auditoria).
- Sem a permissão ou no agendamento encerrado (cancelado, remarcado, falta, atendido), nada aparece.
- Depois de marcar as doses, recarregue o detalhe se ele mostrar algo que mudou.

### 4. `SlotPicker` (`features/appointments/slot-picker.tsx`)

- Um parâmetro opcional para o dia inicial (hoje continua o padrão). As outras telas não mudam.

## O que não fazer

- Não mude a fachada (`features/*/data.ts`), os mocks (`src/mocks/**`), `src/lib/**`, os contratos, `public/**` nem os
  E2E (`e2e/**`). São do Claude. Se faltar algo neles, escreva no relatório.
- Não calcule datas, intervalos nem quem paga na tela: tudo vem da API (`seriesPlan`) e de `C.seriesEntries`.
- Nenhuma dependência nova. Nenhum dado de pessoa ou data proposta em `console`, `localStorage`, `sessionStorage` ou
  URL.

## Testes (Vitest + Testing Library)

Em `tests/appointments/**`, com o mock (`src/mocks/appointments/data.ts`), que já implementa tudo. O mock tem a vacina
de esquema **"Vacina de esquema de demonstração"** (linha `hpv`; `db.vaccines.find((v) => v.cardGroup === "hpv")`). Para
"Ana Exemplo" (nascida em 1996), com o relógio de `tests/appointments/screens.test.tsx` (24/11/2026, 10:00 em Maceió),
uma dose marcada em 24/11/2026 às 11:00 dá:
- a 2ª dose em 24/12/2026 às 11:00 (`proposed`);
- a 3ª fora do prazo da agenda (limite 22/02/2027).

Os testes do mock (`tests/appointments/mock.test.ts`, bloco "o esquema inteiro (A2)") mostram o caminho.
- **Novo agendamento:**
  - marcar a vacina de esquema mostra a seção com a 2ª dose marcada (dia e hora) e a 3ª fora do prazo, sem caixa;
  - "Agendar 1 dose" cria o horário (confira no `db`), mostra "1 agendamento criado" com o link, e a proposta
    recarregada mostra só a 3ª dose;
  - "Mudar dia e hora" troca o horário enviado;
  - desmarcar a dose desabilita o botão;
  - um erro do lote (por exemplo, o dia proposto fechado por uma exceção da grade em `db.exceptions` antes do clique)
    aparece na dose, e nada é criado;
  - sem a data de nascimento (`db.patients[0].birthDate = null`), a nota aparece;
  - com a leitura recusada (403), a seção some sem erro.
- **Detalhe:**
  - a seção só carrega depois do clique em "Ver as próximas doses do esquema";
  - o botão não aparece sem `appointments.manage` nem no agendamento cancelado.

**Acessibilidade:**
- as caixas de seleção com rótulo que diz a vacina, a dose, o dia e a hora;
- os botões "Mudar dia e hora" e "Escolher dia e hora" com nome único (a vacina e a dose no `aria-label`);
- o estado (proposta, fora do prazo, sem vaga) em texto, nunca só pela cor;
- a 375 px nada corta nem rola na lateral.

## Antes de entregar

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Relatório:** `.ai/handoffs/T-0072-codex.md`. Inclua:
- o que mudou;
- as decisões;
- os comandos, com o resultado;
- o que ficou para o Claude (E2E e revisão visual).
