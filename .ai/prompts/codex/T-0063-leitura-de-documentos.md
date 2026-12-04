# T-0063 — Ler o documento para digitar o mínimo: contas a pagar, despesas fixas e fornecedor pelo CNPJ

Você é o especialista de frontend do SAÚDE LIVRE CRM. Leia `AGENTS.md` antes de começar; ele prevalece sobre este prompt.

## 1. Identificação

| | |
|---|---|
| **Tarefa** | T-0063 |
| **Worktree** | `saude-livre-worktrees/codex-T-0063` |
| **Branch** | `feature/codex-T-0063-leitura-de-documentos` |
| **Base** | `feature/claude-leitura-documentos` (o backend, a fachada e os mocks do ADR-0037, contratos 0.39.0) |
| **Escopo** | `.ai/scope/T-0063.json` |
| **Revisor** | Claude |

**Regras:**
- Trabalhe só nos caminhos `allowed`.
- Sem commits, sem rede e sem dependências novas.
- Tudo em português.
- Acessibilidade WCAG 2.2 AA, responsivo em 375, 768 e 1440 px, tema claro e escuro.
- O documento é dado da rede (conta, boleto, nota): nada dele em URL, `localStorage`, `sessionStorage` ou `console`.

## 2. Leitura obrigatória

- `.ai/decisions/ADR-0037-leitura-de-documentos.md`: o pedido do proprietário ("o operador digita o mínimo possível")
  e as regras.
- **A fachada da leitura, do Claude** (importe, não edite): `features/finance/document-reading-data.ts`.
  - `createDocumentReadingData(session)` com:
    - `read(file)`: aceita PDF, foto (JPG, PNG, WebP) e o XML da NF-e e devolve `C.FinanceTitleDocumentDraft`. Nada é
      gravado. Erros como `ProblemError`: `document.file_invalid` (422, com `detail` do motivo), `validation_failed`
      (a unidade ativa sem `finance.write`) e 413;
    - `status()`: `C.DocumentReadingStatus` (`aiEnabled`, `monthlyLimit`, `usedThisMonth`, `estimatedCostUsd`).
  - `DOCUMENT_INPUT_ACCEPT`: o `accept` do `<input type="file">`.
  - `documentFileProblem(file)`: o motivo para recusar o arquivo antes de enviar, ou nulo.
  - `matchSupplier(draft, suppliers)`: liga o fornecedor do rascunho ao cadastro pelo CNPJ, com a lista que o
    formulário já carregou. É preciso para o XML; o PDF e a foto já vêm ligados.
  - `withPaymentCode(draft, code)`: põe no rascunho um código de pagamento conferido por `C.parsePaymentCode`.
- **A fachada de fornecedores** (`features/suppliers/data.ts`): o método novo `lookupCnpj(cnpj)` →
  `C.SupplierCnpjLookup`, que traz `existing` (já cadastrado na rede) ou `receita` (razão social, nome fantasia,
  situação, cidade, UF e fonte). Erros: `legal_entity.receita_not_found` (422), `legal_entity.receita_unavailable` (503),
  `supplier.cnpj_lookup_limit_reached` (429, com `retryAfterSeconds`) e `validation_failed`.
- **Os contratos, só leitura** (`packages/contracts/src/`):
  - `document-reading.ts`: `FinanceTitleDocumentDraft`, `DOCUMENT_READING_WARNING_LABELS` (o texto de cada aviso),
    `FINANCE_DRAFT_FIELDS` e `DOCUMENT_KIND_LABELS`;
  - `payment-codes.ts`: `parsePaymentCode(texto, hojeIso)` e `formatDigitableLine(linha)`;
  - `finance-titles.ts`: `paymentCode` em `FinanceTitle`, `FinanceTitleCreateRequest` (só conta a pagar e de uma
    parcela) e `FinanceTitleUpdateRequest` (nulo apaga);
  - `settings.ts`: `documentAiReadsPerMonth` (0 a 10.000; 0 desliga a IA na rede).
- **O que já existe e deve ser reaproveitado:** `features/finance/titles.tsx` (`Titles`, `TitleForm`,
  `CounterpartyFields`, `TitleDetail`, `TitleActions` e os esquemas `manualSchema` e `editSchema`),
  `features/finance/recurring.tsx` (`RecurringDetail`), `features/suppliers/suppliers.tsx` (`SupplierForm`),
  `features/admin/settings/security.tsx` (a lista `limits`) e os componentes de `components/ds/**` e
  `components/ui/**`.

## 3. Contas a pagar: o botão "Ler documento"

**Onde:** em `Titles`, só com `direction === "payable"` e `finance.write` na unidade ativa. O botão fica ao lado de
"Lançamento manual", com o texto **"Ler documento"** e a ajuda **"Envie o PDF ou a foto da conta, do boleto ou da
nota: o sistema preenche o lançamento."**

**O fluxo:**
1. O botão abre o seletor de arquivo (`<input type="file" accept={DOCUMENT_INPUT_ACCEPT}>`). No celular, o mesmo
   seletor oferece a câmera. Não use `capture`, para não esconder a escolha do arquivo.
