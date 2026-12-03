# Roteiro 05 — M09 Pacotes

> **Situação:** implementado em 28/11/2026 (ADR-0016; telas da T-0027 e da T-0036; abas da T-0043), com os 10 testes de aceite do pedido automatizados e aprovados (10 de 10). Esperando a homologação do proprietário.
> **Onde testar:** só no sistema local, com a rede de demonstração ([preparação](README.md#2-preparar-o-ambiente)). Nunca no ccasaude.com.

## Objetivo

Conferir, pela tela, o pacote de vacinação do começo ao fim e os 10 testes de aceite do seu pedido de 28/11/2026:

- o modelo com versões: composição, prazo de uso, unidades autorizadas, duplicar e o resumo comercial;
- o termo do pacote (rascunho e publicação), o pacote na tabela de preços e na venda;
- a 1ª dose só com o pacote pago; as doses com a previsão; "Coberto pelo pacote" na agenda;
- a troca de vacina pela mesma linha do cartão e o cancelamento com a devolução (P4);
- o estorno com o produto descartado, o envio oficial simulado e as pessoas vacinadas com um lote;
- "Meus pacotes", o extrato, os relatórios e a demanda para compras;
- o uso em outra unidade autorizada do mesmo CNPJ e o prazo de uso.

| Teste de aceite do pedido | Passos |
|---|---|
| 1. Vender 2 doses de A e 1 de B e aplicar só uma de A | 9 a 16 |
| 2. Agendar A e B na mesma visita e aplicar só B | 17 a 19 |
| 3. Falta e depois remarcar | 20 e 21 |
| 4. Pagar em 3 parcelas e receber só a 1ª | 28 e 29 |
| 5. Vender numa unidade e aplicar em outra autorizada | 32 |
| 6. Confirmar a mesma aplicação em duas telas | 14 e 15 |
| 7. Mudar o preço e a composição de um modelo já vendido | 33 a 35 |
| 8. Cancelar o restante depois de uma aplicação | 26 e 27 |
| 9. Reprocessar um envio oficial que falhou | 22 e 23 |
| 10. Corrigir um lançamento com o produto descartado | 24 |

## Quem testa

- **Administrador** (`admin@rede-demo.test`): o modelo, o termo, os preços e a auditoria.
- **Caixa Teste Maceió** (`caixa.mcz@exemplo.test`): vende, recebe, pede a troca e o cancelamento e devolve.
- **Recepção Teste Maceió** (`recepcao.mcz@exemplo.test`): agenda as doses, registra a falta e confere "Meus pacotes", o extrato e os relatórios.
- **Aplicadora Teste Maceió** (`aplicador.mcz@exemplo.test`): aplica e reprocessa o envio oficial.
- **Gerente Teste Maceió** (`gerente.mcz@exemplo.test`): aprova a troca e o cancelamento, estorna a aplicação, consulta o lote e exporta os relatórios.
- **Financeiro Teste** (`financeiro@exemplo.test`): baixa a 1ª parcela do cartão.
- **Gerente Teste Recife** (`gerente.rec@exemplo.test`): aplica na outra unidade autorizada.

## Antes de começar

- O sistema local ligado (`pnpm dev`), as pessoas de teste criadas e a [base comum](README.md#24-base-comum) feita, com os saldos da Maceió e da Recife, as contas, a "Maquininha Fictícia" e os preços de R$ 150,00 da Influenza quadrivalente e da Hepatite B.
- O [roteiro 03](03-m07a-agendamentos-e-calendario.md) feito: ele deixa a grade da Demo Maceió - Ponta Verde pronta para agendar e uma dose de gripe aplicada na Juliana (usada no aviso do passo 35). O [roteiro 04](04-m11-crm-modo-a.md) (CRM) vem **antes** deste, porque este vende um pacote ao Pedro.
- **Lote para o envio com erro (teste 9):** a base comum já põe na Maceió o lote `RNDSFALHA1` da Hepatite B (10 doses, validade 12/2028). O envio oficial simulado recusa a 1ª tentativa de todo lote cujo número começa com `RNDSFALHA`. Se a sua base não tem esse lote, no passo 18 use o lote sugerido: nos passos 22 e 23 o envio já sai sem erro, e o teste do erro fica para depois (avise o Claude).
- **Falha conhecida (passo 32, teste de aceite 5):** hoje, a tela de aplicação só procura as doses vendidas na **própria unidade**. A dose do pacote vendido na Maceió aparece em **Meus pacotes** da Recife e pode ser agendada lá, mas o **Registrar aplicação** deve mostrar "Esta dose não está mais em aberto nesta unidade." A correção está na lista de [pendências conhecidas](README.md#6-pendências-conhecidas-antes-de-homologar). Até lá, anote o resultado do passo 32 e siga.
- **Registro profissional:** quem aplica precisa dele. A Aplicadora já o tem (roteiro 02). Para o **Gerente Teste Recife**, o Administrador abre **Administração → Usuários → Gerente Teste Recife** e, em **Registro profissional**, informa **Conselho** "COREN", **Número do registro** `99999` e **UF do registro** "PE", e clica em **Salvar registro**.
- **Caixa aberto hoje:** como **Caixa Teste Maceió**, em **Comercial → Vendas e caixa → Caixa**, escolha **Caixa da unidade** "Caixa 1", **Dinheiro contado na abertura** R$ 0,00, marque **Conferi os dados e confirmo esta operação** e clique em **Confirmar abertura** ("Caixa aberto. Você já pode receber vendas."). Se ficou um caixa aberto de outro dia, feche-o antes, como no roteiro 01.
- As pessoas são fictícias: **Juliana Cavalcanti Moura** paga os pacotes dos filhos, **Lívia Cavalcanti Moura** (bebê de 6 meses) e **Pedro Cavalcanti Moura** (4 anos). Nos menores, informe a Juliana como responsável presente quando a aplicação pedir.

## Passo a passo

### Parte A — Termo, modelo e preço (Administrador)

1. Entre como **Administrador** e abra **Comercial → Pacotes**.
   - **Esperado:** a página **Pacotes**, com "Pacotes de vacinação da rede" e as abas **Catálogo**, **Termo do pacote**, **Relatórios** e **Demanda para compras**. No **Catálogo**, os filtros **Buscar por nome** e **Situação** ("Ativos") e o botão **Novo pacote**.
2. Abra a aba **Termo do pacote**, clique em **Novo rascunho**, escreva em **Texto do termo** "Termo de teste da homologação. Não usar com clientes." e clique em **Salvar rascunho**.
   - **Esperado:** antes, os avisos "O texto passa pelo jurídico antes de publicar. Nenhum texto é preenchido automaticamente." e "Não há termo publicado. Só o Administrador publica o termo para permitir a venda de pacotes." Depois, "Rascunho salvo." e a seção "Versão 1 · Rascunho", com o botão **Publicar versão 1**.
3. Clique em **Publicar versão 1** e em **Confirmar publicação**.
   - **Esperado:** a janela **Publicar versão 1** avisa "Depois de publicado, o texto não muda. A venda passa a gravar esta versão." e "Confirme que o texto passou pelo jurídico." Depois, "Termo publicado." e a seção "Versão 1 · Publicado · Atual", sem o botão de publicar.
4. Volte ao **Catálogo** e clique em **Novo pacote**. Preencha **Nome do pacote** "Pacote Gripe e Hepatite B (teste)", **Descrição** "Pacote fictício da homologação", **Idade inicial (meses)** 6 e **Idade final (meses)** 108. Em **Condições comerciais**, desmarque **Sem prazo** e informe **Prazo de uso (meses)** 2; em **Unidades autorizadas além da unidade da venda**, marque "Demo Recife - Boa Viagem". Em **Composição e ordem de aplicação**: **Vacina 1** "Influenza quadrivalente · Influenza (gripe)", **Número de doses da vacina 1** 2 e **Intervalo sugerido em dias da vacina 1** 30; clique em **Adicionar vacina** e escolha **Vacina 2** "Hepatite B · Hepatite B", com 1 dose. Clique em **Salvar pacote**.
   - **Esperado:** a ajuda das idades diz "Os dois limites são opcionais. De 0 anos e 6 meses até 9 anos e 0 meses. 12 meses = 1 ano." A lista de vacinas só traz as que têm linha do cartão, e o intervalo só aparece com mais de uma dose. Depois de salvar: "Pacote criado." e o link **Abrir Pacote Gripe e Hepatite B (teste)**.
5. Clique no link para abrir o pacote.
   - **Esperado:** a página **Detalhes do pacote**, com "De 6 a 108 meses · Ativo", "Prazo de uso: 2 meses", "Unidades autorizadas: unidade da venda · Demo Recife - Boa Viagem", "Influenza quadrivalente × 2 doses · intervalo sugerido de 30 dias", "Hepatite B × 1 dose" e "Total: 3 doses · Composição versão 1". Os botões **Editar dados**, **Nova versão (composição e condições)**, **Duplicar** e **Desativar**. Em **Resumo comercial na unidade ativa**, o preço avulso de R$ 150,00 de cada vacina, "Soma dos avulsos: R$ 450,00" e "Preço do pacote: Preço não cadastrado". Em **Histórico de versões**, a "Versão 1", com quem criou.
6. Abra **Comercial → Vendas e caixa → Preços e serviços** e clique em **Novo preço**. Escolha **Tipo do item** "Pacote de vacinação", **Item** "Pacote Gripe e Hepatite B (teste)", **Origem do preço** "Rede" e **Novo preço** 400,00. Deixe a **Vigência** vazia (vale a partir de agora), marque **Conferi os dados e confirmo esta operação** e clique em **Cadastrar preço**. Depois, volte ao detalhe do pacote.
   - **Esperado:** "Preço cadastrado com a vigência informada." e a linha do pacote em **Preços vigentes**, com R$ 400,00 e a origem "Rede". No detalhe do pacote, o resumo comercial passa a mostrar "Preço do pacote: R$ 400,00" e "Desconto: R$ 50,00 (11,11%)".
7. No detalhe, clique em **Duplicar**, informe **Nome do novo pacote** "Pacote Gripe e Hepatite B (cópia)" e clique em **Duplicar pacote**. Na cópia, clique em **Desativar** e em **Confirmar situação**.
   - **Esperado:** abre o detalhe da cópia, com a mesma composição e as mesmas condições, na "Versão 1", e sem preço ("Preço do pacote: Preço não cadastrado"). A janela **Desativar pacote** diz "… As vendas existentes mantêm as doses e a composição gravadas." Depois, "Pacote atualizado." e a cópia fica "Inativo": no catálogo, ela só aparece com a **Situação** "Inativos" ou "Todos", e não entra em venda nova.
8. Entre como **Recepção Teste Maceió** e abra **Comercial → Pacotes**.
   - **Esperado:** a Recepção vê o catálogo e o detalhe, mas não vê **Novo pacote** nem os botões de edição. No **Termo do pacote**, vê só a versão publicada, sem **Novo rascunho**.

### Parte B — Venda do pacote (Caixa e Aplicadora)

9. Como **Caixa Teste Maceió**, abra **Vendas e caixa → Nova venda**. Em **Pagador**, escolha Juliana Cavalcanti Moura. No **Item 1**, escolha **Tipo do item** "Pacote de vacinação", **Pacote** "Pacote Gripe e Hepatite B (teste)" e **Beneficiário** Lívia Cavalcanti Moura.
   - **Esperado:** aparecem "Preço vigente: R$ 400,00 por pacote · Tabela da rede", a composição com o prazo e as unidades autorizadas, "Preço do pacote: R$ 400,00", "Economia sobre o avulso: R$ 50,00" e "Quantidade: 1 pacote". Não há o campo **Quando aplicar**: as doses do pacote nascem para agendar.
10. Clique em **Salvar rascunho**, depois em **Confirmar venda**, marque **Conferi os dados e confirmo esta operação**, clique em **Confirmar operação** e em **Abrir detalhes da venda**.
    - **Esperado:** a venda fica **Confirmada** e **Em aberto**, com total de R$ 400,00. No item, "Composição versão 1 · Termo versão 1" e o link **Imprimir termo do pacote**, sem avisos (a Lívia está na faixa de idade). Abaixo, a seção do pacote mostra o aviso "A primeira dose só é aplicada com o pacote pago" e as doses: "dose 1 de 2 · A aplicar" e "dose 2 de 2 · A aplicar" da Influenza e "dose 1 de 1 · A aplicar" da Hepatite B. Cada uma tem a **Previsão** (a 2ª da gripe, 30 dias depois) e, em **Detalhes de valores**, "Preço avulso na venda: R$ 150,00" e a "Parte do pacote", de cerca de R$ 133,33; as três partes somam R$ 400,00.
11. Entre como **Aplicadora Teste Maceió**, abra **Atendimento → Aplicações** e, no grupo **Pendentes**, clique em **Aplicar** na Influenza da Lívia.
    - **Esperado:** o cartão mostra "Coberto pelo pacote · Pacote Gripe e Hepatite B (teste)". A janela **Registrar aplicação** mostra "A dose do pacote só é aplicada com o pacote pago." e não deixa seguir. Feche a janela.
12. Como **Caixa**, na venda, clique em **Receber**. Escolha **Forma de pagamento** "Dinheiro", **Valor a receber** R$ 400,00 e **Valor entregue pelo cliente** R$ 400,00, marque a confirmação e clique em **Confirmar recebimento**.
    - **Esperado:** "Pagamento registrado. O recibo está disponível na seção Pagamentos." A venda passa a **Paga**, e o aviso da primeira dose some.
13. Clique em **Imprimir termo do pacote**.
    - **Esperado:** a página "Termo do pacote · versão 1", com "Venda N · Demo Maceió - Ponta Verde", "Pagador: Juliana Cavalcanti Moura", "Beneficiário: Lívia Cavalcanti Moura", a composição, "Total do item na venda: R$ 400,00", "Total pago no item: R$ 400,00", "Economia sobre o avulso na venda: R$ 50,00", o texto do termo, as linhas "Assinatura do contratante" e "Assinatura do beneficiário ou responsável" e "Este documento não é nota fiscal". Nenhum CPF. O botão **Imprimir termo do pacote** abre a impressão.

### Parte C — Primeira aplicação, em duas telas (Aplicadora)

14. Como **Aplicadora**, abra **Aplicações** em **duas abas** do navegador e, nas duas, clique em **Aplicar** na Influenza da Lívia. Na **aba 1**, siga as etapas (Pessoa e vacina, Triagem, Lote, Dose, via e local, Confirmar) até **Registrar aplicação**.
    - **Esperado:** a janela mostra "Coberto pelo pacote · Pacote Gripe e Hepatite B (teste)". No fim, "Aplicação registrada" e o **Comprovante de aplicação**, com "Pacote: Pacote Gripe e Hepatite B (teste)" e a seção **Envio oficial (RNDS)**. Clique em **Concluir**.
15. Na **aba 2**, siga as mesmas etapas e clique em **Registrar aplicação**.
    - **Esperado:** a tela recusa com "Esta dose não está disponível para aplicar: já foi aplicada, foi cancelada ou é de outra unidade." Fica uma aplicação só, um consumo do pacote e um movimento no lote.
16. Como **Recepção**, abra **Atendimento → Pacientes**, a Lívia, e a aba **Meus pacotes**.
    - **Esperado:** o pacote com "Compra em dd/mm/aaaa"; **Contratadas** 3, **Aplicadas** 1, **Disponíveis** 2, **Pago** R$ 400,00 e **A receber** R$ 0,00; "Próximo retorno: dd/mm/aaaa · sem agendamento"; "Prazo de uso: até dd/mm/aaaa" (dois meses depois da venda). Em **Detalhes**, o pagador, quem vendeu e a "Versão do pacote: 1". Na tabela das doses: "Influenza quadrivalente · 1ª de 2" **Aplicada**, com a data, "Demo Maceió - Ponta Verde · Lote HOMOL-FLU1" e "Profissional: Aplicadora Teste Maceió"; as outras duas "A aplicar", "Sem agendamento" e "Ainda não aplicada", com o link **Agendar dose**. Na venda, nada mudou: R$ 400,00 pagos e nenhuma cobrança nova. No estoque, o lote HOMOL-FLU1 teve um movimento "Aplicação".

### Parte D — Duas doses na mesma visita, falta e prazo (Recepção e Aplicadora)

17. Em **Meus pacotes**, clique em **Agendar dose** na Hepatite B. No **Novo agendamento**, adicione também "Influenza quadrivalente · Dose 2 · Venda N", escolha um horário livre de **hoje** e clique em **Confirmar agendamento**.
    - **Esperado:** a Lívia e a Hepatite B já vêm escolhidas. Em **Doses compradas na unidade**, cada dose do pacote traz "Coberto pelo pacote · Pacote Gripe e Hepatite B (teste)". Na Influenza, "Pelo cartão: a partir de dd/mm/aaaa" (um mês depois da 1ª dose). Depois de confirmar, o aviso "A data fica antes do intervalo mínimo desta vacina (…). Quem decide é o profissional na triagem." e as duas doses com **Dose reservada** e "Coberto pelo pacote · Pacote Gripe e Hepatite B (teste)".
18. Como **Aplicadora**, em **Aplicações**, no grupo **Reservadas**, clique em **Aplicar** na **Hepatite B** da Lívia (sem registrar a chegada). Na etapa **Lote**, escolha o lote `RNDSFALHA1`, preencha **Motivo para escolher outro lote** com "Teste do envio oficial" e registre a aplicação.
    - **Esperado:** na etapa do lote, "O lote reservado para esta dose aparece primeiro." e a opção "HOMOL-HB1 · … · Reservado para esta dose". Com outro lote, o motivo é obrigatório. "Aplicação registrada."
19. Como **Recepção**, abra o agendamento da Lívia na **Agenda**. Depois, em **Ações → Alterar**, remarque para o **próximo horário livre de hoje** e clique em **Confirmar**.
    - **Esperado:** antes de remarcar, a Hepatite B está "Aplicada", a Influenza "Em aberto", com **Dose reservada** e "Coberto pelo pacote · …", e o horário continua **Agendado**: a dose não aplicada fica disponível. A janela **Remarcar agendamento** só traz a Influenza. Depois: "Novo horário: … às HH:MM." O horário antigo fica **Remarcado**, e o novo traz só a Influenza, reservada. Não registre a chegada: com ela, a dose que sobra só volta para agendar quando a rotina fecha o dia.
20. Depois que passar o horário novo, clique em **Registrar falta** nele. Abra **Meus pacotes** da Lívia e, como **Gerente**, o **Livro-razão** do lote HOMOL-FLU1 em **Estoque de vacinas**.
    - **Esperado:** o horário fica **Faltou**. Em **Meus pacotes**, a "Influenza quadrivalente · 2ª de 2" volta a "A aplicar" e "Sem agendamento"; **Aplicadas** 2 e **Disponíveis** 1. No livro-razão, só "Reserva" e "Liberação de reserva" para esta dose: o **Físico** não mudou, e nada foi consumido.
21. Em **Meus pacotes**, clique em **Agendar dose** na Influenza. Escolha um dia **daqui a 75 dias**, um horário e **Confirmar agendamento**. Depois, troque o **Dia** para **daqui a 35 dias** e confirme de novo.
    - **Esperado:** a 1ª tentativa é recusada com "O prazo de uso deste pacote venceu. A dose não é mais aplicada nem agendada; o valor volta pelo cancelamento." e, na dose, "O prazo de uso desta dose termina em dd/mm/aaaa": o pacote vale dois meses. A 2ª tentativa cria o horário, com **Reserva a 7 dias da data**. Em **Meus pacotes**, "Próximo retorno: dd/mm/aaaa HH:MM · Demo Maceió - Ponta Verde", e a dose mostra a **Data agendada** e o link **Reagendar**. A confirmação da véspera vai sair só para este horário novo.

### Parte E — Envio oficial e estorno com o produto descartado

22. Como **Aplicadora**, espere meio minuto. Abra **Pacientes → Lívia → Cartão de vacinas** e, em **Histórico de aplicações**, veja a Hepatite B e a Influenza.
    - **Esperado:** as duas trazem "Pacote: Pacote Gripe e Hepatite B (teste)". Na Hepatite B (lote RNDSFALHA1), o **Envio oficial (RNDS)** mostra "Erro no envio", a mensagem "SIM-LOTE: Lote não localizado no SI-PNI (simulação). Confira o lote e reprocesse o envio." e o botão **Reprocessar**. Na Influenza, "Envio simulado (sem valor oficial)" e "Identificador: SIM-RNDS-…". Nunca aparece "Envio confirmado".
23. Na Hepatite B, clique em **Reprocessar** e em **Confirmar reprocessamento**. Espere meio minuto e clique em **Atualizar**.
    - **Esperado:** a janela **Reprocessar envio oficial** diz "O envio volta para a fila. A aplicação não muda." Depois, "Envio simulado (sem valor oficial)", com o identificador. Continua uma aplicação só, com um envio. O mesmo aparece em **Atendimento → Envios ao DataSUS**.
24. Ainda como **Aplicadora**, abra **Ações** na Hepatite B. Depois, entre como **Gerente Teste Maceió**, abra a mesma aplicação, clique em **Ações → Excluir** e preencha **Motivo do estorno** "Registro feito por engano". Marque **O produto foi descartado (não volta ao estoque)**, escolha **Motivo da perda** "Quebra ou avaria" e clique em **Confirmar estorno**.
    - **Esperado:** para a Aplicadora, **Excluir** aparece desabilitado com "Quem registrou esta aplicação não pode estorná-la. Peça a outra pessoa autorizada." Para o Gerente, a janela **Estornar aplicação** diz "Lívia Cavalcanti Moura · Hepatite B. O registro permanece no histórico e a pessoa recupera a dose. Sem descarte, a dose volta ao lote." e, com o descarte, "A pessoa recupera a dose contratada. A perda fica registrada no lote." Depois: a aplicação aparece riscada, com "Produto descartado" e "Aplicação estornada" (quem, quando e o motivo). Em **Meus pacotes**, a Hepatite B volta a "A aplicar". No livro-razão do lote RNDSFALHA1, um "Estorno de aplicação" (+1 no físico) e uma "Perda" (−1): a dose não volta ao disponível. Em seguida, o envio oficial ganha a linha "Cancelamento: …".
25. Como **Gerente**, em **Suprimentos → Estoque de vacinas**, no lote HOMOL-FLU1, clique em **Pessoas vacinadas com este lote**.
    - **Esperado:** a janela avisa "Esta consulta fica na auditoria." e mostra "Lote HOMOL-FLU1" e a tabela com **Pessoa**, **Unidade**, **Vacina**, **Dose**, **Data**, **Origem** e **Situação**: a Lívia com "Pacote: Pacote Gripe e Hepatite B (teste)" e a Juliana do roteiro 03 com "Avulsa", ambas "Aplicada", e a Helena do roteiro 02, "Estornada". No lote RNDSFALHA1, a Lívia aparece "Estornada".

### Parte F — Cancelar o restante com devolução (Recepção, Caixa e Gerente)

26. Como **Recepção**, em **Meus pacotes** da Lívia, clique em **Reagendar** na Influenza, depois em **Excluir**, escolha o **Motivo** "A pedido da pessoa" e clique em **Confirmar exclusão**. Como **Caixa**, abra a venda da Lívia e clique em **Excluir**. Marque as duas doses a aplicar, informe em **Devolver do recibo N** o valor de R$ 250,00 e o **Motivo do cancelamento** "Desistência do restante do pacote", marque a confirmação e clique em **Enviar pedido de cancelamento**.
    - **Esperado:** o horário fica **Cancelado**, e a dose volta a "A aplicar" (só a dose a aplicar entra no cancelamento). A janela **Pedir cancelamento com devolução** lista as três doses; a "Influenza quadrivalente · dose 1 de 2 · Aplicada" não pode ser marcada. Com as duas marcadas: "Pago no pacote: R$ 400,00", "Aplicadas e que ficam pelo preço avulso: R$ 150,00" e "A devolver: R$ 250,00" (a dose aplicada vale pelo avulso, sem multa). O plano mostra "Forma original: Dinheiro do caixa". Depois: "Pedido de cancelamento enviado para aprovação."
27. Como **Gerente**, abra **Vendas e caixa → Aprovações** e, no pedido "Cancelamento com devolução · Venda N", clique em **Aprovar pedido**, marque a confirmação e clique em **Confirmar decisão**. Como **Caixa**, na venda, em **Devoluções**, clique em **Executar devolução do recibo N · Dinheiro do caixa · R$ 250,00**, marque a confirmação e clique em **Confirmar devolução**. Abra **Meus pacotes** da Lívia.
    - **Esperado:** enquanto o pedido espera, a venda mostra "Há um pedido pendente. Aguarde a decisão ou retire seu próprio pedido.": quem pede não aprova. Depois da aprovação, "Decisão registrada com sucesso." A devolução diz "O dinheiro sairá do seu caixa aberto. Imprima o comprovante e peça a assinatura do cliente." e termina com "Devolução executada. Imprima o comprovante para assinatura do cliente." Em **Meus pacotes**: **Contratadas** 3, **Aplicadas** 1, **Disponíveis** 0, **Canceladas** 2 e **Pago** R$ 150,00. A gripe aplicada continua no **Cartão de vacinas**, sem estorno.

### Parte G — Parcelado no cartão, troca de vacina e outra unidade

28. Como **Caixa**, faça uma **Nova venda** do mesmo pacote para a pagadora **Juliana** e o beneficiário **Pedro Cavalcanti Moura**, e confirme-a. Clique em **Receber** e escolha **Forma de pagamento** "Cartão de crédito", **Valor a receber** R$ 400,00, **Maquininha** "Maquininha Fictícia", **NSU** `654321`, **Modo do crédito** "Parcelado pela clínica" e **Parcelas** 3. Confirme o recebimento.
    - **Esperado:** a venda fica **Paga**. Em **Pagamentos**, "Recibo N · Cartão de crédito · R$ 400,00", "Maquininha Fictícia · NSU 654321 · 3 parcela(s)" e a situação "A confirmar pelo banco".
29. Entre como **Financeiro Teste** e abra **Gestão → Financeiro → A receber**. Filtre **Tipo de contraparte** "Adquirente" e **Contraparte** "Maquininha Fictícia". Marque a 1ª das três parcelas desta venda, clique em **Baixar selecionados (1)**, escolha em **Conta da baixa** a conta do banco, confira o **Valor depositado pelo adquirente** (já vem com o líquido), marque a confirmação e clique em **Confirmar baixa**. Depois, como **Caixa**, abra **Meus pacotes** do Pedro.
    - **Esperado:** antes da baixa, três parcelas do cartão "Em aberto", que somam R$ 400,00, com vencimentos a 30, 60 e 90 dias. Depois, a 1ª fica "Baixado", e as outras duas continuam "Em aberto". Em **Meus pacotes**: **Pago** R$ 400,00 e **A receber** R$ 0,00 (o que falta receber é da maquininha, não da família) e **Aplicadas** 0: o extrato só conta as doses aplicadas.
30. Como **Caixa**, na venda do Pedro, clique em **Trocar vacina, dose 2 de Influenza quadrivalente**. Escolha **Nova vacina da mesma linha** "Influenza trivalente", escreva em **Motivo da troca** "Falta da quadrivalente no fornecedor" e clique em **Pedir troca**. Depois, clique em **Trocar vacina, dose 1 de Hepatite B**.
    - **Esperado:** a janela **Trocar vacina do pacote** diz "Sem diferença de preço. Outra pessoa aprova. Para outra vacina, cancele a dose e venda a outra à parte." e mostra "Linha do cartão: Influenza (gripe)"; a lista só traz vacinas da gripe. Depois: "Pedido de troca enviado para aprovação." Na Hepatite B, a janela avisa "Não há outra vacina ativa da mesma linha do cartão. Para outra vacina, cancele a dose e venda a outra à parte." e não tem **Pedir troca**.
31. Como **Gerente**, em **Vendas e caixa → Aprovações**, no pedido "Troca de vacina do pacote · Venda N", clique em **Aprovar pedido**, marque a confirmação e clique em **Confirmar decisão**. Abra a venda do Pedro.
    - **Esperado:** o pedido mostra "Troca da dose do pacote · dose 2 de 2", "Beneficiário: Pedro Cavalcanti Moura", "Influenza quadrivalente → Influenza trivalente" e "Sem diferença de preço. Outra pessoa aprova." Depois, na venda, a 2ª dose da gripe passa a "Influenza trivalente", com o mesmo "Preço avulso na venda" e a mesma "Parte do pacote".
32. Entre como **Gerente Teste Recife** (unidade ativa Demo Recife - Boa Viagem), abra **Pacientes → Pedro Cavalcanti Moura → Meus pacotes** e clique em **Registrar aplicação** na "Influenza quadrivalente · 1ª de 2". Registre a aplicação no lote **HOMOL-FLU2**. Depois, confira **Meus pacotes** em Recife e, como **Caixa**, em Maceió.
    - **Esperado:** em Recife, o pacote aparece com "Compra em dd/mm/aaaa · Venda da unidade Demo Maceió - Ponta Verde" e os mesmos números de Maceió. A janela **Registrar aplicação** traz "Coberto pelo pacote · …" e "Dose vendida em Demo Maceió - Ponta Verde: o lote baixado é o desta unidade." Depois, nas duas unidades, **Aplicadas** 1 e a dose com "Demo Recife - Boa Viagem · Lote HOMOL-FLU2". O lote da Maceió não muda; o de Recife tem o movimento "Aplicação". A venda continua sendo da Maceió.

### Parte H — Nova versão do modelo (Administrador e Caixa)

33. Como **Administrador**, no detalhe do pacote, clique em **Nova versão (composição e condições)**, troque o **Número de doses da vacina 2** (Hepatite B) para 2, com **Intervalo sugerido em dias da vacina 2** 30, e clique em **Salvar nova versão**. Em **Preços e serviços**, clique em **Novo preço de Pacote Gripe e Hepatite B (teste)**, confira **Origem do preço** "Rede", informe **Novo preço** 520,00, marque a confirmação e clique em **Cadastrar preço**.
    - **Esperado:** "Pacote atualizado." O detalhe mostra "Total: 4 doses · Composição versão 2"; o **Histórico de versões** traz a "Versão 2" e a "Versão 1", com "Cada venda guarda a versão do dia: mudar aqui vale só para as vendas novas." O resumo comercial passa a "Soma dos avulsos: R$ 600,00", "Preço do pacote: R$ 520,00" e "Desconto: R$ 80,00 (13,33%)".
34. Abra as vendas da Lívia e do Pedro.
    - **Esperado:** as duas continuam com "Composição versão 1 · Termo versão 1", três doses e os mesmos valores por dose. Em **Meus pacotes**, "Versão do pacote: 1".
35. Como **Caixa**, comece uma **Nova venda** do pacote com a **Juliana** como pagadora e beneficiária e clique em **Salvar rascunho**. Em **Vendas e caixa**, abra o "Rascunho" da lista. Depois, clique em **Excluir** e em **Confirmar exclusão**.
    - **Esperado:** a composição mostra a versão 2 (Hepatite B × 2 doses), "Preço do pacote: R$ 520,00" e "Economia sobre o avulso: R$ 80,00". No rascunho, "Composição versão 2 · Termo versão 1" e os avisos "Fora da faixa etária indicada para o pacote" e "Já tomou uma vacina da mesma linha do cartão; confira o cartão antes de vender" (a gripe do roteiro 03). Os avisos não bloqueiam. A janela "Excluir este rascunho?" diz "O rascunho será descartado. Esta ação não pode ser desfeita.", e o rascunho some.

### Parte I — Extrato, relatórios, demanda e auditoria

36. Como **Recepção**, em **Meus pacotes** da Lívia, clique em **Emitir extrato**.
    - **Esperado:** a página **Extrato de pacotes**, com o nome da Lívia, o pacote, os números, as doses com a aplicação (data, unidade, lote e profissional) e "Este documento não é nota fiscal". Nenhum CPF e nenhum link de ação. O botão **Imprimir extrato** abre a impressão.
37. Abra **Comercial → Pacotes → Relatórios**, mantenha o mês atual e a unidade Demo Maceió - Ponta Verde e clique em **Aplicar filtros**.
    - **Esperado:** "Relatórios" e "Planejamento por unidade, sem dados pessoais"; os filtros **De**, **Até**, **Unidade**, **Pacote** e **Vacina**. Os cartões "Pacotes vendidos" (2: Lívia e Pedro), "Total vendido", "Recebido", "A receber", "Aplicadas no período", "Pendentes hoje", "Agendadas hoje", "Vencidas hoje", "Pessoas a chamar" e "Doses a chamar", só com números; o link **Ver na lista de contatos do CRM**; as tabelas por pacote e por vacina. Nenhum nome de pessoa. A Recepção não vê os botões de exportar.
38. Abra a aba **Demanda para compras**, mantenha o período (hoje a 29 dias) e clique em **Aplicar filtros**.
    - **Esperado:** o filtro **Unidade** começa na unidade ativa e tem também a opção "Todas as minhas". A tabela por vacina traz "A entregar de pacote", "A entregar avulsas", "Agendadas no período", "Estoque disponível por unidade" e "Falta para o agendado", com "Estoque suficiente" ou "Faltam N doses". Sem nomes de pessoas.
39. Entre como **Gerente** e repita os passos 37 e 38. Na aba **Relatórios**, escolha **Agrupar o arquivo por** "Vacina" e clique em **Aplicar filtros**, **Baixar CSV (Excel)** e **Imprimir ou salvar em PDF**.
    - **Esperado:** aparecem "Resultado dos filtros aplicados", os dois botões e o aviso "CSV e impressão ficam na auditoria. Limite de 30 por hora por pessoa." O CSV é baixado com "Arquivo gerado. A exportação fica registrada na auditoria.", e a impressão abre numa aba nova. A **Demanda para compras** tem os mesmos botões.
40. Como **Administrador**, abra **Administração → Auditoria**.
    - **Esperado:** aparecem, entre outros, "Rascunho do termo do pacote criado", "Termo do pacote publicado", "Pacote de vacinação cadastrado", "Pacote de vacinação desativado", "Nova composição do pacote de vacinação", "Preço de venda cadastrado", "Pedido de aprovação da venda criado", "Pedido de aprovação da venda aprovado", "Devolução executada", "Aplicação estornada", "Envio oficial da aplicação com erro", "Envio oficial da aplicação reprocessado", "Pacotes da pessoa abertos" e "Pessoas vacinadas com um lote consultadas".

## O que fica de fora

- **P8, a lista de pacotes do SuaERPWeb:** o catálogo real (nomes, composição e preços) depende da lista que o proprietário vai mandar. Este roteiro usa um pacote fictício.
- **P10, o contador:** a nota fiscal da venda do pacote e o tratamento contábil. A NFS-e simulada é conferida no roteiro 07.
- **O termo aprovado pelo jurídico** (e as regras P3, P4, P7 e o prazo de uso, Q2) antes do uso com clientes. O texto deste roteiro é só de teste.
- **O envio real à RNDS:** depende do credenciamento do estabelecimento (CNES), do certificado digital, do transmissor oficial e dos dados que o registro exigir. Aqui o envio é sempre simulado, sem valor oficial.
- **Os lembretes pelo WhatsApp oficial:** dependem da contratação (custo a decidir); no sistema local o envio é simulado (roteiro 03).
- **O uso entre CNPJs diferentes** (Salvador e Fortaleza): só vale com a chave da rede ligada, que é o acerto entre CNPJs (roteiro 06). Na rede real, a chave fica desligada até a palavra do contador.
- **A dose com o prazo já vencido na sala de vacina:** o prazo mínimo é de um mês e não dá para fazê-lo vencer no mesmo dia. O passo 21 confere a recusa do agendamento depois do prazo; a recusa da aplicação está coberta pelos testes automáticos.
- **A baixa automática da maquininha:** não há integração com a credenciadora; a baixa é manual, pelo extrato.

## Registro

Ao terminar, mande ao Claude o resultado no formato do [README desta pasta](README.md#4-como-registrar-o-homologado).

**Referências técnicas:** `.ai/architecture/M09-pacotes.md` · `.ai/decisions/ADR-0016-pacote-como-item-da-venda.md` · `.ai/reports/M09-aceite-2026-11-28.md` · `.ai/reports/T-0027-review.md` · `.ai/reports/T-0036-review.md` · `.ai/reports/T-0041-review.md` · `.ai/reports/T-0043-review.md`.
