# Etapa 7 — M10 Gestão multiunidade (Fase A, análise)

> **Situação:** análise feita em 29/11/2026, a pedido do proprietário ("Inicie os módulos não iniciados").
>
> **Origem:** quatro módulos deixaram regras para cá:
> - **M04:** o razão de estoque já tem os tipos `transfer_out` e `transfer_in`, sem o fluxo que os usa;
> - **M05/M06, decisão 5:** receber em outra unidade, aplicar em outra unidade, repasse e transferência entre CNPJs;
> - **M07 e M08:** dose avulsa agendada e aplicada só na unidade da venda;
> - **M09, Q1:** o pacote já vale nas unidades autorizadas **do mesmo CNPJ**; entre CNPJs, só depois do acerto deste módulo.
>
> **Decisões M10-1 a M10-7 respondidas pelo proprietário em 29/11/2026** (seção 8.1). M10-1 a M10-3 e M10-5 a M10-7 como recomendadas; na M10-4 ele escolheu **construir já** o fluxo entre CNPJs. A Fase B começa pela seção 9.
>
> **M10c** (01/12/2026): Fase B e backend na seção 9.3 (ADR-0030), com as perguntas Q1 a Q4 para o proprietário.

## 1. Objetivo

Fazer as unidades da rede trabalharem juntas:
- mover vacinas de uma unidade para outra, com a cadeia de frio e a conferência;
- deixar a pessoa tomar e pagar em qualquer unidade;
- mostrar o resultado de cada unidade sem perder de vista quem vendeu, quem recebeu e quem aplicou.

## 2. O que já existe

| Peça | Onde | Situação |
|---|---|---|
| Rede → CNPJ → unidade | M01 (`tenants`, `legal_entities`, `units`) | Pronto. Cada unidade pertence a um CNPJ |
| Cadastro único de pessoas | M02, decisão 1 | Pronto. A pessoa é achada em qualquer unidade |
| Saldo por unidade e lote | M04 (`stock_balances`: unidade × lote; o lote é da rede) | Pronto. O lote não muda de id ao mudar de unidade |
| Tipos de movimento da transferência | M04 (`transfer_out` −, `transfer_in` +; o relatório de estoque já os soma) | Prontos, **sem rota nem fluxo** |
| Custo do lote | M04 (`unitCostPerDose` do recebimento) | Pronto. Serve para valorar a transferência |
| Três unidades da venda | M05 2.4.13 (`sales.unit_id`, `sale_payments.unit_id`, `dose_entitlements.application_unit_id`) | Pronto. O recebimento é sempre na unidade da venda |
| Pacote entre unidades do mesmo CNPJ | M09 Q1 e C-25 (`doseUseAt()`, `vaccine_package_versions.unit_ids`) | Pronto. Aplica e agenda nas unidades autorizadas |
| Dose avulsa | `doseUseAt()` | Só na unidade da venda |
| Transferência de dinheiro | M06 (entre contas do mesmo CNPJ) | Pronta. Entre CNPJs é proibida (decisão 5) |
| Comparativo entre unidades | M12, REL-14 | Em construção na sessão do M12. Fica lá |

**A rede real** (sl_real) tem **um CNPJ** (CCA Serviços de Saúde) e **duas unidades** (Serraria e Ponta Verde). Por isso tudo o que o Luis precisa agora acontece dentro do mesmo CNPJ. As unidades de outro CNPJ só existem na demonstração (SSA e FOR).

## 3. Escopo proposto

### 3.1 Transferência de estoque entre unidades (M10a)

1. **Pedido (opcional):** o Gerente da unidade de destino pede vacinas e quantidades. A origem aceita, ajusta ou recusa.
2. **Envio:** a origem escolhe os lotes, com o FEFO sugerido.
   - Só sai o disponível: saldo menos reservado e bloqueado.
   - Não sai lote vencido, bloqueado nem recolhido. Lote que vence em menos de 30 dias sai com aviso.
   - Grava a temperatura da caixa térmica na saída e quem despachou.
   - O razão lança `transfer_out` na origem. O saldo fica **em trânsito**, visível às duas unidades e no estoque da rede.
3. **Recebimento:** a unidade de destino confere cada lote e grava a temperatura na chegada.
   - O razão lança `transfer_in` no destino. O lote continua o mesmo, com a validade e o custo do recebimento original.
   - **Temperatura fora de 2 °C a 8 °C:** os lotes entram **bloqueados** (o bloqueio do M04), até o RT liberar ou registrar a perda.
   - **Chegou menos:** a diferença vira perda em trânsito, aprovada por outra pessoa (o controle duplo das perdas). **Chegou mais:** recusado.
