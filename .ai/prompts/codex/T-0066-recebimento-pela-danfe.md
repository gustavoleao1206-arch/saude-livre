# T-0066 — Recebimento de estoque pela foto ou PDF da DANFE: o botão "Ler a nota (foto ou PDF)"

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0066.json`.
- A decisão é a `.ai/decisions/ADR-0037-leitura-de-documentos.md`, item 7, "Como ficou (etapa 2)". Leia antes.
- O contrato é o 0.41.0 (`.ai/contracts/CHANGELOG.md`).

## O pedido

Decisão 7 da ADR-0037, aprovada pelo proprietário em 03/12/2026: receber o estoque pela **foto ou pelo PDF da DANFE**
quando não há o XML da nota. O operador deve digitar o mínimo possível.

A API, os contratos, a fachada (`features/stock/data.ts`) e a API fictícia (`src/mocks/**`) já estão prontos. Esta
tarefa é da tela do recebimento (`features/stock/receipt-form.tsx`).

## O que já existe

- **`stock.readReceiptDocument(file)`** (o `stock` de `useStock()`): envia o arquivo e devolve
  `C.StockReceiptDocumentDraft`. Nada é recebido.
  - `reading`: `source` (`local` ou `ai`), `kind` e `warnings` (códigos de `C.DOCUMENT_READING_WARNINGS`).
  - `nfe`: o mesmo `C.NfeDraft` da leitura do XML (`readNfeFile`). O que não foi lido vem vazio: `accessKey: ""`,
    `issuedOn: ""`, `issuerCnpj: ""`, `number: 0`, `series: 0`, `total: "0.00"`. Item sem quantidade vem `"0"`; lote
    sem número ou validade vem `""`.
  - `productSuggestions`: `[{ itemNumber, productId | null }]`, o produto ativo do catálogo sugerido para cada item
    (pelo GTIN, pelo registro na ANVISA ou pelo nome).
  - Erros (`ProblemError`):
    - `document.file_invalid`, com o motivo em `problem.detail` (também antes da rede: tipo, vazio, acima de 5 MB);
    - `validation_failed` (a unidade ativa sem `stock.receive`);
    - 413 (grande demais).
  - A IA desligada, no limite ou fora do ar **não é erro**: o rascunho volta com o aviso (`ai_disabled`,
    `ai_network_limit`, `ai_user_limit`, `ai_unavailable`, `ai_refused`), em geral sem os itens.
- **Funções de apoio, na mesma fachada** (importe de `@/features/stock/data`):
  - `RECEIPT_DOCUMENT_ACCEPT`: o `accept` do `<input type="file">` (PDF e fotos; o XML tem o botão dele);
  - `receiptDocumentFileProblem(file)`: o problema do arquivo antes de enviar, ou `null`;
  - `receiptDocumentMessages(draft)`: os avisos prontos para a tela, em pt-BR (os gerais e os de cada campo).
- **`stock.receiptDocumentStatus()`**: `C.DocumentReadingStatus` (`aiEnabled`, `monthlyLimit`, `usedThisMonth`).
- **A API fictícia** devolve uma nota SINTÉTICA do fornecedor do pedido com saldo na unidade: a chave válida, 1 item
  com o produto do pedido, 2 caixas ("CX") num lote e a validade. Para simular, ponha no conteúdo do arquivo:
  - `MOCK_DANFE_MARKERS.noAi` (`@/mocks/supplies/stock-receipts`): sem IA, só a chave, sem itens;
  - `MOCK_DANFE_MARKERS.notInvoice`: o documento não é nota.

  O exemplo está em `tests/api/receipt-document-data.test.ts`.

## O que fazer

### 1. O botão, ao lado do XML

No bloco "Importar XML da NF-e (opcional)", acrescente **"Ler a nota (foto ou PDF)"**:
- um `<input type="file">` com `accept={RECEIPT_DOCUMENT_ACCEPT}` e um rótulo visível. No celular, o navegador
  oferece a câmera e a galeria; não force `capture`;
- o texto de ajuda curto: "Sem o XML? Envie a foto ou o PDF da nota. Confira tudo antes de confirmar.";
- se ajudar, mova o bloco dos dois botões para `features/stock/receipt-document.tsx` (está no escopo).

### 2. A leitura

- **Antes de enviar,** `receiptDocumentFileProblem(file)`. Com problema, mostre o erro junto do botão (como o do XML:
  `role="alert"`, `aria-describedby`, foco no campo) e não chame a API.
- **Enquanto lê:** o botão fica desabilitado, com "Lendo a nota…" (`aria-busy`). A leitura pode levar até 2 minutos.
- **Leitura que chega depois de outra** (ou depois do XML) não sobrescreve a mais nova. Use a mesma ideia do
  `importGeneration` que já existe.
- **Ao voltar,** preencha o formulário como o XML já faz:
  - `draftFields(draft.nfe, products, draft.productSuggestions)` (veja o item 3);
  - `installments`, `invoice`, `items` e a limpeza do `supplierId` quando o emitente muda, exatamente como no XML;
  - o fornecedor e os pedidos continuam vindo pelo `receiptOptions` (o efeito que já existe, pelo CNPJ do emitente).
- **A mensagem de sucesso** depende do que veio:
  - com itens: "Nota lida. Confira a nota, as apresentações, os lotes, as validades e as doses antes de confirmar.";
  - sem itens: "Lemos só os dados da nota. Informe os itens, os lotes e as validades.".
- **Os avisos:** `receiptDocumentMessages(draft)`, mais os avisos de unidade comercial que o XML já mostra ("UN" e
  "não reconhecida"). Use o `Notice` de sempre.
- **Campo que veio vazio e é obrigatório** (chave, emissão, lote, validade): deixe vazio. A validação de sempre mostra
  o erro ao confirmar. Não invente valor.
- **Erros da API:** `document.file_invalid` mostra o `detail` (ou a mensagem do código). Os outros, a mensagem de
  sempre do `ProblemError`. O formulário não muda.

### 3. `draftFields` com a sugestão do produto

Hoje, `draftFields(draft, products)` acha o produto só pelo GTIN. Acrescente o terceiro parâmetro opcional
`suggestions: readonly { itemNumber: number; productId: string | null }[] = []`:
- o produto do item é o do GTIN; senão, o sugerido (`itemNumber` igual), se estiver em `products`;
- o fator das doses dos lotes usa esse produto (hoje, sem produto, o fator é 1);
- o XML continua igual (sem o terceiro parâmetro).

Os testes do XML que já existem continuam passando.

### 4. A leitura por IA desligada

Ao abrir o formulário, `stock.receiptDocumentStatus()` (uma vez; o erro não bloqueia a tela). Com `aiEnabled: false`,
o texto de ajuda do botão diz: "A leitura dos itens por IA está desligada: da foto ou do PDF, só a chave da nota.".

## O que não fazer

- Não mude a fachada (`features/*/data.ts`), os mocks (`src/mocks/**`), os contratos nem os E2E (`e2e/**`). São do
  Claude. Se faltar algo neles, escreva no relatório.
- Nenhum dado do documento em console, storage ou URL.
- Nada é recebido sem o "Confirmar recebimento" da pessoa.

## Testes (Vitest + Testing Library, com os mocks de sempre)

**Em `apps/web/tests/stock/receipt-document.test.tsx`:**
- ler um PDF sintético preenche a chave, o número, o emitente, o item com o produto, o lote, a validade e as doses (2
  caixas → doses pelo fator do produto) e mostra a mensagem de sucesso. Depois, "Confirmar recebimento" lança o
  recebimento;
- o item sem GTIN recebe o produto da sugestão e as doses pelo fator dele (monte um `draft` com
  `vi.spyOn(stock, "readReceiptDocument")` ou chame `draftFields` direto);
- `MOCK_DANFE_MARKERS.noAi`: a mensagem "Lemos só os dados da nota…" e o aviso do contrato para `ai_disabled`;
- `MOCK_DANFE_MARKERS.notInvoice`: o aviso `not_an_invoice` e o formulário sem itens novos;
- um arquivo `.xlsx`: o erro junto do botão, com o foco, sem chamar a API;
- o XML continua funcionando como antes;
- enquanto lê, o botão fica desabilitado com "Lendo a nota…".

**Acessibilidade:**
- os dois botões têm rótulo visível;
- o erro tem `role="alert"` e está ligado ao campo;
- a 375 px, nada corta nem rola na lateral.

## Antes de entregar

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**Relatório:** `.ai/handoffs/T-0066-codex.md`. Inclua:
- o que mudou;
- as decisões;
- os comandos, com o resultado;
- o que ficou para o Claude (E2E e revisão visual).
