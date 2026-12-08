# T-0076 — Automação do estoque: leitor de código, fila de XML, casamento da nota, reservas, saídas e códigos do fornecedor

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0076.json`.
- **Contratos 0.51.0.** São novos `packages/contracts/src/gs1.ts` e `packages/contracts/src/stock-automation.ts`. Leia os
  dois e os testes ao lado (`gs1.test.ts`): importe, não edite.
- Leia também a seção "Decisão (etapa 2…)" de `.ai/decisions/ADR-0045-central-inteligente-do-estoque.md`. As regras de
  cada tela estão lá.

## O pedido

O proprietário aprovou a etapa 2 do estoque em 08/12/2026: automação operacional. Isso cobre a importação de XML, a
identificação automática dos produtos, a conferência do recebimento, a baixa pela aplicação, a integração com a agenda,
as transferências e os inventários.

O pedido proíbe, entre outras coisas:
- integração simulada;
- botão que não faz nada;
- indicador fictício;
- aplicar lote vencido ou em quarentena;
- confundir reserva com saída física.

**Tudo que a tela mostra vem da API.**

## O que já está pronto (do Claude)

### A fachada `useStock().stock` (`apps/web/src/features/stock/data.ts`)

**`stock.scan({ unitId, code })` → `C.StockScanResult`** (`stock.read`)
- Envia o código no corpo, nunca na URL.
- Devolve:
  - `reading`: o `C.Gs1Reading` (gtin, lot, expiresOn, producedOn, serial, anvisaCode, format, problems);
  - `products`: as apresentações com aquele GTIN;
  - `lots`: os lotes da unidade com aquele número, cada um com `onHand`, `available`, `reserved`, `blocked`,
    `expired`, `daysToExpiry`, `blockOrigins` e `expiryMismatch`;
  - `warnings`: `{ code, message }`, com a mensagem já em pt-BR.
- Com só o GTIN (sem lote), devolve os lotes da apresentação com saldo na unidade, em FEFO.

**`stock.matchReceiptItems({ unitId, supplierId, items: [{ supplierCode, gtin, anvisaCode, description }] })`** →
`C.StockReceiptMatch` (`stock.receive`)
- Para cada item, na mesma ordem: `productId`, `matchedBy` (`C.STOCK_MATCH_METHOD_LABELS`), `commercialUnit` (só
  quando veio do código do fornecedor), `conflict` e `suggestions` (`{ id, tradeName, manufacturer, vaccineName }`).
- `productId` nulo: a pessoa escolhe.
- `conflict`: o código memorizado e o GTIN ou o registro discordam.

**`stock.supplierCodes({ supplierId?, productId? })`** → `C.StockSupplierCodeList`
- Itens com `supplier`, `code`, `product`, `commercialUnit`, `confirmed` (quem e quando), `lastReceiptId` e
  `lastUsedAt`.
- Pede `stock.catalog.manage` na rede.

**`stock.removeSupplierCode(id)`** → `void` (204; `stock.catalog.manage`).

**`stock.reservations({ unitId?, vaccineId?, alert? })`** → `C.StockReservationList`
- `units`, `summary` (`reservations`, `withAlerts`, `byAlert`), `byVaccine` (`reserved`, `available`, `next7Days`),
  `mismatches` (reservado sem dono), `rows` e `truncated`.
- Cada linha traz: `startsAt`, `appointmentId`, `appointmentStatus`, `patientName` (nulo sem `patients.read`),
  `fromPackage`, `lot`, `reservedAt`, `ageDays` e `alerts`.
- O filtro `alert` só filtra `rows`: o resumo é de todas.

**`stock.outflows({ unitId?, from?, to?, class?, vaccineId?, cursor?, limit? })`** → `C.StockOutflowPage`
- Lista com cursor e página padrão de 50.
- Devolve `from` e `to` efetivos (padrão: os últimos 30 dias; até 366 dias, senão `validation_failed`) e `financial`.
- `totals` por classe, do período inteiro e sem o filtro de classe: `movements`, `doses`, `cost` e `dosesWithoutCost`.
- `applicationReversals`: `movements` e `doses`.
- Cada item: `class`, `lossReason`, `lot`, `doses`, `recordedBy`, `source` (`{ type, id }` ou nulo), `unitCost` e
  `cost` (nulos sem `financial`).

### Funções puras e ajudas

- **`detectProductCodes(file)` e `barcodePhotoReaderAvailable()`**, na mesma fachada.
  - Leem os códigos da **foto** (DataMatrix, QR, EAN, Code 128) com o `BarcodeDetector` do navegador.
  - Nunca lançam: sem leitor, sem código ou com erro, devolvem `[]`.
  - **A câmera ao vivo está bloqueada pela política do site (`Permissions-Policy: camera=()`).** Não use
    `getUserMedia`. Use `<input type="file" accept="image/*" capture="environment">`: no celular, ele abre a câmera do
    sistema.
- **`C.parseGs1(texto)`** (sem rede):
  - lê o DataMatrix/GS1-128 com o separador GS (caractere 29) ou os textos `<GS>`, `{GS}`, `[GS]`, `\x1d`;
  - lê a forma com parênteses `(01)…(17)…(10)…`, o QR do GS1 Digital Link e o EAN/GTIN simples;
  - texto que não é GS1 nem GTIN volta com `format: "unknown"` (é o lote digitado);
  - `C.gtin14(valor)` normaliza um GTIN para 14 dígitos;
  - `C.normalizeLotNumber` normaliza o lote (maiúsculas, sem espaços).
- **O leitor do XML** (`readNfeFile`) agora traz em cada item `supplierCode` (`cProd`), `ncm` e `cfop` (nulos fora do
  formato).
- **O recebimento** (`C.StockReceiptCreateRequest`) aceita em cada item `supplierCode`, `gtin`, `ncm` e `cfop`, e em cada
  lote `holdReason` (3 a 300 caracteres, ou nulo). Com `holdReason`, as doses entram bloqueadas com o motivo "Retido na
  conferência: …" (origem `manual`, liberadas por quem tem `stock.block`).
- **A origem de bloqueio nova `expired`**: `C.STOCK_BLOCK_ORIGIN_LABELS.expired` = "Vencido, aguardando descarte".
  - Termina só pelo descarte, a perda com o bloqueio: `C.STOCK_BLOCK_RELEASE_PERMISSION.expired` é `null`.
  - O `canRelease` do bloqueio vem verdadeiro para quem tem `stock.loss`, e quer dizer "pode descartar".
  - O `LotActions` (que você não edita) já recusa liberar lote vencido e oferece "Descartar doses bloqueadas".

### O mock e a massa

- O mock (`src/mocks/supplies/stock-automation.ts`) segue as mesmas regras. Nos testes de tela, o `src/test/setup.ts`
  já troca a fachada por ele.
- A massa sintética tem:
  - **três reservas** (DEMO-3 em +2 dias; DEMO-3 em +85 dias, que vence antes; DEMO-6 há 2 dias, num lote com
    bloqueio);
  - a apresentação 1 com GTIN `7891234567895`;
  - os lotes DEMO-1 a DEMO-7 (DEMO-4 vencido; DEMO-5 em recolhimento; DEMO-6 com excursão; DEMO-7 com perda pendente).
- Os códigos do fornecedor nascem quando um recebimento fictício leva `supplierCode`.

### Rótulos prontos

- `C.STOCK_MATCH_METHOD_LABELS`, `C.STOCK_RESERVATION_ALERT_LABELS`, `C.STOCK_OUTFLOW_CLASS_LABELS`.
- `C.STOCK_LOSS_REASON_LABELS`, `C.COMMERCIAL_UNIT_LABELS`, `C.APPOINTMENT_STATUS_LABELS`,
  `C.STOCK_BLOCK_ORIGIN_LABELS`.
- Os limites: `C.STOCK_RESERVATION_ROWS_LIMIT`, `C.STOCK_SUPPLIER_CODE_LIST_LIMIT`, `C.STOCK_OUTFLOW_MAX_DAYS`.

## O que fazer

### 1. O leitor de código (`features/stock/scan/code-reader.tsx`, novo)

Um componente reutilizável, `CodeReader`, com:
- **o campo** "Código do frasco ou da caixa", para o leitor USB/Bluetooth (que "digita" e termina com Enter) e para a
  digitação:
  - Enter lê, sem enviar o formulário em volta (`preventDefault`);
  - o leitor configurado como teclado pode mandar o separador como a tecla `GroupSeparator` ou Ctrl+]: nesses casos,
    insira o caractere 29 no texto;
  - depois de ler, o campo se limpa para a próxima leitura e mostra o resumo da última (GTIN, lote e validade em
    dd/mm/aaaa, com os `problems`);
- **"Fotografar o código"**, só quando `barcodePhotoReaderAvailable()`:
  - usa o input de arquivo com `capture="environment"` e chama `detectProductCodes`;
  - sem código: "Não achamos código na foto. Aproxime, ilumine e tente de novo, ou digite o lote.";
  - mais de um código: a pessoa escolhe qual;
- `onRead({ raw, reading })`, com `reading = C.parseGs1(raw)`; quem usa decide o que fazer;
- **acessibilidade:** rótulo, dica ("Aponte o leitor e aperte o gatilho") e anúncio do resultado (`aria-live`
  educado);
- **nada em `console`, storage ou URL** (o código pode ter o número de série).

### 2. Recebimento: fila de XML, casamento, conferência e retenção (`receipt-form.tsx`, `receipt-document.tsx`, `receipts.tsx`)

**a. Vários XML de uma vez**
- O botão "Enviar a nota (XML, PDF ou foto)" aceita **vários XML** (`multiple`). PDF e foto continuam um de cada vez.
- Os arquivos entram numa **fila** acima do formulário. Cada um mostra o nome, a nota (número, emitente, total) e a
  situação:
  - "Na fila";
  - "Em conferência" (a nota que está no formulário);
  - "Lançada", com o link para `/estoque/recebimentos/<id>`;
  - "Não lida" (XML inválido, com a mensagem);
  - "Repetida na fila" (mesma chave de acesso de outro arquivo da fila);
  - "Já lançada" (a API respondeu `stock.receipt_duplicate`);
  - "Descartada" (a pessoa tirou da fila).
- A primeira da fila vai para o formulário. Ao lançar, a próxima entra, sem recarregar a página.
- A pessoa pode pular para outra nota da fila (com confirmação se o formulário tiver mudanças) e tirar uma da fila.
- A fila vive só na memória da página (nada em storage). Ao sair com notas pendentes, avise ("N notas ainda não
  lançadas").
- Cada nota continua com as mesmas regras e a mesma conferência de hoje: **nada é lançado sem a pessoa confirmar**.

**b. Identificação automática dos produtos**
- Com o fornecedor definido (o `supplierId` que a tela já acha pelo CNPJ do emitente) e a nota lida, chame
  `stock.matchReceiptItems`. Mande cada item com o `supplierCode`, o `gtin`, o `anvisaCode` e a `description` da nota.
  Chame de novo se o fornecedor mudar.
- **Item com `productId`:** preencha a apresentação e, com `commercialUnit`, a unidade comercial. Mostre um selo "Pela
  <método>" (`C.STOCK_MATCH_METHOD_LABELS`).
- **Item com `conflict`:** não preencha nada. Mostre o aviso "O código <x> deste fornecedor já foi usado para <A>, mas o
  GTIN/registro da nota aponta para <B>. Escolha a apresentação certa." e as opções como botões.
- **Item sem `productId`:** mostre "Sugestões pelo nome" (botões que preenchem a apresentação). **Nunca escolha
  sozinho pelo nome.**
- Se a chamada falhar, siga com o comportamento de hoje (o GTIN local), sem travar a tela.
- **Mande no lançamento:** `supplierCode`, `gtin`, `ncm` e `cfop` de cada item da nota (campos escondidos do formulário;
  no item digitado à mão, ficam nulos).
- Quando o item tem `supplierCode` e a apresentação foi escolhida à mão (ou mudou), avise antes de lançar: "Ao lançar,
  o código <x> do fornecedor fica vinculado a <apresentação> nas próximas notas."

**c. Conferência pelo leitor**

Em cada item, "Conferir com o leitor" abre o `CodeReader`. A leitura:
- acha a linha de lote do item pelo lote (normalizado) e a marca "Conferido pelo leitor";
- validade do código diferente da linha: avise "A validade do código (dd/mm/aaaa) é diferente da nota (dd/mm/aaaa)";
- lote que não está na nota: "O lote <x> não está na nota deste item";
- item sem linhas de lote (DANFE sem rastro, digitação): acrescente a linha com o lote e a validade lidos, e a pessoa
  informa as doses;
- GTIN do código diferente do GTIN da apresentação escolhida (`C.gtin14` dos dois): avise "O código é de outra
  apresentação".

A leitura nunca lança o recebimento.

**d. Retenção por lote**
- Em cada linha de lote, a caixa "Reter este lote na conferência" e o campo "Motivo da retenção", obrigatório quando
  marcada (3 a 300 caracteres) → `holdReason`.
- Diga perto da caixa: "As doses entram bloqueadas e só ficam disponíveis quando alguém com permissão de bloqueio
  liberar."
- No resumo antes de lançar, liste os lotes retidos.

### 3. Aplicação (`features/applications/flow.tsx`, passo "Lote")

- O `CodeReader` acima da lista de lotes. A leitura procura o lote (normalizado) entre os lotes que a tela já oferece
  (`o.lots`) e o seleciona.
- **Lote fora da lista:** "O lote <x> não está entre os lotes que podem ser aplicados desta vacina nesta unidade (pode
  estar vencido, bloqueado, reservado para outra pessoa ou ser de outra vacina)." Nada é selecionado.
- **Validade do código diferente da do lote escolhido:** aviso para conferir o frasco (não impede).
- Só a lista que já existe: **sem `stock.scan` aqui**. A baixa continua no registro da aplicação, como hoje.

### 4. Inventário (`inventories.tsx` e, se a contagem do dia usar outra tela, `daily-check.tsx`)

- O `CodeReader` no alto da contagem. A leitura acha a linha do lote pelo número (e, com GTIN, a apresentação).
  - Leve a tela até a linha, ponha o foco no campo da contagem e destaque a linha.
  - Lote fora da lista: ofereça "Adicionar como lote encontrado", que preenche um item em `found` com o lote, a
    validade e (se o GTIN achar uma apresentação só) a apresentação.
- **Contagem cega:** a leitura nunca mostra saldo. **Sem `stock.scan` aqui.**

### 5. Transferência (`transfers/create.tsx`)

- O `CodeReader` na seção dos lotes. A leitura acha o lote entre os saldos que a tela já tem e o põe na primeira linha
  vazia (ou numa linha nova).
- Lote fora da lista: chame `stock.scan` para dizer por quê (mostre os `warnings`: vencido, bloqueado, sem saldo na
  unidade). Não acrescente a linha.

### 6. Consulta pelo código em Lotes e vencimentos (`center/lots.tsx`)

- "Consultar pelo código", com o `CodeReader`, que chama `stock.scan({ unitId: unidadeAtiva, code })` e mostra o
  resultado num painel. O painel tem:
  - as apresentações;
  - cada lote com validade, físico, disponível, reservado, bloqueado e as origens dos bloqueios;
  - os avisos;
  - o link "Ver o lote" (`#<lot.id>` na lista, ou `/estoque/lotes?lote=<id>`).
