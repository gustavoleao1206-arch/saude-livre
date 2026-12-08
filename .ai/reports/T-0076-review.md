# T-0076 — Revisão do Claude

## Rodada 1 (08/12/2026)

**Parecer:** aprovada sem pedido de correção ao Codex. Os E2E das telas novas ficam com o Claude (o `e2e/**` está
fora do escopo do Codex).

A base é a `feature/claude-estoque-inteligente`, que já traz:
- a API da etapa 2 (ADR-0045, contratos 0.51.0), no 26855382;
- a fachada `stock.scan`, `matchReceiptItems`, `supplierCodes`, `removeSupplierCode`, `reservations` e `outflows`, com os
  mocks;
- a leitura dos códigos pela foto (`detectProductCodes`).

A tarefa foi aberta no 6243d0a2 e passou a "em andamento" no 85535288.

### O pedido

Etapa 2 do pedido do proprietário para o estoque, a "automação operacional":
- a importação de vários XML de uma vez, numa fila;
- a identificação dos produtos pelo código do fornecedor, pelo GTIN ou pela ANVISA, nunca sozinha pelo nome;
- a conferência do recebimento com o leitor, com a retenção do lote na entrada;
- o leitor de código na aplicação, no inventário, na transferência e na consulta dos lotes;
- as telas de reservas, de saídas e de códigos do fornecedor.

### Escopo

`node scripts/scope-guard.mjs --base feature/claude-estoque-inteligente --branch feature/codex-T-0076-automacao-do-estoque`:
os 30 arquivos estão no escopo de `.ai/scope/T-0076.json`.

- **Rotas novas:** `estoque/reservas`, `estoque/saidas` e `estoque/codigos-do-fornecedor`, no mesmo molde das outras
  (`requireSession` mais `SessionSync`).
- **Componentes novos:**
  - `scan/code-reader.tsx`: o campo do leitor e a foto do código;
  - `scan/inventory-reader.tsx`;
  - `scan/lookup.tsx`;
  - `automation/receipt-queue.tsx`;
  - `automation/common.tsx`, `reservations.tsx`, `outflows.tsx` e `supplier-codes.tsx`.
- **Telas que já existiam:** `receipt-form.tsx`, `receipt-document.tsx`, `inventories.tsx`, `daily-check.tsx`,
  `transfers/create.tsx`, `center/lots.tsx`, `operations.tsx`, `shared.tsx` e `applications/flow.tsx`.
- **Testes:**
  - cinco arquivos novos em `tests/stock/automation-*.test.tsx`;
  - ajustes em `receipt-document`, `receipt-installments`, `screens` e `transfers/screens`.

### O que foi conferido no diff

**Leitor de código** (`CodeReader`)
- O Enter lê sem enviar o formulário e limpa o campo.
- O separador GS1 entra por `GroupSeparator` ou Ctrl+].
- A foto usa a câmera do sistema (`capture="environment"`) e `detectProductCodes`. A câmera ao vivo continua bloqueada
  pelo `Permissions-Policy: camera=()`.
- O botão da foto só aparece quando o navegador lê códigos.
- Com mais de um código na foto, a pessoa escolhe qual ler.
- O anúncio (`aria-live`) mostra só o GTIN, o lote e a validade; o número de série não aparece.

**Aplicação** (`flow.tsx`)
- O leitor só escolhe entre os lotes que a API ofereceu (`o.lots`), que já excluem os lotes vencidos, bloqueados e
  reservados para outra pessoa. Um lote fora da lista limpa a seleção e explica o motivo.
- Uma validade diferente da do lote aparece como aviso.
- O leitor não chama `stock.scan` na aplicação.

**Inventário** (`inventory-reader.tsx` e `daily-check.tsx`)
- A leitura procura o lote só na lista da contagem: não chama `stock.scan` e não mostra o saldo (a contagem continua
  cega).
- Um lote que não está na lista vira "lote encontrado", com a apresentação (quando o GTIN aponta uma só), o lote e a
  validade preenchidos, para a pessoa conferir.

**Transferência** (`transfers/create.tsx`)
- O leitor escolhe entre os lotes da origem.
- `stock.scan` só é chamado para explicar por que um lote não está na lista (vencido, em quarentena ou de outra
  unidade). Nesse caso nenhuma linha é inserida.
- O mesmo lote não entra duas vezes, e o limite de linhas é respeitado.

