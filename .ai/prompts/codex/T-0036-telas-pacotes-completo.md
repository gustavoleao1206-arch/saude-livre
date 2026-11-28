# T-0036 — Telas do M09 completo (pedido de 28/11/2026)

## Contexto

O proprietário pediu, em 28/11/2026, o módulo de pacotes completo: uma família compra várias doses antes, a criança recebe algumas numa visita e volta para as outras. Na ficha, a recepção precisa responder **o que foi comprado, o que já foi aplicado, o que ainda está disponível, quando é o próximo retorno e quanto falta pagar**. As telas do catálogo, do termo, da venda, das doses, da troca e do cancelamento já existem (T-0027). Esta tarefa completa o que falta.

**Decisões do proprietário (28/11/2026):**
- **Q1 — uso entre unidades do mesmo CNPJ:** o modelo marca as unidades autorizadas. A venda fica com a unidade de origem; o lote baixado é o da unidade que aplica. Entre CNPJs, só depois da Etapa 7.
- **Q2 — prazo de uso configurável, sem perda:** sem prazo = as doses não vencem. Vencido, a dose não é aplicada nem agendada, e o valor volta pelo cancelamento (P4).
- **Q3 — parcelas só no cartão** (como hoje; o pacote é pago antes da 1ª dose).
- **Q4 — RNDS com envio simulado:** situação, identificador, erro e reprocessar. "Envio confirmado" só com a confirmação de um ambiente real; o simulado diz que é simulação.

A API, os contratos e as decisões estão em `.ai/architecture/M09-pacotes.md`, seção 6 (6.4 a 6.8), e em `.ai/contracts/CHANGELOG.md` (0.19.0 a 0.19.3).

**Fachada `features/packages/data.ts`** (do Claude; importe, não edite). Novas em `PackagesData`:

| Operação | Rota | Permissão |
|---|---|---|
| `create(input)` e `createVersion(id, input)` | já existiam | agora aceitam `usageMonths` (1 a `PACKAGE_USAGE_MAX_MONTHS`, ou nulo = sem prazo) e `unitIds` (até `PACKAGE_UNITS_MAX`); versão igual (composição **e** condições) é recusada |
| `duplicate(id, { name })` | `POST /vaccine-packages/:id/duplicate` | `packages.manage`. A composição e as condições da versão atual, com outro nome |
| `pricing(id, unitId)` | `GET /vaccine-packages/:id/pricing?unitId=` | `packages.read`. Avulso × doses, a soma, o preço do pacote e o desconto em reais e % (nulos quando falta preço) |
| `statement(personId, unitId)` | `GET /patients/:id/packages?unitId=` | `sales.read` **ou** `applications.write` na unidade. **Leitura auditada**: "Meus pacotes" |
| `report(query)` | `GET /package-reports/summary` | `sales.read` ou `reports.read` na unidade |
| `demand(query)` | `GET /package-reports/demand` | `stock.read`, `sales.read` ou `reports.read` |

O detalhe do pacote (`get`) traz em cada versão `usageMonths` e `units` (`[{ id, name }]`).

**Fachada `features/applications/data.ts`** (do Claude). Novas em `ApplicationsData`:

| Operação | Rota | Permissão |
|---|---|---|
| `reverse(id, { reason, lossReason? })` | já existia | `lossReason` (`STOCK_LOSS_REASONS`) = **produto descartado**: a pessoa recupera a dose e o lote registra a perda, no lugar de a dose voltar ao estoque |
| `byLot(lotId)` | `GET /applications/by-lot?lotId=` | `applications.read`. **Leitura auditada**: as pessoas vacinadas com o lote |
| `retryOfficialRecord(id)` | `POST /applications/:id/official-record/retry` | `applications.write` na unidade da aplicação. Só o envio com erro (`application.official_record_not_retryable`) |

`VaccineApplication` ganhou `origin` (`{ kind: 'package' | 'single', packageName }`, com `APPLICATION_ORIGIN_LABELS`), `productDiscarded` e `officialRecord` (nulo nas aplicações antigas).

**Pela fachada de vendas (`features/sales/data.ts`, sem mudança):** `entitlements({ unitId, personId })` agora traz também as doses de pacote vendidas em outra unidade **que valem na unidade** (Q1), e `DoseEntitlement.package` ganhou `usableUntil` (último dia de uso, nulo = sem prazo) e `expired`. O alerta novo `package_expired` vem em `alerts({ unitId })`.

