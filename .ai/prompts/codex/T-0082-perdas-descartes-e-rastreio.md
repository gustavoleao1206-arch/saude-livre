# T-0082 — Perdas, descartes, arquivos, rastreio do lote e relatório do recolhimento

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0082.json`. **Outra tarefa do Codex (T-0081: quarentena, avaliação técnica, bloqueios,
  lista de recolhimentos e cadeia de frio) corre ao mesmo tempo**: não toque em `features/stock/operations.tsx`,
  `features/stock/cold-chain.tsx`, `features/stock/cold-chain/**`, `features/stock/quality/**` nem
  `features/stock/center/alert-href.ts`. A T-0081 põe, na lista de recolhimentos, o link para a página do relatório que
  você cria (`/estoque/recolhimentos/[id]/relatorio`).
- **Contratos 0.54.0.** Leia `packages/contracts/src/stock-sanitary.ts` e as partes novas de `stock.ts` e
  `purchase-suggestions.ts` (procure por `0.54.0`); importe de `@sl/contracts`, não edite. O teste
  `stock-sanitary.test.ts` mostra as regras dos formulários.
- Leia a seção "Decisão (etapa 4: gestão sanitária…)" de `.ai/decisions/ADR-0045-central-inteligente-do-estoque.md`
  (itens 5 a 9) e a entrada 0.54.0 de `.ai/contracts/CHANGELOG.md`.

## O pedido

O proprietário aprovou a etapa 4 do estoque em 09/12/2026: gestão sanitária. Esta tarefa cobre as perdas, os
descartes com destino e comprovante, os arquivos, a rastreabilidade do lote e o relatório do recolhimento. O pedido
diz, com estas palavras:
- "Não realizar descarte automático meramente por alteração de status. O descarte deverá ser formalmente registrado." A
  tela registra o descarte só quando a pessoa escolhe as perdas e confirma.
- "Restringir a identificação dos pacientes aos profissionais e usuários devidamente autorizados." As pessoas vacinadas
  só aparecem quando a API manda (`peopleRestricted` diz quando há pessoas escondidas).
- Nada de botão que não faz nada, indicador fictício, integração simulada ou aviso automático aos pacientes (o contato
  do recolhimento é feito pela equipe; não há envio de mensagem).

**Tudo vem da API** pela fachada (o mock responde nos testes).

## O que já está pronto (do Claude), na fachada `useStock().stock` (`features/stock/data.ts`)

- **`lossSummary({ unitId?, from, to })`** → `C.StockLossSummary`: `totals` (doses, aplicadas, `lossRate` = perdas ÷
  (aplicações + perdas), `cost` só com custos, `noCostDoses`, `awaitingDisposal`), `financial`, e os recortes `byMonth`,
  `byYear`, `byVaccine`, `byUnit`, `byReason` (inclui `inventory_divergence` = "Divergência de inventário",
  `C.STOCK_LOSS_SUMMARY_INVENTORY_LABEL`) e `bySupplier` (`none` = "Não atribuível"), cada linha com `label`, `doses`,
  `cost` (ou `null`), `noCostDoses` e `share`. Sem `unitId` = todas as unidades em que a pessoa lê o estoque.
- **`pendingDisposals({ unitId, days? })`** → perdas físicas ainda sem destinação (o extravio não entra).
- **`disposals({ unitId?, from?, to?, cursor?, limit? })`** → `C.StockDisposalPage`; **`createDisposal(input:
  C.StockDisposalCreateRequest)`** (`stock.loss` na unidade) → `C.StockDisposal`; **`cancelDisposal(id, { reason })`**
  (`stock.adjust`) → `C.StockDisposal`. Regras do formulário no `C.StockDisposalCreateRequestSchema` (a coleta por
  empresa pede a empresa; "Outro destino" pede a descrição; a data nunca no futuro; cada perda uma vez). Erros:
  `stock.disposal_invalid` (perda que já tem descarte, de outra unidade ou que não é perda física),
  `stock.disposal_cancelled`, `access.forbidden`, `validation_failed`. Destinos e rótulos:
  `C.STOCK_DISPOSAL_DESTINATIONS`, `C.STOCK_DISPOSAL_DESTINATION_LABELS`.
- **Arquivos:** **`attachments({ ownerType, ownerId })`** → `C.StockAttachmentList`; **`uploadAttachment({ ownerType,
  ownerId }, file: File)`** → `C.StockAttachment` (PDF, JPEG, PNG ou WebP até 5 MB, `C.STOCK_ATTACHMENT_TYPES` e
  `C.STOCK_ATTACHMENT_MAX_BYTES`; até `C.STOCK_ATTACHMENTS_PER_OWNER` por registro; erros `stock.attachment_invalid`,
  `stock.attachment_limit`, `stock.disposal_cancelled`) e **`downloadAttachment(id)`** → `{ blob, fileName }` (baixe pelo
  navegador como arquivo; nunca abra numa aba nem mostre inline). Quem envia: no descarte, `stock.loss`; na avaliação
  técnica, `stock.quality.release`; na ocorrência do equipamento, `stock.temperature.record`. Quem baixa: `stock.read`.
- **`lotTrace(lotId)`** → `C.StockLotTrace`: lote, vacina, apresentação, fabricante, recebimentos (fornecedor, nota,
  doses, bonificação), por unidade (físico, disponível, reservado, bloqueado, vencido, recebido, transferido,
  aplicado, perdido por motivo, descartado, ajustado, equipamento), transferências, bloqueios com as avaliações,
  recolhimentos, descartes, aplicações por unidade e `people` (pessoa, data, unidade, profissional; até
  `C.STOCK_TRACE_MAX_PEOPLE`), `peopleRestricted`, `peopleTruncated`. A consulta é auditada.
- **`recallReport(recallId)`** → `C.StockRecallReport`: o recolhimento, `generatedAt`, por unidade (lotes, físico,
  bloqueado, agendamentos afetados, agendamentos sem dose, aplicações anteriores), `people` (com telefone, só com
  `applications.read` e `patients.read`), `peopleRestricted`, `peopleTruncated`. A consulta é auditada.
- **Sugestão de compra** (`features/purchases`): cada `PurchaseSuggestion` ganhou `expiryLoss` (`doses`, `percent`,
  `warning` acima de `C.STOCK_EXPIRY_LOSS_WARNING_PERCENT` %): a perda por vencimento dos últimos 90 dias. É informação; a
  conta da sugestão não muda.
- **Relatórios:** os relatórios novos (mapa de temperatura, ocorrências de conservação, quarentena, descartes; perdas por
  fornecedor) já aparecem no catálogo de relatórios, que é genérico. Não há tela a fazer para eles.

## O que fazer

### 1. Navegação (`features/stock/shared.tsx`)

No grupo "Controle", depois de "Recolhimentos": "Perdas" (`/estoque/perdas`) e "Descartes" (`/estoque/descartes`), os
dois com `stock.read`. Mantenha o comportamento do celular.

### 2. Central de perdas (`/estoque/perdas`; componentes em `features/stock/sanitary/`)

- **Filtros:** unidade (a ativa, uma das que a pessoa vê ou "Todas as unidades") e período (de/até, padrão: os últimos
  90 dias no fuso da unidade).
- **Resumo:** doses perdidas, aplicadas, percentual de perda, custo (só com `financial`; senão a coluna some, nunca
  zero), doses sem custo e "aguardando descarte" (link para `/estoque/descartes`).
- **Recortes** em abas: mês, ano, vacina, unidade, motivo e fornecedor, com doses, custo e participação; o mês também
  num gráfico (Recharts e `ChartCard`) com a tabela equivalente. Recorte vazio: "Sem perdas neste recorte".

### 3. Descartes (`/estoque/descartes`)

- **Aguardando destinação:** as perdas da unidade ativa (lote, vacina, doses, motivo, quem e quando), com seleção.
- **Registrar descarte** com as perdas marcadas: destino, empresa e CNPJ, número do manifesto ou certificado, data e
  observação; ao salvar, ofereça anexar o comprovante (o componente de arquivos abaixo).
- **Descartes registrados:** lista paginada (destino, data, doses, empresa, manifesto, quem registrou, arquivos) e o
  detalhe com as perdas e os arquivos. **Cancelar** só com `stock.adjust`, com o motivo e a confirmação ("as perdas
  voltam a aguardar destinação"); o cancelado fica na lista com o selo e o motivo.

### 4. Componente de arquivos (`features/stock/attachments/`)

Um componente reutilizável `<StockAttachments ownerType ownerId canUpload />` (a T-0081 vai usá-lo depois na avaliação
técnica e nas ocorrências do equipamento; deixe a API dele simples e documentada): lista (nome, tipo, tamanho, quem e
quando, "Baixar"), envio com a escolha do arquivo (aceite só os tipos do contrato; avise o tamanho antes de enviar),
estado de envio, os erros por texto e o limite de 5. Nada do conteúdo em `console`, storage ou URL.

### 5. Rastreio do lote (`/estoque/lotes/[id]/rastreio`)

- Na tela de lotes (`features/stock/center/lots.tsx`), um link "Rastrear" por lote.
- A página mostra o caminho do lote: dados do lote, recebimentos, unidades (com os números), transferências,
  bloqueios e avaliações, recolhimentos, descartes e aplicações por unidade.
- **Pessoas vacinadas:** a tabela só quando vier; com `peopleRestricted`, a mensagem "Há aplicações em unidades em que
  você não vê os pacientes"; com `peopleTruncated`, "Mostrando as primeiras 2.000". Diga que a consulta fica registrada
  na auditoria.
- Versão para impressão (como os relatórios): sem navegação, com o cabeçalho do lote e a data da geração.

### 6. Relatório do recolhimento (`/estoque/recolhimentos/[id]/relatorio`)

- O recolhimento (lote, vacina ou fabricante, motivo, quem abriu, situação), por unidade os números do contrato, e a
  lista das pessoas (nome, telefone, data, unidade, profissional) só quando vier, com as mesmas mensagens de
  `peopleRestricted`/`peopleTruncated`.
- Diga claramente: "O aviso aos pacientes é feito pela equipe. O sistema não envia mensagens." Não crie botão de enviar.
- Versão para impressão, com a data da geração.

### 7. Sugestão de compra (`features/purchases/suggestions/table.tsx`)

Mostre a perda por vencimento dos últimos 90 dias de cada vacina ("N doses (x,x %) vencidas em 90 dias"), com o selo de
atenção quando `warning`. Não mude a conta nem a sugestão.

## Estados, permissões e formatação

- **Carregando:** esqueleto. **Erro:** `ErrorState` com "Tentar de novo". **Sem permissão:** a mensagem da página.
- Números pt-BR, dinheiro com `formatMoney`, percentuais com 1 casa, datas dd/mm/aaaa no fuso da unidade, CNPJ
  formatado. O que veio nulo fica "—".
- **Dados pessoais:** nada em URL, `console` ou storage; o telefone só como a API manda.

## Acessibilidade e responsividade

- Teclado em tudo; selos com texto; diálogos com foco preso e Esc; gráficos com a tabela equivalente; o envio de
  arquivo com rótulo e mensagem de estado (`aria-live`).
- **375, 768 e 1440 px sem rolagem lateral da página.** Tabelas rolam no próprio contêiner (`tabIndex=0` e rótulo) ou
  viram cartões no celular. Claro e escuro. A impressão sem cores de fundo.

## Arquivos

- **Permitidos:** os de `.ai/scope/T-0082.json` (`allowed`).
- **Proibidos:** as fachadas, `operations.tsx`, `cold-chain*`, `quality/**`, `center/alert-href.ts`, vendas, agenda, os
  mocks, `src/lib`, `src/test`, `components/ui`, `public`, `e2e`, `tests/api`, os testes de mock, `screens.test.tsx`,
  `record-actions.test.tsx` e `packages`.
- Se precisar de algo da API ou do mock, escreva em "Pedidos ao Claude" no handoff e siga com o que existe.

## Testes

Testes de tela (com o mock da fachada) em `tests/stock/sanitary-*.test.tsx`, `tests/stock/attachments-*.test.tsx` e
`tests/supplies/suggestions/expiry-loss.test.tsx`; ajuste `tests/stock/center-screens.test.tsx` se o link "Rastrear" o
quebrar. Cubra pelo menos:
- a navegação: os dois links;
- a central de perdas: o resumo, os recortes, o custo escondido sem `stock.costs.read`, o vazio;
- os descartes: a seleção, os campos obrigatórios por destino, a data no futuro, `stock.disposal_invalid`, o cancelamento
  (com e sem `stock.adjust`) e a perda que volta a aguardar;
- os arquivos: tipo e tamanho recusados antes de enviar, o limite, o download como arquivo e o descarte cancelado;
- o rastreio e o relatório do recolhimento: as seções, as pessoas só quando vierem, as mensagens de restrição e de
  limite, e que não há botão de enviar mensagem;
- a sugestão de compra com a perda por vencimento e o selo.

Os testes ponta a ponta (`e2e/**`) são do Claude.

## Verificação (rode e cole a saída no handoff)

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check apps/web
```

O `typecheck` pode acusar um erro em `features/stock/center/alert-href.ts` (o tipo de entidade `stock_block`): ele é da
T-0081; não corrija, só registre no handoff.

## Entrega

Escreva `.ai/handoffs/T-0082-codex.md` com:
- o que mudou, por arquivo (e os arquivos novos);
- a API do componente de arquivos;
- como as telas tratam a restrição das pessoas e o "sem envio de mensagem";
- a saída da verificação;
- "Pedidos ao Claude" e dúvidas, se houver.