- `format: "unknown"` sem lote achado: "Nenhum lote com esse número nesta unidade".

### 7. Central de reservas (`/estoque/reservas`, nova; componentes em `features/stock/automation/`)

- **Filtros:**
  - unidade (padrão: a ativa; "Todas as unidades" quando a pessoa lê mais de uma);
  - vacina;
  - aviso (`?aviso=<código>`).
  - Na URL, só ids e códigos.
- **Resumo em cartões:** reservas ativas, com aviso e uma por aviso (`C.STOCK_RESERVATION_ALERT_LABELS`). Os de aviso
  são filtros clicáveis.
- **Por vacina:** reservadas, nos próximos 7 dias e disponível (sem reserva).
- **"Reservado sem dono"** (só quando `mismatches` não vier vazio), em destaque:
  - "Lote <x> em <unidade>: o saldo tem N doses reservadas e a agenda tem M reservas ativas.";
  - explique que é uma divergência para o suporte conferir;
  - link para o lote.
- **A lista**, uma linha por reserva, nesta ordem:
  - horário (no fuso da unidade);
  - unidade, com mais de uma;
  - paciente: o nome, ou "Paciente" quando vier nulo;
  - vacina, lote e validade;
  - situação do agendamento (`C.APPOINTMENT_STATUS_LABELS`);
  - o selo "Pacote";
  - "reservada há N dias";
  - os avisos, como selos com texto;
  - o link **"Abrir na agenda"** (`/agendamentos/<appointmentId>`).
