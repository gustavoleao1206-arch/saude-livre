# T-0009 — Estoque de vacinas, recebimento e cadeia de frio

## 0. Leitura obrigatória antes de começar

1. `AGENTS.md` (raiz) e `apps/web/AGENTS.md`.
2. `.ai/scope/T-0009.json` — **escopo desta tarefa**. O Claude escreve a API de estoque ao mesmo tempo (`apps/api`, C-10).
3. `.ai/architecture/M03-M04-suprimentos-estoque.md`:
   - seções 2.1, 2.3 (permissões) e 2.4.5 a 2.4.13 (as regras desta tarefa);
   - seção 4.3 (rotas) e seção 5 (decisões 2, 3, 5, 6, 7, 9, 10, 11, 12, 13, 14 e 15).
   - ADR-0010 (livro-razão).
4. Contratos (`packages/contracts/src`, versão 0.4.2; só ler):
   - `stock.ts` (o principal), `nfe.ts`, `money.ts`, `catalog.ts`, `suppliers.ts`, `purchases.ts`, `common.ts`;
   - `problems.ts` (códigos `stock.*`).
5. Do Claude (**só importar**):
   - **fachadas:** `src/features/stock/data.ts` (estoque) e `src/features/stock/cold-chain-data.ts` (cadeia de frio). Também as fachadas de catálogo, fornecedores e compras, para escolher apresentação, fornecedor e item de pedido.
   - **leitura do XML:** `src/lib/nfe/read-nfe-xml.ts` (`readNfeFile`, `readNfeXml` e `NfeXmlError`) e os testes em `tests/lib/read-nfe-xml.test.ts`.
6. A T-0008, já integrada, é o modelo de padrão para esta tarefa: `src/features/{catalog,suppliers,purchases}/**` e `src/mocks/supplies/**`, inclusive `features/purchases/money.ts` (dinheiro sem ponto flutuante) e `shared.tsx` (consultas, foco e confirmações). **Reaproveite, não duplique.**

## 1. Identificação

- Tarefa: **T-0009**
- Worktree: `../saude-livre-worktrees/codex-T-0009` (já criada, dependências instaladas)
- Branch: `feature/codex-T-0009-estoque` (base: `develop`)
- Responsável: Codex (frontend) · Revisor: Claude Code
- **Não faça commits.**

## 2. Telas (tudo sob `/estoque`, que hoje é "Módulo em construção")

Tudo em pt-BR, responsivo, acessível (axe sem violações, temas claro e escuro), com os componentes do design system.
- **Doses** sempre como número inteiro, com o rótulo "doses".
- **Dinheiro** pelas funções de `features/purchases/money.ts`.
- **Datas** sem hora como data civil; com hora, no fuso da unidade ativa.
- **Toda ação que altera estoque** pede confirmação e mostra o resultado.

### 2.1 Visão geral (`/estoque`)

- **Por vacina** (`summary`):
  - físico, reservado, bloqueado e disponível;
  - mínimo e o selo "Abaixo do mínimo" (com texto);
  - próximo lote do FEFO, validade mais próxima, doses vencidas com saldo.
- **Por lote** (`balances`, na ordem FEFO):
  - filtros: vacina, apresentação, "vence em até N dias" (30/60/90) e "incluir zerados";
  - selos de "Vencido", "Em recolhimento" e dias para vencer;
  - ações conforme a permissão: registrar perda, bloquear, ver movimentos, pedir correção de validade.
- **Visão da rede** (`networkSummary`): só com `stock.read` em `session.networkPermissions`, por vacina e por unidade.
- **Alertas** (`alerts`): lista com gravidade (com texto, não só cor) e link para o registro de cada um.
- **Livro-razão** (`movements`):
  - filtros por lote, tipo (`STOCK_MOVEMENT_KIND_LABELS`) e período;
  - mostra as três colunas (físico, reservado, bloqueado), com sinal;
  - mostra quem fez e quando.

### 2.2 Recebimento (`/estoque/recebimentos`, `stock.receive` para criar)

