# Roteiro 06 — M10 Multiunidade

> **Situação:** a transferência entre unidades (M10a, ADR-0024) e a dose e o pagamento em outra unidade do mesmo CNPJ (M10b) foram implementados em 29/11/2026, com as telas da T-0046 e da T-0047. O acerto entre CNPJs (M10c, ADR-0030) foi implementado em 01/12/2026, com as telas da T-0056 em 02/12/2026. Esperando a homologação do proprietário.
> **Onde testar:** só no sistema local, com a rede de demonstração ([preparação](README.md#2-preparar-o-ambiente)). Nunca no ccasaude.com.

## Objetivo

Conferir que as unidades da rede trabalham juntas sem perder de vista quem vendeu, quem recebeu o dinheiro e quem aplicou:

- a transferência de vacinas da Maceió para a Recife (mesmo CNPJ): pedido, recusa, envio com a temperatura da caixa, recebimento com a contagem cega, diferença resolvida por outra pessoa, cancelamento e os alertas do estoque;
- a dose vendida na Maceió é paga no caixa da Recife e agendada e aplicada lá;
- entre CNPJs diferentes, tudo nasce desligado. Com a chave da rede ligada, a transferência exige a chave da NF-e, e a dose aplicada no outro CNPJ gera um repasse, que aparece no extrato, na prévia e no fechamento do mês.

## Quem testa

- **Gerente Teste Recife** (`gerente.rec@exemplo.test`): pede vacinas, confere às cegas o que chega e agenda e aplica a dose na Recife.
- **Gerente Teste Maceió** (`gerente.mcz@exemplo.test`): recusa o pedido e envia as vacinas, inclusive para Salvador.
- **Caixa Teste Maceió** (`caixa.mcz@exemplo.test`): vende as doses na Maceió.
- **Caixa Teste Recife** (`caixa.rec@exemplo.test`): recebe na Recife a venda feita na Maceió.
- **Financeiro Teste** (`financeiro@exemplo.test`): cria o caixa da Recife, muda a taxa por dose, fecha o mês e confere o título.
- **Administrador** (`admin@rede-demo.test`): resolve a diferença, liga a chave da rede, recebe e agenda em Salvador, aprova, estorna o fechamento e confere a auditoria.
- **Aplicadora Teste Maceió** (`aplicador.mcz@exemplo.test`), com um segundo vínculo em Salvador: aplica a dose lá, no passo 36. O Administrador não aplica, porque ninguém cadastra o próprio registro profissional.

## Antes de começar

- O sistema local ligado, as pessoas de teste e a base comum feitos ([preparação](README.md#2-preparar-o-ambiente)): a Maceió com os lotes `HOMOL-FLU1` (Influenza) e `HOMOL-HB1` (Hepatite B), a Recife com o `HOMOL-FLU2` e o preço de rede de R$ 150,00.
- Os roteiros anteriores podem ter usado doses. Antes do passo 1, anote o saldo de cada lote em **Suprimentos → Estoque de vacinas** (link **Visão geral**), na Maceió e na Recife. Os passos dizem quanto cada saldo deve mudar.
- Quem aplica vacina precisa do registro profissional, e ninguém cadastra o próprio. O **Gerente Teste Recife** ganhou o dele no roteiro 05; se não, o Administrador abre, em **Administração → Usuários**, o **Gerente Teste Recife** e, em **Registro profissional**, preenche **Conselho** `COREN`, **Número do registro** `000111` e **UF do registro** `PE` e clica em **Salvar registro**. A **Aplicadora Teste Maceió** já tem o registro (roteiro 02).
- **A Aplicadora em Salvador:** como Administrador, em **Administração → Usuários**, abra a **Aplicadora Teste Maceió** e, em **Papéis e unidades**, clique em **Adicionar vínculo**, escolha **Papel do vínculo 2** "Aplicador (enfermagem)" e **Unidade do vínculo 2** "Demo Salvador - Pituba" e clique em **Salvar vínculos** ("Alterações salvas."). Ela passa a trocar a unidade ativa no seletor do alto da tela.
- **Falha conhecida (passos 25 e 36):** hoje, a tela de aplicação só procura as doses vendidas na **própria unidade**. A dose vendida na Maceió aparece e é agendada na Recife e em Salvador, mas o **Aplicar** deve mostrar "Esta dose não está mais em aberto nesta unidade." Sem a aplicação em Salvador, o extrato e a prévia dos passos 37 e 38 ficam só com a linha da transferência, e a Parte F não gera títulos. A correção está na lista de [pendências conhecidas](README.md#6-pendências-conhecidas-antes-de-homologar): até lá, anote o resultado dos passos 25 e 36 e siga, ou deixe as Partes D (passos 24 e 25) e E (passos 36 a 38) para depois da correção.
- O Administrador troca a unidade no seletor do alto da tela. Os Gerentes e os Caixas só têm a própria unidade.
- **A Parte F só pode ser feita a partir de 01/01/2027.** O fechamento do mês só sai depois que o mês terminou em todas as unidades. Ao terminar a Parte E, guarde a base (passo 39) e não zere o banco até lá.
- As chaves de NF-e deste roteiro são inventadas, com o dígito verificador conferido. Nenhuma nota existe de verdade.

## Passo a passo

### Parte A — Pedido, recusa e desistência

1. Como **Gerente Teste Recife**, abra **Suprimentos → Estoque de vacinas** e clique em **Transferências**.
   - **Esperado:** a página **Transferências**, com os botões **Pedir vacinas** e **Enviar vacinas** e as abas **A receber**, **Enviadas** e **Todas**.
2. Clique em **Pedir vacinas**. Em **Origem**, escolha **Demo Maceió - Ponta Verde**; em **Apresentação 1**, **Influenza 4V Fictícia**; em **Doses 1**, `5`; em **Observação**, "Pedido de teste para recusar". Clique em **Confirmar pedido**.
   - **Esperado:** abre o **Detalhe da transferência**: "Transferência" e o número (anote), o selo **Pedida**, "Demo Maceió - Ponta Verde → Demo Recife - Boa Viagem" e "Origem e destino pertencem ao mesmo CNPJ.". Em **Itens do pedido**, a Influenza com 5 doses; em **Lotes da transferência**, "Os lotes serão definidos no envio."; em **Histórico**, "Pedido:" com o seu nome, a data e a hora. O único botão de ação é **Excluir**.
3. Como **Gerente Teste Maceió**, abra **Transferências**, aba **Enviadas**, e clique no número da transferência do passo 2. Clique em **Recusar pedido**, escreva no **Motivo** "Sem doses sobrando nesta semana" e clique em **Recusar pedido**.
   - **Esperado:** antes de recusar, a página mostra **Enviar vacinas** e **Recusar pedido**, e o **Excluir** aparece travado, com o texto "A situação ou sua permissão nesta unidade não permite cancelar esta transferência." (só quem pediu desiste do pedido). Depois: "Transferência atualizada.", o selo **Recusada** e, no histórico, "Recusa:" com o seu nome e "Motivo: Sem doses sobrando nesta semana". Nenhuma dose saiu da Maceió.
4. Como **Gerente Teste Recife**, peça de novo (**Pedir vacinas**), agora `10` doses da **Hepatite B adulto 10 doses**, e clique em **Confirmar pedido**. No detalhe, clique em **Excluir**, escreva no **Motivo** "Pedido feito por engano" e clique em **Confirmar exclusão**.
   - **Esperado:** a janela "Excluir esta transferência?" explica "O pedido será cancelado com o motivo e fica no histórico." e tem os botões **Voltar** e **Confirmar exclusão**. Depois: o selo **Cancelada** e, no histórico, "Cancelamento:" com o motivo. Nada é apagado.

### Parte B — Envio com a temperatura e conferência cega

5. Ainda como **Gerente Teste Recife**, clique em **Pedir vacinas**: origem **Demo Maceió - Ponta Verde**, **Influenza 4V Fictícia**, `10` doses, **Observação** "Para a campanha de dezembro". Clique em **Confirmar pedido** e anote o número.
   - **Esperado:** o detalhe com o selo **Pedida**.
6. Como **Gerente Teste Maceió**, abra essa transferência pela aba **Enviadas** e clique em **Enviar vacinas**.
   - **Esperado:** a janela **Enviar vacinas** traz o aviso "Pedido para Demo Recife - Boa Viagem. Ajuste os lotes e as doses conforme o disponível. Influenza 4V Fictícia: 10 doses". Em **Lotes em ordem de validade (FEFO)**, o **Lote 1** já vem com o `HOMOL-FLU1` e as **Doses do lote 1** com 10. Como é o mesmo CNPJ, não aparece o campo da chave da NF-e.
7. Em **Temperatura da caixa na saída (°C)**, digite `9` e clique em **Revisar envio**.
   - **Esperado:** abaixo do campo, o aviso "A temperatura está fora da faixa de 2 °C a 8 °C. Ajuste antes de enviar." e, ao revisar, a mensagem "A caixa deve sair entre 2 °C e 8 °C". Nada é enviado.
8. Troque a temperatura para `5`, escreva em **Observação** "Seguem 10 doses" e clique em **Revisar envio**. Na janela **Confirmar envio**, confira e clique em **Confirmar envio**.
   - **Esperado:** a conferência mostra o destino, "Influenza 4V Fictícia · Lote HOMOL-FLU1 · 10 doses" e "Temperatura: 5,0 °C". Depois: "Transferência atualizada.", o selo **Em trânsito**, "Temperatura de saída: 5,0 °C", "Enviado: 10 doses", "Observação do envio: Seguem 10 doses" e "Envio:" no histórico. Na **Visão geral** da Maceió, o `HOMOL-FLU1` tem 10 doses a menos.
9. Como **Gerente Teste Recife**, abra **Estoque de vacinas** (**Visão geral**) e, em **Alertas**, clique em "Transferência nº … a receber".
   - **Esperado:** o alerta aparece com o selo "Atenção" e a data do envio, e o link abre o detalhe, **Em trânsito**. Conferência cega: cada lote mostra a vacina, o lote e a validade, **sem** "Enviado:", sem **Itens do pedido** e sem as observações. Na aba **A receber** da lista, a transferência mostra só quantos lotes vieram, sem as doses.
10. Clique em **Receber vacinas**. Em **Contagem do lote HOMOL-FLU1**, digite `12`; em **Temperatura da caixa na chegada (°C)**, `5`. Clique em **Confirmar recebimento**.
    - **Esperado:** a janela começa com "Conte sem olhar a nota. A diferença vai para outra pessoa resolver.". Ao confirmar: "A contagem de um lote passou do que foi enviado. Conte de novo." Nada entra no estoque.
11. Troque a contagem para `8` e clique em **Confirmar recebimento**.
    - **Esperado:** "Transferência atualizada.", o selo **Com diferença**, "Contado: 8 doses", "Recebido: 8 doses" e, agora que a conferência acabou, "Enviado: 10 doses". "Temperatura de chegada: 5,0 °C". Não aparece **Resolver a diferença** para quem recebeu. Na **Visão geral** da Recife, o `HOMOL-FLU1` aparece com 8 doses e o alerta "a receber" sumiu.
12. Como **Gerente Teste Maceió**, abra a mesma transferência.
    - **Esperado:** o selo **Com diferença** e nenhum botão **Resolver a diferença**: quem enviou também não resolve.
13. Como **Administrador**, com a unidade ativa **Demo Maceió - Ponta Verde**, abra **Estoque de vacinas** e, em **Alertas**, clique em "Transferência nº … com diferença a resolver". Clique em **Resolver a diferença**, escolha **Ficou na origem** em **Destino da diferença do lote HOMOL-FLU1**, escreva no **Motivo** "Duas doses ficaram na geladeira da Maceió" e clique em **Confirmar resolução**.
    - **Esperado:** a janela avisa "A diferença deve ser resolvida por outra pessoa, que não enviou nem recebeu.", mostra "Diferença: 2 doses" e oferece **Perda em trânsito**, **Encontrada no destino** e **Ficou na origem**. Depois: o selo **Diferença resolvida**, "Destino da diferença: Ficou na origem" e "Resolução:" com o motivo no histórico. As 2 doses voltam para a Maceió: no fim, o `HOMOL-FLU1` da Maceió tem 8 doses a menos que no início. O alerta some.

### Parte C — Cancelamento do envio e chegada fora da faixa

14. Como **Gerente Teste Maceió**, em **Transferências**, clique em **Enviar vacinas**: **Destino** **Demo Recife - Boa Viagem**, **Lote 1** com o `HOMOL-HB1`, `10` doses, temperatura `5`. Clique em **Revisar envio** e em **Confirmar envio**. Volte a **Transferências**, aba **Enviadas**, e, na linha dessa transferência, clique em **Ações** → **Excluir**. Escreva no **Motivo** "Caixa térmica com defeito" e clique em **Confirmar exclusão**.
    - **Esperado:** o envio abre **Em trânsito** e o `HOMOL-HB1` da Maceió cai 10 doses. A janela "Excluir esta transferência?" explica "O envio será cancelado com o motivo e as doses voltam para a origem. O lançamento original fica no histórico.". Depois: o selo **Cancelada**, e o `HOMOL-HB1` volta ao saldo de antes. Na Recife, a aba **A receber** não mostra essa transferência.
15. Ainda como **Gerente Teste Maceió**, envie `2` doses do `HOMOL-HB1` para a Recife, com a caixa a `5` °C.
    - **Esperado:** o selo **Em trânsito**.
16. Como **Gerente Teste Recife**, abra essa transferência e clique em **Receber vacinas**. Conte `2` e digite `9` na temperatura da chegada. Clique em **Confirmar recebimento**.
    - **Esperado:** antes de confirmar, o aviso "Fora da faixa de 2 °C a 8 °C: as doses recebidas ficarão bloqueadas até a decisão do RT.". Depois: o selo **Recebida**, "Temperatura de chegada: 9,0 °C" e "Temperatura fora da faixa na chegada. As doses entraram bloqueadas até a decisão do RT.". Em **Estoque de vacinas → Bloqueios** da Recife, as 2 doses do `HOMOL-HB1`, com o selo "Chegou fora da faixa de temperatura".

### Parte D — Dose e pagamento em outra unidade do mesmo CNPJ

17. Como **Financeiro Teste**, abra **Gestão → Financeiro → Contas e extratos** e clique em **Nova conta**. Preencha **Nome da conta** "Caixa Recife", **Tipo da conta** **Caixa** e **Unidade (opcional para banco)** **Demo Recife - Boa Viagem**, marque a confirmação e clique em **Salvar conta**. Se a Recife já tiver um caixa, pule este passo.
    - **Esperado:** a conta "Caixa Recife" aparece na lista de **Contas**.
18. Como **Caixa Teste Maceió**, abra **Comercial → Vendas e caixa** e clique em **Nova venda**. **Pagador**: **Antônio Gusmão**. No item: **Tipo do item** **Vacina**, **Vacina ou serviço** **Influenza quadrivalente**, **Quantidade em doses / unidades** `1`, **Beneficiário** **Antônio Gusmão** e **Quando aplicar** **Agendar**. Clique em **Salvar rascunho**, depois em **Confirmar venda**, marque a confirmação e clique em **Confirmar operação**. **Não receba** o pagamento.
    - **Esperado:** "Venda" e o número (anote), a situação **Confirmada**, o total de R$ 150,00 e nada pago.
19. Como **Caixa Teste Recife**, abra **Vendas e caixa** e clique em **Caixa**. Em **Abrir caixa**, escolha **Caixa Recife** em **Caixa da unidade**, deixe **Dinheiro contado na abertura** em `0,00`, marque a confirmação e clique em **Confirmar abertura**.
    - **Esperado:** "Caixa aberto. Você já pode receber vendas."
20. Volte a **Vendas e caixa** e clique em **Receber venda de outra unidade**. Em **Pessoa que paga**, busque e escolha **Antônio Gusmão**; em **Número da venda**, digite o número do passo 18 **mais 100**. Clique em **Buscar venda**.
    - **Esperado:** a página **Receber venda de outra unidade** avisa "A consulta de vendas de outras unidades do mesmo CNPJ fica registrada na auditoria.". A busca responde "Nenhuma venda deste número para esta pessoa nas outras unidades do mesmo CNPJ."
21. Corrija o **Número da venda** para o do passo 18 e clique em **Buscar venda**.
    - **Esperado:** "Venda" e o número, "Unidade da venda: Demo Maceió - Ponta Verde", o item "Influenza quadrivalente · Quantidade: 1 · R$ 150,00", **Total** R$ 150,00, **Pago** R$ 0,00, **Saldo** R$ 150,00 e o botão **Receber venda** com o número. Só o resumo: sem CPF, telefone ou endereço.
22. Clique em **Receber venda** e o número. Em **Forma de pagamento**, deixe **Dinheiro**; **Valor a receber** e **Valor entregue pelo cliente** em `150,00`. Marque a confirmação e clique em **Confirmar recebimento**.
    - **Esperado:** a janela mostra "Unidade do caixa: Demo Recife - Boa Viagem" e "Saldo em aberto: R$ 150,00". Depois: "Pagamento recebido na unidade ativa do caixa." e abre o **Recibo para impressão**: "Recibo de pagamento nº 1" (a numeração é a da Recife: se ela já tiver recibos, o número seguinte), "Demo Recife - Boa Viagem · Rede Demo Vacinas Nordeste Ltda", "Venda … · Pagador: Antônio Gusmão" e "Total da venda: R$ 150,00 · Em aberto: R$ 0,00". Ao fechar o recibo, a venda mostra "Venda quitada.".
23. Como **Caixa Teste Maceió**, abra a venda do passo 18.
    - **Esperado:** continua sendo uma venda da Maceió, agora sem saldo, e a seção **Pagamentos** mostra "Recibo 1 · Dinheiro · R$ 150,00" (o número do recibo da Recife). Devolução e cancelamento continuam só na unidade da venda.
24. Como **Gerente Teste Recife**, abra **Atendimento → Agendamentos**. Se aparecer "A unidade ainda não tem grade de agendamento", clique em **Grade da unidade** e no botão **Adicionar período** do dia de hoje (por exemplo, **Adicionar período · Quarta-feira**). No período que aparece, troque o **Fim** para `21:00`, clique em **Salvar grade** (aparece "Grade salva.") e volte à agenda, como no roteiro 03. Depois, clique em **Novo agendamento**, busque **Antônio Gusmão** e, em **Doses compradas na unidade**, clique em **Adicionar Influenza quadrivalente · Dose 1 · Venda** e o número do passo 18. Escolha um horário livre de hoje e clique em **Confirmar agendamento**.
    - **Esperado:** a dose vendida na Maceió aparece na lista da Recife, porque é do mesmo CNPJ. Depois: **Agendamento criado**, com a dose marcada "Dose comprada".
25. Na agenda de hoje, clique em **Registrar chegada** no agendamento do Antônio e, em seguida, em **Aplicar · Influenza quadrivalente**. Na janela **Registrar aplicação**, siga as etapas como no roteiro 02 e, na etapa **Lote**, escolha um lote da Recife.
    - **Esperado:** a janela **Registrar aplicação** abre com o Antônio e a Influenza. A aplicação fica registrada na Recife; o lote escolhido da Recife cai 1 dose e o estoque da Maceió não muda. A venda continua sendo da Maceió.

### Parte E — Entre CNPJs, no mês corrente

26. Como **Gerente Teste Maceió**, abra **Gestão → Financeiro** e depois o endereço <http://localhost:3100/financeiro/acerto-entre-cnpjs>.
    - **Esperado:** o menu do Financeiro não tem o link **Acerto entre CNPJs**, e a página mostra "Esta área é do Financeiro de rede.". O acerto é só de quem lê o financeiro da rede inteira.
27. Como **Administrador**, abra **Financeiro** e clique em **Configurações**.
    - **Esperado:** abaixo das **Configurações financeiras**, a seção **Acerto entre CNPJs**, com "Doses e transferências entre CNPJs estão desligadas na rede." e "Taxa por dose: R$ 0,00.". Há dois formulários: a chave **Doses e transferências entre CNPJs** ("Ligue só depois da palavra do contador e do acordo entre os CNPJs."), com o botão **Salvar chave da rede**, e o campo **Taxa por dose (R$)** ("Vale para as doses aplicadas depois da mudança."), com o botão **Salvar taxa por dose**. Não mude nada ainda.
28. Como **Financeiro Teste**, abra a mesma página. Digite `5,00` em **Taxa por dose (R$)** e clique em **Salvar taxa por dose**.
    - **Esperado:** o Financeiro vê só o campo da taxa, sem a chave da rede (ligar e desligar é do Administrador). Depois: "Configurações do acerto salvas." e "Taxa por dose: R$ 5,00.".
29. Como **Caixa Teste Maceió**, faça uma venda como a do passo 18, agora com **Ricardo Albuquerque Lins** como pagador e beneficiário. Confirme a venda, sem receber, e anote o número.
    - **Esperado:** a venda **Confirmada**, de R$ 150,00.
30. Como **Administrador**, troque a unidade ativa para **Demo Salvador - Pituba** e abra **Agendamentos** (se faltar a grade, crie como no passo 24). Clique em **Novo agendamento** e busque **Ricardo Albuquerque Lins**.
    - **Esperado:** a dose da venda do passo 29 **não** aparece em **Doses compradas na unidade** (sem outras doses, a tela diz "Nenhuma dose comprada pendente."). Com a chave desligada, a dose vendida pelo CNPJ da Maceió não vale em Salvador, que é de outro CNPJ. Não confirme nada.
31. Como **Gerente Teste Maceió**, em **Transferências**, clique em **Enviar vacinas** e escolha o **Destino** **Demo Salvador - Pituba**. Preencha o **Lote 1** com o `HOMOL-FLU1`, `5` doses, temperatura `5` e, em **Chave da NF-e de transferência**, `27261211222333000181550010000007771202612027`. Clique em **Revisar envio** e em **Confirmar envio**.
    - **Esperado:** ao escolher Salvador, aparece o campo **Chave da NF-e de transferência**, com "A NF-e de transferência é emitida fora do sistema, pelo ERP ou pelo contador.". Ao confirmar: "A transferência entre CNPJs diferentes da rede está desligada. O Administrador liga depois da palavra do contador." Nada sai da Maceió.
32. Como **Administrador**, em **Financeiro → Configurações**, ligue a chave **Doses e transferências entre CNPJs** e clique em **Salvar chave da rede**.
    - **Esperado:** "Configurações do acerto salvas." e "Doses e transferências entre CNPJs estão ligadas na rede.".
33. Como **Gerente Teste Maceió**, repita o envio do passo 31, primeiro com a chave `27261211222333000181550010000007771202612020` (o último dígito trocado) e depois com `27261211444777000161550010000007771202612027` (uma chave com o CNPJ do fornecedor fictício como emitente).
    - **Esperado:** a primeira não passa da revisão: "Chave de acesso inválida: confira os 44 caracteres". A segunda é recusada ao confirmar: "A chave da NF-e de transferência não é do CNPJ da unidade de origem. Confira a nota emitida pela origem."
34. Repita o envio com a chave certa do passo 31 e confirme. Depois, tente um segundo envio de `1` dose para Salvador com a mesma chave.
    - **Esperado:** o primeiro sai: os selos **Em trânsito** e **Entre CNPJs**, "Origem e destino pertencem a CNPJs diferentes." e "Chave da NF-e:" com os 44 dígitos. O segundo é recusado: "Esta chave de NF-e já foi usada em outra transferência."
35. Como **Administrador**, com a unidade ativa **Demo Salvador - Pituba**, abra **Transferências**, aba **A receber**, e a transferência do passo 34. Clique em **Receber vacinas**, conte `5`, digite `5` na temperatura e clique em **Confirmar recebimento**.
    - **Esperado:** a conferência também é cega para o Administrador (sem "Enviado:"). Depois: o selo **Recebida**, e Salvador passa a ter 5 doses do `HOMOL-FLU1`.
36. Ainda em Salvador, clique em **Novo agendamento**, busque **Ricardo Albuquerque Lins** e adicione a dose da venda do passo 29. Agende para hoje e clique em **Registrar chegada**. Depois, entre como **Aplicadora Teste Maceió**, troque a unidade ativa para **Demo Salvador - Pituba**, abra **Atendimento → Agendamentos**, clique em **Aplicar · Influenza quadrivalente** no horário do Ricardo e registre a aplicação com o lote `HOMOL-FLU1`.
    - **Esperado:** agora a dose aparece em **Doses compradas na unidade** ("Adicionar Influenza quadrivalente · Dose 1 · Venda" e o número). A aplicação fica registrada em Salvador, e o lote de Salvador cai 1 dose.
37. Como **Administrador**, abra **Financeiro** e clique em **Acerto entre CNPJs**. Na aba **Extrato**, mude o **Mês do extrato** para dezembro de 2026.
    - **Esperado:** a página **Acerto entre CNPJs** ("Repasses, extrato e fechamento mensal da rede") tem as abas **Prévia do mês**, **Extrato** e **Fechamentos**. O extrato traz duas linhas, ambas com "Em aberto" na coluna **Fechamento** e nenhum nome de pessoa:
      - **Transferência de estoque**: quem recebe é a "Rede Demo Vacinas" (11.222.333/0001-81, Demo Maceió - Ponta Verde) e quem paga é a "Demo Imunizações" (12.ABC.345/01DE-35, Demo Salvador - Pituba); "Transferência nº …", lote `HOMOL-FLU1`, 5 doses, custo por dose R$ 0,0000, taxa R$ 0,00 e valor R$ 0,00. O custo é zero porque o lote veio do saldo inicial: o acerto só conta o custo das notas de compra. A transferência nunca leva a taxa.
      - **Dose aplicada em outro CNPJ**: quem recebe é a "Demo Imunizações" (Demo Salvador - Pituba) e quem paga é a "Rede Demo Vacinas" (Demo Maceió - Ponta Verde); "Influenza quadrivalente", lote `HOMOL-FLU1`, 1 dose, custo R$ 0,0000, taxa R$ 5,00 e valor R$ 5,00.
38. Abra a aba **Prévia do mês**. Ela abre no mês passado; depois, mude o **Mês da prévia** para dezembro de 2026. Por fim, abra a aba **Fechamentos**.
    - **Esperado:** em novembro, "Nenhum repasse neste mês." e "Não há linhas em aberto para fechar.". Em dezembro, a tabela **Saldo por par de CNPJs**: **Credor · quem recebe** "Demo Imunizações", **Devedor · quem paga** "Rede Demo Vacinas", **Devedor deve ao credor** R$ 5,00, **Credor deve ao devedor** R$ 0,00, **Saldo líquido** R$ 5,00 e 2 **Linhas**. Abaixo, "O mês ainda não terminou em todas as unidades. O fechamento pode ser feito a partir de 01/01/2027, após o encerramento em todos os fusos.", sem o botão **Fechar o mês**. A aba **Fechamentos** mostra "Nenhum fechamento ainda.".
39. Como **Administrador**, desligue a chave em **Financeiro → Configurações** (**Salvar chave da rede**). Abra **Administração → Auditoria**. Por fim, no Terminal, guarde a base para a Parte F com `pnpm db:backup`.
    - **Esperado:** "Doses e transferências entre CNPJs estão desligadas na rede.", e o extrato continua com as duas linhas. A auditoria mostra "Transferência pedida", "Pedido de transferência recusado", "Transferência enviada", "Transferência cancelada", "Transferência recebida", "Diferença da transferência resolvida", "Venda de outra unidade consultada pelo caixa" e "Chave da rede ou taxa do repasse entre CNPJs alterada".

### Parte F — Fechamento do mês (a partir de 01/01/2027)

Ligue o sistema na mesma base (se ela foi zerada, volte o backup com `pnpm db:restore <arquivo>`).

40. Como **Financeiro Teste**, abra **Financeiro → Acerto entre CNPJs**. Na **Prévia do mês**, que já abre em dezembro de 2026, clique em **Fechar o mês**. Deixe o **Vencimento** em hoje, escreva uma **Observação** se quiser, marque a confirmação e clique em **Confirmar fechamento**.
    - **Esperado:** a janela **Fechar 12/2026** explica "Gera um título a pagar no CNPJ devedor e um a receber no credor, por par." e avisa "Saldo zero não gera títulos. O título a pagar passa pela conferência e aprovação de outra pessoa.". Depois: "Fechamento nº 1 concluído." (ou o número seguinte) e "Mês já fechado no acerto nº 1.".
41. Abra a aba **Fechamentos** e clique em **Ver fechamento nº 1**.
    - **Esperado:** na lista, o mês 12/2026, a situação **Fechado** e, em **Quem fechou**, "Usuário" seguido de um código, sem o nome da pessoa. O detalhe mostra o mesmo par da prévia, "Títulos: Rede Demo Vacinas → Demo Imunizações", "A receber ·" com uma unidade de Salvador ou Fortaleza e o link **Ver título a receber**, e "A pagar ·" com uma unidade da Maceió ou da Recife e o link **Ver título a pagar**. Para o Financeiro, que fechou, não aparece **Estornar**.
42. Clique em **Ver título a pagar**. Depois, clique em **Conferir título**, marque a confirmação e clique em **Confirmar**.
    - **Esperado:** o título **A conferir**: "Acerto entre CNPJs · 12/2026 · a pagar a Demo Imunizações", **Documento** "Acerto nº 1", **Valor** R$ 5,00, **Categoria** "Acerto entre CNPJs (a pagar)", **Origem** "Acerto entre CNPJs" e a linha "Outro CNPJ da rede · Ver o acerto". Não há **Alterar** nem **Excluir**, nem aqui nem na lista **A pagar** (lá, a linha não tem **Ações**). Depois de conferir: **Em aberto**, sem **Aprovar pagamento** para o Financeiro, com o aviso "Você lançou, conferiu ou recebeu este registro. A aprovação cabe a outra pessoa.".
43. Como **Administrador**, abra o mesmo título (pelo **Ver título a pagar** do fechamento) e clique em **Aprovar pagamento**, marque a confirmação e clique em **Confirmar**. Depois, abra o **Ver título a receber**.
    - **Esperado:** o título a pagar fica **Aprovado para pagamento**. O título a receber está **Em aberto**, com a **Categoria** "Acerto entre CNPJs (a receber)", o link **Ver o acerto** e sem **Alterar** nem **Excluir**. A baixa, quando houver, é a do Financeiro de sempre.
44. Ainda como **Administrador**, em **Acerto entre CNPJs**, aba **Fechamentos**, clique em **Ver fechamento nº 1** e em **Estornar**. Escreva no **Motivo do estorno** "Teste de estorno da homologação", marque a confirmação e clique em **Confirmar estorno**. Depois, confira o **Extrato** e a **Prévia do mês** de dezembro de 2026 e a **Auditoria**.
    - **Esperado:** a janela **Estornar fechamento nº 1** explica "Cancela os dois títulos de cada par, e as linhas voltam para o próximo fechamento." e avisa "O estorno só é permitido sem baixa nos títulos e por outra pessoa.". Depois: "Fechamento nº 1 estornado. As linhas estão em aberto para o próximo fechamento.", a situação **Estornado** e "Estornado em …" com o motivo. Os dois títulos ficam **Cancelado**. No extrato, as linhas voltam a "Em aberto", e a prévia volta a mostrar **Fechar o mês**. A auditoria mostra "Acerto mensal entre CNPJs fechado" e "Acerto mensal entre CNPJs estornado".

## O que fica de fora

- **Ligar a chave da rede na rede real.** Depende da palavra do contador e do acordo entre os CNPJs, que são controladores em conjunto do cadastro (com o jurídico). Hoje a rede real tem um CNPJ só, então nada muda para ela.
- **O documento fiscal do acerto** (pendência P10, com o contador) e **a emissão da NF-e de transferência**, que é feita fora do sistema, pelo ERP ou pelo contador. O sistema só guarda e confere a chave; as chaves deste roteiro são fictícias.
- **A leitura do XML no recebimento da transferência:** fica de fora de propósito, porque o XML traz as quantidades e quebraria a conferência cega.
- **A sugestão de transferência** (seção 3.6 da análise) e **o relatório "Doses entre unidades"** (seção 3.4): ainda não foram construídos.
- **Liberar ou descartar as doses bloqueadas na chegada:** segue o fluxo dos bloqueios do M04, já homologado, com a decisão do responsável técnico.
- **Regras sanitárias a confirmar com o responsável técnico:** o tempo máximo de trânsito e a identificação da caixa e do termômetro no envio.
- **Pagamento de venda de outro CNPJ** (decisão M10-3), **compensação entre três ou mais CNPJs** (cada par fecha o próprio saldo) e **desfazer o recebimento de uma transferência**.
- **O painel gerencial** ainda não soma os títulos do acerto (consequência do ADR-0030, passo seguinte com a sessão do painel).

## Registro

Ao terminar, mande ao Claude o resultado no formato do [README desta pasta](README.md#4-como-registrar-o-homologado).

**Referências técnicas:** `.ai/architecture/M10-multiunidade.md` (seções 8.1 e 9.1 a 9.3) · `.ai/decisions/ADR-0024-transferencia-de-estoque-entre-unidades.md` · `.ai/decisions/ADR-0030-operacoes-entre-cnpjs.md` · `.ai/reports/T-0046-review.md` · `.ai/reports/T-0047-review.md` · `.ai/reports/T-0056-review.md`.
