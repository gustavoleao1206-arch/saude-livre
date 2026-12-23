# Roteiro 08 — M14 Avisos e sugestão de compra

> **Situação:** a central de avisos e as rotinas prontas (M14a e M14c, ADR-0025) foram implementadas em 29/11/2026, com as telas da T-0052. A sugestão de compra (M14b) foi implementada em 29/11/2026, com as telas da T-0054 em 02/12/2026. Esperando a homologação do proprietário.
> **Onde testar:** só no sistema local, com a rede de demonstração ([preparação](README.md#2-preparar-o-ambiente)). Nunca no ccasaude.com.

## Objetivo

Conferir que:

- o sino no alto da tela junta, num lugar só, os avisos que o estoque, o financeiro e as vendas já calculam, sem nome de paciente;
- cada pessoa vê só o que a permissão dela deixa ver, na unidade ativa, e o "visto" é de cada pessoa;
- o aviso some sozinho quando a causa acaba;
- o Administrador liga e desliga as rotinas prontas para a rede inteira, e só ele;
- a sugestão de compra mostra a conta de cada vacina e cria só um **rascunho** de pedido, que segue as alçadas de sempre: nada é aprovado nem enviado sozinho.

## Quem testa

- **Gerente Teste Maceió** (`gerente.mcz@exemplo.test`): recebe os avisos, usa a sugestão de compra e cria o rascunho.
- **Administrador** (`admin@rede-demo.test`): lança uma conta a pagar, confere o "visto" separado e configura as rotinas.
- **Gerente Teste Recife** (`gerente.rec@exemplo.test`), só no passo 3: envia uma transferência para a Maceió.
- **Financeiro Teste** (`financeiro@exemplo.test`), nos passos 16 e 27: confere que não faz pedido de compra e aprova a conta a pagar.

## Antes de começar

- O sistema local ligado, as pessoas de teste e a base comum feitos ([preparação](README.md#2-preparar-o-ambiente)).
- Um fornecedor ativo. Se a rede ainda não tiver, o Administrador cadastra em **Suprimentos → Fornecedores → Novo fornecedor**: **CNPJ** `11.444.777/0001-61` e **Razão social** "Distribuidora Fictícia de Vacinas Ltda" (o mesmo do roteiro 01).
- O Administrador deixa a unidade ativa em **Demo Maceió - Ponta Verde**: os avisos são sempre os da unidade ativa.
- O sino lê os avisos ao abrir a página, a cada 5 minutos e quando a aba volta a ficar visível. Depois de mudar algo em outra janela, **recarregue a página** (`Cmd+R`).
- Os roteiros anteriores podem ter deixado outros avisos. O roteiro só confere os que ele mesmo cria.

### Quais alertas viram aviso

Os avisos não são gravados: são calculados na hora, a partir dos alertas que cada módulo já tem. Cada módulo entra só para quem tem a leitura dele na unidade ativa.

| Módulo | Exemplos de aviso |
|---|---|
| Estoque | lote perto do vencimento ou vencido com saldo, vacina abaixo do mínimo, recolhimento, temperatura fora da faixa ou sem registro há mais de 12 horas, transferência a receber ou com diferença, doses agendadas sem estoque, recebimento sem pedido; pedido de compra aguardando aprovação (só para quem aprova e não fez o pedido) |
| Financeiro | título a conferir, conta a pagar esperando a aprovação, título vencido, devolução a pagar, PIX do balcão sem baixa há mais de 3 dias, despesa fixa esperando a aprovação |
| Vendas e caixa | caixa aberto de um dia anterior, abertura ou fechamento de caixa a conferir, pedido de cancelamento pendente, venda sem pagamento há 24 horas, dose de pacote atrasada, pacote parado ou com o prazo vencido |

**Lote perto do vencimento:** os lotes da base comum vencem em 12/2027, fora do prazo do aviso (padrão de 30 dias, no máximo 90). Por isso este aviso não aparece na rede de demonstração; o passo 12 confere o prazo.

## Passo a passo

### Parte A — O sino

1. Entre como **Gerente Teste Maceió**. No alto da tela, clique no sino.
   - **Esperado:** se houver avisos não vistos, o sino mostra o número deles (acima de 9, "9+"). O painel **Avisos** abre com a lista (até 8 avisos) ou "Nenhum aviso nesta unidade.", o botão **Ver todos** e o X para fechar. Feche o painel.

### Parte B — Gerar avisos na rede de demonstração

2. Ainda como **Gerente Teste Maceió**, abra **Suprimentos → Estoque de vacinas** e clique em **Mínimos**. Em **Hepatite B — mínimo em doses**, digite `100`, marque a confirmação e clique em **Confirmar**. Volte à **Visão geral**.
   - **Esperado:** a página **Estoque mínimo** mostra "Tabela de mínimos salva". Em **Alertas** da visão geral, com o selo "Atenção", "Hepatite B: … doses disponíveis (mínimo 100)".
3. Como **Gerente Teste Recife**, em **Estoque de vacinas → Transferências**, clique em **Enviar vacinas e insumos**: **Destino** **Demo Maceió - Ponta Verde**, **Lote 1** com o `HOMOL-FLU2`, `2` doses, temperatura `5`. Clique em **Revisar envio** e em **Confirmar envio** e anote o número da transferência.
   - **Esperado:** o selo **Em trânsito**.
4. Como **Administrador**, abra **Gestão → Financeiro → A pagar** e clique em **Lançamento manual**. Preencha: **Unidade do título** **Demo Maceió - Ponta Verde**; **Tipo de contraparte** **Fornecedor** e, em **Fornecedor**, a "Distribuidora Fictícia de Vacinas Ltda"; **Descrição** "Conta de teste dos avisos"; **Categoria** "Compra de vacinas"; **Vencimento** daqui a 10 dias; **Valor** `180,00`. Marque a confirmação e clique em **Lançar títulos**.
   - **Esperado:** "Títulos lançados. Contas a pagar aguardam aprovação de outra pessoa."

### Parte C — Ver, marcar como visto e a lista

5. Como **Gerente Teste Maceió**, recarregue a página e clique no sino.
   - **Esperado:** o número do sino subiu. No painel aparecem, com as marcas "Estoque", "Atenção" e "Não visto", "Transferência nº … a receber" e "Hepatite B: … doses disponíveis (mínimo 100)"; e, com as marcas "Financeiro", "Atenção" e "Não visto", "Conta de teste dos avisos" seguida de "esperando a aprovação". Embaixo de cada um, "Demo Maceió - Ponta Verde" e a data. Nenhum aviso traz nome de paciente.
6. Feche o painel no X e abra de novo.
   - **Esperado:** ao fechar, o número do sino cai (para zero, se havia até 8 avisos não vistos): abrir o painel marca como vistos os avisos mostrados. Na segunda abertura, eles já não têm "Não visto".
7. Clique em **Ver todos**. Na página, escolha **Financeiro** em **Módulo**; depois volte a **Todos os módulos** e marque **Só não vistos**.
   - **Esperado:** a página **Avisos** ("Acompanhe os avisos da unidade ativa, reunidos em um só lugar.") mostra a quantidade de avisos e a lista completa. Para o Gerente, não há o botão **Configurar rotinas**. O filtro **Financeiro** deixa só a conta a pagar. Com **Só não vistos**, aparece "Nenhum aviso corresponde aos filtros." (se tudo já foi visto). A lista não marca nada como visto: só o painel do sino marca.
8. Desmarque **Só não vistos** e clique em cada um dos três avisos (volte à lista entre um e outro).
   - **Esperado:** "Transferência nº … a receber" abre o **Detalhe da transferência**; o aviso do mínimo abre a página **Estoque mínimo**; o aviso do financeiro abre a página inicial do **Financeiro**. Cada tela confere a permissão de novo.
9. Como **Administrador**, recarregue a página (unidade ativa **Demo Maceió - Ponta Verde**) e olhe o sino, sem abrir o painel. Clique em **Ver todos**.
   - **Esperado:** os mesmos três avisos aparecem para o Administrador como "Não visto". O "visto" é de cada pessoa: o que o Gerente viu não muda nada para o Administrador.

### Parte D — Rotinas prontas

10. Como **Gerente Teste Maceió**, abra o endereço <http://localhost:3100/configuracoes/avisos>.
    - **Esperado:** a página **Rotinas de avisos** mostra só "Esta configuração é do Administrador da rede."
11. Como **Administrador**, na página **Avisos**, clique em **Configurar rotinas**.
    - **Esperado:** a página **Rotinas de avisos** ("Configure os avisos automáticos de toda a rede.") explica "Ao desligar uma rotina, seus avisos deixam de aparecer para toda a rede. Os avisos sem rotina aparecem sempre." e lista onze rotinas, cada uma com uma chave e o módulo ("Estoque · Ligada", por exemplo): **Temperatura sem registro no horário**, **Lote perto do vencimento**, **Transferência a receber**, **Dose de pacote atrasada**, **Título vencido**, **Caixa aberto de um dia anterior**, **Conferência do estoque do dia**, **Inventário completo atrasado**, **Frasco multidose aberto vencido**, **Título vencendo nos próximos dias** e **Sugestão de compra da semana** (a única que nasce desligada). O lote perto do vencimento tem **Avisar quantos dias antes de o lote vencer** com 30 e o texto "Escolha de 1 a 90 dias.". Os botões são **Salvar** e **Voltar aos avisos**.
12. Em **Avisar quantos dias antes de o lote vencer**, digite `0` e clique em **Salvar**. Depois digite `91` e clique em **Salvar**. Volte o valor para `30`.
    - **Esperado:** nas duas vezes, "Informe um número inteiro de 1 a 90 dias." e nada é salvo.
13. Desligue **Transferência a receber** e clique em **Salvar**.
    - **Esperado:** "Rotinas salvas para toda a rede." e a rotina passa a "Estoque · Desligada".
14. Como **Gerente Teste Maceió**, recarregue a página **Avisos**. Depois, abra **Estoque de vacinas** (**Visão geral**).
    - **Esperado:** o aviso "Transferência nº … a receber" sumiu da central de avisos, para o Gerente e para o Administrador. Na visão geral do estoque ele continua em **Alertas**: a rotina desliga só o aviso da central, não o alerta do módulo.
15. Como **Administrador**, religue **Transferência a receber** e clique em **Salvar**. Como **Gerente Teste Maceió**, recarregue a página **Avisos**.
    - **Esperado:** o aviso da transferência volta, já sem "Não visto" (o Gerente o viu no passo 6): a marca de "visto" de cada pessoa continua valendo.

### Parte E — Sugestão de compra

16. Como **Financeiro Teste**, abra **Suprimentos → Compras**. Depois, abra o endereço <http://localhost:3100/compras/sugestao>.
    - **Esperado:** a lista de pedidos aparece sem os botões **Novo pedido** e **Sugestão de compra** (o Financeiro aprova pedidos, mas não faz). A página da sugestão mostra "Você não tem acesso a esta área".
17. Como **Gerente Teste Maceió**, abra **Suprimentos → Compras** e clique em **Sugestão de compra**, ao lado de **Novo pedido**.
    - **Esperado:** a página **Sugestão de compra** mostra a **Unidade ativa** "Demo Maceió - Ponta Verde", a **Cobertura (dias)** com 30 e "De 7 a 180 dias. A sugestão nunca fica negativa.", e os atalhos **15 dias**, **30 dias**, **60 dias** e **90 dias**. A tabela "Sugestão de compra por vacina · cobertura de 30 dias" tem as colunas **Vacina**, **Usadas (90 dias)**, **Necessidade na cobertura**, **Agendadas**, **Vendidas sem agendamento**, **Mínimo**, **Disponível**, **Pedidos em aberto**, **Transferências a chegar** e **Sugestão (doses)**. As vacinas com compra sugerida vêm primeiro.
18. Em **Cobertura (dias)**, digite `200`. Depois, `5`. Por fim, clique em **30 dias**.
    - **Esperado:** com 200 e com 5, aparece embaixo do campo "A cobertura vai de 7 a 180 dias", e a tabela sai da tela: nada é calculado fora da faixa. Com **30 dias**, a tabela volta.
19. Encontre a linha **Influenza quadrivalente**.
    - **Esperado:** **Transferências a chegar** mostra 2: as doses do passo 3, ainda em trânsito, já entram na conta. Se não houver compra a fazer, aparece "Sem compra nesta cobertura".
20. Encontre a linha **Hepatite B** e abra **Como calculamos**.
    - **Esperado:** **Mínimo** 100, **Disponível** com o saldo da Maceió (sem as doses bloqueadas) e **Sugestão (doses)** maior que zero. O texto mostra a conta inteira, por exemplo "Necessidade na cobertura (0) + agendadas (0) + vendidas sem agendamento (0) + mínimo (100) − disponível (38) − pedidos em aberto (0) − transferências a chegar (0) = 62 doses.", com os números das colunas, e explica que a necessidade é o consumo médio por dia dos últimos 90 dias vezes a cobertura. Confira que a conta fecha.
21. Logo abaixo, no quadro **Hepatite B adulto 10 doses** ("Laboratório Fictício · 10 doses por embalagem"), confira as **Embalagens**. Troque para `3` e depois volte ao número sugerido.
    - **Esperado:** as **Embalagens** vêm com a sugestão dividida por 10, arredondada para cima (62 doses viram 7 embalagens), e o texto "= 70 doses · 0 tira a linha". Com 3, "= 30 doses".
22. Na seção **Rascunho do pedido**, confira o resumo antes de preencher o preço. Depois, digite `450,00` em **Preço da embalagem (R$)** da Hepatite B. Em **Buscar fornecedor**, digite "Distribuidora" e escolha a "Distribuidora Fictícia de Vacinas Ltda" em **Fornecedor**.
    - **Esperado:** sem preço, o resumo diz "0 itens · 0 doses no rascunho": só entram linhas com embalagens e preço. Com o preço, "1 item · 70 doses no rascunho". A seção avisa "O pedido nasce como rascunho e segue as alçadas de aprovação de sempre. Nada é aprovado nem enviado sozinho.".
23. Clique em **Criar rascunho do pedido**.
    - **Esperado:** abre **Detalhes do pedido**, na situação **Rascunho**, com a Hepatite B adulto 10 doses, as embalagens e o preço escolhidos. O pedido é do Gerente, como se ele o tivesse digitado em **Novo pedido**. Nada foi aprovado nem enviado ao fornecedor.
24. Clique em **Submeter para aprovação** e em **Confirmar**.
    - **Esperado:** "Ação realizada com sucesso." e a situação **Aguardando aprovação**. O Gerente não vê **Aprovar**: quem pede não aprova.
25. Como **Administrador**, recarregue a página e abra o sino.
    - **Esperado:** aparece, com as marcas "Estoque", "Informação" e "Não visto", "Pedido de compra … aguardando aprovação". O link abre o pedido. No sino do Gerente, esse aviso não aparece, porque foi ele quem pediu. Não é preciso aprovar o pedido neste roteiro.

### Parte F — O aviso some sozinho

26. Como **Gerente Teste Maceió**, abra a transferência do passo 3 (pelo aviso ou por **Transferências**, aba **A receber**), clique em **Receber vacinas**, conte `2`, digite `5` na temperatura e clique em **Confirmar recebimento**. Recarregue a página **Avisos** e abra de novo a **Sugestão de compra**.
    - **Esperado:** o selo **Recebida**. O aviso da transferência sumiu da central sem ninguém apagar. Na sugestão, a Influenza volta a ter 0 em **Transferências a chegar**, e o **Disponível** sobe 2.
27. Como **Financeiro Teste**, abra **Financeiro → A pagar**, abra a "Conta de teste dos avisos", clique em **Aprovar pagamento**, marque a confirmação e clique em **Confirmar**. Como **Gerente Teste Maceió**, recarregue a página **Avisos**.
    - **Esperado:** o título fica **Aprovado para pagamento**, e o aviso "esperando a aprovação" some da central.
28. Como **Gerente Teste Maceió**, em **Estoque de vacinas → Mínimos**, na linha da Hepatite B, clique em **Ações** → **Excluir** e em **Confirmar exclusão**. Recarregue a página **Avisos**.
    - **Esperado:** a janela "Excluir este mínimo?" explica "O mínimo desta vacina será zerado. O histórico de estoque permanece preservado.". Depois: "Tabela de mínimos salva", e o aviso do mínimo some da central.
29. Como **Administrador**, abra **Administração → Auditoria**.
    - **Esperado:** dois eventos "Rotinas da central de avisos alteradas" (o desligar e o religar do passo 13 e do passo 15), com o nome do Administrador.

## O que fica de fora

- **A inteligência artificial (M14d)**, inclusive o "Pergunte aos relatórios": fica só desenhada, sem autorização nem custo aprovados (decisão M14-3).
- **Avisos por WhatsApp ou por e-mail:** a decisão M14-4 deixou os avisos só dentro do sistema (o sino).
- **Pedido de compra automático:** a sugestão de compra da semana só avisa. O rascunho continua sendo feito por uma pessoa (ADR-0025, item 4).
- **A sugestão de transferência** junto da sugestão de compra (vem do M10, ainda não construída) e **guardar a cobertura escolhida**: a tela volta sempre para 30 dias.
- **Aprovar, enviar e receber o pedido de compra:** seguem o fluxo de compras do M03, já homologado.

## Registro

Ao terminar, mande ao Claude o resultado no formato do [README desta pasta](README.md#4-como-registrar-o-homologado).

**Referências técnicas:** `.ai/architecture/M14-automacoes-ia.md` (seção 9) · `.ai/decisions/ADR-0025-central-de-avisos.md` · `.ai/reports/T-0052-review.md` · `.ai/reports/T-0054-review.md`.