- **Lista** (`receipts`): filtros por fornecedor, período e "sem pedido". Selos de quarentena, chegada fora da faixa e estornado.
- **Novo recebimento** (`/estoque/recebimentos/novo`):
  1. **Importar o XML** (opcional): `input type="file"` (`accept=".xml"`) → `readNfeFile`.
     - Pré-preenche chave, número, série, emissão, CNPJs, total e itens.
     - Os avisos da leitura (`warnings`) aparecem.
     - Nunca envie nem guarde o XML.
     - `NfeXmlError` vira mensagem no campo.
     - O fornecedor é sugerido pelo CNPJ do emitente (`suppliers.list({ q: cnpj })`, sem `get`). Se não achar, avise que é preciso cadastrar.
  2. **Dados da nota** (todos editáveis):
     - a chave é conferida com `isValidNfeAccessKey`/`nfeKeyMismatch`;
     - o destinatário é o CNPJ da unidade (`legalEntityCnpj` da sessão), mostrado para conferência;
     - aviso se a nota for de outro CNPJ (a API recusa com `stock.receipt_recipient_mismatch`).
  3. **Itens:**
     - apresentação (sugerida pelo GTIN da nota, quando bater);
     - item do pedido (lista dos itens a receber dos pedidos `approved`, `sent` e `partially_received` do mesmo fornecedor e unidade, com o saldo pendente);
     - **bonificação** (decisão 10: custo zero, sem pedido);
     - unidade comercial (`COMMERCIAL_UNIT_LABELS`), quantidade, doses calculadas (`dosesPerCommercialUnit`);
     - componentes do custo (produto, desconto, frete, seguro, outras, IPI, ICMS-ST), custo de aquisição e custo por dose (`acquisitionCostCents`, `costPerDoseTicks`);
     - **lotes** (um ou mais):
       - número (normalizado) e validade; aceita "mês/ano" via `expiryFromMonthYear`;
       - fabricação e doses, com a soma dos lotes = doses do item;
       - "Confirmar validade curta" quando faltar menos de 30 dias (decisão 11).
  4. **Recusas na porta:** apresentação, unidade, quantidade e motivo (`STOCK_REFUSAL_REASON_LABELS`).
  5. **Temperatura de chegada** (obrigatória, 1 casa) e equipamento de armazenamento (opcional, da cadeia de frio).
     - Fora da faixa da apresentação: aviso "As doses entram bloqueadas até a liberação pela qualidade".
  6. **Sem pedido:** item que não é bonificação e não tem item de pedido exige a justificativa (decisão 9), com aviso de que o Gerente é alertado.
  7. **Fornecedor com licença vencida ou sem validade:** aviso de que a entrada vai para a quarentena (decisão 5).
  8. **Preço acima do pedido em mais de 5%:** destaque na linha (decisão 8; não bloqueia).
  9. **Erros:** `stock.*` no campo certo — chave, CNPJs, total, conversão, lote com outra validade, validade curta, nota duplicada.
- **Detalhe** (`/estoque/recebimentos/[id]`):
  - itens, lotes (com as doses que entraram bloqueadas), recusas e variação de preço;
  - quem recebeu;
  - **Pedir estorno** (motivo): o resultado é um pedido de aprovação; `stock.receipt_not_reversible` é explicado;
  - **Devolver ao fornecedor:** lotes e doses (do disponível ou de um bloqueio), chave da NF de devolução e motivo.

### 2.3 Aprovações do estoque (`/estoque/aprovacoes`)

- **Fila** `requests`: `awaitingMyDecision: 'true'` em destaque, com filtros de tipo (`STOCK_REQUEST_KIND_LABELS`) e situação.
- **Cada pedido:** tipo, unidade, linhas (lote, validade e doses), motivo, quem pediu e quando.
- **Aprovar** (motivo opcional) e **rejeitar** (motivo obrigatório) só quando `canDecide`. Quando não pode, explique: "Quem pediu não aprova" ou "Precisa da permissão de ajuste".
- **Erros:** `stock.self_approval`, `stock.request_decided`, `stock.insufficient_available`, `stock.receipt_not_reversible`.

