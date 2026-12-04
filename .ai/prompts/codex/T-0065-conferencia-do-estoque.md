# T-0065 — Conferência do estoque físico: as telas da conferência do dia, dos avisos e do frasco aberto

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0065.json`.
- A decisão é o `.ai/decisions/ADR-0038-conferencia-do-estoque-fisico.md`. Leia antes, porque as regras estão lá.
- O contrato é o 0.40.0 (`.ai/contracts/CHANGELOG.md`).

## O pedido do proprietário (03/12/2026)

> "Isso mesmo minha preocupação é o estoque físico não bater com o do sistema"

Ele escolheu "As duas de uma vez":
- **parte 1:** a conferência do dia, os avisos ao gerente e o lembrete de contar;
- **parte 2:** o controle do frasco multidose aberto.

A API, os contratos, a fachada (`features/stock/data.ts`) e a API fictícia (`src/mocks/**`) já estão prontos. Esta
tarefa é das telas.

## O que já existe no contrato (0.40.0)

- **Inventário:**
  - `scope` (`full` ou `daily`, com `C.STOCK_INVENTORY_SCOPE_LABELS`);
  - `day` (`AAAA-MM-DD`);
  - `dayLots` (ids dos lotes que a conferência do dia exige);
  - a situação `closed` ("Conferido sem diferença", em `C.STOCK_INVENTORY_STATUS_LABELS`);
  - em cada contagem, `dayApplications`: as aplicações do lote no dia. Vem só para quem aprova e não contou; nulo para
    os outros, como `expectedDoses`.
- **Abrir:** `stock.openInventory({ unitId, scope: "daily" })`. Sem `scope`, abre o inventário completo, como hoje.
- **Enviar a conferência do dia:**
  - falta lote do dia: `stock.daily_check_incomplete` (422), com o `detail` "Falta contar N lotes do dia.";
  - tudo bateu: volta `status: "closed"`;
  - com diferença: volta `submitted`.
- **Cancelar a contagem enviada:** só quem tem `stock.adjust` e não contou. Quem contou recebe `stock.self_approval`
  (403); quem não tem a permissão, `access.forbidden`. O inventário **aberto** continua cancelável por quem conta ou
  aprova.
- **Avisos novos** (`C.STOCK_ALERT_KINDS`, com `C.STOCK_ALERT_KIND_LABELS`):
  - `inventory_awaiting_approval`, com a entidade `stock_inventory`;
  - `daily_check_pending`, com a entidade `unit`;
  - `inventory_overdue`, com a entidade `unit`;
  - `open_vial_expired`, com a entidade `stock_open_vial`.

  A mensagem vem pronta da API, sem dado pessoal.
- **Rotinas novas** em `C.NOTIFICATION_ROUTINES` / `C.NOTIFICATION_ROUTINE_CATALOG`:
  - `daily_stock_check`;
  - `inventory_overdue`, com prazo de 1 a 180 dias e 30 por padrão;
  - `open_vial_expired`.
- **Frascos abertos:** `stock.openVials({ unitId, status })`, com `C.StockOpenVial`.
  - `remainingDoses`, `expired`, `expiresAt`, `opened`, `dosesUsed`, `dosesPerVial`, `lot`, `status` (com
    `C.STOCK_OPEN_VIAL_STATUS_LABELS`) e `closeReason`;
  - o padrão é `status: "open"`.
- **Perda:** `stock.recordLoss({ ..., openVialId })` fecha o frasco informado.
- **Aplicação:** `ApplicationLotOption.openVial` traz `{ remainingDoses, expiresAt }` ou `null`. O lote com frasco
  aberto já vem primeiro na lista.

## O que fazer

### 1. "Conferir o dia" (`features/stock/inventories.tsx`)

- **Na lista de inventários,** ao lado de "Abrir inventário", o botão **"Conferir o dia"** (`stock.count`).
  - Ele abre a conferência do dia na unidade ativa e leva direto à contagem.
  - Se já houver um ativo (`stock.inventory_open`), diga isso e leve ao que está aberto, sem erro genérico.
- **Na lista,** cada linha mostra o tipo (`C.STOCK_INVENTORY_SCOPE_LABELS`), a data (`day`, em dd/mm/aaaa) e a
  situação. A situação `closed` usa o rótulo do contrato e o tom de sucesso. Um filtro pelo tipo é bem-vindo
  (`scope` na consulta).
- **Na contagem da conferência do dia:**
  - **Primeiro, os lotes do dia** (`dayLots`), num grupo "Lotes do dia", com um aviso curto "Conte todos os lotes do
    dia". Cada um tem o selo "Movimentou hoje" ou "Frasco aberto" (está em `stock.openVials` da unidade).
  - **Depois, os outros lotes com saldo,** num grupo "Outros lotes (opcional)", recolhido por padrão.
  - **Contagem cega como hoje:** nunca mostre o esperado a quem conta.
  - **Ao enviar:**
    - o `stock.daily_check_incomplete` aparece junto da lista, com o `detail` da API, e o foco vai para o primeiro lote
      do dia sem contagem;
    - `closed`: a mensagem de sucesso é "Conferência fechada: tudo bateu";
    - `submitted`: "Conferência enviada: há diferença, e quem aprova foi avisado". Não diga quanto falta.
- **O inventário completo** continua exatamente como hoje.

### 2. Para quem aprova: as pistas da falta

- Na contagem revelada (`expectedDoses` não nulo), mostre a coluna **"Aplicações no dia"** (`dayApplications`).
- No lote com diferença negativa, mostre o texto curto "Confira as doses aplicadas e não registradas" e dois links:
  - **"Pessoas vacinadas com este lote"**, para `/estoque?lote={lotId}`, onde já existe "Pessoas vacinadas";
  - **"Fila de aplicação"**, para `/aplicacoes`.
- **Cancelar a contagem enviada:** o botão só aparece para quem pode (`stock.adjust` e não contou, o mesmo critério de
  `canApprove`). Para quem contou, o texto "Só quem aprova pode cancelar a contagem enviada".
- **Nenhum nome de paciente** nesta tela.

### 3. Frascos abertos (`features/stock/overview.tsx`)

- Uma seção **"Frascos abertos"** na visão do estoque, para quem tem `stock.read`, com `stock.openVials` da unidade.
  - **Cada frasco mostra:**
    - a apresentação e o lote;
    - "N de M doses usadas";
    - "Restam N doses";
    - "Vence às HH:mm" (ou "Venceu às HH:mm", em tom de alerta, quando `expired`);
    - quem abriu.
  - **Vazio:** "Nenhum frasco multidose aberto".
- **No frasco vencido com sobra** (`expired && remainingDoses > 0`, com `stock.loss`), o botão **"Registrar perda"**.
  Ele abre a perda de sempre já preenchida:
  - o lote;
  - as doses (`remainingDoses`);
  - o motivo "Frasco aberto vencido" (`opened_vial_expired`);
  - o `openVialId`.

  Use o `LotActions`/`StockForm` de `lot-actions.tsx`. Ao lançar, recarregue os frascos e os avisos.

### 4. Os avisos levam ao lugar certo

`alertHref` (`overview.tsx`) também atende a central de avisos (`features/notifications/items.tsx`).
- **Hoje ele não compila com os tipos novos.** Complete-o:
  - `stock_inventory` → `/estoque/inventarios/{id}`;
  - `unit` → `/estoque/inventarios`;
  - `stock_open_vial` → `/estoque#frascos-abertos` (a seção nova, com esse `id`).
- O aviso `open_vial_expired` na lista de alertas pode ter o mesmo atalho "Registrar perda" do item 3, se for simples.
  Se não for, o link para a seção basta.

### 5. Rotinas da central (`features/notifications/settings.tsx`)

- As três rotinas novas aparecem na tela de rotinas.
- O prazo em dias aparece em **toda** rotina com `days` no catálogo: hoje, o lote perto do vencimento e o inventário
  atrasado. Os limites vêm de `C.NOTIFICATION_ROUTINE_CATALOG[r].days` (min e max) e não ficam fixos no código.
  - Rótulo do prazo do inventário: "Avisar depois de quantos dias sem inventário completo".
  - O erro vale por campo, com o foco no campo errado.
- Ajuste `tests/notifications/screens.test.tsx`: hoje ele espera seis rotinas e um campo de dias só.

### 6. Aplicação: o frasco aberto na escolha do lote (`features/applications/flow.tsx`)

- No lote com `openVial`, o selo **"Frasco aberto · restam N doses até HH:mm"**.
- Ele vem primeiro, como o "Sugerido".
- O resto do fluxo não muda: escolher outro lote continua pedindo o motivo.

Se ajudar a organizar, crie `features/stock/daily-check.tsx` (a contagem do dia) e `features/stock/open-vials.tsx` (a seção
dos frascos); os dois estão no escopo.

## O que não fazer

- Não mude a fachada (`features/*/data.ts`), os mocks (`src/mocks/**`), os contratos nem os E2E (`e2e/**`). São do
  Claude. Se faltar algo neles, escreva no relatório.
- Nada de dado de saúde em URL, console ou storage.
- Nenhuma ação automática de perda: a perda é sempre um clique de uma pessoa (ADR-0038, decisão 11).

## Testes (Vitest + Testing Library, com os mocks de sempre)

A API fictícia já semeia um frasco aberto no lote `DEMO-2`: 3 doses usadas, validade de 6 h, aberto 1 h antes do
`now` do mock. Para vencer o frasco, avance `suppliesMockControls.now`. O exemplo está em
`tests/stock/daily-check-mock.test.ts`.

**Em `apps/web/tests/stock/daily-check.test.tsx`:**
- "Conferir o dia" abre a contagem com os lotes do dia primeiro e os selos;
- enviar sem contar mostra o erro com o `detail` e foca o primeiro lote que falta;
- contar tudo igual ao saldo fecha com "Conferência fechada: tudo bateu";
- com diferença, quem aprova vê "Aplicações no dia" e os dois links;
- quem contou não vê o cancelar da contagem enviada;
- quem conta nunca vê o esperado;
- a situação `closed` aparece na lista.

**Em `apps/web/tests/stock/open-vials.test.tsx`:**
- a seção mostra o frasco do DEMO-2 com as doses e a hora;
- vencido, aparece "Venceu" e "Registrar perda", e o formulário vem preenchido, com o `openVialId`;
- lançar a perda some com o frasco;
- sem `stock.loss`, nenhum botão;
- vazio: a mensagem.

**Também:**
- `alertHref` com as três entidades novas (inclusive pela central de avisos);
- as rotinas novas e os dois prazos na tela de rotinas;
- o selo do frasco aberto na escolha do lote (monte a opção com `openVial` no teste);
- os testes que já existem continuam passando. Ajuste só o que o comportamento novo exige.

**Acessibilidade:**
- os selos são texto, não só cor;
- os grupos têm título;
- o grupo recolhido tem botão com `aria-expanded`;
- a 375 px, nada corta nem rola na lateral.

## Antes de entregar

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Relatório:** `.ai/handoffs/T-0065-codex.md`. Inclua:
- o que mudou;
- as decisões;
- os comandos, com o resultado;
- o que ficou para o Claude (E2E e revisão visual).