4. **Cancelamento:** antes do recebimento, a origem cancela e o estoque volta (estorno, nunca apagado).
5. **Regras de banco:** transação única por passo, trava de linha no saldo, `Idempotency-Key` no envio e no recebimento. Quem despacha não confirma o recebimento.

### 3.2 Dose avulsa agendada e aplicada em outra unidade (M10b)

- A dose avulsa já paga passa a valer em **qualquer unidade do mesmo CNPJ** da venda, como o pacote do Q1.
- **Agenda:** a reserva cai no estoque da unidade do agendamento.
- **Aplicação:** baixa o lote de quem aplicou e grava a unidade dela. A venda continua da unidade de origem.
- A conferência fica na mesma `doseUseAt()`, para a aplicação, a agenda e a guarda do banco darem a mesma resposta.

### 3.3 Pagamento em outra unidade (M10b)

- O caixa da unidade B recebe o saldo de uma venda da unidade A do mesmo CNPJ.
- Acha a venda pelo número, com a pessoa já escolhida. Vê só o resumo necessário: itens, total, pago e saldo.
- O pagamento entra na sessão de caixa de B (`sale_payments.unit_id` = B). Devolução e cancelamento continuam na unidade da venda.
- Toda leitura de venda de outra unidade fica na auditoria.

### 3.4 Resultado por unidade no mesmo CNPJ (repasse gerencial)

No mesmo CNPJ não há dinheiro a acertar: é a mesma empresa. O que muda é a leitura gerencial:
- **vendido** pela unidade da venda;
- **recebido** pela unidade do caixa;
- **aplicado** e o **custo da vacina** pela unidade que aplicou;
- relatório "Doses entre unidades", com as doses vendidas numa unidade e aplicadas em outra, o valor rateado de cada uma e as transferências do período, sem nome de pessoa.

Esse relatório entra no catálogo de relatórios (ADR-0021), combinado com a sessão do M12 na hora, porque os arquivos são dela.

### 3.5 Entre CNPJs diferentes (M10c, construir já: decisão M10-4)

Serve para quando a rede tiver o segundo CNPJ (uma filial da Ponta Verde, por exemplo); hoje só a demonstração tem (SSA e FOR):
- **Transferência de estoque:** exige a **NF-e de transferência**, emitida fora do sistema (o sistema não emite NF-e de produto). A saída grava a chave de 44 dígitos; o recebimento pode ler o XML, como no M04.
- **Dose aplicada em outro CNPJ:** gera um **repasse** do CNPJ que vendeu para o que aplicou. Regra proposta: o custo do lote aplicado mais uma taxa fixa por dose, configurável e começando em zero.
- **Acerto:** mensal, com títulos a receber e a pagar entre os CNPJs (M06), extrato das doses e baixa pelo Financeiro de rede.
- **Documento fiscal do acerto:** definido pelo contador (P10 já está com ele).
- **Chave de liga e desliga da rede**, desligada por padrão, para aplicar dose de outro CNPJ. Ela concilia a M10-2 (o padrão é o mesmo CNPJ) com a M10-4 (o fluxo entre CNPJs fica pronto). O Administrador liga depois da palavra do contador. Desligada, a recusa é clara: `dose.other_entity`.
- O pagamento continua só no mesmo CNPJ (M10-3).

### 3.6 Sugestão de transferência

Uma leitura por vacina, sem IA, que cruza:
- **sobra:** saldo acima do mínimo, ou lote perto do vencimento numa unidade de pouca saída;
- **falta:** abaixo do mínimo, doses agendadas sem reserva e doses de pacote a entregar (a demanda da C-27a).

Ela sugere de onde para onde e quanto. **Não cria a transferência sozinha:** o Gerente decide. É também o primeiro gancho do M14.

## 4. Fora do escopo

- Emitir NF-e de produto, inclusive a de transferência: fica com o ERP atual ou o contador.
- Transferir dinheiro entre CNPJs fora do acerto do repasse, como mútuo ou aporte.
- Pagamento de venda de outro CNPJ (M10-3).
- Compra centralizada (um CNPJ compra e distribui): a decisão 1 do M03/M04 continua valendo, cada unidade recebe a própria nota.
- O comparativo entre unidades e o painel consolidado: M12.
- Devolução de pacote numa unidade diferente da venda.