### 2.4 Perdas e bloqueios

- **Registrar perda** (diálogo a partir do lote; também "descartar doses bloqueadas" a partir de um bloqueio):
  - doses, motivo (`STOCK_LOSS_REASON_LABELS`) e descrição quando o motivo é "outro";
  - **resultado:**
    - `posted`: "Perda registrada";
    - `pending_approval`: "Acima do limite de 10 doses no dia: as doses ficaram bloqueadas até a aprovação" (decisão 6), com link para a aprovação.
- **Bloqueios** (`/estoque/bloqueios`): lista com origem (`STOCK_BLOCK_ORIGIN_LABELS`), doses restantes, motivo, quem bloqueou e quando.
  - **Bloquear:** manual com `stock.block`; "Excursão de temperatura" com `stock.quality.release`.
  - **Liberar e descartar** só quando `canRelease`. Lote vencido não é liberado; ofereça o descarte.
  - **Erros:** `stock.block_origin_forbidden`, `stock.lot_expired`.

### 2.5 Recolhimentos (`/estoque/recolhimentos`, `stock.recall.manage` em `networkPermissions` para gerir)

- **Lista:** vacina ou fabricante, lote, motivo, ativo e saldos afetados.
- **Registrar:** vacina ou fabricante, lote e motivo. Aviso: "Bloqueia o lote em todas as unidades, inclusive entradas futuras".
- **Encerrar:** pede motivo.

### 2.6 Inventário (`/estoque/inventarios`)

- **Lista e abertura** (`stock.count`; um em andamento por unidade, `stock.inventory_open`).
- **Contagem** (`/estoque/inventarios/[id]`):
  - **contagem cega:** a tela **nunca** mostra o saldo esperado enquanto o inventário está aberto;
  - lotes com saldo na unidade;
  - "Lote encontrado na contagem" (apresentação, lote, validade e doses);
  - salvar parcial (`saveCounts`, `version`).
- **Submeter, aprovar e cancelar:** depois de submeter, quem tem `stock.adjust` e não contou vê o esperado e a diferença, e aprova (gera os ajustes) ou cancela com motivo. `canApprove` decide o botão.

### 2.7 Saldo inicial (`/estoque/saldo-inicial`, `stock.receive`)

- **Formulário de linhas:** apresentação, lote, validade, fabricação, doses e custo por dose (opcional), com motivo.
- O resultado é um pedido de aprovação (controle duplo).

### 2.8 Estoque mínimo (`/estoque/minimos`, `stock.settings.manage` para editar)

- **Tabela por vacina** da unidade ativa: o mínimo ou vazio (sem mínimo).
- **Salvar** envia a tabela inteira.

### 2.9 Cadeia de frio (`/estoque/cadeia-de-frio`)

- **Equipamentos da unidade:**
  - nome, tipo (`COLD_EQUIPMENT_KIND_LABELS`), faixa e última leitura;
  - selo "Registro atrasado" (`readingLate`);
  - selo "Fora da faixa" na última leitura.
- **Equipamento** (com `stock.settings.manage`):
  - criar e editar; com `locked`, a faixa fica desabilitada com a explicação;
  - desativar e reativar.
- **Leituras** (`/estoque/cadeia-de-frio/[id]`):
  - **histórico:** com o filtro "fora da faixa"; a leitura corrigida aparece riscada, com o link para a correção;
  - **registrar** (com `stock.temperature.record`): atual, mínima e máxima, e o horário da medição (padrão: agora; até 24 h para trás);
  - **corrigir** uma leitura: valores novos e motivo.
- **Leitura fora da faixa:** depois de registrá-la, ofereça "Bloquear lotes da unidade por excursão" (com `stock.quality.release`), com a lista de lotes com saldo para marcar.

### 2.10 Navegação

