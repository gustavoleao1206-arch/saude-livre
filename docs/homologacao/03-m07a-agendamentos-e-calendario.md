# Roteiro 03 — M07a Agendamentos e calendário

> **Situação:** agenda na unidade implementada em 23/11/2026 (ADR-0018 e ADR-0019; telas da T-0028, aprovadas em 24/11), com a próxima dose para a Recepção em 27/11 (T-0031). O calendário no sistema e o link de assinatura `.ics` vieram em 02/12/2026 (T-0058 e T-0060). Tudo esperando a homologação do proprietário.
> **Onde testar:** só no sistema local, com a rede de demonstração ([preparação](README.md#2-preparar-o-ambiente)). Nunca no ccasaude.com.

## Objetivo

Conferir que a unidade agenda a vacina pela tela e que:

- a grade da unidade define os horários e as vagas, e as exceções mudam uma data;
- o agendamento aceita a dose já vendida ou a vacina a vender na chegada, e sugere a data pelo cartão de vacinas;
- a dose fica reservada no estoque quando faltam 7 dias ou menos, no lote que vence primeiro;
- a chegada leva a pessoa à sala de vacina, a venda na chegada liga a dose ao horário, e a falta devolve a dose;
- a recepção resolve as pendências sem texto livre, e o WhatsApp funciona de forma simulada;
- a agenda aparece em lista, semana e mês, e o Dashboard mostra só contagens, sem nomes;
- o link do calendário (`.ics`) leva só os horários, sem o nome do paciente, e pode ser revogado.

## Quem testa

- **Gerente Teste Maceió** (`gerente.mcz@exemplo.test`): a grade, as exceções e o estoque.
- **Recepção Teste Maceió** (`recepcao.mcz@exemplo.test`): vendas, agendamentos, chegada, falta, pendências e o próprio link do calendário.
- **Aplicadora Teste Maceió** (`aplicador.mcz@exemplo.test`): a agenda do dia e o link para aplicar.
- **Administrador** (`admin@rede-demo.test`): o segundo vínculo da Recepção, os calendários assinados e a auditoria.

## Antes de começar

- O sistema local ligado (`pnpm dev`), as pessoas de teste criadas e a [base comum](README.md#24-base-comum) feita: a Influenza (lote `HOMOL-FLU1`) e a Hepatite B (lote `HOMOL-HB1`) com saldo e preço de R$ 150,00 na Demo Maceió - Ponta Verde.
- O [roteiro 02](02-m08-registro-de-aplicacoes.md) feito, ao menos a Parte A: a Aplicadora precisa do registro profissional para aplicar no passo 20.
- Todos os passos acontecem com a unidade ativa **Demo Maceió - Ponta Verde**, salvo quando o passo disser outra coisa.
- Faça o roteiro num dia só, **entre 8h e 19h** (hora de Maceió): o WhatsApp simulado só "envia" das 8h às 20h, e alguns passos precisam de horários livres ainda hoje. Separe cerca de duas horas: a Parte H espera um horário passar, e a Parte K espera a rotina da agenda, que roda 10 minutos depois de ligar o sistema e depois a cada hora.
- As pessoas são fictícias, da rede de demonstração:

  | Pessoa | Por que foi escolhida |
  |---|---|
  | Juliana Cavalcanti Moura | adulta, com CPF e WhatsApp |
  | Pedro Cavalcanti Moura | 4 anos; quem atende por ele é a mãe, a Juliana |
  | Maria José da Silva | adulta, com telefone sem WhatsApp |
  | José Pereira Holanda | 90 anos, só com telefone fixo |

- O WhatsApp é **simulado**: nada sai do computador. O texto das mensagens não é guardado; a tela mostra o modelo e a situação.

## Passo a passo

### Parte A — Grade da unidade (Gerente)

1. Entre como **Gerente Teste Maceió** e abra **Atendimento → Agendamentos**.
   - **Esperado:** a página **Agenda**, com "Agenda na unidade Demo Maceió - Ponta Verde"; os atalhos **Novo agendamento**, **Pendências (0)**, **Grade da unidade** e **Calendários assinados**; a **Visão** com **Lista**, **Semana** e **Mês**; e o aviso "A unidade ainda não tem grade de agendamento".
2. Clique em **Grade da unidade**.
   - **Esperado:** a página **Grade da unidade**, com o botão **Alterar** e a seção **Horários e vagas**: "Fuso da unidade: America/Maceio", **Intervalo** "15 minutos", **Vagas por horário** 1, **Antecedência mínima (minutos)** 0 e **Antecedência máxima (dias)** 90. Cada dia da semana aparece como "Fechado". Mais abaixo, a seção **Exceções · próximos 12 meses**, com "Nenhuma exceção cadastrada."
3. Deixe o intervalo, as vagas e as antecedências como estão. Em cada dia, de **Segunda-feira** a **Domingo**, clique no botão **Adicionar período** do dia (por exemplo, **Adicionar período · Segunda-feira**) e, no período que aparece, troque o **Início** para `07:00` e o **Fim** para `21:00`. Depois, em **Prévia dos horários**, escolha um **Dia da semana**.
   - **Esperado:** cada dia mostra um período. Os campos se chamam, por exemplo, "Início · Segunda-feira · Período 1": o número do período segue a ordem em que você os adicionou. A prévia mostra "07:00 · 07:15 · 07:30 · …" até "20:45". A grade abre todos os dias só para o teste funcionar em qualquer dia; a grade real é decisão sua.
4. Clique em **Salvar grade** e depois em **Voltar à agenda**.
   - **Esperado:** "Grade salva." Na agenda, o aviso some, e aparece o dia de hoje com "Nenhum agendamento neste dia." e os botões **Anterior**, **Hoje**, **Próximo** e **Atualizar agenda**.

### Parte B — Vender doses para agendar (Recepção)

5. Entre como **Recepção Teste Maceió** e abra **Comercial → Vendas e caixa → Nova venda**. Em **Pagador**, busque e escolha Juliana Cavalcanti Moura. No **Item 1**, escolha **Tipo do item** "Vacina", **Vacina ou serviço** "Influenza quadrivalente", **Quantidade em doses / unidades** 1, **Beneficiário** Juliana Cavalcanti Moura e **Quando aplicar** "Agendar". Clique em **Adicionar item** e faça o mesmo com a "Hepatite B". Clique em **Salvar rascunho**, depois em **Confirmar venda**, marque **Conferi os dados e confirmo esta operação** e clique em **Confirmar operação**. Por fim, clique em **Abrir detalhes da venda**.
   - **Esperado:** a tela mostra "Confirmada · R$ 300,00". No detalhe, a venda tem o número, o selo **Confirmada** e o pagamento **Em aberto** (não é preciso receber para agendar). Em **Itens e direitos de dose** aparecem "Influenza quadrivalente · dose 1 · Juliana Cavalcanti Moura · A aplicar" e o mesmo para a Hepatite B. Anote o número da venda.

### Parte C — Novo agendamento (Recepção)

6. Abra **Atendimento → Agendamentos → Novo agendamento**. Em **Buscar pessoa por nome**, digite "Juliana" e clique em Juliana Cavalcanti Moura.
   - **Esperado:** a seção **1. Pessoa** mostra o nome e o botão **Trocar pessoa**. Na seção **2. Doses**, **Doses compradas na unidade** lista "Adicionar Influenza quadrivalente · Dose 1 · Venda …" e "Adicionar Hepatite B · Dose 1 · Venda …", com o número da venda do passo 5. Em **Vacinas a vender na chegada**, aparecem "Adicionar Influenza quadrivalente · R$ 150,00 · A vender" e o mesmo da Hepatite B.
7. Clique em "Adicionar Influenza quadrivalente · Dose 1 · …" e abra **Próximas doses pelo cartão de vacinas**.
   - **Esperado:** em **Doses selecionadas**, "Influenza quadrivalente · Dose comprada", com "Pelo cartão: já pode tomar". A lista recolhível traz, entre outras linhas, "Influenza (gripe) · Dose anual: já pode tomar". A Recepção vê a sugestão sem ver o cartão de vacinas.
8. Na seção **3. Dia e hora**, deixe o **Dia** de hoje, clique no **primeiro horário livre** e em **Confirmar agendamento**.
   - **Esperado:** antes de confirmar, aparecem "Horários da unidade (America/Maceio). A reserva de estoque é feita a 7 dias da data.", a quantidade de "doses que valem na data" e os botões "HH:MM · 1 de 1 livres"; os horários que já passaram ficam desabilitados, com "· fora da antecedência". Depois de confirmar: **Agendamento criado**, "Juliana Cavalcanti Moura · dd/mm/aaaa às HH:MM" e a dose com o selo **Dose reservada** e "Dose reservada no lote HOMOL-FLU1 · Validade …". A reserva sai na hora porque a data está a menos de 7 dias, no lote que vence primeiro entre os que valem na data (o `HOMOL-FLU1` vence antes do `RNDSFALHA2` do roteiro 02).
9. Clique em **Voltar à agenda**, depois em **Novo agendamento**, e agende para a Juliana a **Hepatite B** comprada, hoje, no **próximo horário livre depois** do passo 8.
   - **Esperado:** **Agendamento criado**, com **Dose reservada** no lote HOMOL-HB1. Este horário vai virar falta na Parte H.
10. Agende para **Maria José da Silva**, hoje, num horário livre mais tarde, clicando em "Adicionar Influenza quadrivalente · R$ 150,00 · A vender".
    - **Esperado:** antes de confirmar, a seção **4. Confirmar** mostra "Influenza quadrivalente · A vender na chegada" e o aviso "Confirmação pelo WhatsApp na véspera, das 8h às 20h. Hoje o envio é simulado: nada sai de verdade." Depois, a dose aparece com os selos **A vender** e **Dose reservada**: a vacina a vender também é reservada, para a vaga não ficar sem vacina.
11. Agende para **Pedro Cavalcanti Moura**, **amanhã às 10:00**, a "Influenza quadrivalente" a vender. Para isso, troque o **Dia** para amanhã.
    - **Esperado:** na busca, "Pedro Cavalcanti Moura · 4 anos · menor". Em **Doses compradas na unidade**, "Nenhuma dose comprada pendente." O agendamento é criado com **Dose reservada**: amanhã está dentro dos 7 dias.
12. Agende para **José Pereira Holanda**, **amanhã**, a "Hepatite B" a vender. Veja o horário das 10:00, marque **Encaixe**, escolha "Outro motivo" em **Motivo do encaixe**, clique em 10:00 e confirme.
    - **Esperado:** antes do encaixe, o botão "10:00 · 0 de 1 livres · sem vaga" fica desabilitado; com o motivo, ele libera. Depois de confirmar, aparece o aviso "Encaixe acima das vagas". O encaixe vai para a auditoria.

### Parte D — Lista, semana, mês e o Dashboard (Recepção)

13. Clique em **Voltar à agenda** (Visão **Lista**) e depois em **Próximo**.
    - **Esperado:** hoje aparecem os dois horários da Juliana e o da Maria José, em ordem de horário. Cada um tem "HH:MM · nome", a idade, o selo **Agendado**, as doses com os selos e os botões **Ações** e **Registrar chegada**. Amanhã aparecem o Pedro ("4 anos · menor") e o José, este com o selo "Encaixe · Outro motivo". O atalho mostra **Pendências (2)**: a Maria José e o José, que não têm WhatsApp (Parte I). Se a rotina da agenda já tiver rodado, o Pedro também entra, com a confirmação da véspera sem resposta (Parte K), e a contagem fica 3. A Recepção não vê **Grade da unidade**; se abrir <http://localhost:3100/agendamentos/grade>, aparece "Você não tem acesso a esta área. Seu papel não permite esta ação na unidade ativa."
14. Clique em **Semana** (na **Visão**).
    - **Esperado:** o endereço termina em `?visao=semana`. O título mostra a semana de domingo a sábado, com os botões **Semana anterior**, **Hoje** e **Próxima semana**. Cada dia lista "HH:MM" e o nome, com a situação embaixo; o dia de hoje traz "· Hoje". Se amanhã cair na outra semana, use **Próxima semana**. Clicar num nome abre o **Detalhe do agendamento**.
15. Clique em **Mês**.
    - **Esperado:** o endereço termina em `?visao=mes`. Aparecem o nome do mês, os botões **Mês anterior**, **Hoje** e **Próximo mês** e o texto "Horários ativos por dia. Selecione um dia para abrir a semana." Cada dia mostra só a contagem: hoje, com "Hoje", "3 horários ativos"; amanhã, "2 horários ativos". Nenhum nome. Clique no dia de amanhã: abre a **Semana** daquela data.
16. Abra **Visão geral → Dashboard**.
    - **Esperado:** os cartões **Agendamentos de hoje** ("3 ativos") e **Próximos agendamentos** ("2 ativos"), cada um com **Ver agenda**, e o cartão **Agenda do mês**, com as mesmas contagens do passo 15 e nenhum nome (o Dashboard fica à vista de quem passa pela recepção). O link **Abrir a agenda** abre a Visão **Mês**.

### Parte E — Reserva no estoque (Gerente)

17. Como **Gerente**, abra **Suprimentos → Estoque de vacinas**. Em **Livro-razão**, escolha **Tipo de movimento** "Reserva".
    - **Esperado:** em **Por vacina**, a coluna **Reservado** mostra "3 doses" na Influenza quadrivalente (Juliana, Maria José e Pedro) e "2 doses" na Hepatite B (Juliana e José). O **Disponível** caiu na mesma quantidade, e o **Físico** não mudou. O livro-razão mostra cinco linhas "Reserva", cada uma com "+1 doses" em **Reservado** e "0 doses" em **Físico**. Se outro roteiro já tiver agendado doses, os números somam.

### Parte F — Chegada e aplicação

18. Como **Recepção**, na agenda de hoje, clique em **Registrar chegada** no horário da Influenza da Juliana.
    - **Esperado:** o selo passa a **Chegou**, e o cartão fica destacado. O botão **Registrar chegada** some. No menu **Ações**, **Alterar** e **Excluir** aparecem desabilitados, com "Somente agendamentos marcados ou confirmados podem ser alterados ou cancelados." No detalhe, "Chegada: Recepção Teste Maceió · …". A Recepção não tem o link para aplicar.
19. Entre como **Aplicadora Teste Maceió** e abra **Atendimento → Agendamentos**.
    - **Esperado:** a agenda sem **Novo agendamento** e sem **Grade da unidade**. No cartão da Juliana aparece o link **Aplicar · Influenza quadrivalente**. Nos outros cartões, o menu **Ações** tem os itens desabilitados, com "Sem permissão para gerir agendamentos."
20. Clique em **Aplicar · Influenza quadrivalente** e registre a aplicação até o fim (triagem e lote, como no roteiro 02), até **Registrar aplicação** e **Concluir**. Volte à agenda.
    - **Esperado:** abre **Aplicações**, com a janela **Registrar aplicação** da Juliana; a dose está no grupo **Reservadas**. Na escolha do lote, aparecem "O lote reservado para esta dose aparece primeiro." e a opção "HOMOL-FLU1 · … · Reservado para esta dose". Na agenda, o horário da Juliana passa a **Atendido**, com a dose "Aplicada". No estoque (Gerente), a Influenza fica com **Reservado** "2 doses", e o livro-razão ganha um movimento "Aplicação" com "-1 doses" em **Físico** e em **Reservado**.

### Parte G — Venda na chegada (Recepção)

21. Como **Recepção**, clique no horário da **Maria José da Silva** para abrir o detalhe. Clique em **Registrar chegada**, depois em **Vender as doses** e em **Criar venda**.
    - **Esperado:** depois da chegada, aparece o botão **Vender as doses**. A janela **Vender as doses** diz "Ao confirmar a venda, a dose entra sozinha no agendamento. Confirme e receba na tela de venda." e traz o **Pagador** Maria José da Silva. **Criar venda** abre a venda em **Rascunho**, com a Influenza quadrivalente por R$ 150,00.
22. Na venda, clique em **Confirmar venda**, marque **Conferi os dados e confirmo esta operação** e clique em **Confirmar operação**. Volte a **Agendamentos** e abra de novo o horário da Maria José.
    - **Esperado:** a venda fica **Confirmada**. No agendamento, a dose perdeu o selo **A vender** e continua com **Dose reservada**; o botão **Vender as doses** sumiu. Para a Aplicadora, o cartão agora mostra **Aplicar · Influenza quadrivalente** (não é preciso aplicar). O recebimento segue no caixa, como de costume.

### Parte H — Falta: a dose volta a pendente (Recepção)

23. Depois que passar o horário da **Hepatite B da Juliana** (passo 9), clique em **Atualizar agenda** e em **Registrar falta** nesse cartão.
    - **Esperado:** o botão **Registrar falta** só aparece depois do horário. O selo passa a **Faltou**, e a dose fica "Liberada (Falta)". No detalhe, "Falta: Recepção Teste Maceió · …". Não há multa nem bloqueio. Se ninguém registrar, a rotina da agenda marca a falta sozinha no dia seguinte.
24. Abra a venda da Juliana (**Vendas e caixa**, o número anotado no passo 5). Depois, como **Gerente**, abra o **Estoque de vacinas** e, no **Livro-razão**, o **Tipo de movimento** "Liberação de reserva".
    - **Esperado:** na venda, a Hepatite B voltou a "A aplicar" (a Influenza está "Aplicada"). No estoque, a Hepatite B tem **Reservado** "1 doses" (só a do José), e o livro-razão mostra a liberação no lote HOMOL-HB1, com "-1 doses" em **Reservado**.
25. Como **Recepção**, abra **Novo agendamento** para a Juliana. Adicione a **Hepatite B** comprada e também "Adicionar Influenza quadrivalente · R$ 150,00 · A vender". Agende para **daqui a 10 dias**.
    - **Esperado:** a Hepatite B voltou para **Doses compradas na unidade**. Na Influenza a vender aparece "Pelo cartão: a partir de dd/mm/aaaa" (um ano depois da aplicação do passo 20). Depois de confirmar, o aviso "A data fica antes do intervalo mínimo desta vacina (a partir de dd/mm/aaaa). Quem decide é o profissional na triagem." O aviso não impede o agendamento. As duas doses ficam com **Reserva a 7 dias da data** e "A reserva é feita a 7 dias da data": o estoque não muda agora.

### Parte I — Pendências, contato, cancelar e remarcar (Recepção)

26. Na agenda, clique em **Pendências**.
    - **Esperado:** a página **Pendências da recepção**, com "Envio simulado (nenhuma mensagem sai de verdade)" e o aviso "Envio simulado: nenhuma mensagem sai de verdade". O filtro **Motivo da pendência** começa em "Todos (N)" e lista cada motivo com a contagem. Aparece o cartão "dd/mm/aaaa às 10:00 · José Pereira Holanda" (e o do Pedro, se a rotina já rodou; ele fica para a Parte K), com o selo "Sem WhatsApp para a confirmação", "Quem atende: José Pereira Holanda · Própria pessoa" e o telefone dele, sem "· WhatsApp". A Maria José saiu da lista ao chegar. A lista cobre de hoje a 7 dias.
27. No cartão do José, clique em **Registrar contato**. Escolha **Canal** "Ligação" e **Resultado** "Não quer mais mensagens" e clique em **Confirmar**.
    - **Esperado:** a janela **Registrar contato** só tem **Canal** (Ligação, WhatsApp, SMS, E-mail) e **Resultado** (Confirmou, Cancelou, Não atendeu, Contato errado, Não quer mais mensagens), com os botões **Voltar** e **Confirmar**: não há campo de texto livre. O José continua na lista, agora com o selo "Não quer mais mensagens" e "Último contato: Não quer mais mensagens · Ligação · …". No detalhe dele, a seção **Contatos** mostra "Quem atendeu: José Pereira Holanda · Própria pessoa", "Ligação · Não quer mais mensagens" e "Registrado por Recepção Teste Maceió · …". É o mesmo efeito da resposta "SAIR" pelo WhatsApp.
28. No cartão do José, abra **Ações → Excluir**, escolha o **Motivo** "A pedido da pessoa" e clique em **Confirmar exclusão**. Abra o detalhe do José e, depois de um minuto, clique em **Atualizar agendamento**.
    - **Esperado:** a janela "Excluir este agendamento?" diz "O registro será cancelado e continua no histórico." e só libera **Confirmar exclusão** com um dos motivos: "A pedido da pessoa", "A pedido da unidade" ou "Outro motivo". O José sai das pendências. No detalhe: o selo **Cancelado**, "Cancelamento: Recepção Teste Maceió · … · A pedido da pessoa", a dose "Liberada (Cancelamento)" e, em **Mensagens**, "Aviso de cancelamento · Não enviada", com o código `no_whatsapp`: ele não tem WhatsApp. No estoque, a Hepatite B volta a **Reservado** "0 doses".
29. Na agenda de amanhã, no cartão do **Pedro**, abra **Ações → Alterar**. Na janela, escolha amanhã às **11:00** e clique em **Confirmar**.
    - **Esperado:** a janela **Remarcar agendamento** mostra "Pedro Cavalcanti Moura · dd/mm/aaaa às 10:00", as **Doses do agendamento** e os horários do dia. Depois de confirmar: "Novo horário: dd/mm/aaaa às 11:00." e o link **Ver novo agendamento**. O horário das 10:00 fica **Remarcado**, com a dose "Liberada (Remarcação)".
30. Clique em **Ver novo agendamento**. Espere um minuto e clique em **Atualizar agendamento**.
    - **Esperado:** o link "Remarcado de · ver horário anterior" e a dose com **Dose reservada**. Em **Mensagens**, "Aviso de remarcação · Enviada · Tentativas: 1", com o selo "Simulação — nada foi enviado". Fora das 8h às 20h, a mensagem fica "Na fila" até as 8h.

### Parte J — Exceção na grade (Gerente e Recepção)

31. Como **Gerente**, abra **Grade da unidade** e clique em **Nova exceção**. Escolha a **Data** de amanhã, o **Tipo** "Fechado" e o **Motivo** "Feriado de teste", e clique em **Criar exceção**. Depois, como **Recepção**, abra **Pendências** e, em **Novo agendamento** (para qualquer pessoa), o dia de amanhã.
    - **Esperado:** a janela **Nova exceção** diz "Altere o atendimento de uma data. O motivo deve descrever a mudança, sem dados de pessoas." Depois de criar: "1 agendamentos ativos ficaram fora do horário: eles estão nas pendências" e a linha "dd/mm/aaaa · Fechado · Feriado de teste". Nas pendências, o Pedro aparece com "Fora do horário da unidade": o horário não é cancelado sozinho, a recepção decide. No novo agendamento, amanhã mostra "A unidade está fechada nesta data: Feriado de teste", sem horários.
32. Como **Gerente**, na linha da exceção, abra **Ações → Excluir** e clique em **Confirmar exclusão**.
    - **Esperado:** a janela "Excluir esta exceção?" diz "A exceção será apagada. Os horários da grade voltam a valer nesta data." Depois: "Exceção removida." e "Nenhuma exceção cadastrada." O Pedro sai das pendências.

### Parte K — WhatsApp simulado (Recepção)

No sistema local, as respostas da pessoa ("Confirmar", "Preciso remarcar" e "SAIR") **não podem ser simuladas pela tela**: elas só chegam pelo WhatsApp oficial, que ainda não foi contratado. O que dá para ver aqui: as mensagens que "sairiam" (modelo e situação, com o selo da simulação), a lista de pendências e o contato da recepção, que tem os mesmos efeitos das respostas ("Confirmou" confirma; "Não quer mais mensagens" faz o papel do "SAIR", passo 27).

33. Espere a rotina da agenda passar (10 minutos depois de ligar o sistema e, depois, a cada hora). Abra o novo agendamento do Pedro, clique em **Atualizar agendamento** e depois abra **Pendências**.
    - **Esperado:** em **Mensagens**, além do aviso de remarcação, "Confirmação da véspera · Enviada · Tentativas: 1", com "Simulação — nada foi enviado". Nas pendências, o Pedro aparece com "Não respondeu à confirmação", "Quem atende: Juliana Cavalcanti Moura · Responsável legal", o telefone dela com "· WhatsApp" e a **Última mensagem**. A mensagem do menor vai para o responsável.
34. No cartão do Pedro, clique em **Registrar contato**, escolha "Ligação" e "Confirmou" e clique em **Confirmar**.
    - **Esperado:** o Pedro sai das pendências. Na agenda de amanhã, ele aparece com **Confirmado** e "Confirmado por Ligação"; no detalhe, "Confirmação: dd/mm/aaaa HH:MM".

### Parte L — Link do calendário (Recepção)

35. Como **Recepção**, clique no seu nome, no alto à direita (**Menu do usuário**), e em **Meu perfil**. Vá até a seção **Calendários**.
    - **Esperado:** os textos "Assine os horários da unidade no seu calendário. O link vale 90 dias. A renovação é indicada nos últimos 14 dias." e "O Google pode levar horas para atualizar; na Apple, o intervalo depende da configuração. A agenda oficial continua sendo a do sistema."; o campo **Unidade**, só com "Demo Maceió - Ponta Verde"; "Nenhum link de assinatura"; e o botão **Gerar link de assinatura**.
36. Clique em **Gerar link de assinatura**.
    - **Esperado:** a janela **Gerar link de assinatura** mostra, antes de gerar qualquer coisa, o aviso "Os horários desta unidade vão para o Google Agenda ou o Calendário da Apple, sem o nome do paciente: só 'Agendamento · Unidade', o horário e o link do detalhe no sistema, que pede login. Quem tiver o endereço vê os horários: não o compartilhe.", o nome da unidade e os botões **Cancelar** e **Confirmar**.
37. Clique em **Confirmar** e depois em **Copiar**. Cole o endereço numa nota do TextEdit, para usar nos passos 39, 40 e 43.
    - **Esperado:** a janela **Seu link de assinatura**, com "Este endereço não aparece de novo. Se perder, gere outro."; o campo **Endereço de assinatura**, que começa com `http://localhost:3100/api/v1/calendar-feeds/` e termina em `.ics`; "Endereço copiado." depois de **Copiar**; e as instruções do Google Agenda e do Calendário da Apple.
38. Clique em **Fechar painel** e recarregue a página.
    - **Esperado:** o endereço não aparece mais em lugar nenhum. A tabela mostra a linha do link: **Unidade**, **Criação**, **Validade** (90 dias depois), **Situação** "Em vigor", **Última busca do calendário** "Ainda não buscado", **Contagem de buscas** 0 e os botões **Renovar** e **Revogar**. Acima, "Esta unidade já tem um link em vigor. Renove para obter outro endereço.", e o botão principal passou a **Renovar**.
39. Cole o endereço numa aba nova do navegador. Abra o arquivo baixado (termina em `.ics`, na pasta Downloads) com o TextEdit (botão direito → **Abrir com** → **TextEdit**). Depois, recarregue **Meu perfil**.
    - **Esperado:** o arquivo é texto e começa com "BEGIN:VCALENDAR". Cada horário ativo (agendado, confirmado ou chegou, de 7 dias atrás a 60 dias à frente) vira um bloco "BEGIN:VEVENT", com "SUMMARY:Agendamento · Demo Maceió - Ponta Verde", o local da unidade, a descrição "Detalhes no Saúde Livre CRM (é preciso entrar no sistema)." e o link `http://localhost:3100/agendamentos/…` (linhas longas podem continuar na linha de baixo). Procure com `Cmd+F` "Juliana", "Pedro", "Maria" e "Influenza": nada aparece. Os horários cancelados, remarcados, com falta ou já atendidos não entram. Em **Meu perfil**, a **Contagem de buscas** passa a 1, e a **Última busca do calendário** mostra a hora.
40. *(Opcional)* Assine no Calendário do próprio Mac: abra o app Calendário, use o menu "Arquivo → Nova Assinatura de Calendário…", cole o endereço e confirme. Na janela seguinte, em "Localização", escolha "No Meu Mac" (não o iCloud) e confirme.
    - **Esperado:** os horários aparecem como "Agendamento · Demo Maceió - Ponta Verde", sem nomes. Só o próprio Mac alcança o `localhost`: o iCloud e o Google Agenda não, por isso a assinatura real fica fora deste roteiro. Para apagar, clique com o botão direito no calendário assinado e cancele a assinatura.

### Parte M — Link de outra unidade (Administrador e Recepção)

41. Como **Administrador**, abra **Administração → Usuários** e clique em **Recepção Teste Maceió**. Na seção **Papéis e unidades**, clique em **Adicionar vínculo**, escolha **Papel do vínculo 2** "Recepção" e **Unidade do vínculo 2** "Demo Recife - Boa Viagem", e clique em **Salvar vínculos**.
    - **Esperado:** "Alterações salvas." Na lista de usuários, a coluna **Vínculos** da Recepção mostra "Recepção · Demo Maceió - Ponta Verde" e "Recepção · Demo Recife - Boa Viagem".
42. Como **Recepção**, recarregue **Meu perfil**. Em **Calendários**, escolha a **Unidade** "Demo Recife - Boa Viagem" e clique em **Gerar link de assinatura**, **Confirmar** e **Fechar painel**.
    - **Esperado:** o campo **Unidade** agora lista as duas unidades. A janela mostra "Demo Recife - Boa Viagem". A tabela fica com duas linhas, Maceió e Recife, ambas "Em vigor". O seletor do alto continua em "Demo Maceió - Ponta Verde": gerar o link de outra unidade não troca a unidade ativa.
43. Na linha de **Demo Maceió - Ponta Verde**, clique em **Revogar** e em **Confirmar**. Depois, cole de novo o endereço do passo 37 numa aba nova.
    - **Esperado:** a janela "Revogar link de assinatura?" diz "O calendário assinado para de receber os horários." Depois, "Link revogado.", e a linha fica "Revogado", sem botões. O endereço não entrega mais o calendário: em vez do arquivo, aparece só um erro com "Registro não encontrado.". Se você assinou no Mac (passo 40), a agenda assinada esvazia na próxima atualização.

### Parte N — Calendários assinados e auditoria (Administrador)

44. Como **Administrador**, abra **Atendimento → Agendamentos → Calendários assinados**. Na linha da Recepção, clique em **Revogar** e em **Confirmar**.
    - **Esperado:** a página **Calendários assinados**, com a seção **Links da rede**: só o link em vigor, com **Pessoa** "Recepção Teste Maceió", **Unidade** "Demo Recife - Boa Viagem" e **Situação** "Em vigor" (o revogado no passo 43 não aparece). A janela de revogar diz "A pessoa deixa de receber os horários no calendário dela". Depois: "Link revogado." e "Nenhum link em vigor". No **Meu perfil** da Recepção, o link de Recife aparece "Revogado". Para voltar ao normal, tire o segundo vínculo: em **Papéis e unidades**, **Remover vínculo 2** e **Salvar vínculos**.
45. Abra **Administração → Auditoria**.
    - **Esperado:** aparecem, entre outros, "Grade de agendamento da unidade alterada", "Exceção na grade de agendamento criada", "Exceção na grade de agendamento removida", "Agendamento criado", "Agendamento remarcado", "Agendamento cancelado", "Chegada registrada", "Falta registrada", "Agendamento confirmado", "Contato do agendamento registrado", "Pessoa pediu para não receber mensagens do serviço", "Próximas doses da pessoa consultadas para agendar", "Link de assinatura da agenda gerado" e "Link de assinatura da agenda revogado". Os detalhes trazem datas, contagens e códigos, sem o nome do paciente, sem a vacina e sem o endereço do link.

## O que fica de fora

- **O M07b, vacinação em domicílio.** As decisões AG8 a AG10 já foram respondidas, mas a parte espera a conferência do responsável técnico (RDC 197/2017: equipe, kit de emergência, transporte na cadeia de frio e autorização da vigilância sanitária).
- **O WhatsApp oficial.** Depende da contratação, com o custo a decidir pelo proprietário, da verificação da empresa na Meta, da aprovação dos três modelos de mensagem e do contrato de operador de dados (LGPD). Até lá, o sistema local só simula o envio, e as respostas "Confirmar", "Preciso remarcar" e "SAIR" não podem ser testadas pela tela; elas e a falha de envio estão cobertas pelos testes automáticos. Na produção, o envio fica desligado.
- **A base legal das mensagens do serviço sem consentimento** (execução do contrato, com direito de oposição): o jurídico confirma junto com os termos do M11.
- **A assinatura real no Google Agenda e no Calendário da Apple (iCloud e iPhone).** Eles não alcançam o `localhost`, e o ccasaude.com tem dados reais, que não servem para teste. A assinatura real acontece no uso do dia a dia. O Google atualiza a cada várias horas, sem opção de mudar.
- **Agendar numa unidade que não é a da venda:** fica no roteiro 06 (M10). **O paciente marcar sozinho** depende do chatbot (M11 modo C), ainda não decidido.
- **O bloqueio e o recolhimento de um lote com dose reservada** (o bloqueio prevalece e a agenda procura outro lote): coberto pelos testes automáticos; entra no roteiro do estoque quando houver.

## Registro

Ao terminar, mande ao Claude o resultado no formato do [README desta pasta](README.md#4-como-registrar-o-homologado).

**Referências técnicas:** `.ai/architecture/M07-agendamentos.md` · `.ai/architecture/M07-calendario-externo.md` · `.ai/decisions/ADR-0018-agenda-e-reserva-de-estoque.md` · `.ai/decisions/ADR-0019-canal-de-mensagens-whatsapp.md` · `.ai/reports/T-0028-review.md` · `.ai/reports/T-0031-review.md` · `.ai/reports/T-0058-review.md` · `.ai/reports/T-0060-review.md`.
