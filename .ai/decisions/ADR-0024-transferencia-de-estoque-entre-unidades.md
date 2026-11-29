# ADR-0024 — Transferência de estoque entre unidades (M10a)

- **Status:** aceito (29/11/2026, Fase B do M10; decisões M10-1, M10-4 e M10-6 do proprietário). O número pode mudar na junção, se outra sessão tiver usado o 0024.
- **Contexto:**
  - o razão de estoque (ADR-0010) já tem `transfer_out` (−) e `transfer_in` (+), sem fluxo que os use;
  - o saldo é por unidade × lote, e o lote é da rede: a dose transferida continua no mesmo lote, com a validade e o custo do recebimento original;
  - o proprietário decidiu a conferência cega no recebimento (M10-1), o fluxo entre CNPJs já (M10-4) e a chave da NF-e de transferência obrigatória entre CNPJs (M10-6).

## Decisão

1. **Em trânsito sem coluna nova no saldo:**
   - o envio lança `transfer_out` na origem, pela `stock_post` (a porta única continua única);
   - enquanto a caixa viaja, a dose não está no saldo de nenhuma unidade: está nas linhas da transferência (`stock_transfer_lines.doses_sent`);
   - o recebimento lança `transfer_in` no destino, só do que foi contado.
2. **Ligação com o razão sem coluna nova:** `stock_transfer_movements` aponta cada movimento da transferência (como `appointment_reservations` no ADR-0018), com o papel dele: `dispatch`, `receipt`, `found`, `returned`, `cancel_return`, `block`. A assinatura da `stock_post` não muda.
3. **Situações** (`stock_transfers.status`), com as transições conferidas por gatilho no banco:
   - `requested` → `in_transit` (a origem envia), `rejected` (a origem recusa) ou `cancelled` (o destino desiste);
   - `in_transit` → `received`, `discrepancy` ou `cancelled` (a origem cancela e as doses voltam, com `transfer_in` na origem);
   - `discrepancy` → `resolved`;
   - o envio direto, sem pedido, já nasce `in_transit`.
4. **Conferência cega:**
   - quem recebe vê a vacina, o lote e a validade de cada linha, sem a quantidade enviada;
   - a resposta da API esconde `dosesSent` enquanto a transferência está em trânsito, para quem pode receber no destino e não foi quem enviou;
   - quem enviou não recebe; quem enviou ou recebeu não resolve a diferença (gatilho no banco).
5. **Diferença:** a linha contada abaixo do enviado deixa a transferência em `discrepancy`. Outra pessoa, com `stock.transfer.resolve`, escolhe para cada linha:
   - `lost`, perda em trânsito: fica registrada na linha e na auditoria, **sem movimento no razão**, porque as doses já saíram da origem no envio. O relatório de transferências mostra a perda em trânsito à parte das perdas do M04;
   - `found`, encontrada no destino: `transfer_in` da diferença no destino;
   - `returned`, ficou na origem: `transfer_in` da diferença na origem.
6. **Vencida em trânsito:** a `stock_post` recusa `transfer_in` de lote vencido (vencido nunca volta ao disponível). O lote que venceu na viagem entra na conferência com zero recebido e só aceita `lost`. Para isso quase nunca acontecer, o envio recusa lote que vence em menos de 2 dias, no fuso da origem.
7. **Temperatura:**
   - a caixa só sai entre 2,0 °C e 8,0 °C (a faixa da rede de frio, conferida pelo RT);
   - na chegada fora da faixa, o recebimento dá a entrada e já bloqueia as doses de cada lote com a origem `arrival_temperature` do M04. A liberação continua com `stock.quality.release`, e a perda segue o fluxo dos bloqueios.
8. **Entre CNPJs:** a transferência guarda o CNPJ da origem e o do destino.
   - Se forem diferentes, o envio exige a chave da NF-e de transferência (44 dígitos, emitida fora do sistema), conferida também por CHECK.
   - O custo do lote viaja com ele e alimenta o acerto mensal da M10c.
9. **Permissões novas**, pela regra do papel (códigos novos, sem `ROLE_RULE_ROLLOUTS`):
   - `stock.transfer` (Gerente e Aplicador): enviar, receber e cancelar o envio;
   - `stock.transfer.request` (Gerente): pedir, recusar e desistir do pedido;
   - `stock.transfer.resolve` (Gerente, sensível): resolver a diferença.

   A unidade de cada passo é conferida no vínculo: enviar e recusar na origem, pedir e receber no destino. A leitura pede `stock.read` numa das duas unidades.
10. **Concorrência:** a linha da transferência fica travada (`FOR UPDATE`) em cada passo, com `version` para a resposta 409 e `Idempotency-Key` no envio e no recebimento. Os lançamentos seguem a ordem global por lote e unidade do ADR-0010.

## Alternativas descartadas

- **Bloquear as doses na origem durante a viagem:** a origem ficaria com doses que não tem, e o inventário cego dela acusaria a diferença.
- **Unidade "em trânsito" de mentira:** sujaria o cadastro de unidades e as permissões.
- **Perda em trânsito como `transfer_in` + `loss` no destino:** o destino registraria doses que nunca chegaram, e o lote vencido nem entraria.

## Consequências

- A conferência do razão continua valendo por unidade × lote. A soma da rede fecha com o que está em trânsito e as perdas em trânsito (`stock_transfer_divergences()` confere as linhas com os movimentos ligados).
- O relatório de estoque já soma as transferências. A perda em trânsito aparece no relatório próprio das transferências.
