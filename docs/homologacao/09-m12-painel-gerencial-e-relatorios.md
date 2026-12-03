# Roteiro 09 — M12 Painel gerencial e relatórios

> **Situação:** o painel gerencial foi implementado de 29/11 a 02/12/2026 (decisões 38 a 40; telas das T-0053 e T-0060), e os relatórios em tabela em 28/11/2026 (ADR-0021; telas das T-0040 e T-0043). Os dois esperam a homologação do proprietário.
> **Onde testar:** só no sistema local, com a rede de demonstração ([preparação](README.md#2-preparar-o-ambiente)). Nunca no ccasaude.com.

## Objetivo

Conferir que a gestão acompanha os números da rede sem ver pessoas, e que:

- o **painel gerencial** do Dashboard mostra receita, custo, despesas, resultado, vendas e estoque por competência, com filtros, comparação, tabela equivalente e detalhamento;
- só o Administrador, o Financeiro e o Gerente veem o painel, e o Gerente escolhe entre as unidades dele sem trocar a unidade ativa;
- os **relatórios em tabela** (**Gestão → Relatórios**) filtram, agrupam, comparam e totalizam;
- o CSV e a impressão só saem para quem pode exportar, e cada exportação fica na auditoria;
- nenhum painel, relatório, arquivo ou endereço traz nome ou CPF de paciente.

## Quem testa

- **Administrador** (`admin@rede-demo.test`): o painel da rede, os relatórios, as exportações e a auditoria.
- **Financeiro Teste** (`financeiro@exemplo.test`): o painel da rede.
- **Gerente Teste Maceió** (`gerente.mcz@exemplo.test`): o painel e os relatórios das unidades dele, com um segundo vínculo na Recife.
- **Auditor Teste** (`auditor@exemplo.test`): vê os relatórios, mas não exporta e não vê o painel.
- **Caixa Teste Maceió** (`caixa.mcz@exemplo.test`): faz uma venda para mexer nos números e confere que não vê o painel.
- **Recepção Teste Maceió** (`recepcao.mcz@exemplo.test`): só no teste opcional do caixa (passos 33 e 34).

A unidade ativa de todos é a **Demo Maceió - Ponta Verde**.

## Antes de começar

Este roteiro vem por último entre os operacionais e usa os números que os roteiros 01 a 08 deixaram na rede. Sem eles, os gráficos e as tabelas ficam vazios ("Sem dados no período" ou "Nenhum dado no período e nos filtros escolhidos."). O que cada roteiro alimenta:

| Roteiro | O que deixa | Onde aparece aqui |
|---|---|---|
| Base comum | os saldos iniciais da Maceió e da Recife, com custo por dose | Movimento do estoque, Vacinas e estoque |
| 01 Financeiro | vendas, sessões de caixa, contas a pagar, despesas e receitas | Receita, Despesas, Sessões de caixa, A receber vencido |
| 02 Aplicações | doses aplicadas e um estorno | Doses aplicadas, Custo das vacinas aplicadas |
| 03 Agenda | agendados, chegadas, faltas e cancelamentos | Agenda |
| 05 Pacotes | pacotes vendidos e doses a aplicar | Pacotes, Demanda para compras |
| 06 Multiunidade | a transferência e as vendas na Recife | Movimento do estoque (Transferências), o painel da Recife |
| 07 Fiscal | vendas pagas | Receita por forma de pagamento |

- Os números do painel contam pela **competência** (a data da venda confirmada, da aplicação, da despesa). Se os roteiros 01 a 08 foram feitos em outro mês, use o período **Últimos 90 dias** no painel e um período maior nos relatórios.
- O Caixa Teste Maceió precisa de um caixa aberto hoje para o passo 5 (veja "Antes de começar" no roteiro 07).
- As perdas e a validade só aparecem se algum roteiro registrou perda ou entrou com lote vencendo em até 90 dias. Sem isso, os relatórios **Perdas** e **Validade** mostram a tabela vazia, e isso está certo.

## Passo a passo

### Parte A — O painel gerencial do Administrador

1. Como **Administrador**, abra o **Dashboard**.
   - **Esperado:** abaixo do título, a seção **Painel gerencial**, com "Resultados por competência, vendas e posição atual do estoque." Os filtros: **Unidade** em "Rede", **Período** em "Este mês", **Agrupar por** em "Dia" e **Comparar com** em "Período anterior". As abas **Visão geral**, **Vendas**, **Financeiro** e **Vacinas e estoque**. Uma linha "Período: … a … · Comparado: … a …", com o mês até hoje e o mesmo número de dias logo antes.
2. Na aba **Visão geral**, confira os cinco cartões.
   - **Esperado:** **Receita líquida**, **Custo das vacinas aplicadas**, **Despesas**, **Resultado** e **Margem**. Cada um tem o valor, a variação em texto (por exemplo, "↑ 12,5% sobre o período anterior", ou "Sem comparação" quando o período anterior está zerado) e "Comparado:" com o valor do outro período. No custo e nas despesas, a variação diz também "Aumento de custo — desfavorável" ou "Redução de custo — favorável". Faça a conta: **Resultado** = Receita líquida − Custo das vacinas aplicadas − Despesas. Nenhum cartão mostra nome de pessoa.
3. Abaixo dos cartões, no gráfico **Receita, custo, despesas e resultado**, clique em **Mostrar tabela**.
   - **Esperado:** o gráfico diz "Regime de competência · valores em reais" e tem a legenda das quatro linhas (contínua e tracejadas). A tabela abre com a coluna **Período** (uma linha por dia com movimento) e as colunas **Receita líquida**, **Custo das vacinas aplicadas**, **Despesas** e **Resultado**. A soma da coluna **Receita líquida** é o valor do cartão.
4. Anote a **Receita líquida**. Como **Caixa Teste Maceió**, faça uma venda da "Taxa domiciliar" (R$ 50,00) para **Juliana Cavalcanti Moura**, como no passo 3 do roteiro 07, e só a confirme: **Nova venda**, **Salvar rascunho**, **Confirmar venda**, a caixa **Conferi os dados e confirmo esta operação** e **Confirmar operação**. Não receba ainda. Volte ao Dashboard do Administrador e atualize a página do navegador.
   - **Esperado:** a **Receita líquida** e o **Resultado** sobem R$ 50,00. Na aba **Vendas**, **Vendas confirmadas** sobe 1, e o gráfico **Receita por forma de pagamento** passa a ter "Em aberto ou faturado" com pelo menos R$ 50,00. Na competência, a receita conta quando a venda é confirmada, não quando é paga.
5. Como **Caixa Teste Maceió**, abra essa venda (em **Vendas e caixa**, clique em "Venda" e o número) e receba os R$ 50,00 em dinheiro (**Receber**, a caixa de confirmação e **Confirmar recebimento**). Atualize o Dashboard do Administrador.
   - **Esperado:** a **Receita líquida** não muda. Em **Receita por forma de pagamento**, "Dinheiro" sobe R$ 50,00 e "Em aberto ou faturado" desce R$ 50,00.
6. Na aba **Visão geral**, clique em **Detalhar Receita líquida**. No painel lateral, troque a **Dimensão** para "Forma de pagamento" e depois para "Dia". Aperte `Esc`.
   - **Esperado:** abre à direita o painel **Detalhamento: Receita líquida**, com o período e "Valores agregados do período." A **Dimensão** oferece "Unidade", "Forma de pagamento" e "Dia". A tabela tem as colunas **Rótulo**, **Valor** e **Participação em %**, e a linha **Total** com 100%. As linhas são unidades, formas de pagamento ou dias, **nunca pessoas**. Com `Esc`, o painel fecha e o foco volta ao botão.
7. Abra a aba **Vendas**.
   - **Esperado:** os cartões **Vendas confirmadas**, **Ticket médio**, **Doses vendidas** e **Doses aplicadas**; o gráfico de barras **Doses vendidas × aplicadas** ("Quantidade de doses por período"), com **Mostrar tabela**; e o gráfico de rosca **Receita por forma de pagamento**, com a lista dos valores e **Detalhar Receita líquida**. Em **Detalhar Doses aplicadas**, a **Dimensão** "Vacina" mostra as doses do roteiro 02 por vacina.
8. Abra a aba **Financeiro**.
   - **Esperado:** o gráfico **Despesas por categoria**, com **Detalhar Despesas** (a **Dimensão** "Categoria" mostra as categorias, as "Taxas de cartão" e as despesas sem categoria). O quadro **A receber vencido por faixa**, com "Posição de hoje, independente do período selecionado." e a tabela **Faixa de atraso** e **Valor**, nas linhas "1 a 30 dias", "31 a 60 dias", "61 a 90 dias" e "Mais de 90 dias". E o **Saldo das vendas a pessoas há mais de 30 dias**, só somado, sem nomes.
9. Abra a aba **Vacinas e estoque**.
   - **Esperado:** "Estoque de hoje, independente do período selecionado. Perdas a custo seguem o período." Os cartões **Vacinas abaixo do mínimo**, **Lotes vencendo em 30 dias** e **Lotes vencendo em 60 dias** (em doses, com "A custo:") e **Perdas a custo**. E o gráfico **Custo por vacina**, com **Detalhar Custo das vacinas aplicadas**. Um lote sem custo apareceria marcado "Custo zero".
10. Volte à **Visão geral** e mude o **Período** para "Últimos 90 dias". Copie o endereço da barra do navegador e cole numa aba nova.
    - **Esperado:** o **Agrupar por** passa sozinho para "Semana", e a linha "Período:" mostra os 90 dias. O endereço termina com algo como `/dashboard?period=days90&from=…&to=…&groupBy=week&compare=previous`: só os filtros, nenhum dado de pessoa. A aba nova abre o painel com os mesmos filtros.
11. Mude **Comparar com** para "Mesmo período do ano anterior".
    - **Esperado:** a linha "Comparado:" passa às mesmas datas do ano passado. Como a rede de demonstração não tem dados de um ano atrás, os cartões mostram "Sem comparação", e o "Comparado:" fica zerado ou em "Sem dados".
12. Mude o **Período** para "Personalizado". Ponha em **Até** uma data **anterior** à de **De**. Depois, ponha um período de mais de 400 dias.
    - **Esperado:** aparecem os campos **De** e **Até** e o aviso "Selecione um período de até 400 dias." Com a data invertida, aparece "O fim deve ser igual ou posterior ao início" abaixo de **Até**. Com mais de 400 dias, "O período vai até 400 dias". Volte o período para "Este mês".
13. Em **Unidade**, escolha "Demo Recife - Boa Viagem".
    - **Esperado:** a lista oferece "Rede" e as quatro unidades. Os números passam a ser só os da Recife (as vendas do roteiro 06). O seletor de unidade do alto da tela continua na Demo Maceió - Ponta Verde: o filtro do painel não troca a unidade ativa.

### Parte B — Quem vê o painel

14. Como **Financeiro Teste**, abra o **Dashboard**.
    - **Esperado:** a seção **Painel gerencial** aparece, com **Unidade** em "Rede" e as quatro unidades na lista.
15. Como **Gerente Teste Maceió**, abra o **Dashboard**.
    - **Esperado:** o painel aparece, mas a lista **Unidade** traz só "Todas as minhas unidades" e "Demo Maceió - Ponta Verde".
16. Como **Auditor Teste** e, depois, como **Caixa Teste Maceió**, abra o **Dashboard**.
    - **Esperado:** nenhum dos dois vê a seção **Painel gerencial**. Eles veem só os blocos da página inicial (**Seu acesso**, **Atalhos** e os blocos do dia, que ainda dizem "Ainda sem dados"; veja "O que fica de fora"). O Auditor é só leitura e não recebe o painel (decisão 39).

### Parte C — O Gerente com duas unidades

17. Como **Administrador**, abra **Administração → Usuários** e clique em **Gerente Teste Maceió**. Em **Papéis e unidades**, clique em **Adicionar vínculo**, escolha **Papel do vínculo 2** "Gerente de unidade" e **Unidade do vínculo 2** "Demo Recife - Boa Viagem" e clique em **Salvar vínculos**.
    - **Esperado:** a página **Detalhes do usuário** passa a mostrar os dois vínculos: Gerente de unidade na Maceió e na Recife.
18. Como **Gerente Teste Maceió**, atualize a página do Dashboard (se a Recife não aparecer, saia e entre de novo). Em **Unidade**, escolha "Demo Recife - Boa Viagem".
    - **Esperado:** a lista **Unidade** traz "Todas as minhas unidades", "Demo Maceió - Ponta Verde" e "Demo Recife - Boa Viagem", e não traz Salvador nem Fortaleza. Com a Recife escolhida, os números são os da Recife. O seletor do alto da tela e o quadro **Seu acesso** continuam com **Unidade ativa** "Demo Maceió - Ponta Verde", e **Unidades com acesso** passa a "2 unidades".
19. Volte a **Unidade** para "Todas as minhas unidades" e clique em **Detalhar Receita líquida**, com a **Dimensão** "Unidade".
    - **Esperado:** a tabela traz só a Maceió e a Recife (as que tiveram receita no período), nunca as unidades em que o Gerente não tem vínculo.

### Parte D — O catálogo dos relatórios

20. Como **Administrador**, abra **Gestão → Relatórios**.
    - **Esperado:** a página **Relatórios**, com "Consulte os resultados da unidade ou da rede. Escolha um relatório para filtrar, baixar ou imprimir." Dois grupos:
      - **Operacionais:** **Doses aplicadas**, **Movimento do estoque**, **Validade**, **Perdas**, **Agenda**, **Sessões de caixa**, **Pacotes** e **Demanda para as compras**;
      - **Gerenciais:** **Cadastro das empresas e unidades**.
      - Não há grupo **Regulatórios**. Cada cartão tem a descrição e o selo "Exporta CSV e impressão". No pé da página, "Relatórios só com totais: sem nome nem CPF de pacientes."
21. Clique em **Pacotes**. Volte e clique em **Demanda para as compras**.
    - **Esperado:** os dois cartões dizem "Abre na tela Pacotes". O primeiro abre a tela **Pacotes** na aba **Relatórios**; o segundo, na aba **Demanda para compras**. Os relatórios dos pacotes ficam nas abas de Pacotes, como o proprietário pediu em 28/11.

### Parte E — Um relatório em tabela

22. Em **Gestão → Relatórios**, clique em **Doses aplicadas**.
    - **Esperado:** o link **Todos os relatórios**, o título, a descrição e o quadro **Filtros do relatório**: **De** e **Até** (os últimos 30 dias), "Até 366 dias, no fuso de cada unidade.", **Agrupamento** em "Por vacina", **Comparação** em "Sem comparação", **Vacina** em "Todas as vacinas" e **Unidades**, com "Todas as minhas unidades" e as quatro unidades (só a Maceió marcada). Abaixo, **Resultado dos filtros aplicados**, com **Baixar CSV (Excel)**, **Imprimir ou salvar em PDF** e "CSV e impressão ficam na auditoria. Limite de 30 por hora por pessoa." A tabela tem o título "Doses aplicadas · Demo Maceió - Ponta Verde ·" e o período, as colunas **Vacina**, **Aplicadas** e **Estornadas**, e a linha **Total**. Os números batem com as doses do roteiro 02.
23. Mude o **Agrupamento** para "Por dia".
    - **Esperado:** a **Comparação** fica travada em "Sem comparação", com o motivo "A comparação vale para os agrupamentos que não são de tempo." Clique em **Gerar relatório**: a primeira coluna passa a ser **Dia**.
24. Volte o **Agrupamento** para "Por vacina", escolha **Comparação** "Período anterior" e clique em **Gerar relatório**.
    - **Esperado:** antes de gerar, aparece "Período comparado:" com os 30 dias anteriores. Depois, a tabela ganha as colunas **Aplicadas (comparado)** e **Aplicadas: variação (%)**, com ▲ ou ▼ e o sinal. Quando o comparado é zero, a variação fica "—".
25. Marque **Todas as minhas unidades** e clique em **Gerar relatório**.
    - **Esperado:** o título da tabela lista as quatro unidades. O endereço da página leva só os filtros (unidades, datas, agrupamento e comparação), nenhum dado de pessoa.
26. Ponha em **Até** uma data anterior à de **De** e clique em **Gerar relatório**. Depois, um período de mais de 366 dias.
    - **Esperado:** "O fim do período vem antes do início" e, depois, "Escolha um período de até 366 dias", abaixo de **Até**. O relatório não é gerado.
27. Em **Todos os relatórios**, abra **Movimento do estoque**, escolha o **Agrupamento** "Por lote" e clique em **Gerar relatório**.
    - **Esperado:** as colunas **Unidade**, **Vacina**, **Lote**, **Validade**, **Saldo inicial**, **Recebido**, **Aplicado**, **Perdas**, **Transferências**, **Outros ajustes**, **Saldo final** e **Custo do saldo final**. Em cada linha: Saldo inicial + Recebido − Aplicado − Perdas + Transferências + Outros ajustes = Saldo final. Não há o campo **Comparação** neste relatório.
28. Abra **Validade** e, depois, **Cadastro das empresas e unidades** (troque o **Agrupamento** entre "Por CNPJ" e "Por unidade").
    - **Esperado:** os dois não têm **De** nem **Até**: são a situação de agora, e o título da tabela termina com "Situação de agora". A **Validade** mostra os lotes vencidos com saldo e os que vencem em até 90 dias (sem eles, "Nenhum dado no período e nos filtros escolhidos."). O **Cadastro** mostra os dois CNPJs ou as quatro unidades, só com dados de empresa e de unidade.
29. Abra **Sessões de caixa** e clique em **Gerar relatório**. Depois, troque o **Agrupamento** para "Por operador".
    - **Esperado:** por sessão, as colunas **Unidade**, **Dia**, **Caixa**, **Operador**, **Situação**, os valores do caixa e, no fim, **Esperado no fechamento** e **Diferença**, preenchidos para o Administrador nas sessões já conferidas (o esperado só é gravado na conferência do fechamento). Uma sessão ainda aberta mostra só o **Fundo contado**, com a nota "Sessões em uso aparecem só com o fundo contado: os valores vêm depois da contagem do fechamento." Por operador, uma linha por pessoa do caixa, com **Sessões** e **Sessões com diferença**.

### Parte F — Exportar e imprimir

30. Volte a **Doses aplicadas** (Maceió, por vacina) e clique em **Baixar CSV (Excel)**. Abra o arquivo no Excel ou no Numbers.
    - **Esperado:** "Arquivo gerado. A exportação fica registrada na auditoria." Na pasta Downloads, chega `doses-aplicadas_` com as datas do período (`doses-aplicadas_AAAA-MM-DD_AAAA-MM-DD.csv`). O arquivo começa com as linhas "Relatório", "Unidades", "Período", "Agrupamento", "Gerado em" e "Gerado por", uma linha em branco e a mesma tabela da tela, com o total. Nenhum nome nem CPF de paciente.
31. Clique em **Imprimir ou salvar em PDF**.
    - **Esperado:** abre uma aba nova e, nela, a janela de impressão do navegador, uma vez só. A página traz o título, "Unidades:", "Período:", "Agrupamento:", "Comparação:", a tabela e o rodapé "Gerado por" com o nome do Administrador, a data e a hora e "uso interno". Fechando a janela de impressão, aparecem os botões **Imprimir** e **Voltar ao relatório**. Em "Salvar como PDF", sai o PDF.
32. Como **Auditor Teste**, abra **Gestão → Relatórios** e depois **Doses aplicadas**. Depois, abra **Sessões de caixa**.
    - **Esperado:** os cartões não têm o selo "Exporta CSV e impressão". No relatório, **Baixar CSV (Excel)** e **Imprimir ou salvar em PDF** ficam desligados, com "Você não tem permissão para exportar em todas as unidades escolhidas." O Auditor vê as tabelas, inclusive o **Esperado no fechamento** e a **Diferença** das sessões de caixa (ele lê o Financeiro), mas não exporta.

### Parte G — Esperado e diferença só para quem confere o caixa (opcional)

Nenhum papel pronto lê relatórios sem conferir o caixa. Para ver a regra, crie um papel de teste só com a leitura dos relatórios e dê à Recepção.

33. Como **Administrador**, em **Administração → Papéis e permissões**, clique em **Novo papel**. Preencha **Nome do papel** "Leitura de relatórios (teste)", escolha **Escopo** "Unidade", marque só "Consultar relatórios" e clique em **Criar papel**. Em **Administração → Usuários**, abra **Recepção Teste Maceió**, clique em **Adicionar vínculo**, escolha o papel novo e a **Demo Maceió - Ponta Verde** e clique em **Salvar vínculos**.
    - **Esperado:** o papel aparece na lista, e a Recepção fica com dois vínculos na Maceió.
34. Como **Recepção Teste Maceió**, entre de novo, abra **Gestão → Relatórios → Sessões de caixa** e clique em **Gerar relatório**.
    - **Esperado:** as colunas **Esperado no fechamento** e **Diferença** aparecem com "—", e as notas do relatório dizem "O esperado e a diferença aparecem só para quem confere o caixa da unidade." Os botões de exportação ficam desligados, porque o papel não exporta.

### Parte H — Auditoria e arrumação

35. Como **Administrador**, abra **Administração → Auditoria**. Em **Tipo de entidade**, escolha "Relatório" e clique em **Aplicar filtros**.
    - **Esperado:** um "Relatório exportado" para cada CSV e para cada impressão dos passos 30 e 31, com o **Autor** igual ao nome do Administrador e o **Alvo** "Doses aplicadas". O detalhe traz o formato, as unidades, o período e o número de linhas, nunca o conteúdo. As consultas na tela não geram evento; o painel gerencial também não.
36. (Opcional) Como **Administrador**, baixe o CSV de qualquer relatório até passar de 30 na mesma hora.
    - **Esperado:** a partir do 31º, "Você chegou ao limite de exportações desta hora. Tente de novo às" e o horário.
37. Para deixar a rede como estava, como **Administrador**, abra o **Gerente Teste Maceió** em **Administração → Usuários**, clique em **Remover vínculo 2** e em **Salvar vínculos**. Se fez a Parte G, faça o mesmo com a **Recepção Teste Maceió**.
    - **Esperado:** cada pessoa volta a ter um vínculo só. O Gerente Teste Maceió volta a ver só a Maceió no painel.

## O que fica de fora

- **Os relatórios gerenciais que ainda não existem:** REL-10 Vendas, REL-11 Doses vendidas × aplicadas, REL-12 Inadimplência, REL-13 Empresas clientes, REL-14 Comparativo entre unidades, REL-15 Notas fiscais do período e REL-16 Contatos do CRM. Do grupo **Gerenciais**, só existe hoje o "Cadastro das empresas e unidades".
- **Os relatórios regulatórios** REL-20 a REL-23 (boletim mensal de doses, mapa de temperatura, movimento mensal de imunobiológicos e envios à RNDS). Esperam o responsável técnico confirmar os modelos que a vigilância sanitária pede.
- **A exportação do fluxo de caixa e do detalhamento do painel.** O fluxo de caixa (o regime de caixa) continua em **Gestão → Financeiro**, sem CSV.
- **No painel, o que a arquitetura previu e ainda não está nele:** o fluxo de caixa ao lado do resultado, o caixa por unidade e os cartões (previsto × recebido e a taxa efetiva).
- **Os blocos do dia para quem não tem o painel (G9):** "Vendas do dia", "Aplicações do dia" e "Lotes vencendo em 30 dias" ainda dizem "Ainda sem dados", embora esses módulos já existam.
- **A lista nominal dos funcionários vacinados para a empresa cliente.** Espera o jurídico (decisão 10 da Etapa 4). Nenhum relatório do M12 traz nome de paciente (decisão RL4).
- **A planilha `.xlsx`.** O CSV abre no Excel; o `.xlsx` só se fizer falta (decisão RL2).

## Registro

Ao terminar, mande ao Claude o resultado no formato do [README desta pasta](README.md#4-como-registrar-o-homologado).

**Referências técnicas:** `.ai/architecture/M12-relatorios.md` (seções 5, 13, 15, 16 e 17) · `.ai/architecture/M06-revisao-financeiro.md` (seção 6) · `.ai/decisions/ADR-0021-relatorios-por-catalogo-e-exportacao-na-api.md` · `.ai/reports/T-0040-review.md` · `.ai/reports/T-0043-review.md` · `.ai/reports/T-0053-review.md` · `.ai/reports/T-0060-review.md`.
