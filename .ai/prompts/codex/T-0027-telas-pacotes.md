# T-0027 — Telas dos pacotes de vacinação (M09)

## Contexto

O pacote de vacinação é um **item da venda** (ADR-0016; contratos 0.14.0 a 0.14.2; `.ai/architecture/M09-pacotes.md`, seção 3). Decisões do proprietário (22/11/2026):
- **P1 — catálogo fixo da rede:** o Administrador monta o pacote (vacinas e doses, com versões) e o preço sai da tabela de preços (rede e unidade). No balcão, só o desconto da alçada.
- **P2 — pago na venda:** a 1ª dose só é aplicada com o pacote pago (`application.package_not_paid`).
- **P3 — as doses não vencem:** a tela mostra a previsão de cada dose; a unidade é avisada da dose atrasada (30 dias) e do pacote parado (90 dias).
- **P4 e P7 — cancelamento:** as doses aplicadas e as que ficam valem pelo **preço avulso da data da venda**, sem multa e nunca acima do pago. Sem dose aplicada, devolve tudo.
- **P5:** sem crédito do cliente; a devolução sai pela forma do pagamento (como hoje).
- **P6 — troca de vacina:** só pela **mesma linha do cartão**, sem diferença de preço, aprovada por outra pessoa.
- **P9 — termo do pacote:** versionado; a venda grava a versão aceita. O texto ainda passa pelo jurídico: a tela não traz texto pronto.

**Fachada nova `features/packages/data.ts`** (do Claude; importe, não edite). `createPackagesData(session)` devolve:

| Operação | Rota | Permissão |
|---|---|---|
| `list({ q?, status?, cursor?, limit? })` | `GET /vaccine-packages` | `packages.read`. Cada pacote vem com a composição atual (`current`) |
| `get(id)` | `GET /vaccine-packages/:id` | `packages.read`. Com `versions` (da mais nova para a mais antiga) |
| `create(input)` | `POST /vaccine-packages` | `packages.manage`. Nome, descrição, faixa etária (meses) e a primeira composição |
| `update(id, { version, name, description, ageFromMonths, ageToMonths })` | `PATCH` | `packages.manage` |
| `createVersion(id, { version, items })` | `POST …/versions` | `packages.manage`. Composição nova; igual à atual é recusada |
| `deactivate(id, { version })` / `reactivate` | `POST …/deactivate` e `…/reactivate` | `packages.manage` |
| `terms()` | `GET /package-terms` | `packages.read`. Publicados (o `current` é o que a venda grava); rascunhos só para `packages.manage` |
| `draftTerm({ body })` / `publishTerm(id)` | `POST /package-terms` e `…/:id/publish` | `packages.manage` |
| `requestSwap(saleId, { version, entitlementId, vaccineId, reason })` | `POST /sales/:id/package-swap` | `sales.write`. Cria o pedido `package_swap` |

**Pela fachada de vendas que já existe (`features/sales/data.ts`):**
- **preço:** `createPrice` e `priceHistory` com `itemKind: 'package'`; `currentPrices` já traz os pacotes ativos com preço;
- **venda:** o item `{ itemKind: 'package', itemId, beneficiaryPersonId, quantity: 1 }`, sem `intent`, só na venda a pessoa. O item volta com `package: { versionId, versionNumber, termVersion, warnings }`;
- **doses:** `entitlements({ unitId, saleId })` ou `({ unitId, personId })`. A dose do pacote vem com `package: { packageId, packageName, position, vaccineDoses, listPrice, allocatedAmount, dueAt }`; `doseIndex` é a dose daquela vacina ("dose 2 de 3");
- **cancelamento:** `createRequest(saleId, { kind: 'cancellation', version, items: [{ itemId, quantity, entitlementIds }], refundPlan, pixKey, reason })`. No pacote, `entitlementIds` são as doses que saem e `quantity` é o número delas;
- **aprovar e recusar a troca:** `approveRequest` e `rejectRequest` (a fila de aprovações que já existe). O pedido de troca vem com `kind: 'package_swap'` e `swap: { entitlementId, fromVaccineName, toVaccineName, … }`;
- **alertas:** `alerts({ unitId })` traz `package_dose_overdue` e `package_stalled`, com a mensagem pronta.

