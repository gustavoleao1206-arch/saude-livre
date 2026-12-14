# T-0087 — Cadastro pendente no saldo inicial do estoque

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0087.json`.
- **Contratos 0.57.0.** Leia `packages/contracts/src/stock-pending.ts` inteiro e, em `packages/contracts/src/stock.ts`,
  `StockPendingOpeningLineSchema`, `StockOpeningRequestSchema`, `StockRequestPendingLineSchema`, os campos
  `pendingLines` e `pendingItem` de `StockRequestSchema`, `StockPendingCompletionRequestSchema`,
  `StockInventoryPendingCountSchema`, `pendingCounts` e `uncountedPendingItems` de `StockInventorySchema` e a terceira
  forma de contagem de `StockInventoryCountsRequestSchema` (`pendingItemId`). Em `stock-center.ts`, `pendingRegistration`
  e a marca `registration_pending`. Importe de `@sl/contracts`, não edite.
- Leia a entrada 0.57.0 de `.ai/contracts/CHANGELOG.md` e a seção "Decisão (cadastro pendente no saldo inicial)" do
  `.ai/decisions/ADR-0045-central-inteligente-do-estoque.md`.

## O pedido

A planilha da Ponta Verde traz doses de vacinas **sem a apresentação** (fabricante, nome comercial, registro ANVISA) e,
em parte, **sem lote e validade** (por exemplo, "Penta, lote A20CB761A, 30/09/2027, 3 doses, R$ 169,00" e "Pneumo 20,
9 doses, R$ 399,00"). "Hepatite A adulto" e "Hepatite A infantil" são a mesma vacina com apresentações diferentes: por
isso cada linha guarda a descrição de origem e o código do sistema antigo. O proprietário aprovou em 14/12/2026 lançar
essas doses como **cadastro pendente**. As condições valem como critério de aceite:

1. As doses pendentes **entram no físico e no valor da unidade, mas ficam bloqueadas**: não podem ser reservadas,
   aplicadas, vendidas nem transferidas. Nenhum botão de ação sobre elas além de "Completar o cadastro".
2. **Nenhum lote nem data inventados** aparecem como se fossem reais: sem lote, a tela diz "Lote não informado"; sem
   validade, "Validade não informada". Nunca preencha com valor de exemplo.
3. A central de alertas mostra **"Cadastro pendente"** (crítico, travado) por unidade e vacina até completar. Isso já
   vem da API; a tela leva o alerta para `/estoque/cadastro-pendente?vacina=<id>` (já feito em `center/alert-href.ts`).
4. **Completar**: escolher a apresentação (da mesma vacina), o lote e a validade; as doses passam ao lote real **só
   depois da aprovação de outra pessoa**, como o saldo inicial. Se a validade informada já passou, o lote entra
   bloqueado como vencido: avise antes de enviar.
5. O inventário também enxerga o pendente (contagem cega, como a dos lotes).
6. As linhas pendentes contam como saldo inicial; lançá-las não fecha a implantação para as linhas completas.

## O que já está pronto (do Claude), na fachada `useStock().stock` (`features/stock/data.ts`)

- **`requestOpening(input)`** (`POST /stock/openings`, `stock.receive`): agora aceita `pendingLines` (cada uma:
  `vaccineId`, `sourceDescription` (2 a 120 caracteres), `legacyCode`, `lotNumber`, `expiresOn` (opcionais, "" vira
  nulo), `doses`, `unitCostPerDose` (opcional, ponto decimal, como nas linhas completas: use o mesmo
  `brazilianMoneySchema(4)` das linhas completas)). `lines` pode ir vazio se houver linha pendente; sem nenhuma das duas,
  `validation_failed` em `lines`. Erros novos: `validation_failed` em `pendingLines.{i}.vaccineId` (vacina inativa ou
  de fora) e `pendingLines.{i}.sourceDescription` (a mesma vacina, descrição, código, lote e validade repetidos).
- **`pendingItems({ unitId?, vaccineId?, status?, cursor? })`** (`GET /stock/pending-items`, `stock.read`) →
  `C.StockPendingItemPage` (`items`, `next`, `totalDosesRemaining` = doses ainda pendentes em todas as páginas).
  `status` padrão `open`; `completed` lista os completados. Sem `unitId`: todas as unidades que a pessoa lê.
- **`pendingItem(id)`** (`GET /stock/pending-items/{id}`) → `C.StockPendingItemDetail`: o registro e `movements`
  (`kind` com `C.STOCK_PENDING_MOVEMENT_KIND_LABELS`, `dosesDelta`, `lot` ao completar, `requestId`, `inventoryId`,
  `recorded`). `unitCostPerDose` nulo sem custo ou sem permissão: use `costVisible` para separar "Sem custo informado"
  de "Custo oculto (sem permissão de custos)". `expired` = a validade informada já passou. `pendingRequestId` = pedido
  de completar aguardando aprovação.
- **`requestPendingCompletion(id, input)`** (`POST /stock/pending-items/{id}/completion`, `stock.receive` na unidade
  do registro) → `C.StockRequest` (`kind: "pending_completion"`, `status: "pending"`). Corpo: `reason` e de 1 a 20
  `lines` (`productId`, `lotNumber`, `expiresOn`, `manufacturedOn` opcional, `doses`). Erros:
  `stock.pending_item_closed` (já completado), `stock.pending_completion_open` (já há um pedido aguardando),
  `stock.pending_doses_exceeded` (soma das doses passa das pendentes, em `lines`), `validation_failed` em
  `lines.{i}.productId` (apresentação de outra vacina) e `lines.{i}.expiresOn` (lote existente com outra validade).
- **Aprovações:** `requests(...)`, `approveRequest`, `rejectRequest` já tratam o tipo `pending_completion`; o pedido
  traz `pendingItem` (`id`, `vaccineName`, `sourceDescription`, `legacyCode`, `dosesRemaining`). O saldo inicial traz
  `pendingLines` (sem o custo; `pendingItemId` depois da aprovação).
- **Inventário:** `inventory(id)` traz `pendingCounts` e `uncountedPendingItems`; `saveCounts` aceita
  `{ pendingItemId, countedDoses }` (zero permitido; encerra o pendente na aprovação). O esperado só aparece quando a
  API revela (mesma regra dos lotes).
- **Central:** `center(...)` traz `pendingRegistration` nas linhas, no consolidado e em `kpis.quantity`; a marca
  `registration_pending` (rótulo em `C.STOCK_FLAG_LABELS`) também é situação do filtro (`C.STOCK_SITUATION_LABELS`).
- **Catálogo:** `useSupplies().catalog.listProducts({ vaccineId, status: "active", cursor })` para as apresentações da
  vacina; `catalog.listVaccines` para a vacina das linhas pendentes (como no resto de `operations.tsx`).

## O que fazer

### 1. Saldo inicial (`OpeningPage` em `features/stock/operations.tsx`)

- Mantenha as linhas completas como estão e acrescente a seção **"Linhas com cadastro pendente"**, com a explicação:
  "Use quando a planilha não tem a apresentação (fabricante e nome comercial). As doses entram no estoque físico, mas
  ficam bloqueadas até alguém completar o cadastro." Campos: Vacina (lista), Descrição na planilha (ex.: "Hepatite A
  adulto"), Código no sistema antigo (opcional), Lote (opcional), Validade (opcional, aaaa-mm-dd ou mês/ano, como nas
  linhas completas), Quantidade de doses, Custo por dose (opcional). "Adicionar linha pendente" e "Remover linha
  pendente N".
- O formulário começa com uma linha completa e nenhuma pendente; deixe enviar só com linhas pendentes (a linha completa
  pode ser removida). O erro "Informe ao menos uma linha" aparece junto das linhas.
- **Aviso da implantação:** se a unidade tem doses pendentes (`pendingItems({ unitId, status: "open" })`, use
  `totalDosesRemaining`), mostre "Esta unidade tem N doses com cadastro pendente." com o link "Ver cadastros
  pendentes" para `/estoque/cadastro-pendente`.
- Depois de enviar, o resultado atual ("Saldo inicial enviado para aprovação. Ver aprovação") continua.

### 2. Página `/estoque/cadastro-pendente` (componentes em `features/stock/pending/`)

- Título "Cadastro pendente" e a explicação: "Doses do saldo inicial que ainda não têm a apresentação, o lote ou a
  validade. Elas contam no estoque físico, mas não podem ser reservadas, aplicadas, vendidas nem transferidas, e nada
  vai para a RNDS até completar." Permissão da página: `stock.read`.
- Filtros (na URL, só ids e códigos): unidade (a ativa, uma das que a pessoa vê ou "Todas as unidades"), vacina
  (`?vacina=<id>`, que é o destino do alerta) e situação ("Pendentes" padrão, "Completados").
- Total: "N doses pendentes" (`totalDosesRemaining`).
- Lista (tabela no computador, cartões no celular): vacina, descrição na planilha, código antigo, unidade, lote ou "Lote
  não informado", validade ou "Validade não informada" (com o selo "Validade vencida" quando `expired`), doses
  restantes de iniciais ("3 de 3"), custo por dose (só com `costVisible`), registrado em, e um selo "Aguardando
  aprovação" quando há `pendingRequestId` (link para `/estoque/aprovacoes#<id>`). Cada linha abre o detalhe.