- **"Estoque de vacinas":** continua `available`.
- **Subnavegação dentro de `/estoque`** (abas ou menu local): Visão geral, Recebimentos, Aprovações, Bloqueios, Recolhimentos, Inventários, Saldo inicial, Mínimos, Cadeia de frio. Cada uma aparece só com a permissão de leitura dela.

## 3. Mock (`src/mocks/supplies/{stock,cold-chain}.ts` e a loja compartilhada)

Substitua os pontos de partida por uma API fictícia **em memória**, integrada à loja da T-0008 (mesmas vacinas, apresentações, fornecedores e pedidos), com as regras de 2.4.5 a 2.4.13.
- **Livro-razão de verdade:**
  - todo efeito no saldo é um movimento com os três deltas e o sinal da tabela `STOCK_MOVEMENT_SIGNS`;
  - o saldo é a soma dos movimentos (teste: depois de cada operação, saldo = soma);
  - cada dose bloqueada pertence a um bloqueio;
  - vencido nunca é reservado nem liberado.

As regras principais:
1. **Recebimento:**
   - **chave:** válida, coerente com o emitente, a série e o número; única entre os recebimentos não estornados (`stock.receipt_duplicate`, com o `existingId`);
   - **CNPJs:** destinatário = CNPJ da unidade; emitente = CNPJ do fornecedor;
   - **item de pedido:** do mesmo fornecedor e unidade, numa situação que recebe, sem passar do saldo pendente (`purchase.over_received`); **o pedido passa a `partially_received` ou `received`**;
   - **conversão:** doses = quantidade × doses por unidade comercial, e a soma dos lotes = doses (`stock.conversion_invalid`);
   - **lote:** lote existente com outra validade → `stock.lot_mismatch`; validade passada → `validation_failed`; menos de 30 dias sem confirmação → `stock.short_expiry_unconfirmed`;
   - **entrada já bloqueada** quando:
     - chega fora da faixa da apresentação (`arrival_temperature`);
     - o fornecedor está com a licença bloqueando (`quarantine`);
     - o lote está em recolhimento ativo (`recall`);
   - **custos:** custo e custo por dose pelas funções do contrato; total da nota = soma dos custos de aquisição ± R$ 0,05 (`stock.invoice_total_mismatch`), conferido **só quando não há recusas**;
   - **variação de preço:** custo por dose comparado ao preço do pedido por dose.
2. **Estorno:**
   - possível só se cada lote ainda tem as doses que entraram (disponível + os bloqueios criados pelo próprio recebimento), senão `stock.receipt_not_reversible`;
   - a aprovação gera `reversal` e marca o recebimento como estornado, liberando a chave da nota.
3. **Devolução:** a aprovação gera `return_to_supplier`, do disponível ou do bloqueio indicado.
4. **Saldo inicial:** a aprovação cria ou reaproveita os lotes e gera `opening`.
5. **Correção de validade:** a aprovação muda a validade do lote.
6. **Pedidos do estoque:** decide outra pessoa com `stock.adjust` na unidade (`stock.self_approval`); decidido não muda (`stock.request_decided`).
7. **Perda:**
   - limite de 10 doses por lote × unidade × dia (fuso da unidade), somando perdas, devoluções e estornos já lançados no dia;
   - acima: pedido `loss` + bloqueio `pending_loss`, e a aprovação descarta do bloqueio;
   - descarte de um bloqueio exige a permissão da origem (`STOCK_BLOCK_RELEASE_PERMISSION`).
8. **Bloqueio:**
   - criação manual ou por excursão;
   - liberação pela permissão da origem (`stock.block_origin_forbidden`);
   - lote vencido não libera (`stock.lot_expired`);
   - bloquear mais do que o disponível → `stock.insufficient_available`.
9. **Recolhimento:**
   - ao registrar, bloqueia o lote (mesma vacina ou fabricante + número) em todas as unidades, e as entradas futuras já entram bloqueadas;
   - ao encerrar, libera os bloqueios do recolhimento dos lotes não vencidos (os vencidos continuam para descarte).