**Contratos** (de `@sl/contracts`, somente leitura):
- tipos: `PatientPackageList`, `PatientPackage`, `PatientPackageDose`, `VaccinePackagePricing`, `PackageReport`, `PackageReportQuery`, `PackageDemand`, `PackageDemandQuery`, `ApplicationLotPatientList`, `ApplicationOfficialRecord`, `ApplicationOrigin`;
- limites e rótulos: `PACKAGE_USAGE_MAX_MONTHS`, `PACKAGE_UNITS_MAX`, `PACKAGE_REPORT_MAX_DAYS`, `STOCK_LOSS_REASONS` e `STOCK_LOSS_REASON_LABELS`, `APPLICATION_ORIGIN_LABELS`, `OFFICIAL_RECORD_STATUS_LABELS`;
- funções puras: `packageUsableUntil(confirmedOn, usageMonths)` (a prévia do prazo) e **`officialRecordLabel(record)`**: use sempre ela para o texto da situação do envio. **Nunca** escreva "Envio confirmado" por conta própria: com o transmissor simulado o rótulo é "Envio simulado (sem valor oficial)".

**Problemas novos** (mostre a mensagem do catálogo; os de campo vão para o campo):

| Problema | Quando |
|---|---|
| `package.expired` | a dose do pacote passou do prazo de uso (aplicar; agendar ou remarcar para depois do prazo, no campo da dose) |
| `package.unit_not_allowed` | a dose de pacote em unidade não autorizada ou de outro CNPJ |
| `application.official_record_not_retryable` | reprocessar um envio que não está com erro |
| `validation_failed` em `unitIds.N` | unidade que não é da rede ou inativa |

**Regras gerais:**
- escopo `.ai/scope/T-0036.json`. **Fora do escopo:** `mocks/commerce/**` (a sessão do financeiro mexe nele) e as telas do caixa, do financeiro e do fiscal. Os mocks novos **leem** o estado de vendas pelos getters que já existem (`getCommerceStore`), sem editar `mocks/commerce`;
- sem commits, sem rede e sem dependências novas;
- textos em português claro, dinheiro `R$ 1.234,56`, datas no dia da unidade;
- acessibilidade como nas telas anteriores (teclado, foco visível, contraste, `aria-live` nos avisos, tabelas com `caption`);
- sem rolagem horizontal em 375, 768 e 1440 px, nos temas claro e escuro;
- toda `page.tsx` nova do grupo `(app)` segue `apps/web/AGENTS.md` (`requireSession` e `SessionSync`);
- esconder um botão é só UX: a autorização real é da API;
- **LGPD:** nada de CPF nas telas novas; nada de dado da pessoa em URL além do id; os relatórios mostram só números (as pessoas a chamar estão na lista "doses compradas" do CRM, que confere o consentimento: ponha um link para `/crm`).

**Relatório:** `.ai/handoffs/T-0036-codex.md`.

## 1. Modelo do pacote (`/pacotes`, `/pacotes/novo`, `/pacotes/[id]`)

- **Condições comerciais** no novo pacote e na nova composição:
  - **prazo de uso:** "Sem prazo" (padrão) ou um número de meses (1 a `PACKAGE_USAGE_MAX_MONTHS`). Ajuda: "Conta a partir da confirmação da venda. Vencido, a dose não é aplicada nem agendada, e o valor volta pelo cancelamento.";
  - **unidades autorizadas** além da unidade da venda: lista de marcar com as unidades ativas da rede (`session.units` ou o cadastro de unidades que a tela já usa). Ajuda: "Vale para as unidades do mesmo CNPJ da venda.";
  - a mudança de condições gera a **próxima versão**, como a da composição. Mude o texto do botão para "Nova versão (composição e condições)".
- **No detalhe:** a versão atual e o histórico mostram o prazo ("12 meses" / "sem prazo") e as unidades autorizadas de cada versão. Explique: "Cada venda guarda a versão do dia: mudar aqui vale só para as vendas novas."
- **Duplicar** (`packages.manage`): pede o nome novo e abre o pacote criado.
- **Resumo comercial** (todos com `packages.read`), na unidade ativa (`pricing`): tabela vacina × doses × preço avulso × subtotal, a **soma dos avulsos**, o **preço do pacote** e o **desconto** em reais e % (`discountPercent` já vem pronto). Sem preço de alguma vacina ou do pacote, diga o que falta, sem calcular.

## 2. Ficha do paciente: aba "Meus pacotes" (`features/patients/detail.tsx`)