2. Antes de enviar, use `documentFileProblem(file)`. Com problema, mostre o motivo e não chame a API.
3. Enquanto lê, mostre **"Lendo o documento…"** num `role="status"`, com o botão desabilitado. A IA pode levar até
   uns 20 s.
4. Com o rascunho, aplique `matchSupplier(draft, options.suppliers)`. Depois abra o **mesmo `TitleForm` do
   lançamento manual**, preenchido. A forma fica a seu critério: modal ou painel, reaproveitando o `action` "new".
   - **Fornecedor:** com `supplier.supplierId`, a contraparte é `{ kind: "supplier", supplierId }`. Sem cadastro e com
     CNPJ, mostre o nome e o CNPJ lidos (`C.formatCnpj`) e um link **"Cadastrar este fornecedor"** para
     `/fornecedores?novo=1&cnpj=<os 14 caracteres, sem máscara>`, só para quem tem `suppliers.manage`. O CNPJ é de
     empresa, não de pessoa, e pode ir na URL. A contraparte fica `{ kind: "other", name: <nome lido> }` até a pessoa
     escolher.
   - `documentNumber`, `description`, `dueOn` e `amount` vão para os campos, com o valor no formato da tela
     (`moneyInput`). `categoryId` só se a categoria existir e estiver ativa.
   - O campo novo **"Código de pagamento"** recebe o `paymentCode`, mostrado com `C.formatDigitableLine`.
   - **Parcelas:** quando `installments` for maior que 1, mostre o aviso e mantenha 1 parcela. O código de pagamento
     só vale com 1 parcela.
5. Cada campo preenchido pelo documento (`draft.filled`) leva a marca **"lido do documento"**, em texto pequeno ao
   lado do rótulo. Não use só a cor: o texto tem de aparecer.
6. Os avisos (`draft.reading.warnings`) aparecem no topo do formulário, numa lista com o texto de
   `C.DOCUMENT_READING_WARNING_LABELS`. Com `reading.source === "ai"`, acrescente **"Lido com inteligência artificial:
   confira os valores antes de salvar."**
7. A pessoa confere e salva com o botão de sempre ("Lançar títulos"). O lançamento não é automático: o
   proprietário pediu o mínimo de digitação, não o salvamento sem conferência.
8. **Erro:** `ProblemError` com a mensagem do catálogo (`document.file_invalid` mostra o `detail` quando houver).
   Ofereça **"Preencher à mão"**, que abre o lançamento manual vazio.

**O status da IA:** na abertura de "Pagamentos previstos", chame `status()` uma vez. Com `aiEnabled` falso ou o limite
do mês atingido (`usedThisMonth >= monthlyLimit`), a ajuda do botão ganha **"A leitura de fotos e PDFs escaneados está
limitada: o sistema lê o código do boleto e o texto do PDF."** Se o `status()` falhar, siga sem o aviso.

## 4. O código de pagamento no título

- **`TitleForm`:** acrescente o campo **"Código de pagamento"** (opcional) na criação de conta a pagar e na edição de
  conta a pagar. Não mostre na conta a receber.
  - Ao colar ou digitar, use `C.parsePaymentCode(valor, hoje)`. Com código válido e o valor ou o vencimento vazios (ou
    com o valor "0,00"), preencha os dois com os do código. Com código inválido, mostre a mensagem do contrato (o
    `PaymentCodeInputSchema` dá o motivo) no campo.
  - Na criação com mais de 1 parcela, desabilite o campo com a ajuda **"Com parcelas, lance o código de cada boleto na
    parcela dele."**
  - Acrescente `paymentCode` aos esquemas `manualSchema` e `editSchema`, com texto vazio virando nulo.
- **`TitleDetail`:** com `paymentCode`, mostre **"Código de pagamento"** com `C.formatDigitableLine`, em fonte
  monoespaçada que quebra linha em 375 px, e o botão **"Copiar código"** (`navigator.clipboard.writeText` com os
  dígitos). Depois de copiar, mostre **"Código copiado."** num `role="status"`.

## 5. Despesas fixas: atualizar a conta do mês

- **No rascunho:** quando o rascunho do item 3 trouxer `recurringMatch`, mostre no topo do formulário: **"Esta conta é
  da despesa fixa "{description}"."**
  - **Com `recurringMatch.title`:** o botão principal é **"Atualizar a conta de {mês/ano do title.dueOn}"**. Ele abre a
    edição desse título (o `TitleForm` com `title`, depois de `finance.title(id)`) com o vencimento, o código de
    pagamento e, se o título estiver "a conferir", o valor lidos. O PATCH é o de sempre: o valor só muda "a conferir",
    e a API recusa o resto. Deixe também **"Lançar como conta avulsa"**, que segue o fluxo do item 3.
  - **Sem `recurringMatch.title`:** só o aviso **"A conta deste mês ainda não foi gerada."** e o lançamento avulso.