10. **Inventário:**
    - um em andamento por unidade;
    - a contagem grava o esperado **no instante** (saldo físico do lote naquele momento);
    - aberto: esperado e diferença nulos;
    - a aprovação, por quem tem `stock.adjust` e não contou nenhuma linha, gera `adjust_in`/`adjust_out` pela diferença.
11. **Mínimo:** abaixo do mínimo = disponível < mínimo.
12. **Alertas:** os tipos de `STOCK_ALERT_KINDS`, filtrados pelas permissões (licença só com `suppliers.read`).
13. **Cadeia de frio:**
    - faixa trava na primeira leitura (`stock.equipment_locked`);
    - leitura fora da janela de 24 h ou no futuro → `stock.reading_out_of_window`;
    - `outOfRange` calculado com a faixa do equipamento copiada na leitura;
    - correção aponta a leitura errada, que fica com `correctedById`;
    - `readingLate`: sem leitura nas últimas 12 h (provisório até o responsável técnico definir os horários).
- **Sementes sintéticas:**
  - lotes em várias situações: a vencer em 20, 45 e 80 dias, vencido com saldo, em recolhimento, bloqueado por temperatura e com perda pendente;
  - um recebimento com pedido e um sem pedido;
  - um inventário aberto em outra unidade;
  - dois equipamentos, um com leitura fora da faixa e um atrasado.
- **Perfis:** os de `src/mocks/session.ts` (inclusive o Financeiro). Ajuste só o necessário, pela tabela 2.3.
- **Controles de teste:** latência, reset e relógio.
- **README** dos mocks atualizado.

## 4. Testes

Rode e cole o resumo no relatório:

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"
WEB_PORT=3209 pnpm --filter @sl/web test:e2e   # se o sandbox bloquear, registre
```

- **Vitest** (`tests/stock/**`):
  - cada regra da seção 3 no mock, inclusive saldo = soma dos movimentos depois de cada operação e cada dose bloqueada num bloqueio;
  - cada tela com e sem permissão;
  - o recebimento pré-preenchido a partir de um XML sintético (use o formato dos testes de `tests/lib/read-nfe-xml.test.ts`);
  - os erros `stock.*` no campo certo;
  - a contagem cega (o esperado nunca aparece enquanto aberto);
  - o controle duplo;
  - o resultado `pending_approval` da perda;
  - a cadeia de frio (trava, janela, correção, fora da faixa).
- **Playwright** (`e2e/stock*.spec.ts`), com axe nos temas claro e escuro e larguras de 375, 768 e 1440 px:
  - receber uma nota com dois lotes;
  - registrar perda acima do limite e aprová-la com outro perfil;
  - bloquear e liberar;
  - inventário cego até a aprovação;
  - registrar uma leitura fora da faixa e bloquear por excursão.
  - **No helper do axe,** use o mesmo padrão de `e2e/supplies.spec.ts`: `toPass` com espera de animações.

## 5. Arquivos

**Permitidos:** exatamente os de `.ai/scope/T-0009.json`.

**Proibidos:** todo o resto. Em especial:
- as fachadas;
- `src/lib/**` (inclusive a leitura do XML);
- `components/ui` e `components/ds`;
- `e2e/support/**` e `e2e/*-real.spec.ts`;
- `packages/**` e `apps/api/**`.

Se precisar de algo fora do escopo, registre como solicitação no relatório.

Sem dependências novas, sem rede e sem commits.

## 6. Relatório — `.ai/handoffs/T-0009-codex.md`

Mesmo formato da T-0008: resumo, arquivos, o que foi feito por item da seção 2, resultado de cada comando, desvios e solicitações ao Claude, riscos.

## 7. Critérios de aceite

- As telas da seção 2 funcionam sobre o mock, com as regras da seção 3.
- O saldo é sempre a soma do livro-razão no mock.
- Permissões respeitadas e explicadas.
- Contagem cega.
- Nenhum XML guardado ou enviado.
- Dinheiro sem ponto flutuante.
- Lint, tipos, testes e prettier verdes; E2E com axe escrito (o Claude roda fora do sandbox).
- Nenhum arquivo fora do escopo.