- **Aba nova "Meus pacotes"** na ficha (ao lado de "Cadastro" e "Cartão"), para quem tem `sales.read` ou `applications.write` na unidade ativa. Ela substitui a seção "Pacotes" da T-0027.
- **Pensada para o balcão e o telefone:** a resposta principal à vista, em letra grande, antes dos detalhes.
- **Topo de cada pacote** (de `statement(personId, activeUnitId)`):
  - nome do pacote e a data da compra; a unidade da venda, quando for outra (a venda continua dela);
  - **contratadas, aplicadas e disponíveis** (canceladas, se houver);
  - **próximo retorno:** agendado (data, hora e unidade) ou previsto (só a data, com "sem agendamento");
  - **pago** e **a receber**;
  - o **prazo de uso** ("até 12/11/2027" ou "sem prazo") e o selo **Vencido** quando houver dose vencida (`expired`);
  - em "Detalhes": o pagador, quem vendeu, a versão do pacote e o link para a venda.
- **Uma linha por dose** (tabela que vira cartões em 375 px): vacina, "2ª de 2", situação, **data prevista**, **data agendada** e, depois da aplicação, **data efetiva, unidade, lote e profissional**.
- **Ações por linha, conforme o perfil:**
  - **Agendar dose** e **Reagendar** (`appointments.manage`): levam ao agendamento que já existe com a dose escolhida (`/agendamentos/novo?patientId=…&entitlementId=…`; veja como a T-0028 recebe a dose; se ela não receber `entitlementId`, leve só o paciente e anote no relatório);
  - **Registrar aplicação** (`applications.write`): leva à aplicação da dose na fila da sala de vacina;
  - dose vencida: sem ações, com a explicação do Q2.
- **Emitir extrato:** página de impressão (como o termo do pacote, `print-term.tsx`) com a pessoa (nome), cada pacote com o topo e as linhas das doses, e o aviso "Este documento não é nota fiscal". Nada de CPF.
- Sem pacotes: "Nenhum pacote nesta unidade."

## 3. Agenda e sala de vacina: "Coberto pelo pacote"

- **Na agenda e na fila da sala de vacina** (`features/appointments/**` e `features/applications/queue.tsx` e `flow.tsx`): a dose de pacote mostra o selo **Coberto pelo pacote** (com o nome do pacote). Isso deixa claro, no fechamento do atendimento, que a dose não é cobrada de novo.
- **Na aplicação:**
  - a dose vencida mostra `package.expired` e não segue;
  - a dose de outra unidade não autorizada mostra `package.unit_not_allowed`;
  - a dose autorizada de outra unidade avisa: "Dose vendida em {unidade}: o lote baixado é o desta unidade."
- **Ao agendar e remarcar:** mostre o erro `package.expired` no campo da dose.

## 4. Aplicação: estorno com descarte, origem e envio oficial (`features/applications/**`)

- **Estorno** (o diálogo que já existe, `applications.reverse`): a opção **"O produto foi descartado (não volta ao estoque)"**, com o motivo da perda (`STOCK_LOSS_REASONS` / `STOCK_LOSS_REASON_LABELS`). Explique: "A pessoa recupera a dose contratada. A perda fica registrada no lote." Sem a opção, a dose volta ao lote (como hoje).
- **No registro, no histórico e no comprovante:**
  - a **origem**: "Pacote: {nome}" ou "Avulsa" (`APPLICATION_ORIGIN_LABELS`);
  - **estornada com descarte**: o selo "Produto descartado".
- **Envio oficial (RNDS)**, no registro e no histórico:
  - a situação com `officialRecordLabel(officialRecord)`;
  - o identificador, quando houver;
  - o **erro** (código e mensagem) quando `status = 'error'`;
  - o cancelamento, quando houver;
  - **Reprocessar** (`applications.write`) só no erro, com confirmação "O envio volta para a fila. A aplicação não muda." Depois, recarregue;
  - aplicação antiga (`officialRecord` nulo): "Sem envio oficial".

## 5. Pessoas vacinadas com um lote (`features/stock/**`, no escopo)

- Nas ações do lote (onde já ficam bloquear, perda e recolhimento) ou no recolhimento: **"Pessoas vacinadas com este lote"** (`applications.read`). Lista de `byLot(lotId)`: pessoa (link para a ficha), unidade, vacina, dose, data, origem e "estornada".
- Avise que a consulta é registrada: "Esta consulta fica na auditoria."

## 6. Relatórios e demanda (`/pacotes/relatorios` e `/pacotes/demanda`)

- **Relatório** (`report`), com `sales.read` ou `reports.read`:
  - filtros: período (de e até, no máximo `PACKAGE_REPORT_MAX_DAYS` dias; padrão o mês corrente), unidade (a ativa), pacote e vacina;
  - cartões: pacotes vendidos (quantidade e total), **recebido**, **a receber**, doses **aplicadas** no período e, hoje, **pendentes**, **agendadas** e **vencidas**, e as **pessoas a chamar** (pessoas e doses, só os números, com o link "Ver na lista de contatos do CRM");
  - tabelas por pacote e por vacina com os mesmos números.
