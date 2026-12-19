# Roteiro 02 — M08 Registro de aplicações

> **Situação:** implementado de 21 a 29/11/2026 (ADR-0013 e ADR-0014; telas das T-0021, T-0022, T-0023 e T-0025; painel dos envios ao DataSUS da T-0045; "Alterar" e "Excluir" da T-0051), esperando a homologação do proprietário.
> **Onde testar:** só no sistema local, com a rede de demonstração ([preparação](README.md#2-preparar-o-ambiente)). Nunca no ccasaude.com.

## Objetivo

Conferir que a sala de vacina registra cada dose aplicada com rastreabilidade completa, e que:

- só aplica quem tem registro profissional, cadastrado por outra pessoa;
- a aplicação passa pela triagem, sugere o lote que vence antes e pede o motivo para usar outro;
- a mesma operação tira a dose do lote e o direito de dose da venda;
- o menor de idade só é vacinado com o responsável presente;
- o cartão de vacinas mostra as doses da rede e as de outro local, com a situação vacinal;
- o estorno é feito por outra pessoa e devolve a dose ao lote e à venda, sem apagar o registro;
- cada aplicação entra na fila de envio ao DataSUS (simulado), com o painel dos envios e o reprocessamento dos que voltam com erro;
- tudo fica na auditoria, sem dado de saúde.

## Quem testa

- **Administrador** (`admin@rede-demo.test`): cadastra o registro profissional e confere o catálogo e a auditoria.
- **Recepção Teste Maceió** (`recepcao.mcz@exemplo.test`): faz a venda e a parte opcional do CPF.
- **Aplicadora Teste Maceió** (`aplicador.mcz@exemplo.test`): conta o estoque, aplica na adulta e acompanha os envios.
- **Gerente Teste Maceió** (`gerente.mcz@exemplo.test`): aprova o inventário, aplica no menor, abre o cartão de vacinas e estorna.

Todos trabalham na unidade **Demo Maceió - Ponta Verde**. Para ter duas pessoas abertas ao mesmo tempo, use outro navegador (as janelas anônimas dividem o mesmo login).

## Antes de começar

- O sistema local ligado (`pnpm dev`), as pessoas de teste criadas e a [base comum](README.md#24-base-comum) feita: o lote `HOMOL-FLU1` da Influenza 4V Fictícia na Maceió e o preço de rede de R$ 150,00 da **Influenza quadrivalente**.
- Pessoas fictícias da rede de demonstração usadas aqui: **Helena Dantas Rocha** (adulta, com CPF e WhatsApp) e o filho **Davi Dantas Rocha** (7 anos), de quem ela é a responsável legal.
- O envio ao DataSUS é **simulado**: a fila roda sozinha a cada 30 segundos, e nada sai do computador. O simulado recusa, de propósito, o primeiro envio de um lote cujo número começa com `RNDSFALHA`. A Parte B cria um lote assim da Influenza (`RNDSFALHA2`) para testar o reprocessamento; o `RNDSFALHA1` da base comum, da Hepatite B, fica para o roteiro 05.
- Quando um passo pedir para esperar o envio, aguarde cerca de 1 minuto e recarregue a página (`Cmd+R`).
- **Corrigido em 03/12/2026 (Parte E):** a **Aplicadora** já registra a aplicação num **menor de idade**. A tela mostra só os nomes dos responsáveis ativos, sem abrir a ficha do paciente. O roteiro ainda usa o Gerente na Parte E; repita a Parte E com a Aplicadora para conferir a correção.

## Passo a passo

### Parte A — Registro profissional (Administrador)

1. Como Administrador, abra **Administração → Usuários** e clique no nome **Aplicadora Teste Maceió**.
   - **Esperado:** abre **Detalhes do usuário**. A seção **Registro profissional** diz "O registro profissional é exigido para aplicar vacinas. Informe o conselho, o número e a UF." e tem os campos **Conselho** (já com COREN), **Número do registro** e **UF do registro**. Abaixo, **CNS do vacinador (opcional)**, com o texto "A RNDS identifica o vacinador pelo CNS, que precisa estar lotado no CNES da unidade." O botão **Remover registro** está desabilitado: ainda não há registro.
2. Preencha **Número do registro** `123456`, **UF do registro** `AL` e, no CNS, um número com o último dígito errado: `987 6543 2109 8765`. Clique em **Salvar registro**.
   - **Esperado:** "Revise o CNS do vacinador." e, no campo, "Informe um CNS válido com 15 dígitos." Nada é salvo.
3. Corrija o CNS para `987 6543 2109 8766` (fictício) e clique em **Salvar registro**.
   - **Esperado:** "Registro profissional salvo." O CNS não aparece mais inteiro: só `••• •••• •••• ••66`, com os botões **Trocar** e **Remover**.
4. Volte a **Usuários**, abra **Gerente Teste Maceió** e salve o registro **COREN**, número `654321`, UF `AL`, sem CNS.
   - **Esperado:** "Registro profissional salvo." O Gerente também vai aplicar, na Parte E.
5. Ainda em **Usuários**, abra o **seu próprio** usuário, o do administrador.
   - **Esperado:** a seção **Registro profissional** não mostra o formulário. Aparece "Você não pode gerenciar este usuário: ele tem acessos além dos seus." e o botão **Tentar novamente**. Ninguém cadastra o próprio registro: quem aplica depende de outra pessoa para isso.

### Parte B — Um lote para o erro simulado (Aplicadora e Gerente)

6. Entre como **Aplicadora Teste Maceió** (no primeiro acesso, troque a senha) e confira o menu.
   - **Esperado:** aparecem **Atendimento → Aplicações**, **Atendimento → Envios ao DataSUS** e **Suprimentos → Estoque de vacinas**. **Pacientes** e **Vendas e caixa** não aparecem: o papel Aplicador não abre a ficha do paciente nem vende.
7. Em **Suprimentos → Estoque de vacinas**, na seção **Por lote · ordem FEFO**, anote o **Disponível** do lote `HOMOL-FLU1`. Depois, abra a aba **Inventários**, clique em **Abrir inventário**, marque **Conferi os dados e confirmo esta operação** e clique em **Confirmar**.
   - **Esperado:** abre a **Contagem de inventário** da unidade, com o aviso "Contagem cega: informe apenas o que foi contado." Os campos dos lotes que já existem vêm vazios.
8. Clique em **Lote encontrado na contagem** e preencha: **Apresentação** Influenza 4V Fictícia, **Número do lote encontrado** `RNDSFALHA2`, **Validade (aaaa-mm-dd ou mês/ano)** `01/2028` e **Doses encontradas** `5`. Deixe os outros lotes vazios, marque a caixa de confirmação e clique em **Salvar contagem parcial**. Depois, clique em **Submeter contagem**, marque a caixa e clique em **Confirmar**.
   - **Esperado:** "Contagem parcial salva" e, depois, "Inventário submetido para aprovação". A janela de envio avisa que os lotes sem contagem não serão ajustados: os lotes que já existiam ficam como estão.
9. Entre como **Gerente Teste Maceió**. Em **Suprimentos → Estoque de vacinas → Inventários**, abra o inventário da Maceió, clique em **Aprovar inventário**, marque a caixa e clique em **Confirmar**.
   - **Esperado:** "Inventário aprovado e ajustes registrados". Na **Visão geral** do estoque aparece o lote `RNDSFALHA2`, com validade em janeiro de 2028 e 5 doses no **Disponível**. Quem contou não aprova: a Aplicadora não tem o botão **Aprovar inventário**.

### Parte C — A venda para aplicar agora (Recepção)

10. Entre como **Recepção Teste Maceió**. Em **Comercial → Vendas e caixa**, clique em **Nova venda**. Em **Buscar pagador por nome**, digite `Dantas` e, em **Pagador**, escolha **Helena Dantas Rocha**. No **Item 1**: **Tipo do item** Vacina, **Vacina ou serviço** Influenza quadrivalente, quantidade 1, **Beneficiário** Helena Dantas Rocha e **Quando aplicar** **Aplicar agora**. Clique em **Adicionar item** e preencha o **Item 2** igual, com o **Beneficiário** **Davi Dantas Rocha**. Clique em **Salvar rascunho**.
    - **Esperado:** cada item mostra "Preço vigente: R$ 150,00". Depois de salvar, "Rascunho salvo. Confira os valores antes de confirmar a venda."
11. Clique em **Confirmar venda**, marque a caixa de confirmação e clique em **Confirmar operação**. Em seguida, clique em **Abrir detalhes da venda**.
    - **Esperado:** a venda fica **Confirmada**, com R$ 300,00. O detalhe mostra "Direitos: 2 pendentes · 0 cancelados · 0 em outras situações" e as linhas "Influenza quadrivalente · dose 1 · Helena Dantas Rocha · A aplicar" e a do Davi. Anote o número da venda. Para aplicar, não é preciso receber o pagamento.

### Parte D — Aplicar na adulta (Aplicadora)

12. Como **Aplicadora**, abra **Atendimento → Aplicações**.
    - **Esperado:** a página **Aplicações** ("Doses em aberto da unidade ativa. Confira a pessoa antes de iniciar.") tem os grupos **Reservadas**, **Agendadas** e **Pendentes**. Em **Pendentes** estão Helena e Davi, cada um com o selo **Pendente**, "Influenza quadrivalente", "Venda nº" com o número anotado e o botão **Aplicar**.
13. No cartão da **Helena**, clique em **Aplicar**.
    - **Esperado:** abre **Registrar aplicação**, com as etapas **Pessoa e vacina**, **Triagem**, **Lote**, **Dose, via e local** e **Confirmar**. A primeira mostra o nome, "Influenza quadrivalente · Venda nº …" e, em **Doses anteriores desta vacina**, "Nenhuma dose anterior registrada." Não pede responsável: ela é maior de idade. Clique em **Continuar**.
14. Na **Triagem**, marque **Sim** em "Já teve reação alérgica grave (anafilaxia) a alguma vacina ou a um componente desta vacina?".
    - **Esperado:** aparece "A resposta de risco impede a aplicação agora. Procure o responsável técnico.", e o botão **Continuar** fica desabilitado. No alto da etapa: "Lista inicial de perguntas: a validar pelo responsável técnico. Versão 1."
15. Troque essa resposta para **Não**. Marque **Sim** em "Está com febre ou com alguma doença aguda hoje?" e **Não** nas demais. Clique em **Continuar** sem escrever o motivo.
    - **Esperado:** aparece o campo **Motivo para confirmar a aplicação com risco**, com "Informe o motivo da confirmação do risco (mínimo de 3 caracteres)." A etapa não avança.
16. Troque a febre para **Não**, deixando as 7 perguntas em **Não**, e clique em **Continuar**.
    - **Esperado:** o campo do motivo some e abre a etapa **Lote**, com "O primeiro lote é sugerido por vencer antes (FEFO)." O campo **Lote** já vem com `HOMOL-FLU1` "· Sugerido", e o quadro mostra a **Apresentação** (Influenza 4V Fictícia · Laboratório Fictício), a **Validade** e as **Doses disponíveis**. Na lista do campo, `RNDSFALHA2` aparece abaixo, porque vence depois.
17. Deixe o lote sugerido e clique em **Continuar**. Na etapa **Dose, via e local**, clique em **Continuar** sem escolher o local.
    - **Esperado:** a etapa diz "Dose sugerida pelas doses anteriores. Confira o esquema antes de registrar." **Dose** vem com **1ª dose** e **Via de administração** com **Intramuscular**. Sem o **Local da aplicação**, aparece "Selecione o local da aplicação."
18. Em **Local da aplicação**, escolha **Deltoide esquerdo** e clique em **Continuar**.
    - **Esperado:** a etapa **Confirmar** resume a pessoa, a vacina e a dose, "Lote HOMOL-FLU1 · Validade …", a via e o local, a unidade, "Vacinador: Aplicadora Teste Maceió" e "Triagem respondida · Versão 1", e termina com "Confira os dados. O registro consome o direito de dose da venda e uma dose do lote."
19. Clique em **Registrar aplicação**.
    - **Esperado:** "Aplicação registrada" e o **Comprovante de aplicação**: pessoa e vacina, "1ª dose · Intramuscular · Deltoide esquerdo", o lote e a validade, o nome comercial e o fabricante, a data e a hora com a unidade, "Vacinador: Aplicadora Teste Maceió · COREN 123456/AL" e "Avulsa". Em **Envio oficial (RNDS)**: "Aguardando envio". Clique em **Concluir**: a Helena sai da fila, e o Davi continua (a dose dele fica para a Parte E).
20. Abra **Suprimentos → Estoque de vacinas**.
    - **Esperado:** o **Disponível** do `HOMOL-FLU1` tem 1 dose a menos que o anotado no passo 7. Na seção **Livro-razão**, a linha mais recente é do lote `HOMOL-FLU1`, do tipo **Aplicação**, com 1 dose a menos no **Físico**.

### Parte E — Menor de idade, com outro lote (Gerente)

21. Como **Gerente**, abra **Atendimento → Aplicações** e clique em **Aplicar** no cartão do **Davi**. Na primeira etapa, clique em **Continuar** sem escolher o responsável.
    - **Esperado:** a etapa tem o campo **Responsável presente (obrigatório para menor)**, e aparece "Selecione o responsável presente." Escolha **Helena Dantas Rocha** e clique em **Continuar**.
22. Responda **Não** em toda a triagem e continue. Na etapa **Lote**, troque para `RNDSFALHA2` e clique em **Continuar** sem motivo.
    - **Esperado:** aparece o campo **Motivo para escolher outro lote**, com "Informe o motivo para usar outro lote (mínimo de 3 caracteres)." Escreva "Frasco já separado na sala" e continue.
23. Em **Local da aplicação**, escolha **Deltoide direito**, siga até **Confirmar** e clique em **Registrar aplicação**.
    - **Esperado:** o resumo traz "Responsável: Helena Dantas Rocha" e "Motivo do lote: Frasco já separado na sala". O comprovante traz o lote `RNDSFALHA2`, "Vacinador: Gerente Teste Maceió · COREN 654321/AL" e "Responsável presente: Helena Dantas Rocha". Depois de **Concluir**, o grupo **Pendentes** fica sem doses.

### Parte F — Envios ao DataSUS (Aplicadora)

24. Espere cerca de 1 minuto. Como **Aplicadora**, abra **Atendimento → Envios ao DataSUS**.
    - **Esperado:** a página **Envios ao DataSUS (RNDS)** diz "A Portaria GM/MS 5.663/2024 pede o envio em até 24 horas." e "O envio é automático. Confira a situação de cada registro: envios simulados não confirmam o recebimento pela RNDS." Os contadores são **Aguardando**, **Enviando**, **Com erro** (em 1), **Confirmados** e **Atrasados (mais de 24 horas)** (em 0).
25. Confira as duas linhas da lista (em tela estreita, elas viram cartões).
    - **Esperado:** a da Helena, com **Tipo** "Registro", **Situação** "Envio simulado (sem valor oficial)", 1 tentativa e, no **Retorno**, "Identificador: SIM-RNDS-R-…". A do Davi, com "Erro no envio" e "SIM-LOTE: Lote não localizado no SI-PNI (simulação). Confira o lote e reprocesse o envio." Nenhuma linha diz "Envio confirmado": isso só aparece com o retorno da RNDS de verdade.
26. Teste os filtros: em **Situação**, escolha **Erro no envio**; depois clique em **Limpar filtros** e marque **Só atrasados**; por fim, ponha em **Data da aplicação de** uma data posterior à de **Data da aplicação até**. Ao terminar, clique em **Limpar filtros**.
    - **Esperado:** com **Erro no envio**, só a linha do Davi. Com **Só atrasados**, "Nenhum envio neste filtro." Com as datas trocadas, "A data final deve ser igual ou posterior à inicial."
27. Na linha do Davi, marque a caixa de seleção e clique em **Reprocessar selecionados (1)**. Na janela, clique em **Confirmar reprocessamento**.
    - **Esperado:** só as linhas com erro têm caixa; a da Helena não tem. A janela avisa "1 envio(s) voltarão para a fila. Confira e corrija os cadastros indicados nos erros antes de reprocessar." Depois aparece "1 voltaram para a fila. 0 sem mudança." e a linha do Davi volta para "Aguardando envio".
28. Espere cerca de 1 minuto e recarregue a página.
    - **Esperado:** a linha do Davi passa a "Envio simulado (sem valor oficial)", com 2 tentativas e o identificador; o erro anterior continua visível no **Retorno**, como histórico. **Com erro** volta a 0.
29. Clique no nome da **Helena** na lista.
    - **Esperado:** "Você não tem acesso a esta área". A Aplicadora vê a pessoa no passo a passo e nos envios, mas não abre a ficha do paciente.

### Parte G — Cartão de vacinas (Gerente)

30. Como **Gerente**, abra **Atendimento → Pacientes**, busque `Dantas Rocha`, abra **Helena Dantas Rocha** e clique na aba **Cartão de vacinas**.
    - **Esperado:** o cartão carrega ao abrir a aba, com o aviso "O acesso ao histórico de saúde é registrado na auditoria." A capa (**Cartão de vacinas**) traz o nome, o CPF só com os 2 últimos dígitos (`•••.•••.•••-NN`), a data de nascimento e o telefone. Na grade, o primeiro espaço de **Influenza (gripe)** mostra Lab. (Laboratório Fictício), Lote (`HOMOL-FLU1`), Dose (1ª dose), Data (hoje) e Ass. ("Aplicadora Teste Maceió · COREN 123456/AL").
31. Confira a seção **Situação vacinal**, no alto da aba.
    - **Esperado:** duas listas, **Pode tomar agora** e **Próximas doses**. Em **Próximas doses**, "Influenza (gripe) · Dose anual", a partir de daqui a um ano. Em **Pode tomar agora**, entre outras, "Febre Amarela · 1ª dose". No pé: "Sugestão pelo calendário SBIm para pessoas sem condições especiais. Não substitui a avaliação do profissional." e "SBIm 2026/2027 · regras v1 (a validar pelo responsável técnico)".
32. Clique em **Registrar dose de outro local**. Em **Buscar vacina no catálogo**, digite `febre` e, em **Vacina**, escolha **Febre amarela**. Preencha **Dose** 1ª dose, **Data da aplicação** 10/05/2020, **Onde foi aplicada** Rede pública (SUS), **Nome do local (opcional)** `UBS Centro` e **De onde veio a informação** Cartão ou caderneta de vacinas. Clique em **Registrar dose**.
    - **Esperado:** o cartão recarrega. O espaço da **Febre Amarela**, 1ª dose, ganha o selo "Outro local", a data 10/05/2020 e "Outro local · UBS Centro" na Ass. A seção **Doses de outro local** mostra "Febre amarela · 1ª dose", "10/05/2020 · Rede pública (SUS) · UBS Centro" e "Origem: Cartão ou caderneta de vacinas". Na **Situação vacinal**, a febre amarela sai de **Pode tomar agora** e entra em **Próximas doses** como "Febre Amarela · 2ª dose", a partir de 10/05/2030.
33. Registre outra dose de outro local: **Vacina** Meningocócica C conjugada, **Dose** 1ª dose, **Data da aplicação** 15/03/2015, **Onde foi aplicada** Outra clínica particular e **De onde veio a informação** Declaração da pessoa.
    - **Esperado:** essa vacina não tem linha no cartão, então a dose aparece numa seção **Outras vacinas**, abaixo das duas grades, com o selo "Outro local".
34. Em **Doses de outro local**, no item da Meningocócica C conjugada, clique em **Ações** e em **Excluir**. Na janela, escreva o **Motivo** "Dose lançada por engano" e clique em **Confirmar exclusão**.
    - **Esperado:** a janela se chama "Excluir esta dose de outro local?" e explica "A dose será anulada com o motivo. O registro original permanece no histórico, marcado como anulado." Depois, o item fica riscado, com "Dose anulada", quem anulou, quando e o motivo. A seção **Outras vacinas** some do cartão. No menu desse item, **Excluir** fica desabilitado: "Esta dose já foi anulada."
35. Clique em **Imprimir cartão** e, na janela, em **Imprimir**.
    - **Esperado:** a janela avisa que a situação vacinal não entra na impressão e diz "Impressão em A4 paisagem, com cores." A prévia do navegador mostra a capa com a marca e as duas grades, uma por folha; a dose anulada não aparece. Cancele a impressão.

### Parte H — Estorno por outra pessoa (Gerente)

36. Ainda como Gerente, abra o cartão de vacinas do **Davi Dantas Rocha**. No **Histórico de aplicações**, clique em **Ações** na aplicação de hoje.
    - **Esperado:** **Excluir** aparece desabilitado, com "Quem registrou esta aplicação não pode estorná-la. Peça a outra pessoa autorizada." Foi o próprio Gerente quem aplicou.
37. Volte ao cartão da **Helena**. No **Histórico de aplicações**, clique em **Ações** e em **Excluir**. Na janela **Estornar aplicação**, clique em **Confirmar estorno** sem motivo. Depois, escreva "Registro feito na pessoa errada", deixe desmarcado "O produto foi descartado (não volta ao estoque)" e clique em **Confirmar estorno**.
    - **Esperado:** sem motivo, "Informe o motivo do estorno (de 3 a 300 caracteres)." Com o motivo, a aplicação fica riscada no histórico, com o quadro "Aplicação estornada", o nome do Gerente, a data e "Motivo: Registro feito na pessoa errada". O espaço da gripe fica vazio no cartão, e a **Situação vacinal** volta a mostrar a gripe em **Pode tomar agora**. Nada some do histórico.
38. Espere cerca de 1 minuto e clique em **Atualizar**, na aba do cartão. Depois, abra **Atendimento → Envios ao DataSUS**.
    - **Esperado:** em **Envio oficial (RNDS)** da aplicação estornada, o registro continua "Envio simulado (sem valor oficial)" e aparece "Cancelamento: Envio simulado (sem valor oficial)", com o "Identificador do cancelamento". No painel dos envios, há uma linha nova da Helena com o **Tipo** "Cancelamento".
39. Confira os efeitos fora do cartão: o **Livro-razão** em **Suprimentos → Estoque de vacinas**, a venda anotada no passo 11 em **Comercial → Vendas e caixa** e a fila em **Atendimento → Aplicações**.
    - **Esperado:** no **Livro-razão**, a linha mais recente do `HOMOL-FLU1` é **Estorno de aplicação**, com 1 dose a mais, e o **Disponível** volta ao número anotado no passo 7. Na venda, a dose da Helena volta a "A aplicar", e a do Davi continua "Aplicada". Na fila, a Helena volta ao grupo **Pendentes**.

### Parte I — Catálogo (Administrador)

40. Como Administrador, abra **Suprimentos → Catálogo de vacinas e insumos**, aba **Vacinas**. Em **Buscar por nome ou sigla**, procure uma de cada vez: `Influenza quadrivalente`, `Tetraviral` e `Meningocócica C`.
    - **Esperado:** cada vacina mostra a **Linha no cartão de vacinas**, o **Também conta para** e o código do SI-PNI. Influenza quadrivalente: "Influenza (gripe)", "Nenhuma outra linha" e "SI-PNI: 77". Tetraviral: "Tríplice/Tetra viral", "Varicela" (a dose conta também para a varicela na situação vacinal) e "SI-PNI: 56". Meningocócica C conjugada: "Outras vacinas" e "SI-PNI: 41".
41. Na aba **Apresentações**, ache **Influenza 4V Fictícia**. Clique em **Ações** e em **Alterar**, escolha em **Fabricante na RNDS** a opção `152 — BUTANTAN — INSTITUTO BUTANTAN` (no teste, qualquer uma serve) e clique em **Salvar**.
    - **Esperado:** antes, o cartão da apresentação diz "SI-PNI: 77 (da vacina)", "Sem fabricante na RNDS" e "O envio aguarda os códigos necessários." Depois, "Apresentação salva com sucesso." e "Fabricante na RNDS: 152 — INSTITUTO BUTANTAN"; o aviso some. No envio simulado, a falta do código não segura o envio: o aviso vale para o envio real.

### Parte J — Auditoria (Administrador)

42. Abra **Administração → Auditoria** e filtre por **Ação**, uma de cada vez: "Registro profissional do usuário alterado", "Vacina aplicada", "Histórico de vacinas aberto", "Dose de outro local registrada", "Dose de outro local anulada", "Aplicação estornada", "Envio oficial da aplicação com erro", "Envio oficial da aplicação reprocessado" e "Envio oficial da aplicação confirmado".
    - **Esperado:** todos os eventos aparecem. Nenhum traz o nome da pessoa vacinada, as respostas da triagem, o CNS ou o texto dos motivos.

### Parte K — Novo cadastro pela consulta de CPF simulada, só com o CPF (Recepção, opcional)

43. Como **Recepção**, abra **Atendimento → Pacientes** e clique em **Novo cadastro**. Na seção **Comece pelo CPF**, digite só o CPF fictício `000.000.001-91`, sem a data de nascimento, e clique em **Buscar dados do CPF**.
    - **Esperado:** o botão já funciona só com o CPF. Aparecem "CPF não encontrado na consulta. Confira o número ou preencha à mão." e "Consulta simulada (ambiente de testes, dados fictícios)." A simulação trata o CPF que começa com `000` como não encontrado.
44. Troque o CPF para `111.444.777-35` e clique em **Buscar dados do CPF**. Depois, clique em **Cadastrar pessoa**.
    - **Esperado:** o **Nome civil** se preenche com "Elisa Fictício da Silva", a **Data de nascimento** com 22/12/1974, o **Sexo** com "Feminino", o **Nome da mãe** com "Marta Fictício da Silva", o **Telefone** com (82) 3333-7735, o **WhatsApp** com (82) 99999-7735, o **E-mail** com pessoa.7735@exemplo.test e o endereço com "Rua Fictícia do Teste", 112, "Bairro Simulado", Maceió/AL, CEP 57000-000 (ADR-0047 e ADR-0048). Aparecem a mensagem "Preenchidos pela consulta: nome, data de nascimento, sexo, nome da mãe, telefone, WhatsApp, e-mail e endereço. Confira com a pessoa, principalmente o telefone, o e-mail e o endereço, que podem estar desatualizados." e o aviso de consulta simulada. Todos os campos continuam editáveis, e o CEP preenchido não dispara a consulta do CEP. O cadastro é criado e abre a ficha da pessoa. Se o nome ou a data já estivessem digitados e fossem diferentes, a tela perguntaria antes: "Usar os dados da consulta?", com "Manter o que digitei" e "Usar os dados da consulta".

## O que fica de fora

- **O envio de verdade ao DataSUS (RNDS).** O transmissor no modelo RIA-R 2.0 está pronto, mas desligado. Ele depende do CNES das unidades em nome da CCA (passar o 2941090 da Ponta Verde e cadastrar a Serraria na Secretaria Municipal de Saúde), do certificado A1, do credenciamento no Portal de Serviços do DATASUS (primeiro a homologação, depois a produção), do identificador do solicitante e da autorização do proprietário e do responsável técnico. Este roteiro usa só o envio simulado.
- **A conferência do responsável técnico:** as perguntas da triagem, as linhas do cartão, as regras da situação vacinal (SBIm, regras v1) e os códigos do SI-PNI, inclusive a dose "Dose anual", que na RNDS é "Dose Adicional", e os locais de aplicação na subcutânea e no nariz.
- **O que o M08 previu e ainda não tem tela:** o registro de evento adverso (ESAVI) e a notificação no e-SUS Notifica, o controle do frasco multidose aberto, os alertas de intervalo mínimo entre doses e de idade, e a configuração da triagem e dos esquemas pela tela.
- **A consulta de CPF real (Assertiva, ADR-0046, ADR-0047 e ADR-0048, que preenche também o sexo, a mãe, os telefones, o e-mail e o endereço):** ligada em produção desde 14/12/2026 (o proprietário colou as chaves no Coolify). Fora de produção, a consulta é simulada.
- **Decisões do jurídico:** o prazo de guarda dos registros de aplicação, o relatório de impacto (RIPD) e a base legal para mandar à empresa cliente a lista dos funcionários vacinados.
- **Outros roteiros:** a agenda e a reserva de estoque (roteiro 03), a dose de pacote (roteiro 05) e a dose aplicada em outra unidade (roteiro 06).

## Registro

Ao terminar, mande ao Claude o resultado no formato do [README desta pasta](README.md#4-como-registrar-o-homologado).

**Referências técnicas:** `.ai/architecture/M08-aplicacoes.md` · `.ai/architecture/M08-datasus.md` · `.ai/decisions/ADR-0012-consulta-de-cpf.md` · `.ai/decisions/ADR-0046-consulta-de-cpf-pela-assertiva.md` · `.ai/decisions/ADR-0047-consulta-de-cpf-preenche-mae-telefones-e-endereco.md` · `.ai/decisions/ADR-0048-consulta-de-cpf-preenche-sexo-e-email.md` · `.ai/decisions/ADR-0013-registro-de-aplicacao.md` · `.ai/decisions/ADR-0014-cartao-de-vacinas-e-situacao-vacinal.md` · `.ai/reports/T-0021-review.md` · `.ai/reports/T-0022-review.md` · `.ai/reports/T-0023-review.md` · `.ai/reports/T-0025-review.md` · `.ai/reports/T-0086-review.md` · `.ai/reports/T-0088-review.md` · `.ai/reports/T-0089-review.md` · `.ai/reports/T-0045-review.md` · `.ai/reports/T-0051-review.md`.