**Contratos** (importe de `@sl/contracts`, somente leitura):
- tipos: `VaccinePackage`, `VaccinePackageDetail`, `VaccinePackageVersion`, `VaccinePackageItem`, `PackageTerm`, `SaleItem`, `DoseEntitlement`, `SaleRequest`;
- esquemas dos pedidos: `VaccinePackageCreateRequestSchema`, `VaccinePackageUpdateRequestSchema`, `VaccinePackageVersionCreateRequestSchema`, `PackageTermDraftRequestSchema`, `SalePackageSwapRequestSchema`;
- limites: `PACKAGE_ITEMS_MAX`, `PACKAGE_DOSES_MAX`, `PACKAGE_AGE_MAX_MONTHS`, `PACKAGE_INTERVAL_MAX_DAYS`, `PACKAGE_DOSE_OVERDUE_DAYS`, `PACKAGE_STALLED_DAYS`;
- rótulos: `SALE_ITEM_KIND_LABELS` (já tem "Pacote de vacinação"), `PACKAGE_TERM_STATUS_LABELS`, `PACKAGE_SALE_WARNING_LABELS`, `SALE_REQUEST_KIND_LABELS` (já tem a troca), `VACCINE_CARD_GROUP_LABELS`;
- funções puras, **as mesmas da API**: `packageRefundCents({ itemTotalCents, doses, alreadyRefundedCents })` (a devolução do cancelamento), `packageAllocationCents`, `packageDueDates`, `moneyToCents` e `centsToMoney`.

**Problemas** (mostre a mensagem do catálogo; os de campo vão para o campo):

| Problema | Quando |
|---|---|
| `package.name_duplicate` | nome de pacote repetido na rede |
| `package.inactive` | pacote desativado no rascunho |
| `package.term_missing` | não há termo publicado: só o Administrador publica |
| `package.vaccine_without_price` | uma vacina do pacote sem preço avulso na unidade |
| `package.swap_other_line` | a vacina nova é de outra linha do cartão |
| `application.package_not_paid` | a dose do pacote antes do pagamento (na aplicação) |
| `sale.price_changed` | o pacote ou o preço mudou depois do rascunho: grave o rascunho de novo |
| `sale.entitlement_not_cancellable` | a dose escolhida já foi aplicada ou cancelada |
| `resource.version_conflict` | alguém mudou antes: recarregue |

**Regras gerais:**
- escopo `.ai/scope/T-0027.json`;
- sem commits, sem rede e sem dependências novas;
- textos em português claro e dinheiro no formato `R$ 1.234,56`;
- acessibilidade como nas telas anteriores (teclado, foco visível, contraste e `aria-live` nos avisos);
- sem rolagem horizontal da página em 375, 768 e 1440 px, nos temas claro e escuro;
- toda `page.tsx` do grupo `(app)` segue `apps/web/AGENTS.md` (`requireSession` e `SessionSync`);
- esconder um botão é só UX: a autorização real é da API;
- nada de CPF nas telas novas.

**Relatório:** `.ai/handoffs/T-0027-codex.md`.

## 1. Catálogo (`/pacotes`)

- **Navegação:** o item "Pacotes" deixa de ser "em breve" e leva a `/pacotes` (`packages.read`).
- **Lista:** busca por nome, filtro por situação (ativos, inativos, todos) e "carregar mais" pelo cursor. Por pacote: o nome, a faixa etária ("de 2 a 24 meses", "a partir de 9 anos", "sem faixa"), a composição atual (vacina × doses) e a situação. Para quem tem `packages.manage`: "Novo pacote".
- **Novo pacote (`/pacotes/novo`, `packages.manage`):**
  - nome, descrição e faixa etária em **meses** (de e até, os dois opcionais), com uma ajuda que converte para anos;
  - a composição: linhas de vacina, número de doses e intervalo sugerido em dias (o intervalo só com mais de uma dose). Pode subir e descer as linhas: a ordem é a ordem de aplicação;
  - **a vacina** vem do catálogo de vacinas (`features/catalog/data.ts`, `listVaccines` com as ativas), com a linha do cartão ao lado. Vacina sem linha do cartão não entra (a API recusa no campo `items.N.vaccineId`);
  - uma vacina por linha (o esquema recusa a repetida); de 1 a `PACKAGE_ITEMS_MAX` vacinas.