- **Demanda para as compras** (`demand`), com `stock.read`, `sales.read` ou `reports.read`:
  - filtros: período (padrão os próximos 30 dias), unidade (todas as minhas ou uma) e vacina;
  - por vacina: **a entregar** (de pacote e avulsas), **agendadas** no período, o **estoque disponível** por unidade e **o que falta para o agendado** (destaque quando maior que zero).
- **Navegação:** em "Pacotes", os subitens "Relatórios" e "Demanda para compras" (com as permissões acima).

## 7. Alertas, auditoria e mock

- **Alerta `package_expired`:** onde os alertas de pacote já aparecem, com a mensagem pronta.
- **`features/admin/audit-changes.ts`:**
  - os rótulos de `usageMonths`, `unitIds`, `duplicatedFromId`, `productDiscarded`, `lossReason`, `lossMovementId`, `packages`, `doses`, `results`, `kind`, `environment`, `errorCode` e `attempts`;
  - as ações novas já vêm de `AUDIT_ACTION_LABELS`.
- **Mocks:**
  - **`mocks/packages/data.ts`:** implemente `duplicate`, `pricing`, `statement`, `report` e `demand`, com as regras da API. Por ora eles respondem "não implementado".
    - `statement` monta os pacotes da pessoa pelo estado de vendas, só lendo: doses, aplicações e agendamentos.
    - O prazo de cada dose sai de `packageUsableUntil` na confirmação. Se o mock de vendas não guardar a versão, o prazo fica nulo; anote no relatório.
  - **`mocks/applications/data.ts`:** implemente `byLot` e `retryOfficialRecord`. Hoje eles respondem "não implementado", e o mock grava `officialRecord: null`.
    - Dê à aplicação nova `officialRecord: { status: 'pending', … }`.
    - Ofereça uma forma de simular a confirmação e o erro, para os testes de componente. O lote que começa com `RNDSFALHA` falha no 1º envio, como na API.
    - O estorno com `lossReason` não devolve a dose ao lote (já está assim).
  - **`mocks/session.ts`:** os perfis com `reports.read` onde fizer sentido (Financeiro), para a tela dos relatórios.
- **Nos testes,** troque a fachada no próprio arquivo: `vi.mock("@/features/…/data", …)`.

## 8. Testes

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Testes de componente** (nos diretórios do escopo):
- **modelo:** as condições (sem prazo e meses, as unidades) gerando a nova versão; o histórico com o prazo e as unidades; duplicar; o resumo comercial com e sem preço;
- **"Meus pacotes":**
  - o topo (contratadas, aplicadas, disponíveis, próximo retorno agendado e previsto, pago e a receber, prazo e vencido);
  - as linhas com a aplicação (data, unidade, lote e profissional);
  - as ações por perfil;
  - a aba escondida sem `sales.read` e sem `applications.write`;
  - o extrato para impressão sem CPF;
- **coberto pelo pacote:** o selo na fila e na agenda; o aviso da dose de outra unidade; `package.expired` e `package.unit_not_allowed`;
- **estorno:** com e sem descarte (o motivo da perda obrigatório com a opção marcada);
- **origem e envio:** "Pacote"/"Avulsa"; a situação pelo `officialRecordLabel` (simulado nunca como "Envio confirmado"); o erro; reprocessar só no erro;
- **lote:** a lista das pessoas e o aviso da auditoria;
- **relatórios e demanda:** os filtros (período máximo), os cartões, as tabelas, o link do CRM e o destaque do que falta.

Os E2E e a API fictícia (`e2e/**`) são do Claude: não crie E2E nesta tarefa.

## 9. Critérios de aceite

- Na ficha, a recepção responde num olhar: o que foi comprado, aplicado e disponível, o próximo retorno e quanto falta pagar. Cada dose tem a sua linha, com a aplicação completa.
- O modelo tem as condições, o duplicar e o resumo comercial; mudar o modelo não muda as vendas feitas.
- A dose de pacote aparece "Coberta pelo pacote" na agenda e na sala de vacina; vencida e de unidade não autorizada são recusadas com a mensagem certa.
- O estorno com descarte, as pessoas por lote, os relatórios, a demanda e o envio oficial funcionam com as permissões da API. O envio simulado nunca aparece como confirmado.
- Nenhum CPF nas telas novas; os relatórios sem nomes.
- Telas acessíveis, sem rolagem horizontal em 375, 768 e 1440 px, nos temas claro e escuro, em português.
- Lint, tipos, testes e prettier verdes, e nenhum arquivo fora do escopo.