## 5. Segurança e LGPD

- **Sem dado pessoal na transferência:** só vacina, lote, quantidade, temperatura e quem fez.
- **Visibilidade cruzada mínima:**
  - a unidade de destino vê a transferência que chega, não o estoque da origem;
  - o caixa de B vê só o resumo da venda de A que vai receber, com leitura auditada;
  - a sugestão de transferência mostra saldos e demanda, sem pessoas.
- **Permissões novas** pela regra do papel, sem `ROLE_RULE_ROLLOUTS` porque os códigos são novos:
  - pedir: Gerente;
  - enviar e receber: quem já recebe estoque;
  - aprovar a perda em trânsito: quem já aprova perdas.
- **Isolamento:** as tabelas novas com `tenant_id`, RLS forçado, as duas listas de limpeza e a matriz de RLS; as rotas novas na matriz de isolamento (`apps/api/test/isolation/routes.ts`), com o acesso cruzado entre unidades.
- **Livro-razão:** só INSERT. Cancelar ou corrigir é estorno.
- **Entre CNPJs (quando vier):** o cadastro é único e os CNPJs são controladores em conjunto (decisão 9 do M02). O acordo entre eles, com o jurídico, vem antes do primeiro repasse.

## 6. Regras sanitárias (o RT confere)

- **Transporte:** caixa térmica com termômetro, de 2 °C a 8 °C, com registro na saída e na chegada (RDC 197/2017 e o Manual de Rede de Frio do PNI).
- **Fora da faixa:** quarentena até a decisão do RT, como nas leituras de temperatura do M04.
- **A confirmar com o RT:** um tempo máximo de trânsito e a identificação da caixa e do termômetro no envio.

## 7. Integrações e custos

- **Nenhum serviço externo nem pago.**
- **Contador:** só para o desenho entre CNPJs (NF-e de transferência e documento do repasse).
- **Testes:** num banco `*_test` próprio. O E2E roda no build de produção, numa porta própria, nunca na 3100.

## 8. Decisões do proprietário

| # | Tema | Recomendação |
|---|---|---|
| M10-1 | Fluxo da transferência | Pedido opcional; envio com a temperatura; recebimento com **conferência cega** (quem recebe conta sem ver o que saiu), diferença como perda aprovada por outra pessoa |
| M10-2 | Dose avulsa em outra unidade | Vale em **qualquer unidade do mesmo CNPJ**, para agendar e aplicar |
| M10-3 | Pagar em outra unidade | **Sim, no mesmo CNPJ**: o caixa acha a venda pelo número e vê só o resumo |
| M10-4 | Entre CNPJs diferentes | **Só o desenho agora**: o código entra quando houver o segundo CNPJ e a palavra do contador |

### 8.1 Respostas do proprietário (29/11/2026)

| # | Decisão |
|---|---|
| M10-1 | **Conferência cega**, como recomendado: pedido opcional, envio com a temperatura da caixa, quem recebe conta sem ver o que saiu, diferença como perda aprovada por outra pessoa, temperatura fora de 2–8 °C com os lotes bloqueados até o RT |
| M10-2 | **Qualquer unidade do mesmo CNPJ**, como recomendado, para agendar e aplicar a dose avulsa paga |
| M10-3 | **Sim, no mesmo CNPJ**, como recomendado: o caixa acha a venda pelo número e vê só o resumo, com a leitura auditada |
| M10-4 | **Construir já** o fluxo entre CNPJs (o recomendado era só o desenho). O contador confere antes do uso real; até lá, a chave da rede fica desligada (3.5) |
| M10-5 | **Repasse = custo do lote aplicado + taxa fixa por dose**, configurável pela rede e começando em zero, como recomendado |
| M10-6 | **Chave da NF-e de transferência obrigatória** entre CNPJs, como recomendado: o envio só sai com os 44 dígitos e o custo dos lotes entra no acerto |
| M10-7 | **Títulos no fim do mês**, como recomendado: extrato sem nome de pessoa e um título a pagar num CNPJ e a receber no outro, pelo saldo líquido, com a baixa pelo Financeiro de rede |

## 9. Plano provisório

Números das tarefas e versão dos contratos definidos na hora da junção.