- **Detalhe (`/pacotes/[id]`):**
  - os dados e a composição atual, com o total de doses;
  - o **histórico de versões**, da mais nova para a mais antiga, com quem criou e quando (as vendas antigas ficam com a versão delas);
  - para `packages.manage`: **Editar dados** (nome, descrição e faixa), **Nova composição** (abre a composição atual para mudar e grava a próxima versão) e **Desativar** / **Reativar**;
  - o **preço**: o vigente na unidade ativa (de `currentPrices`, com a origem "rede" ou "unidade") e o link para a tabela de preços.

## 2. Termo do pacote (`/pacotes/termo`)

- Para `packages.read`: a versão publicada atual (o texto) e as anteriores.
- Para `packages.manage`: os rascunhos, **Novo rascunho** (texto longo) e **Publicar**, com a confirmação "Depois de publicado, o texto não muda. A venda passa a gravar esta versão." Lembre na tela que o texto passa pelo jurídico antes de publicar.
- Sem termo publicado, a tela de venda avisa (próxima seção).

## 3. O pacote no preço e na venda

- **Tabela de preços (`features/sales/prices.tsx`):** o tipo "Pacote de vacinação" no cadastro de preço lista os pacotes ativos (pela fachada de pacotes) e o histórico funciona com o pacote.
- **Venda (`features/sales/form.tsx`):**
  - **o item de pacote:** tipo "Pacote de vacinação", o pacote (dos preços vigentes), o beneficiário obrigatório, a quantidade fixa em 1 e **sem** "Quando aplicar";
  - **ao escolher o pacote, mostre:**
    - a composição (vacina × doses);
    - o preço do pacote;
    - a **economia sobre o avulso**: a soma dos preços avulsos vigentes das vacinas × doses, menos o preço do pacote; só quando for positiva;
  - na venda à empresa, o tipo pacote não aparece (a API recusa);
  - **depois de gravar o rascunho:** os avisos do item (`package.warnings`, com `PACKAGE_SALE_WARNING_LABELS`), em destaque e **sem bloquear**; e a versão da composição e a do termo que vão ficar na venda;
  - **erros:** `package.term_missing` e `package.vaccine_without_price` no item; `sale.price_changed` com o botão "Gravar o rascunho de novo".
- **Termo para assinatura (`/vendas/[id]/pacote/[itemId]`):** página de impressão (como os recibos) com:
  - a venda, o pagador e o beneficiário;
  - o pacote, a versão e a composição;
  - o total pago no item e a economia;
  - o texto do termo **da versão gravada no item** (de `terms()`, pela `termVersion`);
  - os espaços de assinatura (contratante e beneficiário ou responsável) e o aviso "Este documento não é nota fiscal".
  O link "Imprimir termo do pacote" fica no item, no detalhe da venda.

## 4. Doses do pacote (acompanhamento)

- **No detalhe da venda (`features/sales/detail.tsx`), para cada item de pacote:**
  - as doses (`entitlements({ unitId, saleId })`), agrupadas por vacina, cada uma com:
    - "dose N de M";
    - a situação: aplicada, a aplicar, agendada, reservada ou cancelada;
    - a previsão (`dueAt`, data da unidade) e o selo **Atrasada** quando a dose está a aplicar e a previsão passou há mais de `PACKAGE_DOSE_OVERDUE_DAYS` dias;
    - o preço avulso e a parte do pacote (em "Detalhes de valores", recolhido);
  - antes de pago, o aviso "A primeira dose só é aplicada com o pacote pago".
- **No paciente (`features/patients/detail.tsx`):** uma seção **Pacotes** com as doses de pacote da pessoa na unidade ativa (`entitlements({ unitId, personId })`, só com `sales.read`), com as mesmas informações e o link para a venda. Sem a permissão, a seção não aparece.

## 5. Troca de vacina e cancelamento

- **Trocar vacina (`sales.write`):**
  - na dose **a aplicar** (pendente) do pacote, o botão abre um diálogo com as vacinas ativas **da mesma linha do cartão** (do catálogo de vacinas, filtrando pela linha da vacina da dose), menos a atual, e o motivo;
  - explique: "Sem diferença de preço. Outra pessoa aprova. Para outra vacina, cancele a dose e venda a outra à parte.";
  - grava com `requestSwap`; o pedido aparece nos pedidos da venda e na fila de aprovações;
  - **na fila de aprovações (`features/sales/approvals.tsx`) e nos pedidos da venda:** o pedido de troca mostra a dose e "de → para" (`swap.fromVaccineName` → `swap.toVaccineName`).
