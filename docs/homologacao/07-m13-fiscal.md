# Roteiro 07 — M13 Fiscal

> **Situação:** implementado de 22/11 a 02/12/2026 (ADR-0015, ADR-0020 e ADR-0032; telas das T-0024, T-0048, T-0050 e T-0055), esperando a homologação do proprietário.
> **Onde testar:** só no sistema local, com a rede de demonstração ([preparação](README.md#2-preparar-o-ambiente)). Nunca no ccasaude.com. Nada é enviado à Sefin: o emissor do sistema local é o **simulado**.

## Objetivo

Conferir que o sistema emite a nota fiscal de serviço (NFS-e) da venda paga, com o emissor simulado, e que:

- a configuração fiscal é por CNPJ, e a nota só nasce com a emissão ligada;
- a nota vai para a fila quando a venda fica paga e sai autorizada em até 30 segundos, marcada "Simulação — sem valor fiscal";
- a nota rejeitada mostra o motivo e volta para a fila depois de corrigida a configuração;
- o cancelamento pede motivo, e a venda volta a aceitar uma nota nova;
- a tela do certificado A1 recusa arquivo e senha errados e não guarda nada no navegador;
- a configuração do emissor nacional recusa ligar sem certificado, e a produção fica travada;
- o pacote do contador sai por CNPJ e mês, com o aviso dos dados pessoais;
- a nota de compra vira conta a pagar a conferir, e o crédito de CBS e IBS só vale depois da confirmação do Financeiro;
- tudo fica na auditoria.

## Quem testa

- **Administrador** (`admin@rede-demo.test`): a configuração fiscal, o certificado, o emissor nacional, o reenvio e a auditoria.
- **Caixa Teste Maceió** (`caixa.mcz@exemplo.test`): faz e recebe as vendas. Ele não vê nada do fiscal.
- **Gerente Teste Maceió** (`gerente.mcz@exemplo.test`): vê a nota na venda, emite a nota à mão e cancela.
- **Financeiro Teste** (`financeiro@exemplo.test`): exporta o pacote para o contador.
- **Auditor Teste** (`auditor@exemplo.test`): só confere que vê as notas sem poder mexer.

Em todos os passos, a unidade ativa é a **Demo Maceió - Ponta Verde**.

## Antes de começar

- O sistema local ligado (`pnpm dev`), as pessoas de teste criadas e a base comum feita ([preparação](README.md#2-preparar-o-ambiente)). Da base comum, este roteiro usa o serviço "Taxa domiciliar", de R$ 50,00, e o "Caixa 1".
- O Caixa Teste Maceió precisa de um **caixa aberto hoje**. Em **Vendas e caixa → Caixa**, escolha o "Caixa 1" em **Caixa da unidade**, informe o dinheiro contado, marque **Conferi os dados e confirmo esta operação** e clique em **Confirmar abertura**. Se houver uma sessão de outro dia, feche-a antes, como no roteiro 01. Se a abertura ficar em revisão, o Gerente faz a recontagem.
- A fila das notas roda sozinha a cada 30 segundos, enquanto o `pnpm dev` estiver ligado.
- Os códigos fiscais deste roteiro são **inventados** (por exemplo, o código de serviço `123456`). Os verdadeiros vêm do contador.
- **No fiscal não há o botão Ações.** A nota fiscal segue as regras próprias do M13 (decisão 34): os botões **Reenviar** e **Cancelar nota** aparecem soltos no detalhe da nota.

## Passo a passo

### Parte A — Antes de ligar a emissão

1. Como **Administrador**, abra **Gestão → Fiscal**.
   - **Esperado:** a página **Notas emitidas**, com o texto "Notas de serviço emitidas no pagamento da venda" e os botões **Notas emitidas** e **Configuração fiscal**. Abaixo, o nome da unidade, o filtro **Situação** em "Todas", o botão **Atualizar**, o link **Exportação contábil** e a tabela com as colunas Número, Venda, Tomador, Valor, Situação e Emissão. A lista está vazia: "Nenhum registro encontrado".
2. Clique em **Configuração fiscal**.
   - **Esperado:** um quadro para cada CNPJ: "Demo Imunizações Bahia e Ceará Ltda" (12.ABC.345/01DE-35) e "Rede Demo Vacinas Nordeste Ltda" (11.222.333/0001-81). Cada um mostra "Não configurado", o selo "Emissor nacional: desligado", a parte **Certificado digital A1** com "Nenhum certificado enviado. Necessário para o emissor nacional." e o botão **Enviar certificado**. No formulário, **Emitir nota automaticamente quando a venda for paga** está desligado, **Regime tributário** está em "Lucro Real", e **CBS (%)** e **IBS (%)** vêm com 0.90 e 0.10, com o aviso "Alíquotas de teste de 2026 para CBS e IBS, a confirmar com o contador". Mais abaixo, a parte **Emissor nacional da NFS-e**, com **Ambiente** em "Desligado", e o botão **Salvar configuração**.
3. Como **Caixa Teste Maceió**, faça a **venda 1**. Em **Vendas e caixa**, clique em **Nova venda**. Em **Buscar pagador por nome**, digite "Jul" e escolha **Juliana Cavalcanti Moura** em **Pagador**. No item, escolha **Tipo do item** "Serviço", **Vacina ou serviço** "Taxa domiciliar" e **Quantidade em doses / unidades** 1. Clique em **Salvar rascunho** e depois em **Confirmar venda**; na janela, marque **Conferi os dados e confirmo esta operação** e clique em **Confirmar operação**. Clique em **Abrir detalhes da venda** e em **Receber**. Na janela **Receber pagamento**, deixe **Forma de pagamento** em "Dinheiro" e o **Valor a receber** de R$ 50,00, marque a caixa de confirmação e clique em **Confirmar recebimento**. Anote o número da venda.
   - **Esperado:** a venda fica "Confirmada", com o pagamento "Paga" e R$ 0,00 em aberto. O Caixa **não** vê a seção **Nota fiscal** na venda, nem o item **Fiscal** no menu: ele não tem acesso ao fiscal.
4. Como **Gerente Teste Maceió**, abra **Vendas e caixa** e clique na venda 1 ("Venda" e o número). Na seção **Nota fiscal**, clique em **Emitir nota**.
   - **Esperado:** antes do clique, a seção mostra "Esta venda ainda não tem nota fiscal válida.", com os botões **Emitir nota** e **Atualizar nota fiscal**. Depois do clique, aparece "A emissão está desligada para o CNPJ desta venda". Nenhuma nota é criada.

### Parte B — Configurar o CNPJ e ligar a emissão

5. Como **Administrador**, em **Configuração fiscal**, no quadro **Rede Demo Vacinas Nordeste Ltda**, ligue **Emitir nota automaticamente quando a venda for paga**, deixe os outros campos vazios e clique em **Salvar configuração**. Depois, preencha **Código IBGE do município** com `270430` (6 dígitos) e **ISS (%)** com `6`, e salve de novo.
   - **Esperado:** na primeira tentativa, aparece "Revise o formulário: Obrigatório para ligar a emissão", e os campos **Inscrição municipal**, **Código IBGE do município**, **Código de tributação nacional do serviço** e **Descrição do serviço** ficam marcados. Na segunda, aparecem também "Use os 7 dígitos do código IBGE do município" e "O ISS vai de 0 a 5%". Nada é gravado: o quadro continua "Não configurado".
6. Preencha **Inscrição municipal** `123456`, **Código IBGE do município** `2704302` (Maceió), **Regime tributário** "Lucro Real", **Código de tributação nacional do serviço** `123456`, **Descrição do serviço** "Aplicação de vacinas (teste de homologação)" e **ISS (%)** `2`. Deixe a CBS e o IBS como estão e clique em **Salvar configuração**.
   - **Esperado:** "Configuração de Rede Demo Vacinas Nordeste Ltda salva." O quadro passa a mostrar "Emissão ligada desde" e a data de hoje. O quadro do outro CNPJ continua "Não configurado".

### Parte C — A nota sai sozinha na venda paga

7. Como **Caixa Teste Maceió**, faça a **venda 2**, igual à do passo 3 (Juliana Cavalcanti Moura, "Taxa domiciliar", paga em dinheiro). Anote o número.
   - **Esperado:** a venda fica "Confirmada" e "Paga". Para o Caixa, nada muda na tela.
8. Como **Gerente Teste Maceió**, abra a venda 2 logo em seguida. Espere 30 segundos e clique em **Atualizar nota fiscal**.
   - **Esperado:** primeiro, a seção **Nota fiscal** mostra o selo "Na fila" e "Número: Ainda não disponível · Ainda não emitida" (se já tiverem passado 30 segundos, a nota pode já estar autorizada). Depois da atualização: os selos "Autorizada" e "Simulação — sem valor fiscal", "Número: 1" (é a primeira nota do CNPJ) com a data e a hora de hoje, e o link **Ver detalhe da nota fiscal**.
9. Clique em **Ver detalhe da nota fiscal**.
   - **Esperado:** a página **Detalhes da nota fiscal**, com "Nota 1", os mesmos dois selos e:
     - **CNPJ:** Rede Demo Vacinas Nordeste Ltda · 11.222.333/0001-81; **Unidade:** Demo Maceió - Ponta Verde; **Tomador:** Juliana Cavalcanti Moura; **Venda:** o número da venda 2, como link;
     - **Valor:** R$ 50,00; **ISS:** R$ 1,00 · Alíquota 2,00%; **CBS:** R$ 0,45 · Alíquota 0,90%; **IBS:** R$ 0,05 · Alíquota 0,10%;
     - **Código do serviço:** 123456; **Data de emissão:** hoje; **Chave de acesso:** começa com `SIM`, seguida de 47 algarismos; **Tentativas:** 1;
     - o botão **Cancelar nota**. Nenhum CPF aparece.
     - Os botões **Baixar XML** e **Baixar DANFSe (PDF)** **não aparecem**: eles só existem na nota do emissor nacional. A nota simulada não tem XML nem DANFSe.
10. Abra **Gestão → Fiscal**. No filtro **Situação**, escolha "Rejeitada" e depois volte para "Todas".
    - **Esperado:** a lista mostra a nota 1: o número, a venda, "Juliana Cavalcanti Moura", R$ 50,00, os selos "Autorizada" e "Simulação — sem valor fiscal" e a data de emissão. Com "Rejeitada", a lista fica vazia ("Nenhum registro encontrado").

### Parte D — A nota de uma venda paga antes de ligar a emissão

11. Como **Gerente Teste Maceió**, abra a venda 1 (a do passo 3) e clique em **Emitir nota**. Espere 30 segundos e clique em **Atualizar nota fiscal**.
    - **Esperado:** primeiro, "Nota adicionada à fila de emissão." e o selo "Na fila". Depois: "Autorizada", "Simulação — sem valor fiscal" e "Número: 2". O botão **Emitir nota** some, porque a venda já tem nota válida.

### Parte E — Rejeição e reenvio

12. Como **Administrador**, em **Configuração fiscal**, troque o **Código de tributação nacional do serviço** do CNPJ da Rede Demo para `999999` e clique em **Salvar configuração**.
    - **Esperado:** "Configuração de Rede Demo Vacinas Nordeste Ltda salva." O emissor simulado recusa esse código de propósito, para testar a rejeição.
13. Como **Caixa Teste Maceió**, faça a **venda 3**, com o pagador **Ricardo Albuquerque Lins** (digite "Ric"), a "Taxa domiciliar" e o pagamento em dinheiro. Anote o número.
    - **Esperado:** a venda fica "Confirmada" e "Paga".
14. Como **Gerente Teste Maceió**, abra a venda 3, espere 30 segundos, clique em **Atualizar nota fiscal** e depois em **Ver detalhe da nota fiscal**.
    - **Esperado:** a nota está "Rejeitada", sem o selo da simulação. No detalhe: "Nota sem número", **Chave de acesso** "Ainda não disponível", **Tentativas** 1 e a parte **Rejeição** com "E0312 · Código de tributação nacional inválido para o município (simulação)." Abaixo, o texto "A nota volta para a fila com a configuração fiscal atual do CNPJ" e o botão **Reenviar**.
15. Como **Administrador**, volte o código de serviço para `123456` e clique em **Salvar configuração**. Abra **Gestão → Fiscal**, filtre **Situação** "Rejeitada", abra a nota e clique em **Reenviar**. Espere 30 segundos e clique em **Atualizar**.
    - **Esperado:** primeiro, "Nota reenviada para a fila." e o selo "Na fila". Depois: "Autorizada", "Simulação — sem valor fiscal", "Nota 3", **Código do serviço** 123456 e **Tentativas** 2. A parte **Rejeição** some. O valor e o tomador não mudaram.

### Parte F — Cancelamento e nota nova

16. Como **Gerente Teste Maceió**, abra a nota 1 (em **Gestão → Fiscal**, clique no número 1) e clique em **Cancelar nota**. No **Motivo do cancelamento**, digite "teste curto" e clique em **Confirmar cancelamento**.
    - **Esperado:** abre a janela **Cancelar nota**, com "Informe o motivo. O cancelamento ficará registrado no histórico da nota.", o campo **Motivo no padrão nacional** (em "Outros"; as opções são "Erro na emissão", "Serviço não prestado" e "Outros") e o contador "0/255 caracteres. Informe de 15 a 255 caracteres." Com "teste curto", aparece "Informe ao menos 15 caracteres", e a nota continua autorizada.
17. Escolha **Motivo no padrão nacional** "Erro na emissão", digite "Nota emitida em teste de homologação" e clique em **Confirmar cancelamento**.
    - **Esperado:** "Nota cancelada." Os selos passam a "Cancelada" e "Simulação — sem valor fiscal". Aparece a parte **Cancelamento**, com o nome do Gerente, a data e a hora e o motivo digitado. O botão **Cancelar nota** some.
18. Clique no número da venda (em **Venda**) para abrir a venda 2. Na seção **Nota fiscal**, clique em **Emitir nota**, espere 30 segundos e clique em **Atualizar nota fiscal**.
    - **Esperado:** antes do clique, "Esta venda ainda não tem nota fiscal válida." e, embaixo, **Notas canceladas** com "Nota 1 · Cancelada" e a data. Depois: uma nota nova, "Autorizada", "Número: 4". A nota 1 continua na lista das canceladas: nada é apagado.

### Parte G — Quem vê o quê

19. Como **Gerente Teste Maceió**, abra **Gestão → Fiscal**.
    - **Esperado:** ele vê as notas da unidade, mas só o botão **Notas emitidas**: não aparecem **Configuração fiscal** nem **Exportação contábil**. A configuração e a exportação são da rede.
20. Como **Auditor Teste**, abra **Gestão → Fiscal** e clique na nota 4.
    - **Esperado:** ele vê a lista e o detalhe, mas não aparecem **Cancelar nota**, **Reenviar**, **Configuração fiscal** nem **Exportação contábil**. O Auditor só lê.

### Parte H — Certificado A1 (só a tela)

O envio de um certificado A1 **válido** fica de fora (veja "O que fica de fora"). Aqui se confere a tela e as recusas, com dois arquivos falsos.

21. No **Terminal**, crie os dois arquivos falsos na Mesa:

    ```bash
    mkfile -n 100k ~/Desktop/certificado-grande.pfx
    echo "arquivo de teste, nao e certificado" > ~/Desktop/certificado-falso.pfx
    ```

    - **Esperado:** aparecem na Mesa os arquivos `certificado-grande.pfx` (100 KB) e `certificado-falso.pfx` (poucos bytes).
22. Como **Administrador**, em **Configuração fiscal**, no quadro da Rede Demo, clique em **Enviar certificado** e, sem preencher nada, em **Confirmar envio**.
    - **Esperado:** abre a janela **Enviar certificado A1**, com "O arquivo e a senha são guardados cifrados e nunca são mostrados de novo.", os campos **Arquivo do certificado A1** (com "Arquivo .pfx ou .p12, até 64 KB.") e **Senha do certificado** e os botões **Confirmar envio** e **Fechar envio**. Sem nada preenchido, aparecem "Selecione o arquivo do certificado." e "Informe a senha do certificado."
23. Em **Arquivo do certificado A1**, escolha o `certificado-grande.pfx`.
    - **Esperado:** na hora, aparece "O arquivo passa de 64 KB. Selecione um certificado A1 menor.", e o campo do arquivo volta a ficar vazio. Nada é enviado.
24. Escolha o `certificado-falso.pfx`, digite uma senha qualquer (por exemplo, `senha-de-teste`) e clique em **Confirmar envio**.
    - **Esperado:** aparece "Enviando certificado…" por um instante e depois "Não foi possível abrir o certificado: confira o arquivo .pfx e a senha.", abaixo da senha. Os dois campos ficam vazios. O quadro continua com "Nenhum certificado enviado. Necessário para o emissor nacional."
25. Escolha de novo o `certificado-falso.pfx`, digite uma senha e clique em **Fechar envio**. Clique em **Enviar certificado** outra vez.
    - **Esperado:** a janela abre com os dois campos vazios. O arquivo e a senha não ficam guardados no navegador.

### Parte I — Emissor nacional (configuração)

26. No quadro da Rede Demo, na parte **Emissor nacional da NFS-e**, escolha **Ambiente** "Produção Restrita (testes, sem valor fiscal)", deixe os campos dessa parte vazios e clique em **Salvar configuração**.
    - **Esperado:** antes de salvar, a parte mostra "Confirme os códigos e percentuais com o contador. Com o emissor desligado, os campos são opcionais.", a ajuda "Produção Restrita = testes, sem valor fiscal." e "Envie o certificado A1 deste CNPJ para ligar o emissor nacional.", com o botão **Enviar certificado A1**. Ao salvar, aparece "Obrigatório para ligar o emissor nacional" em **Código NBS**, **Série da DPS**, **Tributos aproximados (%)**, **CST do IBS e da CBS** e **Classificação tributária**. Nada é gravado.
27. Preencha **Código NBS** `123456789`, **Regime especial** "Nenhum", **Série da DPS** `1`, **Próximo número da DPS** `1`, **Federal (%)** `13,45`, **Estadual (%)** `0`, **Municipal (%)** `2`, **CST do IBS e da CBS** `000` e **Classificação tributária** `200001`. Clique em **Salvar configuração**.
    - **Esperado:** "Os 3 primeiros dígitos da classificação são o CST (E0959)". Nada é gravado.
28. Troque a **Classificação tributária** para `000001` e clique em **Usar o sugerido (030101)**. Com o **Ambiente** ainda em "Produção Restrita (testes, sem valor fiscal)", clique em **Salvar configuração**.
    - **Esperado:** o **Indicador da operação** passa a `030101`. Ao salvar, aparece "Envie o certificado A1 desta empresa antes de ligar o emissor nacional." Nada é gravado, e o selo continua "Emissor nacional: desligado". Sem certificado, nenhuma nota vai à Sefin.
29. Escolha **Ambiente** "Produção (nota com valor fiscal)" e clique em **Salvar configuração**. Depois, escolha **Regime tributário** "Simples Nacional", volte o **Ambiente** para "Produção Restrita (testes, sem valor fiscal)" e salve de novo.
    - **Esperado:** ao escolher a produção, aparece o aviso "Nota com valor fiscal. Só depois da homologação na Produção Restrita." Ao salvar, "A produção do emissor nacional ainda não foi liberada. Use a Produção Restrita até a homologação." (a trava fica no servidor). Com o Simples Nacional, "O emissor nacional ainda não atende o Simples Nacional". Nada é gravado.
30. Volte **Regime tributário** para "Lucro Real" e **Ambiente** para "Desligado", ponha **Próximo número da DPS** `10` e clique em **Salvar configuração**. Depois, troque o **Próximo número da DPS** para `5` e salve de novo.
    - **Esperado:** nas duas vezes, "Configuração de Rede Demo Vacinas Nordeste Ltda salva." O selo continua "Emissor nacional: desligado", e os códigos digitados ficam gravados. Depois da segunda vez, o campo volta a mostrar `10`: na mesma série, o número só avança. A emissão simulada continua ligada.

### Parte J — Exportação contábil

31. Como **Financeiro Teste**, abra **Contábil → Exportação contábil**. Em **CNPJ**, escolha "Rede Demo Vacinas Nordeste Ltda · 11.222.333/0001-81".
    - **Esperado:** abre a tela **Exportação contábil**, com "Pacote mensal de cada CNPJ para o escritório de contabilidade" e o **CNPJ** em "Selecione o CNPJ". Depois da escolha, o **Mês** vem preenchido com o **mês anterior** ao atual, e aparece "Competência:" com esse mês por extenso (em dezembro de 2026, "Competência: novembro de 2026"). A parte **O que vai no pacote** lista `notas-fiscais.csv`, `recebimentos.csv`, `contas-a-pagar.csv`, `livro-razao.csv`, `saldos-das-contas.csv`, `xml/` e `LEIA-ME.txt`. Antes do botão, o aviso "O pacote traz o CPF ou o CNPJ do tomador das notas. Envie só ao escritório de contabilidade, por um canal seguro."
32. Clique em **Baixar pacote (.zip)**.
    - **Esperado:** aparece "Gerando o pacote…" e depois "Pacote baixado." Na pasta Downloads, chega `exportacao-contabil_11222333000181_` com o mês e `.zip` no fim (por exemplo, `exportacao-contabil_11222333000181_2026-11.zip`). As notas deste roteiro não estão nele: elas são do mês atual.
33. Troque o **Mês** para o mês atual e clique em **Baixar pacote (.zip)**. Abra o ZIP (clique duas vezes) e abra o `LEIA-ME.txt` e o `notas-fiscais.csv`.
    - **Esperado:** na tela, aparece "Mês em andamento: o pacote traz os lançamentos até agora." No `LEIA-ME.txt`: o CNPJ, a competência, a linha "Mês em andamento: os dados vão até o momento da exportação.", "Gerado por: Financeiro Teste" e as contagens. Se você fez os passos uma vez só, o `notas-fiscais.csv` tem as 4 notas deste roteiro (3 autorizadas e a nota 1 cancelada), com a coluna **Ambiente** em "Simulada (sem valor fiscal)", **XML no pacote** "Não" e o CPF dos tomadores, com máscara. O nome das pessoas não aparece. O pacote não traz nenhum arquivo XML, e o `LEIA-ME.txt` avisa que as notas não têm XML guardado (as simuladas não têm).
34. Em **Mês**, tente escolher o mês seguinte ao atual e clicar em **Baixar pacote (.zip)**.
    - **Esperado:** o seletor não oferece meses depois do atual. Se você digitar o mês, o navegador avisa que o valor passa do limite ou aparece "Este mês ainda não começou". Nada é baixado.
35. (Opcional) Baixe o pacote mais 8 vezes seguidas, para chegar a 10 na mesma hora, e tente a 11ª.
    - **Esperado:** "Você atingiu o limite de exportações desta hora. Tente de novo em" e os minutos que faltam. Cada pessoa exporta no máximo 10 pacotes por hora.

### Parte K — Auditoria

36. Como **Administrador**, abra **Administração → Auditoria**. Em **Tipo de entidade**, escolha "Nota fiscal" e clique em **Aplicar filtros**.
    - **Esperado:** aparecem "Nota fiscal posta na fila" (só as do **Emitir nota**, passos 11 e 18), "Nota fiscal autorizada", "Nota fiscal rejeitada" (com **Resultado** "Falha"), "Nota fiscal reenviada" e "Nota fiscal cancelada". A autorizada e a rejeitada têm como **Autor** "Sistema", porque é a fila que emite. O motivo do cancelamento e o CPF não aparecem.
37. Troque o **Tipo de entidade** para "Configuração fiscal" e, depois, para "CNPJ", clicando em **Aplicar filtros** a cada vez.
    - **Esperado:** em "Configuração fiscal", um "Configuração fiscal do CNPJ alterada" para cada vez que a configuração foi salva, com o **Alvo** "Rede Demo Vacinas Nordeste Ltda". As tentativas recusadas não aparecem. Em "CNPJ", um "Exportação contábil do mês baixada" para cada pacote, com o **Autor** "Financeiro Teste" e o **Alvo** "11.222.333/0001-81". O detalhe traz o mês e as contagens, nunca o conteúdo do pacote.

### Parte L — Conta a pagar e créditos das notas de compra (opcional)

Esta parte usa a nota sintética `docs/homologacao/nfe-sintetica-2027-insumos.xml`, com emissão em janeiro de 2027. Os valores de CBS e IBS são inventados.

38. Como **Administrador**, abra **Fiscal → Notas de entrada (XML)**. Clique em **Enviar XML** e escolha `docs/homologacao/nfe-sintetica-2027-insumos.xml`.
    - **Esperado:** abaixo do botão, aparece "Nota 2001 de Distribuidora Fictícia de Vacinas Ltda: guardada.". A lista passa a trazer a nota.
39. Abra a nota 2001 e, em **Contas a pagar**, clique em **Lançar conta a pagar**.
    - **Esperado:** "Conta lançada. Falta conferir a categoria e o vencimento no Financeiro." e duas parcelas de R$ 150,00, que vencem em 10/02/2027 e 10/03/2027, com a situação "A conferir".
40. Como **Financeiro Teste**, abra **Fiscal → Créditos de CBS e IBS**.
    - **Esperado:** **Sugerido** em R$ 15,00, com "CBS R$ 13,50 · IBS R$ 1,50" e "2 esperam a confirmação". A lista traz a seringa e a luva, com "Sugerido". A vacina não aparece: ela está em **Situação** → "Sem crédito", porque tem alíquota zero.
41. Abra a seringa, clique em **Confirmar crédito**, deixe os valores da nota e clique no segundo **Confirmar crédito**.
    - **Esperado:** "Crédito confirmado." e o **Confirmado** em R$ 10,00.
42. Abra a luva e clique em **Recusar crédito**. Escreva no **Motivo** "Uso pessoal" e confirme.
    - **Esperado:** "Crédito recusado." e a lista com "Nada esperando decisão". Em **Situação** → "Recusado", a luva mostra o motivo e o seu nome no **Histórico**.
43. Como **Gerente Teste Maceió**, abra **Fiscal → Créditos de CBS e IBS** e a seringa, em **Situação** → "Confirmado".
    - **Esperado:** o gerente vê o crédito e o histórico, sem os botões de decisão.

Para terminar, apague os arquivos falsos do passo 21, se quiser:

```bash
rm ~/Desktop/certificado-grande.pfx ~/Desktop/certificado-falso.pfx
```

## O que fica de fora

- **O envio de um certificado A1 válido, a troca, a remoção e o aviso de vencimento.** Precisam de um arquivo `.pfx` que abra. Os testes automáticos usam um certificado sintético, mas não há um comando pronto para gerá-lo fora deles. Com um A1 aceito, o quadro mostraria o selo "Em uso", o titular, a emissora, o CNPJ, o número de série, a validade e quem enviou, e os botões **Trocar certificado** e **Remover certificado**. Faltando 30 dias ou menos, apareceria "Certificado vence em N dia(s). Troque antes do vencimento."
- **O primeiro envio à Produção Restrita** (o ambiente oficial de testes da Sefin). Depende do A1 real da empresa, dos códigos do contador (código de serviço, NBS, CST, classificação, indicador da operação, percentuais e série da DPS) e do OK do proprietário e do contador. Só depois disso os botões **Baixar XML** e **Baixar DANFSe (PDF)** aparecem numa nota.
- **A emissão real, em produção.** Fica travada no servidor até a homologação na Produção Restrita.
- **A integração direta com o sistema do escritório de contabilidade**, o XML do evento de cancelamento, o nome do tomador pessoa no pacote e o fechamento do mês. Hoje o pacote é uma foto do momento.
- **O crédito da nota de serviço e o estorno pela perda de insumo.** A nota de serviço chega pela busca no Ambiente Nacional, que precisa do A1 real, e a perda precisa do insumo comprado e recebido. Os testes automáticos cobrem os dois.
- **O que o M13 ainda não faz:** a apuração mensal da CBS e do IBS, o cancelamento automático da nota quando a venda é devolvida, a nota da fatura da empresa cliente, o resumo das notas do mês por CNPJ (o "painel fiscal") e o Simples Nacional no emissor nacional.

## Registro

Ao terminar, mande ao Claude o resultado no formato do [README desta pasta](README.md#4-como-registrar-o-homologado).

**Referências técnicas:** `.ai/architecture/M13-fiscal.md` · `.ai/decisions/ADR-0015-nfse-fila-e-emissor-simulado.md` · `.ai/decisions/ADR-0020-nfse-nacional-certificado-a1.md` · `.ai/decisions/ADR-0032-exportacao-contabil-mensal.md` · `.ai/reports/T-0024-review.md` · `.ai/reports/T-0048-review.md` · `.ai/reports/T-0050-review.md` · `.ai/reports/T-0055-review.md`.