| Passo | Quem | O quê |
|---|---|---|
| Fase B | Claude | ADR da transferência (em trânsito sem coluna nova no saldo), contratos, migração |
| M10a | Claude | API da transferência: pedido, envio, recebimento, perda em trânsito, cancelamento, alertas e sugestão |
| M10b | Claude | Dose avulsa e pagamento em outra unidade, e o relatório "Doses entre unidades" |
| M10c | Claude | Entre CNPJs: a chave da NF-e na transferência, a chave da rede, o repasse por dose (custo do lote + taxa), o extrato e os títulos do fechamento mensal |
| Telas | Codex | Transferências (lista, pedido, envio, recebimento cego), sugestão, avisos na agenda, na aplicação e no caixa |
| Integração | Claude | Fachadas na API real, E2E de ponta a ponta e o roteiro "Testar a Etapa 7 sozinho" no README |

### 9.1 M10a: como ficou (29/11/2026, contratos 0.27.0, ADR-0024)

- **Banco:** migração `20261129100000_m10a_transferencias`, com quatro tabelas, todas com RLS forçado, nas duas listas de limpeza e na matriz de RLS:
  - `stock_transfers`: situação com guarda de transição, carimbos de cada passo, CHECK da chave da NF-e entre CNPJs e CHECK de quem envia, recebe e resolve;
  - `stock_transfer_items`: o pedido, só de inclusão;
  - `stock_transfer_lines`: enviado, contagem cega, recebido e destino da diferença, cada um gravado uma vez;
  - `stock_transfer_movements`: a ligação com o razão, conferida por `stock_transfer_divergences()`.
- **Razão:** a `stock_post` continua a única porta:
  - o envio lança `transfer_out` na origem;
  - o recebimento lança `transfer_in` no destino, só do contado;
  - "encontrada" lança `transfer_in` no destino, e "ficou na origem" lança `transfer_in` na origem;
  - o cancelamento em trânsito devolve à origem;
  - a perda em trânsito fica na linha, sem movimento.
- **Rotas** (`/stock/transfers`): as unidades ativas da rede para escolher origem e destino (`/units`, com o CNPJ), lista, detalhe, pedido, envio direto, envio do pedido, recusa, cancelamento, recebimento e resolução. `Idempotency-Key` no pedido, nos envios e no recebimento. Todas estão na matriz de isolamento.
- **Regras:**
  - caixa de 2 °C a 8 °C para sair;
  - chegada fora da faixa: as doses entram bloqueadas (`arrival_temperature`);
  - lote com menos de 2 dias de validade não sai;
  - lote recolhido não sai;
  - a contagem cobre todos os lotes e não passa do enviado;
  - quem enviou não recebe;
  - quem enviou ou recebeu não resolve;
  - entre CNPJs, a chave da NF-e é obrigatória e, no mesmo CNPJ, ignorada.
- **Permissões:**
  - `stock.transfer`: Gerente e Aplicador;
  - `stock.transfer.request`: Gerente;
  - `stock.transfer.resolve`: Gerente, sensível.
- **Depois do recebimento:** a entrada reserva as doses agendadas da unidade que estavam sem estoque, como no recebimento de nota.
- **Alertas** (29/11, com a T-0047): "a receber" (`transfer_to_receive`, para quem recebe no destino) e "com diferença" (`transfer_discrepancy`, para quem resolve, uma vez por transferência), com a entidade `stock_transfer` levando ao detalhe.
- **Testes:** `test/supplies/stock-transfers.e2e.test.ts` (8 casos), mais a matriz de RLS e a de isolamento com as tabelas e as rotas novas.

### 9.2 M10b: como ficou (29/11/2026, contratos 0.27.0)

- **Dose avulsa em outra unidade (M10-2):**
  - a `doseUseAt()` e a lista de doses da pessoa (`dosesUsableAt()`, que substitui a `packageDosesUsableAt()`) aceitam a dose avulsa em qualquer unidade do mesmo CNPJ da venda;
  - a guarda do banco da dose do agendamento faz o mesmo (migração `20261129110000_m10b_dose_avulsa_entre_unidades`);
  - **em outro CNPJ:** a recusa é `dose.other_entity` (409), na agenda e na aplicação;
  - a venda continua da unidade de origem; a reserva, o lote e a unidade da aplicação são da unidade que aplicou.