- **Só leitura:** remarcar, liberar ou trocar o lote é na agenda. Não crie botões que façam isso aqui.
- `truncated`: "Mostrando as 500 mais próximas; filtre por vacina ou aviso."
- **Vazio:** "Nenhuma reserva ativa nesta seleção".

### 8. Saídas (`/estoque/saidas`, nova)

- **Filtros:**
  - unidade;
  - período (de/até, padrão os 30 dias que a API devolve em `from`/`to`; até 366 dias, com a mensagem do campo);
  - tipo (`C.STOCK_OUTFLOW_CLASS_LABELS`);
  - vacina.
  - Tudo na URL.
- **Totais por tipo**, em cartões: doses e lançamentos. Com `financial`, o custo e "N doses sem custo de entrada não
  entram no valor".
- **Estornos de aplicação** à parte: "Estornos de aplicação: N doses (o uso líquido é aplicações − estornos)".
- **A lista**, com "Carregar mais" pelo cursor. Cada linha:
  - data e hora, unidade e tipo (com o motivo da perda, `C.STOCK_LOSS_REASON_LABELS`);
  - vacina · lote, doses e quem lançou;
  - a origem como link:
    - inventário: `/estoque/inventarios/<id>`;
    - recebimento: `/estoque/recebimentos/<id>`;
    - transferência: `/estoque/transferencias/<id>`;
    - pedido: `/estoque/aprovacoes`;
    - aplicação: só o texto "Aplicação", sem link (a saída não mostra o paciente);
  - com `financial`: custo por dose e custo.
