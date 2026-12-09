# T-0081 — Quarentena, avaliação técnica e rede de frio

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0081.json`. **Outra tarefa do Codex (T-0082: perdas, descartes, arquivos, rastreio do
  lote, relatório do recolhimento e a navegação do estoque) corre ao mesmo tempo**: não toque em
  `features/stock/shared.tsx`, `features/stock/sanitary/**`, `features/stock/attachments/**`,
  `features/stock/center/lots.tsx` nem `features/purchases/**`.
- **Contratos 0.54.0.** Leia `packages/contracts/src/stock-sanitary.ts` e as partes novas de `stock.ts` (procure por
  `0.54.0`); importe de `@sl/contracts`, não edite. O teste `stock-sanitary.test.ts` mostra as regras dos formulários.
- Leia a seção "Decisão (etapa 4: gestão sanitária…)" de `.ai/decisions/ADR-0045-central-inteligente-do-estoque.md`
  (itens 1 a 4) e a entrada 0.54.0 de `.ai/contracts/CHANGELOG.md`.

## O pedido

O proprietário aprovou a etapa 4 do estoque em 09/12/2026: gestão sanitária. O princípio é **bloquear é fácil e liberar
é difícil**: quem está no estoque põe em quarentena na hora; só o profissional autorizado (`stock.quality.release`)
libera, com a **avaliação técnica** registrada. O pedido diz, com estas palavras:
- "O sistema não deverá determinar automaticamente que uma vacina permanece adequada para aplicação após uma ocorrência
  de conservação." A tela nunca sugere liberar, nunca pré-marca "liberar" e nunca diz que a dose "está boa".
- "Não apresentar monitoramento em tempo real se não houver sensor ou integração efetivamente disponível." A cadeia de
  frio é de **registro manual**: diga isso e mostre a data e a hora da última medição.
- "Restringir a identificação dos pacientes aos profissionais e usuários devidamente autorizados." O nome da pessoa só
  aparece quando a API manda (vem `null` sem `patients.read`).
- Nada de botão que não faz nada, indicador fictício ou integração simulada.

**Tudo vem da API** pela fachada (o mock responde nos testes).

## O que já está pronto (do Claude)

### Fachada `useStock().stock` (`features/stock/data.ts`)

- **`createBlock(input: C.StockBlockCreateRequest)`** aceita agora `origin: 'quarantine'` com `quarantineReason`
  (`C.STOCK_QUARANTINE_REASONS`, rótulos `C.STOCK_QUARANTINE_REASON_LABELS`; "Outro" pede o texto em `reason`) e, se
  houver, `equipmentId` e `readingId`. Quem cria: `stock.block` **ou** `stock.quality.release` na unidade.
- **`StockBlock`** ganhou `quarantineReason`, `equipmentId`, `readingId`, `awaitingEvaluation` (as origens
  `C.STOCK_EVALUATED_BLOCK_ORIGINS` — quarentena, temperatura na chegada, excursão — terminam só pela avaliação) e
  `affectedAppointments` (quantos agendamentos perderam a reserva).
- **`releaseBlock`** e **`recordLoss`** com um bloqueio dessas origens respondem `409 stock.evaluation_required`: na
  tela, essas origens **não** mostram "Liberar" nem "Descartar" simples; mostram "Avaliar" (só com
  `stock.quality.release`) e o selo "Aguardando avaliação técnica".
- **`blockDetail(id)`** → `C.StockBlockDetail`: o bloqueio, as `evaluations` (decisão, doses, justificativa,
  documento, motivo da perda, pedido de perda quando passou de 10 doses, quem e quando), os `appointments` afetados
  (data e hora, situação, vacina, `patientName` ou `null`, `nowReserved` = o lote em que ganhou outra reserva, ou `null`
  = "sem dose"), `equipmentName` e `canEvaluate`.
- **`evaluateBlock(id, input: C.StockBlockEvaluationRequest)`** → `C.StockBlockEvaluationResult` (`evaluation`,
  `block` atualizado, `loss` no descarte). Erros: `access.forbidden`, `stock.insufficient_available` (doses acima do que
  resta), `stock.lot_expired` (liberar lote vencido), `stock.lot_recalled` (liberar lote em recolhimento),
  `validation_failed` por campo. Descartar acima de 10 doses no dia vira pedido de perda (`loss.outcome ===
  'pending_approval'`): diga que a perda espera aprovação em "Aprovações".
- **`alerts`**: os tipos novos `quarantine_awaiting_evaluation` (crítico, entidade `stock_block`) e
  `equipment_service_due` (manutenção ou calibração vencida, entidade `cold_equipment`).

### Fachada da cadeia de frio (`features/stock/cold-chain-data.ts`)

- **`ColdEquipment`** ganhou o cadastro completo, opcional: `manufacturer`, `model`, `serialNumber`, `capacityLiters`
  (texto, como "280" ou "280.5"), `location`, `installedOn`, `technicalResponsible`, `backupPower`
  (`C.COLD_EQUIPMENT_BACKUP_POWER_LABELS`), `contingencyPlan`; e `nextCalibrationOn`, `nextMaintenanceOn`,
  `calibrationDue`, `maintenanceDue`, `lotsStored` e `monitoring: 'manual'`. `createEquipment` e `updateEquipment`
  aceitam os campos do cadastro (vazio no formulário vira `null`).
- **`events(equipmentId, query)`** → `C.ColdEquipmentEventPage` (cursor; filtro `kind`) e **`recordEvent(equipmentId,
  input: C.ColdEquipmentEventCreateRequest)`** → `C.ColdEquipmentEvent` (`stock.temperature.record`; só inclusão: o
  registro errado fica e a correção é outra ocorrência). Tipos e rótulos: `C.COLD_EQUIPMENT_EVENT_KINDS`,
  `C.COLD_EQUIPMENT_EVENT_KIND_LABELS`; `nextDueOn` só em `C.COLD_EQUIPMENT_EVENT_KINDS_WITH_DUE`. Início até
  `C.COLD_EQUIPMENT_EVENT_MAX_DELAY_DAYS` (30) dias antes e nunca no futuro: `422 stock.event_out_of_window`.
- **`equipmentLots(equipmentId)`** → `C.ColdEquipmentLotList` (lotes guardados no equipamento, com físico, disponível,
  bloqueado, vencido e a origem do vínculo) e, na fachada do estoque, **`setLotLocation({ unitId, lotId, equipmentId
  })`** (`stock.temperature.record`).

## O que fazer

### 1. Bloqueios e quarentena (`features/stock/operations.tsx`, componentes novos em `features/stock/quality/`)

- **Pôr em quarentena:** na tela de bloqueios, a ação "Pôr em quarentena" (com `stock.block` ou
  `stock.quality.release`): lote, doses, motivo da quarentena (lista do contrato; "Outro" pede descrição) e observação.
  O bloqueio manual continua como está.
- **Lista:** origem com rótulo, motivo da quarentena, doses iniciais e restantes, "Aguardando avaliação técnica" (selo
  com texto) e "N agendamentos afetados". Cada linha leva ao detalhe (`/estoque/bloqueios/[id]`). Nas origens que pedem
  avaliação, sem "Liberar" e sem "Descartar" simples.
- **Recolhimentos:** na lista de recolhimentos, um link "Relatório" para `/estoque/recolhimentos/[id]/relatorio` (a
  página é da T-0082; o link vai só para quem lê o estoque).

### 2. Detalhe do bloqueio e avaliação técnica (`/estoque/bloqueios/[id]`)

- Cabeçalho: lote, vacina, unidade, origem, motivo, equipamento (quando houver), doses e situação.
- **Agendamentos afetados:** data e hora, situação, vacina, pessoa (o nome **só** quando vier; senão "—" com "sem
  permissão para ver o nome") e "Reservado no lote X" ou "Sem dose reservada" (destaque de atenção).
- **Histórico das avaliações:** decisão, doses, justificativa, documento, motivo da perda, quem e quando.
- **Avaliar** (só com `canEvaluate`): decisão **sem padrão marcado** (o usuário escolhe "Liberar para uso" ou
  "Descartar"); doses (até as restantes); justificativa (10 a 2.000 caracteres); "Documento que sustenta a decisão"
  (laudo, parecer do fabricante, estudo de estabilidade); no descarte, o motivo da perda (`C.STOCK_LOSS_REASONS` com os
  rótulos). Antes de liberar, uma confirmação com o texto: "A liberação é uma decisão técnica sua, registrada com a sua
  justificativa. O sistema não avalia a dose." Mostre os erros por campo e os problemas acima com texto claro.
- Os arquivos da avaliação entram depois (o componente de arquivos é da T-0082); não crie upload aqui.

### 3. Rede de frio (`features/stock/cold-chain.tsx`; componentes novos em `features/stock/cold-chain/`)

- **Cadastro do equipamento:** os campos novos no formulário de criar e editar (todos opcionais), e o resumo no detalhe.
- **Registro manual:** no equipamento, "Registro manual — última medição em dd/mm/aaaa hh:mm" (ou "sem medição"). Nada
  de "ao vivo", "tempo real" ou indicador animado.
- **Próximas datas:** manutenção e calibração (da API), com o selo "Vencida" quando `maintenanceDue`/`calibrationDue`.
- **Ocorrências:** lista paginada (cursor, filtro por tipo) e "Registrar ocorrência": tipo, início, fim (opcional),
  descrição, próxima data (só manutenção e calibração) e referência (certificado ou ordem de serviço). Avise que a
  ocorrência não se apaga.
- **Lotes no equipamento:** a lista de `equipmentLots` e "Guardar lote neste equipamento" (lote com saldo da unidade).
- **Gráfico das leituras** do período (atual, mínima e máxima, com a faixa do equipamento), com Recharts e `ChartCard`
  como na central do estoque, e a tabela equivalente.
- **Leitura fora da faixa:** a tela já oferece o bloqueio; agora, ao registrar uma leitura fora da faixa, ofereça "Pôr
  em quarentena os lotes deste equipamento", com os lotes do equipamento **já marcados** e as doses livres de cada um;
  a pessoa revisa e confirma. Cria um bloqueio por lote com `origin: 'temperature_excursion'`, `equipmentId` e
  `readingId`. Nunca cria sem a confirmação.

### 4. Alertas (`features/stock/center/alert-href.ts`)

O tipo de entidade novo `stock_block` leva ao detalhe do bloqueio (`/estoque/bloqueios/[id]`). Hoje esse arquivo não
compila por isso; corrija.

## Estados, permissões e formatação

- **Carregando:** esqueleto. **Erro:** `ErrorState` com "Tentar de novo". **Sem permissão:** a mensagem da página.
- Datas dd/mm/aaaa e hora hh:mm no fuso da unidade; temperatura com `temperatureLabel`; doses com `doseLabel`.
- **Dados pessoais:** nada em URL, `console` ou storage. O nome da pessoa só como a API manda.

## Acessibilidade e responsividade

- Teclado em tudo; selos com texto; diálogos com foco preso e Esc; gráfico com a tabela equivalente.
- **375, 768 e 1440 px sem rolagem lateral da página.** Tabelas rolam no próprio contêiner (`tabIndex=0` e rótulo) ou
  viram cartões no celular. Claro e escuro.

## Arquivos

- **Permitidos:** os de `.ai/scope/T-0081.json` (`allowed`).
- **Proibidos:** as fachadas, a navegação (`shared.tsx`), `sanitary/**`, `attachments/**`, `center/lots.tsx`, compras,
  vendas, agenda, os mocks, `src/lib`, `src/test`, `components/ui`, `public`, `e2e`, `tests/api`, os testes de mock e
  `packages`.
- Se precisar de algo da API ou do mock, escreva em "Pedidos ao Claude" no handoff e siga com o que existe.

## Testes

Testes de tela (com o mock da fachada) em `tests/stock/quality-*.test.tsx` e `tests/stock/cold-chain-*.test.tsx`; ajuste
os testes de tela existentes que você quebrar (`screens.test.tsx`, `record-actions.test.tsx`,
`final-review-screens.test.tsx`, `owner-decisions-screens.test.tsx`) sem enfraquecê-los. Cubra pelo menos:
- pôr em quarentena (motivo obrigatório; "Outro" com descrição) e a lista com o selo e sem "Liberar";
- o detalhe: agendamentos com e sem o nome, "sem dose", o histórico;
- avaliar: sem decisão marcada, a confirmação da liberação, o descarte com motivo, o pedido de perda acima de 10 doses,
  os erros `stock.lot_expired`, `stock.lot_recalled` e `stock.insufficient_available`, e o perfil sem
  `stock.quality.release` (sem o botão);
- a cadeia de frio: o cadastro novo, "Registro manual" sem "tempo real", a ocorrência (janela de 30 dias, próxima data só
  em manutenção e calibração), os lotes no equipamento, o gráfico com a tabela e a quarentena dos lotes depois da
  leitura fora da faixa (só com a confirmação);
- o link do alerta `stock_block`.

Os testes ponta a ponta (`e2e/**`) são do Claude.

## Verificação (rode e cole a saída no handoff)

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check apps/web
```

## Entrega

Escreva `.ai/handoffs/T-0081-codex.md` com:
- o que mudou, por arquivo (e os arquivos novos);
- como a tela evita sugerir a liberação e o "tempo real";
- a saída da verificação;
- "Pedidos ao Claude" e dúvidas, se houver.