- **Pagamento em outra unidade (M10-3):**
  - `GET /sales/other-units?unitId&number&personId`, com `sales.cash.operate` na unidade do caixa: acha a venda confirmada de balcão de outra unidade do mesmo CNPJ pelo número e por quem paga;
  - devolve só o resumo: itens, com a vacina pelo nome só para o pagador e os dependentes (decisão 26), total, pago e saldo;
  - cada venda achada vai para a auditoria (`sale.viewed_from_other_unit`, com o número e a unidade da venda, sem a pessoa);
  - `POST /sales/:id/payments` com o `X-Unit-Id` da outra unidade: o pagamento, a sessão, o número do recibo, a conta do PIX e o título são da unidade do caixa; a auditoria guarda a unidade da venda (`saleUnitId`);
  - o recibo sai com o nome da unidade do caixa e é impresso por quem vende nela;
  - a guarda do pagamento no banco aceita a unidade do mesmo CNPJ (migração `20261129110100_m10b_pagamento_em_outra_unidade`);
  - devolução e cancelamento continuam na unidade da venda (`sale.unit_mismatch`, com o texto novo).
- **Testes:** `test/commerce/other-unit.e2e.test.ts` (3 casos) e a rota nova na matriz de isolamento.
- **Telas:** T-0046 preparada em 29/11 (escopo, ficha e prompt; fachadas `features/stock/transfers-data.ts` e `features/sales/other-unit-data.ts`, com `tests/api/multiunit-data-layer.test.ts`). A agenda e a sala de vacina não mudam: as recusas chegam como `dose.other_entity` pelas telas de hoje.

### 9.3 M10c: entre CNPJs (Fase B em 01/12/2026, contratos 0.33.0 provisório, ADR-0030)

Decisões M10-4 a M10-7. Tudo nasce **desligado**: a chave da rede só é ligada pelo Administrador depois da palavra do contador (P10) e do acordo entre os CNPJs (seção 5).

#### Fluxo

1. **Ligar a chave da rede** (`PATCH /finance/intercompany/settings`):
   - o Administrador liga ou desliga (`admin.settings.manage`, de rede);
   - o Financeiro muda a taxa por dose (`finance.settings.manage`, de rede). Ela começa em zero (M10-5);
   - as duas mudanças vão para a auditoria.
2. **Dose aplicada em outro CNPJ** (com a chave ligada):
   - a dose avulsa vale em qualquer unidade da rede. A de pacote, nas unidades que a versão autoriza, de qualquer CNPJ;
   - a aplicação lança, na mesma transação, a linha do repasse: o CNPJ da venda deve ao CNPJ que aplicou o custo do lote mais a taxa;
   - o estorno da aplicação lança a linha contrária.
3. **Transferência entre CNPJs** (com a chave ligada):
   - o envio exige a chave da NF-e de transferência. O contrato e o banco conferem o dígito, e o emitente da chave tem de ser o CNPJ da origem. A mesma chave não serve a duas transferências;
   - cada entrada no destino (o recebimento e a "encontrada") lança o custo das doses: o destino deve à origem.
4. **Extrato** (`GET /finance/intercompany/entries`): as linhas do mês, sem pessoa.
5. **Prévia** (`GET /finance/intercompany/balances?competence=AAAA-MM`): o saldo de cada par de CNPJs e se o mês já pode fechar.
6. **Fechamento** (`POST /finance/intercompany/closings`, `finance.intercompany.close`):
   - o mês tem de estar encerrado em todos os fusos das unidades;
   - pelo saldo líquido de cada par, gera um título a pagar no devedor e um a receber no credor (M10-7);
   - o título a pagar passa pela conferência e pela aprovação de outra pessoa no M06, e os dois são baixados pelo Financeiro de rede.
7. **Estorno do fechamento** (`POST /finance/intercompany/closings/:id/reverse`): sem baixa nos títulos, por outra pessoa com `finance.approve`. Os títulos são cancelados, e as linhas voltam ao próximo fechamento.

#### Tabelas (migração `20261201100000_m10c_entre_cnpjs`)

Todas com `tenant_id`, RLS forçado, nas duas listas de limpeza e na matriz de RLS.

| Tabela | O quê | Gravação pelo `sl_app` |
|---|---|---|
| `intercompany_settings` | A chave da rede e a taxa por dose, uma linha por rede | INSERT e UPDATE das colunas da configuração, com `version` |
| `intercompany_entries` | O razão do acerto: dose, transferência e estorno | Só INSERT |
| `intercompany_closings` | O fechamento do mês | INSERT e UPDATE só das colunas do estorno |
| `intercompany_closing_pairs` | O saldo de cada par de CNPJs e os dois títulos | Só INSERT |
| `intercompany_closing_entries` | A ligação de cada linha com o fechamento | Só INSERT |