- **Sem `financial`:** nada de "R$".

### 9. Códigos do fornecedor (`/estoque/codigos-do-fornecedor`, nova)

- Só com `stock.catalog.manage` na rede. Sem ela, o link não aparece e a página diz que falta a permissão.
- **Filtro por fornecedor:** a fachada de fornecedores que já existe, só leitura.
- **A tabela:** fornecedor, código, apresentação (e fabricante), unidade comercial (`C.COMMERCIAL_UNIT_LABELS`), quem
  vinculou e quando, a última nota (link) e o último uso.
- **"Desfazer vínculo"**, com confirmação: "O próximo recebimento com o código <x> vai pedir a apresentação de novo."
  Depois, recarregue.

### 10. Navegação e bloqueios (`shared.tsx`, `operations.tsx`)

- **`stockLinks`:**
  - "Saídas" em "Entradas e saídas";
  - "Reservas" em "Controle";
  - "Códigos do fornecedor" em "Configurações" (só com `stock.catalog.manage` na rede).
  - Mantenha os rótulos e o `aria-current` de hoje.
- **Página de bloqueios:** o bloqueio de origem `expired` mostra "Termina só pelo descarte" no lugar de "A liberação
  depende da permissão da origem". Sem botão de liberar (o `LotActions` já cuida disso; não edite `lot-actions.tsx`).