- **Cancelamento com devolução (`features/sales/requests.tsx`):**
  - no item de pacote, em vez da quantidade, a pessoa **marca as doses a aplicar que saem** (as aplicadas e as canceladas aparecem desmarcadas e travadas);
  - a devolução é calculada na tela com `packageRefundCents`. A soma dos itens é o que precisa estar no plano de devolução, como hoje;
  - explique com os números: "Pago no pacote", "Aplicadas e que ficam pelo preço avulso" e "A devolver";
  - mande `items: [{ itemId, quantity: <doses marcadas>, entitlementIds }]`.
- **Troca sem devolução (`exchange`):** o item de pacote **não** entra (nem para sair, nem para entrar). Na tela, deixe-o de fora, com a explicação "As doses do pacote saem pelo cancelamento".

## 6. Navegação, auditoria e mock

- **`config/navigation.ts`:** "Pacotes" com os subitens, se o menu tiver: "Catálogo" e "Termo do pacote".
- **`features/admin/audit-changes.ts`:** rótulos dos campos de `package.*` e `package_term.*`, como `name`, `ageFromMonths`, `ageToMonths`, `number`, `items.vaccineName`, `items.doses`, `items.intervalDays` e `version`. Os rótulos das ações vêm de `AUDIT_ACTION_LABELS`.
- **`mocks/packages/data.ts`:** `createPackagesMock(session)` implementa `PackagesData` com as regras da API:
  - nome único sem acento e sem maiúsculas;
  - vacina ativa com linha do cartão;
  - versões só de inclusão, e a composição igual à atual é recusada;
  - o termo nasce rascunho e só é publicado uma vez;
  - a troca só da dose pendente do pacote e pela mesma linha.
  Ele divide o estado com o mock de vendas.
- **`mocks/commerce/**`:**
  - o pacote no preço e na venda: um por item, com o beneficiário;
  - versão e termo no rascunho, e os erros `package.term_missing` e `package.vaccine_without_price`;
  - na confirmação, as doses com o rateio (`packageAllocationCents`), a previsão (`packageDueDates`) e os avisos;
  - o cancelamento pelas doses escolhidas (`packageRefundCents`);
  - a troca aprovada por outra pessoa;
  - os alertas.
- **`mocks/session.ts`:** os perfis do mock com `packages.read` (Recepção, Caixa, Gerente e Administrador) e `packages.manage` (Administrador).
- **Nos testes,** troque a fachada no próprio arquivo: `vi.mock("@/features/packages/data", …)`.

## 7. Testes

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Testes de componente** (em `apps/web/tests/packages/**` e nos outros diretórios do escopo):
- **catálogo:**
  - a lista com busca e situação;
  - o novo pacote com a composição (ordem, intervalo só com mais de uma dose, vacina sem linha recusada);
  - o detalhe com as versões;
  - a nova composição e desativar/reativar;
  - as ações só com `packages.manage`;
- **termo:** o rascunho, a publicação com a confirmação e os rascunhos escondidos de quem só lê;
- **venda:**
  - o item de pacote sem "Quando aplicar", com a composição e a economia;
  - os avisos depois de gravar;
  - `package.term_missing`, `package.vaccine_without_price` e `sale.price_changed`;
  - o termo para impressão com o texto da versão gravada;
- **doses:**
  - "dose N de M";
  - a previsão e o selo de atrasada;
  - o aviso antes de pago;
  - a seção no paciente só com `sales.read`;
- **troca:** só as vacinas da mesma linha; o pedido na fila de aprovações com "de → para";
- **cancelamento:**
  - a escolha das doses;
  - a devolução com `packageRefundCents`, com e sem dose aplicada;
  - o item de pacote fora da troca sem devolução.

Os E2E e a API fictícia (`e2e/**`) são do Claude: não crie E2E nesta tarefa.

## 8. Critérios de aceite

- O Administrador monta o pacote e o termo; a Recepção e o Caixa vendem o pacote com a composição, a economia e os avisos à vista.
- As doses do pacote aparecem na venda e no paciente com a previsão; a troca de vacina e o cancelamento seguem P4 e P6, com a mesma conta da API.
- Nenhum CPF nas telas novas; nenhum texto de termo pronto na tela.
- Telas acessíveis, sem rolagem horizontal em 375, 768 e 1440 px, nos temas claro e escuro, em português.
- Lint, tipos, testes e prettier verdes, e nenhum arquivo fora do escopo.
