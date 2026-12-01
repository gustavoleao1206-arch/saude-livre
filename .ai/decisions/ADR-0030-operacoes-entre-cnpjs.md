# ADR-0030 — Operações entre CNPJs da mesma rede (M10c)

- **Status:** aceito (01/12/2026, Fase B do M10c; decisões M10-4 a M10-7 do proprietário). O número é provisório: o 0026 é do M15, o 0027 está nas branches do M13 (exportação contábil) e do M15 (exportação da rede), e o 0028 e o 0029 estão na worktree do M15. Confira na junção.
- **Contexto:**
  - o M10a (ADR-0024) já transfere estoque entre unidades e, entre CNPJs, exige a chave da NF-e de transferência;
  - o M10b deixa a dose avulsa valer em qualquer unidade do **mesmo** CNPJ; em outro CNPJ, a recusa é `dose.other_entity`;
  - o proprietário decidiu construir já o fluxo entre CNPJs (M10-4), com o repasse pelo custo do lote mais uma taxa fixa por dose (M10-5), a chave da NF-e obrigatória (M10-6) e títulos no fim do mês pelo saldo líquido (M10-7);
  - o contador confere antes do uso real. Até lá, a chave da rede fica desligada (seção 3.5 da análise);
  - a rede real tem um CNPJ só. Os CNPJs diferentes existem só na demonstração e nos testes.

## Decisão

1. **Chave da rede** (`intercompany_settings.cross_entity_enabled`, desligada por padrão):
   - uma linha por rede, criada na primeira gravação. Sem a linha, vale "desligada" e taxa zero;
   - **desligada:** tudo continua como no M10a e no M10b. A dose de outro CNPJ é recusada (`dose.other_entity`), e a transferência entre CNPJs também (`stock.transfer_other_entity`). Ver a pergunta Q4;
   - **ligada:** a dose avulsa vale em qualquer unidade da rede, e a de pacote nas unidades que a versão autoriza, de qualquer CNPJ. A mesma regra está na `doseUseAt()`, na lista de doses da pessoa (`dosesUsableAt()`) e na guarda do banco da dose do agendamento;
   - o pagamento continua só no mesmo CNPJ (M10-3);
   - quem liga e desliga: o Administrador (`admin.settings.manage`, de rede). A taxa é do Financeiro (`finance.settings.manage`, de rede). As duas mudanças vão para a auditoria.
2. **Razão do acerto** (`intercompany_entries`), só de inclusão, como os outros razões:
   - **dose:** cada aplicação numa unidade de outro CNPJ lança um repasse. Quem vendeu (o CNPJ da venda) deve a quem aplicou. O valor é o custo do lote por dose (a média ponderada pelos recebimentos, a mesma do painel e dos relatórios; lote sem custo entra a zero) mais a taxa da rede **na hora da aplicação**. Mudar a taxa não muda o que já foi lançado;
   - **transferência:** cada entrada no destino de uma transferência entre CNPJs (o recebimento e a "encontrada") lança o custo das doses. O destino deve à origem. A perda em trânsito e o que "ficou na origem" não lançam nada. Ver a pergunta Q1;
   - **estorno:** o estorno da aplicação lança a linha contrária (doses e valor negativos, a mesma taxa e o mesmo custo), uma vez só (`UNIQUE (reverses_entry_id)`). Nunca há UPDATE nem DELETE;
   - **mês de competência:** o mês do fato no fuso da unidade onde ele aconteceu (a que aplicou ou a que recebeu). O estorno entra no mês em que foi feito. O mês já fechado não reabre: o estorno de novembro feito em dezembro entra no acerto de dezembro;
   - **uma linha por movimento do razão de estoque** (`UNIQUE (stock_movement_id)`). Com isso, a mesma dose ou a mesma entrada não gera dois repasses, mesmo com o pedido repetido;
   - **guarda no banco** (`intercompany_entries_guard`): confere a ligação com a aplicação, ou com a linha e o movimento da transferência, além das partes (CNPJ e unidade de quem deve e de quem recebe), das doses, do mês e do espelho do estorno. A fórmula do valor fica num CHECK: `round(doses × custo, 2) + doses × taxa`.
3. **Fechamento mensal** (`intercompany_closings`, `intercompany_closing_pairs` e `intercompany_closing_entries`):
   - fecha um mês já encerrado em todos os fusos das unidades, com o vencimento informado por quem fecha;
   - junta as linhas em aberto até aquele mês, inclusive as de meses anteriores que ficaram sem fechamento;
   - para cada **par de CNPJs**, faz o saldo líquido. Com saldo, gera dois títulos no M06 (origem `intercompany`): um **a pagar** no CNPJ devedor e um **a receber** no credor, cada um com o outro CNPJ como contraparte (`counterparty_kind = 'legal_entity'`). Saldo zero não gera título, mas as linhas ficam ligadas ao fechamento;
   - o título a pagar nasce "a conferir", com a categoria do sistema "Acerto entre CNPJs (a pagar)", e passa pela conferência e pela **aprovação de outra pessoa**, como as notas de vacina (decisão 12 do M06). O título a receber nasce "em aberto", na categoria "Acerto entre CNPJs (a receber)". A baixa dos dois é a do M06, pelo Financeiro de rede;
   - os títulos do acerto não se editam nem se cancelam pelo M06: só pelo estorno do fechamento;
   - os títulos entram na unidade mais antiga de cada CNPJ (pergunta Q2);
   - **um fechamento valendo por mês** (índice único parcial). As linhas se ligam ao fechamento por uma tabela só de inclusão, e a guarda recusa a linha já ligada a outro fechamento valendo;
   - **estorno do fechamento:** só sem baixa nos títulos, por outra pessoa com `finance.approve`, com motivo. Cancela os títulos, marca o fechamento como estornado, e as linhas voltam a ficar em aberto para o próximo fechamento. As ligações antigas ficam (histórico).