## Estados, permissões e formatação

- **Carregando:** esqueleto. **Erro:** `ErrorState` com "Tentar de novo". **Sem permissão:** a mensagem da página.
- **Valores:** a tela usa `financial` e os campos nulos da resposta, não as permissões da sessão.
- **Formatos:** números pt-BR, dinheiro com `formatMoney`, datas dd/mm/aaaa e horários no fuso da unidade.
- **Dados pessoais:** nada em URL, `console` ou storage (nem nome de paciente, nem o código lido). O nome do paciente
  aparece só na central de reservas, quando a API o manda.

## Acessibilidade e responsividade

- Teclado em tudo. Selos com texto. Diálogos com foco preso e Esc.
- **375, 768 e 1440 px sem rolagem lateral da página.** As tabelas largas rolam no próprio contêiner (com `tabIndex=0` e
  rótulo) ou viram cartões no celular.
- No celular, o leitor de código fica no alto da área de trabalho e o botão da foto é grande.

## Arquivos

- **Permitidos:** os de `.ai/scope/T-0076.json` (`allowed`). Componentes novos em `features/stock/scan/` e
  `features/stock/automation/`.
- **Proibidos:**
  - as fachadas (`features/*/data.ts`) e `lot-actions.tsx`;
  - a agenda (`features/appointments/**`);
  - os mocks, `src/lib`, `components/ui`, `public`, `e2e` e `tests/api`;
  - os testes de mock (`tests/stock/*-mock.test.ts`, `domain.test.ts`, `product-code-photo.test.ts`);
  - `packages`.
