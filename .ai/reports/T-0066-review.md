# T-0066 — Revisão do Claude

## Rodada 1 (04/12/2026)

**Parecer:** correções pedidas na `T-0066-r2`. O motivo é um pedido novo do proprietário, não um defeito da entrega.
A base é a `feature/claude-leitura-danfe` (contratos 0.41.0, ADR-0037 etapa 2).

### O pedido novo

O Luis viu, no recebimento, o campo de arquivo cru do navegador ("Escolher arquivo / Nenhum arquivo escolhido") em
"Importar XML da NF-e (opcional)". As palavras dele: "crie um botao de envio da nota".

A primeira rodada manteve os campos nativos, como o prompt permitia, e acrescentou o segundo campo da foto e do PDF. A
r2 troca os dois por **um botão só**, "Enviar a nota (XML, PDF ou foto)". Quem recebe não precisa saber se tem o XML, o
PDF ou só a foto.

### Escopo

`scope-guard --base feature/claude-leitura-danfe`: 8 arquivos, todos no escopo de `.ai/scope/T-0066.json`.
- **Alterados:** `receipt-form.tsx` e os quatro testes de tela que enviam o XML.
- **Novos:** `receipt-document.tsx`, `tests/stock/receipt-document.test.tsx` (20 testes) e o relatório do Codex.

### O que fica da rodada 1

- **`draftFields(draft, products, suggestions)`:** o GTIN vale mais; senão, a sugestão do mesmo `itemNumber`, se o
  produto estiver no catálogo carregado. O fator das doses vem do produto escolhido. O XML continua igual.
- **A leitura:**
  - conferência do arquivo antes da rede;
  - "Lendo a nota…" com `aria-busy`;
  - as mensagens com e sem itens, os avisos da fachada e os de unidade comercial.
- **Uma geração só para o XML e a DANFE:** a leitura antiga não sobrescreve a nova, e a desmontagem invalida a pendente.
- **O status da IA:** consultado uma vez (inclusive em StrictMode). A falha não bloqueia nada.
- **Os erros da API:** pelo `problemMessage`, com o `detail` de `document.file_invalid`.
- **Segurança e LGPD:** nada do documento em console, storage ou URL. Nada é recebido sem o "Confirmar recebimento".

### O que o Codex pediu ao Claude, e foi feito

1. **A suíte do web parava em `RUN`:** a API fictícia (`@/mocks/supplies/stock`) importava `receiptDocumentFileProblem`
   da fachada. O `src/test/setup.ts` troca essa fachada pela própria API fictícia, e isso criava um ciclo.
   - As funções dos arquivos foram para `features/stock/receipt-files.ts`, sem dependências além dos contratos. A
     fachada as reexporta, e a API fictícia importa direto delas.
   - O mock global de `@/features/stock/data` mantém as funções de verdade (`importOriginal`) e troca só o
     `createStockData`.
   - Os mocks parciais que o Codex pôs nos quatro testes antigos ficaram redundantes. A r2 os tira.
2. **Os E2E:** escritos pelo Claude, já com o rótulo do botão único. São executados depois da r2.
3. **A revisão visual a 375 px:** feita pelo Claude depois da r2.

### Para a r2

- **A fachada ganhou:**
  - `RECEIPT_NOTE_ACCEPT`;
  - `receiptNoteFileKind(file)`: `xml`, `document` ou `null`;
  - `receiptNoteFileProblem(file)`.
  Os testes estão em `tests/api/receipt-document-data.test.ts`.
- **O prompt:** `.ai/prompts/codex/T-0066-r2.md`.

## Rodada 2 (04/12/2026)

**Parecer:** aprovada.

### Escopo

`scope-guard --base feature/claude-leitura-danfe`: todos os arquivos no escopo de `.ai/scope/T-0066.json`.
- **Alterados:** `receipt-document.tsx`, `receipt-document.test.tsx` (23 testes), os quatro testes de tela do XML e o
  relatório do Codex.

### O que foi aprovado

- **Um botão só, "Enviar a nota (XML, PDF ou foto)":** o `Button` de sempre abre um `<input type="file">` oculto
  (`hidden`), com `accept={RECEIPT_NOTE_ACCEPT}` e o mesmo rótulo. Sem `capture`: no celular, o navegador oferece a
  câmera e a galeria.
- **O caminho de cada arquivo:**
  - `receiptNoteFileProblem` confere antes de ler; o arquivo não aceito não chega ao XML nem à API;
  - `receiptNoteFileKind` manda o XML para `readNfeFile` (no navegador) e o PDF ou a foto para a API.
- **Um erro só, junto do botão:** `role="alert"`, ligado ao botão por `aria-describedby`, com `aria-invalid` e o foco no
  botão.
- **Uma geração só:** a leitura antiga (XML ou DANFE, com sucesso ou falha) não sobrescreve a mais nova.
- **Enquanto lê a foto ou o PDF:** o botão desabilitado, com "Lendo a nota…" e `aria-busy`, mais o aviso de até 2
  minutos.
- **Depois de ler:** "Arquivo: nome" abaixo do botão, só no estado da tela.
- **A ajuda:** ligada ao botão. Com a IA desligada, acrescenta que da foto ou do PDF só vem a chave.
- **Os mocks parciais** dos testes antigos saíram: valem o mock global do `setup.ts`.
- **Segurança e LGPD:** nada do documento em console, storage ou URL. Nada é recebido sem o "Confirmar recebimento".

### Verificação do Claude

Na worktree do Codex: lint, typecheck, prettier e a suíte do web (os números estão no `DEVELOPMENT_STATUS.md`). Os E2E
(com a API fictícia e de ponta a ponta) e a conferência visual a 375 px foram feitos pelo Claude depois da junção.