4. **Chave da NF-e de transferência** (complemento do ADR-0024, item 8):
   - o dígito verificador já era conferido no contrato (`NfeAccessKeySchema`, como no recebimento do M04). Agora também no banco: a função `nfe_access_key_valid()`, num CHECK de `stock_transfers.nfe_key`;
   - o CNPJ do emitente na chave (posições 7 a 20) é o CNPJ da origem, que emite a nota de transferência (`stock.transfer_nfe_issuer_mismatch`, e de novo no gatilho `stock_transfers_nfe_check`);
   - a mesma chave não serve a duas transferências que não foram canceladas (índice único parcial; `stock.transfer_nfe_duplicate`);
   - o recebimento cego **não** lê o XML da nota: o XML traz as quantidades, e a conferência cega (M10-1) as esconde de quem conta.
5. **Leituras** (todas de rede, sem nome de pessoa):
   - o extrato das linhas, com o mês, o tipo, os CNPJs e as unidades, a vacina, o lote, as doses, o custo, a taxa, o valor e o fechamento. Da dose, mostra as unidades da venda e da aplicação, sem a venda, a pessoa ou a aplicação. Da transferência, o número dela;
   - a prévia do fechamento: o saldo de cada par em aberto até o mês e se o mês já pode fechar;
   - os fechamentos, com os pares, os títulos e as linhas.
   Ler pede `finance.read` de rede (o Administrador, o Financeiro e o Auditor).
6. **Permissão nova** `finance.intercompany.close` (módulo `finance`, sensível, só de rede): fechar o mês. Pela regra do papel, vai ao Administrador e ao Financeiro, sem `ROLE_RULE_ROLLOUTS`, porque o código é novo. Estornar o fechamento pede `finance.approve` (de rede). Ver a pergunta Q3.
7. **Concorrência e idempotência:**
   - o fechamento e o estorno do fechamento correm sob uma trava por rede (`pg_advisory_xact_lock`), com `Idempotency-Key` obrigatória e `version` no estorno;
   - a configuração da rede é lida com `FOR SHARE` na aplicação e no recebimento (a taxa não muda no meio do lançamento) e gravada com `FOR UPDATE` e `version`;
   - o repasse da dose e o da transferência entram na mesma transação da aplicação, do recebimento e da resolução, que já têm a trava de linha e a `Idempotency-Key`.
8. **Conferência:** `intercompany_divergences()` (SECURITY INVOKER, só o tenant da sessão) lista:
   - a aplicação em outro CNPJ sem o repasse, ou estornada sem o estorno do repasse;
   - a entrada de transferência entre CNPJs sem a linha;
   - o fechamento valendo cujo par não fecha com as linhas ligadas, ou com título cancelado.
   Os testes exigem a lista vazia.

## Alternativas descartadas

- **Repasse calculado só no fechamento, sem razão próprio:** o custo do lote e a taxa mudam com o tempo. O lançamento na hora congela os dois e deixa o extrato igual ao que foi fechado.
- **Título por dose ou por transferência:** milhares de títulos por mês e nenhum saldo líquido (contraria a M10-7).
- **Marcar a linha do razão como "fechada" (UPDATE):** quebraria a regra do razão só de inclusão. A tabela de ligação faz o mesmo sem alterar a linha.
- **Ler o XML no recebimento da transferência:** mostraria as quantidades na conferência cega.
- **Compensar entre três ou mais CNPJs:** cada par fecha o próprio saldo. A compensação em cadeia exige a palavra do contador.

## Consequências

- Os títulos do acerto entram no a receber e no a pagar de cada CNPJ e no fluxo de caixa do M06. O painel gerencial (C-24) ainda não os conta: ele lê só os títulos manuais, fixos e já pagos. Na rede inteira o acerto se anula; por CNPJ, entra como receita de um e despesa do outro. Fica como passo seguinte, combinado com a sessão do painel.
- O relatório "Doses entre unidades" (M10b, com a sessão do M12) pode ler o razão do acerto para mostrar o repasse.
- Antes do uso real: a palavra do contador (o documento fiscal do acerto, P10) e o acordo entre os CNPJs (seção 5 da análise, controladores em conjunto). Só depois o Administrador liga a chave.
- As perguntas Q1 a Q4 (seção 9.3 da análise) seguem a recomendação até a resposta do proprietário. Cada uma muda um ponto só do código.
