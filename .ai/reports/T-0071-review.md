# T-0071 — Revisão do Claude

## Rodada 1 (06/12/2026)

**Parecer:** aprovada, com um ajuste do Claude num teste fora do escopo do Codex (descrito abaixo).

A base é a `feature/claude-faltas-ocupacao` (develop 53b7302, contratos 0.46.0, ADR-0041). O commit do Codex é o
b21bb25, integrado no 5a7e796.

### O pedido

O proprietário escolheu "A5 e A2 (Recomendado)" na pergunta E2 da análise do eAgenda (06/12/2026). A A5 põe as
faltas e a ocupação à vista: a nota ao agendar, "Faltou: remarcar" nas pendências e a ocupação da grade no painel.

### Escopo

`node scripts/scope-guard.mjs --files <os 8 arquivos do Codex>`: todos no escopo de `.ai/scope/T-0071.json`.
- **Telas:** `actions.tsx`, `detail.tsx`, `follow-up.tsx`, `new.tsx` e `dashboard/appointments.tsx`.
- **Testes:** `tests/appointments/screens.test.tsx` e `tests/dashboard/appointments.test.tsx`.
- **Handoff:** `.ai/handoffs/T-0071-codex.md`.

O `scope-guard --branch` sozinho aponta os arquivos dos commits do Claude na base (contratos, API), não do Codex.

### O que mudou

- **Pendências:**
  - o item da falta diz "Faltou ontem, às HH:MM" (no fuso da unidade) ou "Faltou em dd/mm/aaaa, às HH:MM";
  - as ações da falta são só "Agendar de novo" (link para `/agendamentos/novo?patientId=…`, com
    `appointments.manage`) e "Registrar contato" com os 4 resultados de `NO_SHOW_CONTACT_OUTCOMES`. Sem remarcar,
    cancelar, chegada, falta nem o aviso de bloqueado;
  - o último contato e o histórico usam `contactOutcomeLabel` ("Não quer remarcar" na falta);
  - a nota das faltas da pessoa em todos os itens (`role="note"`, cor neutra);
  - o texto novo da lista vazia.
- **Novo agendamento:** a leitura das faltas corre junto com as próximas doses. Com falta, a nota neutra acima das
  doses; sem falta ou com a leitura recusada (403), nada aparece e o formulário segue.
- **Painel:** o cartão "Ocupação da grade · próximos 7 dias" (hoje até +6 no fuso da unidade), com a taxa em pt-BR,
  "X de Y vagas", "Confirmados: Z%" ou "—", e o aviso sem grade com o link só para `appointments.settings`.
- **Acessibilidade:** os botões da lista ganham `aria-label` com a data, a hora e a pessoa ("Registrar contato ·
  06/12/2026 às 09:00 · Ana"), para o nome ser único na lista.

### Segurança, LGPD e regras

- A contagem de faltas não vai para URL, mensagem, calendário, `console` nem storage. O link "Agendar de novo" usa o
  `patientId`, o mesmo parâmetro que a tela de agendar já recebia.
- AG5: nada bloqueia pela falta, e a nota não usa cor de erro nem "atenção".
- As ações que a API recusa no horário que faltou (remarcar, cancelar, chegada, falta, "Confirmou") não aparecem.

### Ajuste do Claude

- `apps/web/src/features/dashboard/dashboard.test.tsx` (fora do escopo da tarefa): o substituto da agenda só tinha
  `list`, e o cartão novo chama `occupancy`. O substituto ganhou `occupancy` com a unidade sem grade (commit
  24164be). O Codex pediu isso no handoff, sem pôr fallback no código de produção.

### Verificação

- **Web:** 180 arquivos e 3.182 testes; lint, typecheck e prettier sem erro.
- **API (sl_integ_test):** 151 arquivos e 1.608 testes na bateria completa; a matriz de isolamento ganhou as duas
  rotas novas (`GET /appointments/attendance` e `/occupancy`) e passou (10 de 10).
- **Contratos:** 359 testes.
- **E2E de ponta a ponta (sl_integ_test):** 90 passaram e 3 foram pulados (os de sempre), em 9 min. O teste novo
  ("A5: o painel mostra a ocupação da grade, a tela de agendar lê as faltas e as pendências abrem") confere as três
  leituras com a API real. A 1ª rodada teve 2 falhas no login do administrador (relatórios e sugestão de compra), porque
  os testes da API da A2 rodaram ao mesmo tempo no mesmo banco; sozinha, a bateria passou inteira.

### Para depois

- A falta só aparece nas pendências no dia seguinte, então o E2E de ponta a ponta confere as três leituras com a API
  real (o cartão, a leitura das faltas e o filtro novo), e a falta em si fica nos testes da API (relógio controlado)
  e da tela (mock).