**Recebimento** (`receipt-form.tsx`, `receipt-document.tsx` e `receipt-queue.tsx`)
- Vários XML formam uma fila na memória do navegador. Os arquivos não são enviados nem guardados.
- Uma chave repetida na fila é marcada "Repetida na fila".
- A nota que a API recusa com `stock.receipt_duplicate` vira "Já lançada" e não é lançada de novo.
- Com notas pendentes, sair da página (link, voltar ou fechar) pede confirmação. As travas só existem enquanto há
  pendência.
- Trocar de nota com o formulário alterado também pede confirmação.
- O casamento (`stock.matchReceiptItems`) roda com o fornecedor e a nota, e o formulário fica travado enquanto isso.
  - O vínculo do fornecedor, o GTIN e a ANVISA preenchem a apresentação.
  - O conflito mostra as duas opções sem escolher.
  - Os nomes viram botões de sugestão.
- Os campos internos do formulário (`_sourceNumber`, `_match`, `_matchSupplierId`, `checkedSignature` e `held`) não vão
  para a API. O esquema do formulário termina em `.pipe(C.StockReceiptCreateRequestSchema)`, e os objetos do Zod
  descartam as chaves desconhecidas. O `held` vira `holdReason` (3 a 300 caracteres) ou nulo.
- A conferência pelo leitor marca o lote conferido e avisa:
  - a validade diferente da nota;
  - o lote que não está na nota.

**Telas novas**
- **Reservas:**
  - o nome do paciente só vem da API; quando ela o oculta (sem `patients.read`), aparece "Paciente";
  - o link "Abrir na agenda" leva a `/agendamentos/<id>`;
  - a divergência "Reservado sem dono" diz que a reserva não é saída física.
- **Saídas:**
  - os totais por tipo vêm da API, e o valor só aparece com `financial`;
  - o período é validado no navegador com as mesmas regras da API, e há "Carregar mais" por cursor;
  - os estornos de aplicação aparecem à parte.
- **Códigos do fornecedor:**
  - a tela pede `stock.catalog.manage` da rede (`network`), e o link da navegação segue a mesma regra;
  - desfazer um vínculo pede confirmação.
- **Consulta pelo código** (`/estoque/lotes`): os saldos e os avisos vêm só de `stock.scan`.
- **Bloqueio por vencimento** (`operations.tsx`): o texto agora diz "Termina só pelo descarte".

**Segurança e LGPD**
- Nada novo vai para `console`, `localStorage` ou `sessionStorage`.
- Na URL só entram filtros: a unidade, a vacina, o aviso, as datas e o tipo. O código lido e o nome do paciente nunca
  entram.

**Mudança de comportamento aceita**
- Na leitura da DANFE (PDF ou foto), a sugestão da API pelo nome (`productSuggestions`) deixou de preencher sozinha a
  apresentação. Isso segue a regra da ADR-0045: "nunca escolher sozinho pelo nome".
- O GTIN e a ANVISA continuam preenchendo, agora pelo `stock.matchReceiptItems`.

### Ajuste do Claude

- **Conferência do recebimento com o leitor** (`receipt-form.tsx`, commit à parte): antes, um código com validade
  diferente da nota avisava a divergência e mesmo assim marcava o lote como "Conferido pelo leitor". Agora a validade
  divergente só avisa: não marca o lote, e uma marca anterior se desfaz.
- O teste `automation-receipts` passou a cobrir isso.
- Na aplicação, a regra continua a do pedido: a validade diferente avisa para conferir o frasco, sem impedir.

### Observações (sem bloqueio)

- A tela de códigos do fornecedor carrega a lista de fornecedores para o filtro, e isso pede `suppliers.read`. Sem
  essa permissão, só o filtro mostra o erro; a lista e o desfazer continuam funcionando. Entre os perfis do sistema, só
  o "Administrador da rede" tem `stock.catalog.manage`, e ele tem todas as permissões. Um papel personalizado pode ter
  uma sem a outra.
- O filtro de unidade e vacina das reservas e das saídas usa `stock.center` só para montar as opções. Isso é uma
  consulta a mais por tela; dá para trocar por uma rota mais leve numa etapa futura.
- Um teste da tela de Saídas falhou uma vez na suíte completa, com a máquina carregada pelos E2E. Sozinho, ele passou
  em 5 de 5 rodadas.

### Verificação

Na worktree do Codex:
- `tsc --noEmit`, `eslint` e `vitest`: 3.296 de 3.297 verdes na suíte completa;
- o teste que falhou passou sozinho em 5 de 5 rodadas;
- `vitest` de `automation-pages`, `automation-receipts` e `screens` repetido 5 vezes: 78 de 78 em todas.

O E2E com a API fictícia e o fullstack correm depois do merge na `feature/claude-estoque-inteligente` (registro no
relatório da etapa 2).