`finance_titles` ganha a origem `intercompany`, a contraparte `legal_entity` e duas colunas sem UPDATE: `intercompany_closing_id` e `counterparty_legal_entity_id`. O M06 ganha duas categorias do sistema: "Acerto entre CNPJs (a receber)" e "Acerto entre CNPJs (a pagar)".

#### Gatilhos e funções

- `intercompany_settings_guard`: a linha não se apaga, e a versão sobe de 1 em 1.
- `intercompany_entries_guard`: confere, contra o banco:
  - na dose: a aplicação valendo, o movimento de consumo dela, o lote, a unidade e o CNPJ de quem aplicou e os da venda;
  - na transferência: a ligação da linha com o movimento de entrada no destino (`receipt` ou `found`), entre CNPJs diferentes, e as doses do movimento;
  - no estorno: a aplicação estornada, o movimento do estorno e o espelho da linha original;
  - o mês de competência, no fuso da unidade do fato.
- `intercompany_closings_guard`: o fechamento nasce valendo e só passa a estornado, com todos os títulos dele cancelados.
- `intercompany_closing_pairs_guard`: os dois títulos conferem com o par (direção, CNPJ, unidade, contraparte e valor).
- `intercompany_closing_entries_guard`: a linha é até o mês do fechamento e não está em outro fechamento valendo.
- `finance_titles_intercompany_check`: o título do acerto só nasce com o fechamento, na mesma transação.
- `stock_transfers_nfe_check`: o emitente da chave é o CNPJ da origem.
- `nfe_access_key_valid()`: o dígito verificador da chave, num CHECK de `stock_transfers.nfe_key`.
- `intercompany_enabled()`: a chave da rede, para a guarda da dose do agendamento.
- `intercompany_divergences()`: a conferência do razão do acerto com as aplicações, as transferências e os fechamentos.

#### Regras do razão

- Estoque e financeiro continuam só por INSERT e estorno: o repasse não muda o razão de estoque, e o fechamento só cria títulos.
- O razão do acerto também é só de inclusão. Ele nunca é alterado: o estorno é uma linha nova com o sinal trocado, e o fechamento liga as linhas por uma tabela à parte.
- O mês fechado não reabre. O estorno feito depois entra no mês em que foi feito.
- O custo e a taxa ficam congelados na linha.

#### Perguntas para o proprietário (respondidas em 01/12/2026)

O proprietário aceitou a recomendação das quatro em 01/12/2026 ("Sim pode juntar"): **Q1 A, Q2 A, Q3 A e Q4 A**, como o
código já faz.

| # | Pergunta | Opções | Recomendação |
|---|---|---|---|
| Q1 | Quem arca com a dose **perdida na viagem** entre CNPJs? | **A)** a origem: o destino paga só o que entrou (recebido e encontrado). **B)** o destino: paga tudo o que saiu, como na NF-e. **C)** meio a meio | **A**: o destino nunca teve as doses. O contador confirma o documento |
| Q2 | Em qual **unidade** de cada CNPJ entram os títulos do acerto? | **A)** na mais antiga do CNPJ (a matriz), sem configurar nada. **B)** escolhida pelo Financeiro a cada fechamento. **C)** uma unidade fixa por CNPJ, na configuração da rede | **A**, que é o que o código faz hoje |
| Q3 | Quem **fecha** o mês e quem **aprova**? | **A)** o Financeiro de rede fecha (`finance.intercompany.close`); o título a pagar passa pela conferência e pela aprovação de outra pessoa, como as notas de vacina; o estorno do fechamento é de outra pessoa com `finance.approve`. **B)** só o Administrador fecha. **C)** o fechamento já sai aprovado, sem a conferência do M06 | **A**: o controle duplo do M06 continua valendo |
| Q4 | A chave da rede também segura a **transferência de estoque** entre CNPJs? | **A)** sim: desligada, a transferência fica só no mesmo CNPJ. **B)** não: continua liberada com a NF-e, como no M10a | **A**: a M10-4 diz que o contador confere antes do uso real. A rede real tem um CNPJ só, então nada muda para o Luis hoje |

#### Fora desta versão

- O documento fiscal do acerto (P10, com o contador).
- A compensação em cadeia entre três ou mais CNPJs: cada par fecha o próprio saldo.
- A leitura do XML no recebimento da transferência: o XML traz as quantidades e quebraria a conferência cega.
- O estorno de uma entrada de transferência: o recebimento não se desfaz (ADR-0024).