- **Em `RecurringDetail`:** para quem tem `finance.write` na unidade da despesa fixa, ofereça o botão **"Ler a conta do
  mês"**, com o mesmo leitor do item 3 (reaproveite o componente; não duplique o fluxo).

## 6. Fornecedor pelo CNPJ

**Em `SupplierForm`, só na criação:** ao lado do CNPJ, o botão **"Buscar pelo CNPJ"**. Ele também dispara sozinho
quando o campo completa 14 caracteres válidos (`C.CnpjSchema`), uma vez por CNPJ.
- **Com `existing`:** mostre **"Este fornecedor já está cadastrado: {razão social}"**, com o link para
  `/fornecedores/{id}`, e não deixe salvar outro com o mesmo CNPJ.
- **Com `receita`:** preencha a razão social e o nome fantasia (só os campos vazios ou ainda não editados pela
  pessoa), com a marca **"preenchido pela Receita"**.
  - Com `receita.status` diferente de "ATIVA", mostre o aviso **"Na Receita, a situação deste CNPJ é {status}."**
  - Mostre a cidade e a UF como informação, que não é campo do cadastro.
  - Quando `receita.source === "simulated"`, mostre `C.CNPJ_LOOKUP_SOURCE_LABELS.simulated`.
- **Erros:** a mensagem do catálogo, e a pessoa segue digitando. O 429 mostra a espera, como as outras telas de
  limite. O botão só aparece com `suppliers.manage`.
- **Pré-preenchimento:** hoje o "Novo fornecedor" abre um formulário na própria página `/fornecedores`
  (`SuppliersList`). Com `?novo=1` na URL (o link do item 3) e `suppliers.manage`, a página já abre esse formulário.
  - Com `cnpj` válido (14 caracteres, `C.CnpjSchema`), o campo vem preenchido e a busca dispara. Um valor inválido é
    ignorado.
  - Ao fechar ou salvar, tire `novo` e `cnpj` da URL com `router.replace`.

## 7. Configurações de segurança

Em `security.tsx`, na lista `limits`, o campo **"Leituras por IA por mês na rede"**:
- `documentAiReadsPerMonth`, de 0 a 10.000;
- ajuda: **"Leituras de fotos e PDFs escaneados com inteligência artificial (cerca de US$ 0,05 cada). 0 desliga."**

Abaixo do campo, com `status()` da fachada da leitura (só se a sessão tiver `finance.write` em alguma unidade):
**"Neste mês: {usedThisMonth} de {monthlyLimit} (cerca de US$ {estimatedCostUsd})."** Sem `aiEnabled`, mostre **"A
leitura por inteligência artificial não está ligada neste servidor."**

## 8. Testes (Vitest)

**Onde:** arquivos novos, `tests/finance/document-reader.test.tsx`, `tests/supplies/supplier-cnpj.test.tsx` e
`tests/admin/security-ai-limit.test.tsx`. Ajuste os testes que já existem só se o seu trabalho mudar algo que eles
testam.
- **A fachada da leitura:** troque-a no próprio teste, com
  `vi.mock("@/features/finance/document-reading-data", async (importOriginal) => ({ ...(await importOriginal()), createDocumentReadingData: () => fake }))`.
  Assim os auxiliares puros (`matchSupplier`, `withPaymentCode`, `documentFileProblem`) continuam os de verdade.
- **Fornecedores e financeiro:** os mocks de sempre (`@/mocks/supplies/*` e `@/mocks/commerce/*`), já trocados por
  `src/test/setup.ts`. A Receita fictícia responde `existing` para o CNPJ já cadastrado, `00…` como não encontrado,
  `99…` como fora do ar, e um cartão "EMPRESA SIMULADA" para os outros.

**Cubra:**
- o botão só em contas a pagar com `finance.write`;
- o arquivo recusado sem chamada;
- "Lendo o documento…";
- o formulário preenchido, com as marcas "lido do documento" e os avisos;
- o fornecedor sem cadastro, com o link para cadastrar;
- o erro com "Preencher à mão";
- o código colado preenchendo valor e vencimento, o código inválido e o campo desabilitado com parcelas;
- "Copiar código" no detalhe;
- a despesa fixa com e sem o título do mês;
- a busca pelo CNPJ nos quatro casos (cadastrado, Receita, não encontrado e fora do ar), o aviso de situação, o 429 e
  o `?novo=1&cnpj=`;
- o campo novo nas Configurações de segurança.

**Comandos:**

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

**O E2E é do Claude:** não rode nem edite `e2e/**`. Mantenha exatos os rótulos: "Ler documento", "Lendo o
documento…", "lido do documento", "Preencher à mão", "Cadastrar este fornecedor", "Código de pagamento", "Copiar
código", "Código copiado.", "Lançar como conta avulsa", "Ler a conta do mês", "Buscar pelo CNPJ", "preenchido pela
Receita" e "Leituras por IA por mês na rede".

**Relatório:** escreva `.ai/handoffs/T-0063-codex.md` com o que fez, as decisões, os testes e o que ficou de fora.