- Vazio: "Nenhum cadastro pendente." Paginação com `next` ("Carregar mais").

### 3. Página `/estoque/cadastro-pendente/[id]`

- Os dados do registro (os mesmos da lista) e o **razão** (`movements`, do mais antigo ao mais novo: data, tipo, doses
  com sinal, lote real ao completar, quem registrou, link para a aprovação ou o inventário quando houver).
- **Completar o cadastro** (só com `stock.receive` na unidade do registro, registro aberto e sem pedido aguardando;
  senão, diga por quê: "Já completado", "Já há um pedido aguardando aprovação" com o link, ou "Precisa da permissão de
  recebimento"):
  - uma ou mais linhas: Apresentação (só as apresentações ativas **da vacina do registro**), Lote, Validade (aaaa-mm-dd
    ou mês/ano), Fabricação (opcional), Doses; e o Motivo. Comece com o lote e a validade do registro quando ele os tem
    (o usuário confirma ou corrige) e com as doses restantes.
  - Sem nenhuma apresentação da vacina: "Cadastre a apresentação desta vacina no catálogo antes de completar." com o
    link "Abrir o catálogo" (`/catalogo`) e sem formulário.
  - Mostre "Doses restantes: N" e, ao digitar, quantas continuarão pendentes; a soma não pode passar das restantes.
  - Validade digitada já vencida (compare com o dia de hoje): aviso "Validade vencida: as doses entram bloqueadas como
    vencidas e vão para o descarte." antes de enviar.
  - Depois de enviar: "Pedido enviado para aprovação de outra pessoa. Ver aprovação" (link para
    `/estoque/aprovacoes#<id>`), e recarregue o registro.
- Nenhum outro botão de ação (sem reservar, aplicar, transferir, ajustar ou descartar).

### 4. Aprovações (`ApprovalsPage` / `RequestDetails` em `operations.tsx`)

- **Saldo inicial:** além das linhas completas, liste as `pendingLines` com o título "Linhas com cadastro pendente":
  vacina, descrição, código antigo, lote ou "Lote não informado", validade ou "Validade não informada", doses; depois da
  aprovação, o link "Ver cadastro pendente" (`pendingItemId`).
- **Completar cadastro pendente:** o registro (`pendingItem`: vacina, descrição, código, doses restantes, link para o
  detalhe) e as linhas (apresentação pelo `productId` ou pelo `lot`, lote, validade, doses), com o aviso "Ao aprovar,
  as doses passam do cadastro pendente para o lote. Validade vencida entra bloqueada como vencida." Os botões Aprovar e
  Rejeitar já existentes servem (não é um dos tipos com o controle especial de rejeição).

### 5. Central do estoque (`center/current.tsx`, `center/dashboard.tsx`, `center/common.tsx`)

- **Estoque atual:** coluna "Cadastro pendente" depois de "Vencido" (doses; zero como os outros números). A marca
  "Cadastro pendente" nas linhas que a têm, com o mesmo destaque de quarentena e vencido (não só cor). A situação
  "Cadastro pendente" já entra no filtro pelos rótulos do contrato; confira que aparece.
- **Visão geral:** um indicador "Cadastro pendente" (doses) junto de "Em quarentena", com o texto "Doses bloqueadas
  até completar o cadastro" e o link para `/estoque/cadastro-pendente`. Se a explicação "físico = disponível + reservado
  + quarentena + vencido" aparecer em algum lugar, acrescente o cadastro pendente.
- Não mude cálculos: os números vêm da API.

### 6. Inventário (`features/stock/inventories.tsx`)

- No inventário completo aberto, uma seção "Cadastros pendentes" com os registros abertos da unidade
  (`pendingItems({ unitId, status: "open" })`, todas as páginas): vacina, descrição, código, lote ou "Lote não
  informado", validade ou "Validade não informada", e o campo "Doses contadas" (zero permitido, com a explicação "Contar
  zero encerra o cadastro pendente na aprovação"). **Sem mostrar as doses esperadas** antes de a API revelar.
- As contagens vão no mesmo `saveCounts` (forma `{ pendingItemId, countedDoses }`). Mostre "N cadastros pendentes sem
  contagem" (`uncountedPendingItems`) junto do aviso dos lotes sem contagem.
- Depois do envio e na aprovação, a tabela de `pendingCounts` como a dos lotes (contado, esperado e diferença quando a
  API manda).
- A conferência do dia (`scope: "daily"`) não mostra a seção.

### 7. Navegação (`features/stock/shared.tsx`)

- Em "Controle", acrescente "Cadastro pendente" (`/cadastro-pendente`) logo depois de "Aprovações". Não mexa no resto.

## Estados, permissões e formatação

- **Carregando:** esqueleto. **Erro:** `ErrorState` com "Tentar de novo"; os erros de validação junto do campo (os
  caminhos acima). **Sem permissão:** a mensagem da página.
- Doses inteiras pt-BR; datas dd/mm/aaaa; custo por dose em R$ com 4 casas quando vier assim.
- **Dados pessoais:** nenhum; nada em `console` ou storage.

## Acessibilidade e responsividade

- Teclado em tudo; rótulos em todos os campos; os grupos de linhas em `fieldset` com `legend`; mensagens de erro ligadas
  ao campo; as tabelas com legenda e `scope`.
- Os selos ("Validade vencida", "Aguardando aprovação", "Cadastro pendente") com texto, não só cor.
- **375, 768 e 1440 px sem rolagem lateral da página.** Tabelas rolam no próprio contêiner (`tabIndex=0` e rótulo) ou
  viram cartões. Claro e escuro.

## Arquivos

- **Permitidos:** os de `.ai/scope/T-0087.json` (`allowed`). Nos testes já existentes da lista, mexa só no que a
  mudança quebrar.
- **Proibidos:** as fachadas, `center/alert-href.ts`, `features/stock/management/**`, `insights/**`, `profitability/**`,
  `audit/**`, o catálogo, notificações, vendas, agenda, pacientes, compras, os mocks, `src/lib`, `src/test`,
  `components/ui`, `components/ds`, `public`, `e2e`, `tests/api`, os testes de mock e `packages`.
- Se precisar de algo da API ou do mock, escreva em "Pedidos ao Claude" no handoff e siga com o que existe.

## Testes

Testes de tela (com o mock da fachada) em `tests/stock/pending-*.test.tsx`. O mock já tem as regras: o teste
`tests/stock/pending-mock.test.ts` mostra a massa (as vacinas `supplyId(1)` a `supplyId(3)` ativas, as apresentações, a
outra unidade em implantação com um inventário completo aberto), o relógio e como criar um pendente aprovado (outra
pessoa aprova). Cubra pelo menos:
- saldo inicial: enviar só com uma linha pendente (sem lote e validade) e com uma completa mais uma pendente; o erro da
  vacina repetida no lugar certo; o aviso das doses pendentes da unidade com o link;
- lista: o filtro por vacina vindo da URL, "Lote não informado" e "Validade não informada" (nenhum lote inventado), o
  selo de validade vencida, o selo de aguardando aprovação, o custo escondido sem permissão;
- detalhe: o razão; completar com a apresentação da mesma vacina (a de outra vacina não aparece); a soma acima das
  restantes recusada; o aviso de validade vencida; o pedido aguardando bloqueando um segundo; sem `stock.receive`, sem
  formulário e o motivo; sem apresentação da vacina, o link do catálogo; nenhum botão de reservar, aplicar, transferir;
- aprovações: as linhas pendentes do saldo inicial e o pedido de completar com o aviso;
- central: a coluna e o indicador "Cadastro pendente" e a marca;
- inventário: a seção dos pendentes no completo (sem o esperado), a contagem zero e a conferência do dia sem a seção.

Os testes ponta a ponta (`e2e/**`) são do Claude.

## Verificação (rode e cole a saída no handoff)

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check apps/web
```

## Entrega

Escreva `.ai/handoffs/T-0087-codex.md` com:
- o que mudou, por arquivo (e os arquivos novos);
- como as telas tratam as permissões (`stock.read`, `stock.receive`, `stock.adjust`, `stock.costs.read`) e o "não
  informado";
- a saída da verificação;
- "Pedidos ao Claude" e dúvidas, se houver.