- Se precisar de algo da API ou do mock, escreva em "Pedidos ao Claude" no handoff e siga com o que existe.

## Testes

Escreva testes de tela novos em `apps/web/tests/stock/automation-*.test.tsx` (com o mock da fachada), cobrindo pelo
menos:

- **o `CodeReader`:**
  - Enter lê sem enviar o formulário;
  - o GS por `GroupSeparator`;
  - a foto com `detectProductCodes` trocado por um falso (um código, vários, nenhum);
- **o recebimento:**
  - dois XML na fila, o segundo entrando depois de lançar o primeiro;
  - o repetido na fila;
  - o item identificado pelo código do fornecedor (faça um recebimento com `supplierCode` antes);
  - o conflito com as duas opções e nada escolhido;
  - as sugestões pelo nome sem escolha automática;
  - a retenção indo como `holdReason`;
  - a conferência pelo leitor (lote conferido, validade diferente, lote fora da nota);
- **a aplicação:** a leitura seleciona o lote; um lote fora da lista não seleciona nada;
- **o inventário:** a leitura põe o foco na linha certa; o lote fora da lista vira "lote encontrado"; nenhum saldo
  aparece;
- **a transferência:** a leitura preenche a linha; um lote vencido mostra o aviso do `scan`;
- **as reservas:** o resumo, o filtro de aviso, "Abrir na agenda", o nome oculto sem `patients.read` e o "Reservado sem
  dono";
- **as saídas:** os totais, o filtro de tipo, "Carregar mais", o custo só com `financial` e o período inválido;
- **os códigos do fornecedor:** a lista e o desfazer com confirmação.

Atualize os testes de tela que quebrarem (`tests/stock/*.test.tsx`, `tests/supplies/*screens.test.tsx`,
`tests/applications/**`).

Os testes ponta a ponta (`e2e/**`) são do Claude.

## Verificação (rode e cole a saída no handoff)

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check apps/web
```

## Entrega

Escreva `.ai/handoffs/T-0076-codex.md` com:
- o que mudou, por arquivo (e os arquivos novos);
- como cada leitura (recebimento, aplicação, inventário, transferência, consulta) usa o código;
- a saída da verificação;
- "Pedidos ao Claude" e dúvidas, se houver.
