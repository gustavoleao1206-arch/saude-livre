# Status de desenvolvimento — SAÚDE LIVRE CRM

_Atualizado em 24/12/2026 pelo Claude._

## No ar desde 24/12/2026 às 18h48: aba Doses pendentes com o desenho da Central nova (T-0113)

Publicação 164 (`4788c67f`), com o OK do proprietário ("Pode publicar"). **Só telas:** sem migração, sem mudança de contrato e sem variável nova. Aparece na Serraria,
onde `VACCINATION_ROOM_REDESIGN_UNITS` já está ligada; na Ponta Verde, a aba anterior continua igual.

- **Cinco números por data** no alto, que filtram a lista; a situação num seletor; a lista em grupos, com quem espera e as doses de dias anteriores primeiro.
- **O botão de cada dose é o próximo passo:** "Agendar", "Definir data", "Conferir dose" ou "Continuar". O resto fica no menu da linha.
- **As regras da fila são uma só** (`center/dose-queue.tsx`), para as duas telas.
- **Falta** conferir no login do proprietário e com doses de verdade: ainda não há dose vendida.
- Roteiro: `docs/central-vacinacao/sala/README.md`. Parecer: `.ai/reports/T-0113-review.md`.

## No ar desde 24/12/2026 às 11h10: sala de vacinação por atendimento e Visão geral da gestão (ADR-0074, contratos 0.97.0, T-0111)

Publicação 162 (`51627f74`), com backup e o OK do proprietário. **Ligada só na Serraria desde as 11h36** (reinício 163); Ponta Verde só com novo OK.

- **A sala mostra pessoas:** uma linha por atendimento da agenda, com chegada, espera, vacinas e próximo passo. Quatro números que abrem a lista que contam, "Ver
  próximo", busca no servidor e atualização sozinha a cada 20 segundos.
- **O atendimento abre ao lado da fila**, em quatro etapas, com uma confirmação por dose. Se a resposta se perder, a tela confere o que houve antes de deixar repetir.
  Outra pessoa pode assumir, com motivo e auditoria.
- **Visão geral da gestão:** período, unidade, vacina e profissional; espera média, produtividade e o faturamento das doses aplicadas, com as unidades lado a lado.
- **Nada foi duplicado:** a fila é a da agenda, a aplicação é a transação de sempre, e o faturamento sai da receita já reconhecida por dose.
- **Chave por unidade:** `VACCINATION_ROOM_REDESIGN_UNITS`, vazia por padrão, por cima de `VACCINATION_CENTER_UNITS`. A Central anterior e a tela Aplicações continuam.
- **Migração** `20261228090000_m08_transferencia_do_atendimento`: uma tabela nova, vazia. Nenhuma linha existente mudou. Aplicada na publicação 162: não repetir.
- **O envio ao DATASUS continua desligado**, e a sala escreve isso. Sem responsável técnico, os retornos calculados continuam para revisão.
- Ligar, homologar e voltar: `docs/central-vacinacao/sala/README.md`. Os 12 critérios: `docs/central-vacinacao/sala/CENARIOS.md`. Parecer: `.ai/reports/T-0111-review.md`.

## No ar desde 23/12/2026 às 21h03: Envio ao DATASUS, a tela da matriz (ADR-0075, T-0112)

Publicação 159 (`f86872ee`), com o OK do proprietário. **Ligada na Serraria desde as 21h30** (reinício 160); o envio à RNDS continua desligado. **Só interface:** sem migração, sem mudança de contrato, e nada foi transmitido à RNDS.

- **Na unidade matriz**, uma tela nova: se dá para enviar agora e por quê, quatro totais que filtram a fila, painel com o próximo passo, e a configuração só da matriz, com
  o que a equipe resolve separado do que depende de liberação.
- **Na filial, nada muda.** A tela só aparece na unidade que está em `OFFICIAL_RECORDS_MATRIX_UNITS` (vazia por padrão) e é matriz pelo CNPJ.
- **O envio continua por unidade:** cada dose sai com o CNES, a credencial e o certificado de quem aplicou. Uma credencial única para as duas é outra decisão.
- **Roteiro:** `docs/envio-datasus/MATRIZ.md`. **Parecer:** `.ai/reports/T-0112-review.md`.

## No ar desde 23/12/2026 às 21h03: lista de Pacientes nova (ADR-0073, contratos 0.96.0, T-0110)

Publicação 159 (`f86872ee`), com o OK do proprietário. **Ligada só na Serraria desde as 21h30** (reinício 160); Ponta Verde só com novo OK. **Sem migração.**

- **A lista começa logo:** 7 pacientes inteiros em 1073 × 818 com o menu aberto (antes, 2). Busca, unidade, situação e inicial ficam na mesma tela, sem abas.
- **Uma busca só,** por nome, CPF, telefone ou responsável, em todos os cadastros que a pessoa pode ver. Quem veio pela mãe diz isso na linha.
- **Voltar da ficha** devolve a busca, os filtros, a página, a altura e o paciente. O texto buscado fica só na memória da aba.
- **Pendências por escrito,** com "Sem pendências" separado de "Não informado".
- **Chave por unidade:** `PATIENTS_LIST_REDESIGN_UNITS`, vazia por padrão. Não é a `PATIENTS_REDESIGN_UNITS` (ficha e termo), já ligada.
- Ligar, conferir e voltar atrás: `docs/pacientes/ATIVACAO.md`. Parecer: `.ai/reports/T-0110-review.md`.

## Na `develop` em 23/12/2026: as três entregas juntas (contratos 0.95.0)

- **No ar desde 23/12/2026 às 18h20** (publicação 156), com backup e OK do proprietário; `RECEIVING_REDESIGN_UNITS` e `BOLETO_LINKING_UNITS` ligadas só na Serraria às 19h26 (reinício 157): recebimento de vacinas, boletos nas notas e correção de dose no DATASUS, nos três blocos abaixo.
- **Quatro migrações**, já aplicadas (`20261225090000`, `20261226090000`, `20261227090000` e `20261227100000`): só acrescentam.
- **Corrigido junto, no Estoque:** o lucro bruto previsto negativo (preço abaixo do custo) derrubava a tela; agora aparece com o sinal.
- **CI:** o job das telas novas virou dois grupos em paralelo (`comercial` e `vacinas`), porque junto passaria do limite de 45 minutos.
- **Ligar cada tela é outro OK, por unidade:** na Ponta Verde, `RECEIVING_REDESIGN_UNITS` e `BOLETO_LINKING_UNITS` continuam vazias. O envio à RNDS continua desligado.

## Na `develop` em 23/12/2026: correção de dose no DATASUS e prazo no sino (ADR-0072, contratos 0.95.0, T-0109)

Junto na `develop` com o OK do proprietário; no ar desde 23/12/2026 às 18h20. São os dois pontos que faltavam no Envio ao DATASUS. **Nada foi transmitido à RNDS**, e o envio continua desligado em produção.

- **Corrigir na Central uma dose já aceita** gera uma única retificação oficial, com o identificador original e o id anterior. Antes, ficava à espera de uma exclusão
  manual. A janela "Corrigir registro" diz, antes de gravar, o que acontece na RNDS. Nenhuma exclusão é automática.
- **Prazo no sino:** registros perto do prazo e fora do prazo, por unidade, só com a contagem, também com a fila parada. O aviso abre a lista filtrada. Com o envio
  desligado, não há aviso: hoje, em produção, nada muda no sino.
- **Dois pontos pequenos resolvidos junto:** a dose corrigida enquanto o envio estava no ar, e recusada pela RNDS, não fica mais presa em "Espera o registro anterior"; e a
  dose anterior ao início do envio, quando corrigida, entra na marcação em lote.
- **Migrações** `20261227090000_m08_correcao_como_retificacao` e `20261227100000_m14c_avisos_prazo_datasus`: só acrescentam. Nenhuma linha muda.
- **Falta antes de ligar o envio:** a homologação na RNDS (credenciais, casos do roteiro do integrador) e o sistema anterior parar de enviar.

## Na `develop` em 23/12/2026: boletos vinculados à nota do Contas a pagar (ADR-0071, contratos 0.94.0, T-0108)

Junto na `develop` com o OK do proprietário; no ar desde 23/12/2026 às 18h20.

- **A regra:** uma compra é uma conta só. Os boletos dividem o saldo dela em parcelas, com os vencimentos. O total, o caixa, o estoque e o Contábil não mudam, e
  nada é aprovado nem pago. O banco confere o total na mesma transação (`finance_title_reschedule`).
- **Dois caminhos:** "Ler documento" acha a nota; "Vincular boletos" e "Parcelar saldo" partem da conta. A conferência fica guardada, e o que não foi lido espera o
  preenchimento. Trocar, tirar e desfazer pedem motivo.
- **Só liga sozinho** com a chave da nota ou com o CNPJ e o número. Valor, fornecedor ou grafia parecidos só sugerem.
- **Chave por unidade:** `BOLETO_LINKING_UNITS`, vazia por padrão, para as telas. Valem mesmo desligada, nas duas unidades: o aviso de compra repetida, a divisão da
  conta "em aberto" pelo "Ler documento" e o código da conta aprovada, que só muda com quem aprova.
- **Migração** `20261226090000_m06_boletos_vinculados`: quatro tabelas, duas funções e duas travas. Nenhuma linha existente muda.
- **Fica para depois das duas entregas:** o aviso de compra repetida no recebimento de vacinas (T-0107).
- Ligar, homologar e voltar atrás: `docs/financeiro/BOLETOS-NAS-NOTAS.md`. Parecer: `.ai/reports/T-0108-review.md`.

## Na `develop` em 23/12/2026: recebimento de vacinas novo (ADR-0070, contratos 0.93.0, T-0107)

Pedido do proprietário de 23/12/2026. Junto na `develop` com o OK do proprietário; no ar desde 23/12/2026 às 18h20.

- **A tela:** a lista dos itens de um lado e o item do outro, sem janela por cima. "Identificado" e "Conferido" são coisas diferentes, e cada
  pendência diz a causa e leva ao campo.
- **Identificação explicada:** código de barras, caixa lida, vínculo do fornecedor ou escolha de uma pessoa. Texto parecido só sugere.
- **Cadastro da apresentação sem sair da nota**, com os parecidos à vista antes de salvar.
- **Recusa por item, em doses:** o que voltou na porta não entra no saldo nem no custo por dose.
- **Uma entrada só:** repetir depois de perder a resposta traz o comprovante, e a conferência alterada por outra pessoa não é confirmada.
- **Migração** `20261225090000_estoque_recebimento_por_item`: seis colunas vazias em três tabelas. Nenhuma linha muda.
- **Desligada por padrão.** `RECEIVING_REDESIGN_UNITS` liga por unidade, só onde a tela nova do estoque já vale. Como ligar, homologar e voltar:
  `docs/estoque-cca/RECEBIMENTO.md`.
- **Memória da montagem do site:** igual à da versão atual (passa com 1.750 MB e falha com 1.700, sem os testes, como na imagem).

## Telas novas também na Ponta Verde: 23/12/2026, 12h56 (reinício 155)

- **Ligadas nas duas unidades**, com o OK do proprietário ("Ligar também"): Estoque, Preços e serviços, Financeiro, Cadastro e Termo do Pacote, Empresas e contratos, Central de
  Vacinação e Envio ao DATASUS (só a tela). Onde um bloco abaixo diz "ligada só na Serraria", vale este.
- **Vendas e Caixa (PDV) continua só na Serraria** (`SALES_PDV_UNITS`): na Ponta Verde ainda faltam os preços e o caixa. Lá, a venda segue na tela anterior.
- **O envio à RNDS continua desligado** (`RNDS_PROVIDER` sem valor).
- **Testado antes, nessa combinação** (tudo ligado, sem o PDV; Chrome, API fictícia): 139 testes. No modo de desenvolvimento, com a máquina sobrecarregada, 120 passaram,
  11 só na segunda tentativa, 1 foi pulado e 7 falharam, em `menu` e `vendas-balcao`. Os dois arquivos, repetidos na versão de produção junto com `quick-sale` e `vendas-tempo`, passaram: 18 de 18.
- **Conferido no login do proprietário às 13h01, sem gravar:** as sete telas abrem na Ponta Verde, e Vendas continua na tela anterior. Lá ainda não há dose em estoque, preço, conta
  financeira, caixa nem empresa cadastrada. O link "Cadastrar caixa" leva a Contas e extratos, onde se cria a conta do caixa.
- **Como voltar atrás:** tirar o id da Ponta Verde da variável e reiniciar o web. Nenhum dado muda.

## No ar desde 23/12/2026, 12h24: sexo pelo primeiro nome, dois avisos e as telas da Serraria (contratos 0.92.0)

- **Publicação 154** (`producao` bae9dc47, `main` 84072310), com o backup e o OK do proprietário. A migração `20261224110000` entrou na subida. Conferido sem login: a entrada
  responde, as telas internas pedem a entrada e as rotas novas recusam quem não entrou.
- **Conferido no login do proprietário às 12h37, sem gravar:** na Serraria, as sete áreas da Central, o Envio ao DATASUS e a configuração dele; na Ponta Verde, as telas anteriores;
  as duas rotinas novas de aviso e a contagem do sexo pelo primeiro nome. Ainda não há dose contratada nem aplicada: o atendimento completo de verdade falta.
- **Detalhe visto:** o botão do sexo mostra o total que o nome resolve, mas cada confirmação grava até 1.000. Acima disso, é preciso confirmar de novo para o restante.
- **Central de Vacinação e a tela nova do Envio ao DATASUS estão ligadas só na Serraria** (`VACCINATION_CENTER_UNITS` e `OFFICIAL_RECORDS_REDESIGN_UNITS`), com o OK do
  proprietário, no mesmo reinício. A Ponta Verde só com novo OK.
- **O envio à RNDS continua desligado** (`RNDS_PROVIDER` sem valor): nada é transmitido.
- **Conferência dos dois pedidos em 23/12/2026:** relidos item a item contra o código. As duas telas passaram juntas no navegador, com todas as chaves da Serraria ligadas (31 testes,
  Chrome, API fictícia); o que usa a ficha anterior de paciente passou à parte. Os dois pontos do DATASUS que faltavam estão prontos na branch da T-0109 (bloco no topo).

## Dois avisos novos no sino (ADR-0025, contratos 0.92.0)

Construídos em 29/11 e parados numa branch, porque a tela era de outra frente. Trazidos para a versão atual na revisão pedida pelo proprietário.

- **Título vencendo nos próximos dias:** avisa a conta em aberto que vence de hoje até 7 dias (de 1 a 30, em Avisos › Configurar rotinas). Nasce ligado, nas
  duas unidades, para quem lê o Financeiro. Conta sem vencimento não avisa.
- **Sugestão de compra da semana:** um aviso por semana com a contagem de vacinas a comprar. Nasce desligado; ligar é escolha da rede. Nenhum pedido é criado.
- **Correção junto:** o aviso de prazo de contrato, no ar desde a publicação 152, abria o endereço de uma venda. Agora abre o contrato.
- **Acessibilidade:** cada campo de prazo tem o próprio nome (antes, dois teriam o mesmo).
- **Migração** `20261224110000_m14c_avisos_titulo_e_compra`: só amplia três listas aceitas pelo banco. Nenhuma linha muda.

## O sexo que falta, preenchido pelo primeiro nome (ADR-0069, contratos 0.91.0, T-0106)

Pedido do proprietário de 18/12/2026, que tinha ficado parado com a CI vermelha. A importação do sistema antigo não trouxe o sexo, e cerca
de 2.300 cadastros ficaram com a pendência "Paciente sem o sexo informado".

- **Onde:** Gestão e administração › Importar planilhas, card "Sexo pelo primeiro nome". "Conferir" só conta; "Preencher" grava, até 1.000 por vez.
  Só o administrador da rede vê.
- **Nunca sobrescreve** quem já tem o sexo, inclusive "Não informado". Nome usado nos dois sexos ou fora da lista fica para o balcão.
- **O que estava errado:** a gravação não subia a versão do cadastro, e o banco recusava tudo (erro 500). Corrigido, com os 12 testes verdes.
- **A lista** tem só nomes brasileiros comuns, escolhidos sem olhar a base, porque o repositório é público. Os raros ficam para o balcão.
- Publicar **não altera nenhum cadastro**: a rotina só grava quando o administrador clica. Sem migração.

## No ar desde 23/12/2026, 10h00: DATASUS, Empresas e contratos e Central de Vacinação, desligados (contratos 0.90.0)

- **Empresas e contratos está ligado na Serraria** desde 23/12/2026, 10h19 (`COMPANIES_REDESIGN_UNITS`, reinício 153), com o OK do proprietário, e conferido no login dele sem
  gravar. DATASUS e Central entraram desligados e foram ligados na Serraria às 12h24 (publicação 154).
- **O que entrou:** Envio ao DATASUS (T-0103), Empresas e contratos (T-0104) e Central de Vacinação (T-0105), nesta ordem, com o OK do proprietário de 23/12/2026.
  Ligar cada um é outro OK.
- **No ar desde 23/12/2026, 10h00** (publicação 152, `producao` d0d6a393, `main` 321dd316), com o backup e o OK do proprietário. As quatro migrações entraram na subida.
  Conferido sem login: as telas pedem a entrada, as rotas novas respondem e nenhuma chave nova está definida.
- **Memória da montagem:** o site monta com 1.800 MB e falha com 1.700; o servidor para em 2.048. Reduzir antes da próxima entrega grande.
- **Ligação entre a Central e o DATASUS:** a conferência pergunta o contato com hanseníase na BCG. A dose corrigida depois de aceita pela RNDS espera a decisão de uma
  pessoa sobre o registro anterior, e nunca sai em dobro (cenário 08h de `rnds-scenarios.e2e.test.ts`).
- **O que faltava no código antes de ligar o envio** (a substituição oficial na correção e dois pontos menores da lista) foi resolvido na T-0109 (ADR-0072). Enquanto ela
  não entra no ar, o caminho continua sendo decidir na tela do envio entre excluir e manter o anterior.
- **Atualização simulada:** num banco na versão 9359829a (a que está no ar), com 194 tabelas preenchidas e 2.845 linhas fictícias, as quatro migrações entraram em poucos
  segundos e nenhuma linha mudou.
- **CI:** os testes da API correm em duas metades, e o E2E com a API real tem job próprio. Nenhuma verificação mudou.

## Central de Vacinação no lugar da tela Aplicações (23/12/2026, contratos 0.90.0, ADR-0068, T-0105)

- **Por quê:** pedido do proprietário de 22/12/2026. A equipe precisava passar por telas separadas para achar a dose, conferir a venda, aplicar e marcar o retorno.
- **Uma fila:** cada dose contratada aparece uma vez, com o próximo passo. Cinco números que abrem a lista que contam, busca no servidor em todas as datas e
  a visão "Todas as unidades", só para consulta.
- **O atendimento:** quatro etapas num painel ao lado (na tela inteira, no celular). Só a confirmação registra, pela mesma transação de antes
  (`POST /applications`): uma aplicação, uma baixa.
- **Corrigir não é estornar:** a correção guarda o original e não devolve ao saldo a dose usada; o estorno pergunta o que houve com ela.
- **Retornos e reações:** previsão definida ou validada por profissional, sem reservar horário nem estoque; reação com relato, acompanhamento e encerramento. O cálculo pelo
  calendário fica "para revisão" até o responsável técnico aprovar as regras.
- **Lembrete:** aplicar a dose ou cancelar a venda cancela o lembrete que ainda está na fila (vale também na tela anterior).
- **Migração** `20261224100000_m08_central_de_vacinacao`: quatro colunas vazias, quatro tabelas novas e cinco funções do banco atualizadas e duas restrições ampliadas. Nenhuma linha existente muda. A publicação
  exige o backup do proprietário.
- **Desligada por padrão.** `VACCINATION_CENTER_UNITS` liga por unidade. Como ligar, conferir e voltar: `docs/central-vacinacao/README.md`.
- **Situação:** no ar desde 23/12/2026 (publicação 152), ligada só na Serraria desde as 12h24 (publicação 154). Parecer e dez cenários em `.ai/reports/T-0105-review.md` e `docs/central-vacinacao/CENARIOS.md`.

## Empresas e contratos, com importação do contrato em PDF (23/12/2026, contratos 0.89.0, ADR-0067, T-0104)

- **Por quê:** pedido do proprietário de 22/12/2026. O contrato chegava em PDF e alguém digitava de novo a empresa, os prazos e os preços. O contrato ativo não aceitava
  aditivo, e pacote não entrava no contrato.
- **Importação:** anexar, conferir com o PDF ao lado e salvar, num fluxo só. Cada campo mostra a página e o trecho de onde saiu. O que não foi lido fica "Não localizado",
  sem adivinhar. Dá para sair e voltar depois.
- **Preços por vigência, várias unidades e aditivo:** o aditivo parcial mantém o que não mudou, espera a aprovação de outra pessoa e vale a partir da data dele.
- **Ativar o contrato é de outra pessoa** (decisão do proprietário, 23/12/2026): quem lançou ou alterou o rascunho não ativa, na tela nova e na anterior, nas duas unidades. Precisa de
  duas pessoas com o papel Administrador da rede ou Financeiro. Contrato já ativo não muda.
- **Convênio na venda à pessoa:** só com contrato aprovado, que vale hoje e naquela unidade. O preço do convênio não soma outro desconto.
- **Prazos na central de avisos.** O sistema nunca renova sozinho. Importar não lança nada no caixa, no estoque, nas contas a receber nem nas notas.
- **Leitura no próprio servidor, sem IA e sem custo.** O PDF com texto funciona ao publicar. O escaneado precisa do Tesseract ligado (`INSTALL_OCR=true` e
  `DOCUMENT_OCR=tesseract`); sem ele, a tela pede para completar à mão.
- **Duas migrações:** `20261223090000_m05_contratos_importacao_e_aditivos` (sete tabelas novas e seis colunas vazias nas vendas) e
  `20261223110000_m05_ativacao_por_outra_pessoa` (uma coluna vazia e a trava da ativação). A publicação exige o backup do proprietário.
- **Desligada por padrão.** `COMPANIES_REDESIGN_UNITS` liga por unidade. Como ligar, conferir e voltar: `docs/empresas-contratos/ATIVACAO.md`.
- **Situação:** no ar desde 23/12/2026 (publicação 152), desligada. Parecer e testes em
  `.ai/reports/T-0104-review.md`.

## Envio ao DATASUS, a RNDS (22/12/2026, contratos 0.88.0, ADR-0066, T-0103)

- **Por quê:** pedido do proprietário de 22/12/2026. A equipe registra a aplicação uma vez; o sistema confere, envia, guarda a prova e só chama alguém quando há
  algo a resolver.
- **Envio:** transmissor pelo guia oficial RIA-R 1.0.0, com a credencial, o CNES e o certificado de cada unidade. Resultado incerto é consultado na RNDS antes de
  qualquer repetição. Corrigir um cadastro devolve a dose à fila sozinho. Retificar e excluir são decisão de uma pessoa, com motivo.
- **Duplicidade:** o identificador é o da aplicação. Dose anterior ao início do envio fica separada, porque o sistema antigo também envia.
- **Tela:** quatro indicadores que filtram a mesma lista, uma ação por linha e o painel com o que aconteceu. A configuração de cada unidade tem o teste de conexão,
  que não cria dose.
- **Migração** `20261222230000_m08_envio_datasus`: só de acréscimo. Nada é retransmitido ao instalar.
- **Desligado por padrão**, com duas chaves: `OFFICIAL_RECORDS_REDESIGN_UNITS` (tela) e `RNDS_PROVIDER` (envio). Como ligar, conferir e voltar:
  `docs/envio-datasus/ATIVACAO.md`.
- **Não homologado.** Nada foi enviado à RNDS. Faltam a credencial de cada unidade, a homologação e as decisões de `docs/envio-datasus/PENDENCIAS.md`.
- **Situação:** no ar desde 23/12/2026 (publicação 152). Tela ligada só na Serraria desde as 12h24 (publicação 154); envio desligado. Parecer e testes em `.ai/reports/T-0103-review.md`.

## Cadastro de pacientes e Termo do Pacote preenchido pela contratação (22/12/2026, contratos 0.87.0, ADR-0065, T-0102)

- **Por quê:** pedido do proprietário de 22/12/2026. "Adicionar responsável" ficava depois do endereço e abria um segundo formulário; e o termo do
  pacote era completado à mão, porque a venda não guardava quem contrata, quem representa nem quem assume a dívida.
- **Ficha:** dados em dois terços e resumo em um terço, sem etapas. "Vincular responsável" abre um painel que começa pela busca; "Cadastrar aqui"
  aproveita o que foi digitado. Nenhum papel vem marcado, e nenhum é desmarcado sozinho. "Salvar e voltar" leva ao orçamento, à venda ou ao termo.
- **Contratação:** cada pacote vendido guarda quem contrata, quem representa e quem assume a dívida. O cadastro só sugere. Pagar não vira dívida.
- **Termo:** uma montagem só, no servidor, com as pendências exatas, a conferência do que mudou, a impressão (CPF completo só em papel, com
  auditoria) e o documento enviado guardado com SHA-256. O texto oficial das nove cláusulas entra como modelo, sem publicar sozinho.
- **Sem provedor de assinatura:** o envio existe só simulado, fora de produção. Em produção, o termo é impresso.
- **Migração** `20261222190000_m09_contratacao_e_termo`: quatro tabelas novas, sem mudar nada do que existe. A publicação exige o backup do
  proprietário.
- **Desligada por padrão.** `PATIENTS_REDESIGN_UNITS` liga por unidade. Vazia, continuam as telas anteriores, sem perder as escolhas gravadas. Como
  ligar, conferir e voltar: `docs/cadastro-e-termo/ATIVACAO.md`.
- **Vale também com a chave desligada:** no celular, a barra do total da venda não engole mais o toque no fim da tela.
- **No ar desde 22/12/2026, às 21h38** (publicação 149, producao `4b0c6edf`), com o OK e o backup do proprietário. **Ligada só na Serraria** desde as 21h51 (reinício 150), com o OK dele. Ponta Verde só com novo OK. Parecer e oito testes em `.ai/reports/T-0102-review.md`.

## Financeiro: leitura do documento da conta e dez telas novas (22/12/2026, contratos 0.85.0 e 0.86.0, ADR-0064, T-0101)

- **Por quê:** pedido do proprietário de 22/12/2026. A leitura do documento em Contas a pagar não preenchia quase nada, e as telas do Financeiro estavam
  confusas, com botões e avisos repetidos.
- **Leitura do documento (vale nas duas versões da tela):** com a IA desligada, como na produção, a leitura só usava o código de barras. Agora lê os campos
  impressos, todas as páginas e parcelas, o PDF travado para edição e o código de barras de fotos e páginas escaneadas. A nota sem vencimento
  recebe o boleto e continua uma conta só. O arquivo original fica guardado na conta.
- **As dez telas:** menu em quatro grupos, um cabeçalho, indicadores que abrem a lista que somaram, três filtros à vista, um botão por linha com o próximo passo
  e o detalhe ao lado. No celular, cada conta vira um bloco.
- **Operações novas:** abater o crédito de uma empresa na fatura dela sem entrada no caixa, pausar e retomar despesa fixa, tarifa da transferência e o acerto
  entre CNPJs, inteiro ou em parte, nos dois lados.
- **Três migrações, só de acréscimo:** `20261222120000`, `20261222160000` e `20261222170000`. Nenhuma permissão mudou.
- **Telas desligadas por padrão.** `FINANCE_REDESIGN_UNITS` liga por unidade (ids separados por vírgulas, ou `*`). Vazia, continua a tela anterior, com os mesmos
  dados. Como publicar, ligar, conferir e voltar: `docs/financeiro/TELA-NOVA.md`.
- **No ar desde 22/12/2026, às 21h38** (publicação 149, producao `4b0c6edf`), com o OK e o backup do proprietário. **Telas ligadas só na Serraria** desde as 21h51 (reinício 150), com o OK dele. A leitura do documento vale nas duas unidades. Ponta Verde só com novo OK. O reconhecimento do texto de fotos (OCR) está pronto e desligado. Parecer e testes em
  `.ai/reports/T-0101-review.md`.
- **Correção de 22/12 (contratos 0.87.1, sem migração, no ar desde 23/12/2026, às 2h05, publicação 151):** a lista não oferece mais "Aprovar" a quem lançou, conferiu ou mudou o
  valor da conta, nem a quem fez isso em outra parcela dela. Diz "A aprovar por outra pessoa", com a mesma regra da API (`approvalNeedsOther`).

## Publicar o termo do pacote: confirmação sempre à vista (22/12/2026, sem contrato nem migração)

- **Por quê:** o proprietário salvou seis rascunhos em 22/12 e nenhum foi publicado. O aviso dizia só "Rascunho salvo.", e a conferência e o botão de
  publicar ficavam depois do texto inteiro, com o "Fechar" fora da tela.
- **O que mudou** (`features/packages/terms.tsx`): na janela "Publicar versão", o texto rola sozinho, e a conferência, o botão e o "Fechar" ficam à
  vista no computador e no celular. O aviso diz que o rascunho ainda não vale, e a faixa da página aponta a versão a publicar.
- **O que não mudou:** quem publica, a conferência obrigatória da revisão jurídica e o texto, que não muda depois de publicado.
- **No ar desde 23/12/2026, às 2h05** (publicação 151, producao `9359829a`), nas duas unidades. Nenhum termo está publicado: publicar o texto é do
  proprietário, depois do jurídico.

## Login: trocar de unidade ou de senha não derruba mais a sessão (22/12/2026, sem contrato nem migração)

- **O que era:** um pedido que saía com a sessão antiga, no instante da troca, era recusado, e essa recusa apagava a sessão nova.
- **O que mudou:** a API recusa sem mandar apagar o cookie, e o web confere a sessão atual antes de ir para o login. A leitura é refeita uma vez;
  a gravação nunca é refeita. Causa e parecer em `.ai/reports/sessao-troca-de-token-revisao.md`.
- **No ar desde 23/12/2026, às 2h05** (publicação 151, producao `9359829a`), nas duas unidades.

## Botão "Buscar endereço" ao lado do CEP (22/12/2026, sem contrato nem migração)

- **Por quê:** pedido do proprietário de 22/12/2026. A busca só acontecia ao digitar os 8 números; num CEP já salvo, ou preenchido pela consulta
  do CPF, não havia como pedir o endereço.
- **Onde:** no componente do CEP (`features/addresses/cep-lookup.tsx`), usado no cadastro e na edição de paciente e de unidade. A busca automática
  continua igual.
- **O que o botão faz:** busca o CEP do campo, repete a busca que falhou e pede os 8 números quando faltam. O que a pessoa digitou não é trocado:
  a tela mostra o endereço do CEP e diz quais campos manteve.
- **No ar desde 22/12/2026, às 17h53** (publicação 148, producao `d9723781`), nas duas unidades. Falta conferir com login e um CEP de verdade.

## Vendas e Caixa (PDV): vender, receber e encaminhar no mesmo atendimento (22/12/2026, contratos 0.83.0 sem mudança, ADR-0063, T-0100)

- **Por quê:** pedido do proprietário de 22/12/2026. A recepção confirmava a venda numa tela, abria o caixa em outra, recebia numa janela e
  registrava a chegada em Agendamentos, procurando a pessoa de novo.
- **Recepção:** a venda confirmada continua na mesma área, já no recebimento. "Abrir caixa" é um painel por cima da venda. A dose de um pacote
  pago entra sem nova cobrança. "Encaminhar à sala" registra a chegada de cada pessoa. O mesmo atendimento medido antes e depois (caixa fechado,
  venda nova, dinheiro, uma pessoa à sala): de 26 para 20 ações e de 6 para 3 telas.
- **Financeiro:** "Gestão de caixas" (`/financeiro/caixas`) abre a conferência das mesmas sessões. Nenhuma permissão mudou, e o valor esperado
  continua escondido de quem opera.
- **Resposta perdida de pagamento:** a tela consulta a venda antes de repetir, e repetir usa a mesma chave. Não há cobrança dupla.
- **Só interface:** nenhuma rota, contrato, tabela ou permissão nova. Sem migração.
- **Desligada por padrão.** `SALES_PDV_UNITS` liga por unidade (ids separados por vírgulas, ou `*`), só onde `SALES_DESK_UNITS` já está ligada.
  Vazia, continua o balcão anterior, com os mesmos dados. Como ligar, conferir e voltar: `docs/vendas-caixa/PDV.md`.
- **No ar desde 22/12/2026 às 13h30** (publicação 146, `f0bcd580`, main `1e11056d`), com o OK do proprietário ("junte, publique e ligue na unidade
  serraria primeiro"). **Ligada só na Serraria às 13h31** (reinício 147). A Ponta Verde só com novo OK. Não repetir a publicação.
  Conferida às 13h35 no login do proprietário, com o OK dele e sem gravar: menu, balcão, venda nova, Meu caixa, Gestão de caixas, Aprovações,
  Relatórios, "Cadastrar caixa" com a volta e a "Visão clássica". A Ponta Verde continua com o balcão anterior.
- **Falta para receber o primeiro pagamento:** a Serraria ainda não tem caixa cadastrado (Contas e extratos, "Nova conta", tipo Caixa). Depois, o
  primeiro atendimento de verdade, pelo roteiro.
- Parecer, matriz de preservação e resultado dos testes T01 a T12 em `.ai/reports/T-0100-review.md`.

## Preços e serviços: tela nova (21/12/2026, contratos 0.83.0, ADR-0062, T-0099)

- **Por quê:** pedido do proprietário de 21/12/2026. A 1300 px com o menu aberto, a coluna das ações ocupava mais da metade da tabela (os botões
  repetiam o nome inteiro do item), as linhas tinham alturas diferentes e o "R$" se separava do valor.
- **Preços:** título, contagem e "Novo preço" numa linha; busca sem acento (nome, marca, fabricante, sigla, código) e filtro de origem; ordem por
  nome, valor ou vigência; ações "Histórico" e "Novo preço", só com ícone quando falta espaço; cartões no celular. Histórico em painel lateral.
  O preço novo mostra a diferença em reais e em percentual, onde e quando vale, antes de gravar. A troca agendada entra sozinha, sem F5.
- **Mesma regra da venda:** a rota nova `GET /sale-prices/table` usa a mesma função do balcão para o vigente e mostra a próxima troca. Nada
  ausente vira R$ 0,00. As gravações são as de sempre.
- **Serviços e Alçadas:** as mesmas operações, no mesmo padrão de leitura.
- **Desligada por padrão.** `PRICES_REDESIGN_UNITS` liga por unidade (ids separados por vírgulas, ou `*`). Vazia, continua a tela anterior, com os
  mesmos dados. Sem migração. Capturas antes e depois em `docs/precos-servicos/capturas/`.
- **No ar desde 21/12/2026 às 22h36** (publicação 144, producao `16265e40`, main `f1525f82`), com o OK do proprietário ("Pode publicar").
  Não repetir. **Ligada só na Serraria** desde as 23h09 de 21/12/2026 ("Ligar na Serraria": `PRICES_REDESIGN_UNITS` com o id da Serraria,
  reinício 145). Conferida no login do proprietário às 23h20, sem gravar: 13 itens com preço, busca sem acento, histórico com Esc e "Novo
  preço" fechado sem cadastrar. A Ponta Verde continua na tela anterior (sem preços vigentes) e só liga com novo OK. Parecer e testes em
  `.ai/reports/T-0099-review.md`.

## Nota de teste: a tela explica as três regras do município (21/12/2026, contratos 0.82.0, ADR-0049 §4.11)

- **Por quê:** a nota de teste da Serraria voltou com E0037 (Maceió fora do convênio do sistema nacional), e a tela só explicava a E0039.
- **O que muda:** recusa só com E0037, E0038 ou E0039 é do município. A tela diz o que falta pela primeira delas (aderir ao convênio, ativá-lo ou
  liberar o emissor) e manda pedir à prefeitura. Nas notas de verdade, E0037 e E0038 ganham orientação local. Sem migração.
- **No ar desde 21/12/2026 às 20h33** (publicação 142, producao `7a5ddb9d`, main `b3da710a`), junto com o estoque novo e o catálogo. Não repetir.

## Catálogo: os quadrados de marcar passam por baixo da barra da busca (21/12/2026, sem contrato nem migração)

- **Por quê:** pedido do proprietário de 21/12/2026, com uma imagem. Ao rolar, a caixa de marcar e as ações de cada linha (z-10) apareciam por cima
  da barra presa da busca, também z-10, e atrapalhavam a leitura.
- **Correção:** a lista e a grade de cartões isolam o próprio empilhamento (`isolate`). O teste novo em `e2e/catalog-workspace.spec.ts` rola a lista e
  os cartões em 1366 px e 360 px e confere que nenhum controle fica por cima da barra. Sem a correção, falhava com 6.
- **No ar desde 21/12/2026 às 20h33** (publicação 142, producao `7a5ddb9d`, main `b3da710a`). Não repetir.

## Estoque: tela nova, entrada por etapas e conferência guardada (21/12/2026, contratos 0.81.0, ADR-0061, T-0098)

- **Por quê:** pedido do proprietário de 21/12/2026. A tela de estoque estava confusa, a entrada da nota era uma página só com todos os campos, e os
  campos de fornecedor e apresentação mostravam só "Selecione", sem dizer se era falha, falta de acesso ou falta de cadastro.
- **Estoque:** três números (disponíveis, reservadas e a vencer em 30 dias) que filtram a lista por vacina; a linha abre a composição do saldo; o que
  está sem saldo fica recolhido; as notas em conferência aparecem no alto.
- **Nova entrada:** Nota, Itens e Revisão. Um item por vez, com as pendências juntas e filtráveis. "UN" e "SER" nunca viram dose sem escolha da pessoa.
  A conferência se guarda sozinha na API e continua em outro computador. O saldo só muda na confirmação.
- **Desligada por padrão.** `STOCK_REDESIGN_UNITS` liga por unidade (ids separados por vírgulas, ou `*`), só onde a Central já está ligada. A tela
  anterior continua, e cada pessoa pode voltar a ela. Como ligar e conferir: `docs/estoque-cca/TELA-NOVA.md`.
- **Migração `20261221180000_estoque_conferencia_da_nota`:** só cria a tabela `stock_receipt_drafts`. Nenhum saldo, lote, custo ou cadastro muda.
- **No ar desde 21/12/2026 às 20h33** (publicação 142, producao `7a5ddb9d`, main `b3da710a`), com backup e OK do proprietário. A migração entrou na subida do contêiner
  (que só fica saudável com ela aplicada). Não repetir. **Ligada só na Serraria** desde as 20h41 de 21/12/2026 ("Ligar na serraria":
  `STOCK_REDESIGN_UNITS` com o id da Serraria, reinício 143). Conferida no login do proprietário às 20h53, sem gravar: 171 disponíveis, 13
  vacinas com saldo e 18 sem, iguais à central anterior; "Nova entrada" abre sem nota em conferência. A Ponta Verde continua na central anterior
  e só liga com novo OK. Parecer e testes em `.ai/reports/T-0098-review.md`.

## Emissor nacional no leiaute v1.02 (21/12/2026, sem mudar os contratos, ADR-0049 §3 e ADR-0050)

- **Por quê:** a primeira nota de teste da Serraria (15h21, DPS 10001/1) chegou ao governo, com o certificado aceito, e foi recusada com E1235: o
  ambiente de testes só aceita a versão 1.02. Nada foi emitido.
- **O que muda:** a DPS e o pedido de cancelamento saem na v1.02. A chave de acesso da v1.02 traz a série da DPS e 4 caracteres com letras, e o
  sistema passa a aceitá-la na emissão, no cancelamento e na busca das notas recebidas (antes, uma nota assim virava "arquivo não lido").
- **Migração `20261221160000_m13_chave_da_nfse_v1_02`:** só alarga a regra da chave em `fiscal_distribution_documents`. Nenhuma linha muda.
- **No ar desde 17h33** (publicação 141, producao `40d98390`, main `aa185fb3`), com a migração aplicada. Não repetir. A CI da develop falhou uma
  vez porque o teste das redes encerradas conta as migrações novas; corrigido em `0b7af6bd` (CI 50877929550 verde).
- **Nota de teste repetida (18h24, Serraria, DPS 10001/2):** passou pela conferência do leiaute e foi recusada com **E0037**: Maceió (IBGE
  2704302) não está no cadastro de convênio municipal do sistema nacional, na Produção Restrita. Essa regra vem antes da E0038 (convênio ativo) e
  da E0039 (município liberado para o emissor nacional). Depende da prefeitura; o pedido em Word já cita o erro.

## IBPT ligado na Serraria (21/12/2026, 15h18)

- **No ar desde 15h17** (publicação 140, producao `4734c910`, main `5efcb33b`, develop `b8b4232e`), sem migração. Não repetir. Corrigiu o leitor da
  resposta real do IBPT.
- **Tabela oficial carregada** com o token do proprietário: federal 13,45%, estadual 0%, municipal 5%, versão 26.2.D, até 31/12/2026. O sistema
  consulta de novo todo dia. A Ponta Verde ainda precisa do token dela (é um por CNPJ).

## Nota de teste na Produção Restrita, por CNPJ (21/12/2026, contratos 0.80.0, ADR-0049 §4.11)

- **Onde:** Fiscal, Configuração fiscal, aba Integrações, "Enviar nota de teste". Só o administrador da rede. Sem migração.
- **O que faz:** envia ao ambiente de testes do governo uma nota fictícia de R$ 1,00, sem paciente, com a configuração salva e o A1 do CNPJ. Não muda
  o ambiente, a emissão automática nem a numeração de produção.
- **Série da DPS 10001** gravada na Serraria em 21/12/2026, 15h21, com o OK do proprietário. **Falta na Ponta Verde:** o A1, o token do IBPT e a série.
- **NBS 123019900** gravada nos dois CNPJs em 21/12/2026, pela tela. O script `infra/production/correcoes/20261215-nbs-vacinacao.sql` não é mais
  necessário.
- **Respostas do proprietário (ADR-0049 §7):** só o emissor nacional em Maceió (pedido em `docs/fiscal/pedido-prefeitura-emissor-nacional.md`), nota no
  pagamento e preço que já inclui a CBS e o IBS em 2027. O cálculo "por dentro" ainda não está no código: hoje a CBS e o IBS são calculados por fora.
- **No ar desde 21/12/2026, 13h09** (publicação 136, producao `ff1f1a23`, main `ba641a65`, develop `1b240299`). Não repetir. Conferida sem sessão: o
  contêiner está saudável, o login abre e a rota nova pede login. A tela ainda não foi aberta no login do proprietário.
- **A publicação 135 (12h04) falhou na montagem da imagem** e não chegou ao ar: a checagem de tipos do `next build` passou do limite de 2 GB de memória
  do Node na VPS. Os testes do site saíram da imagem (`.dockerignore`): eles eram checados ali sem necessidade, e a CI continua a checá-los. No mesmo
  build, com o limite de 1.792 MB, antes estourava; agora termina até com 1.536 MB.

## Publicação 132 (20/12/2026, 15h58): Conciliação e catálogo de vacinas novo

producao `a5aebd15`, main `803d3fdb`, develop `a4632c57`, contratos 0.79.0, com o backup e o OK do proprietário. Não repetir, nem as migrações
`20261220160000` e `20261221090000`.

- **Conferida sem sessão:** o contêiner subiu saudável, com as migrações aplicadas. As 165 rotas de leitura de financeiro, contábil, fiscal,
  estoque, vendas e catálogo e as 146 telas pedem login, sem erro.
- **Aberta no login do proprietário (16h15):** a Conciliação abre na Ponta Verde sem erro e avisa que não há conta bancária cadastrada; o
  catálogo continua na tela antiga, como combinado.
- **Extrato real conferido em 21/12/2026:** o proprietário cadastrou a conta do PagBank (290) na Serraria e enviou o primeiro OFX. Entraram os
  57 lançamentos do arquivo, de 01/12 a 21/12, todos a conciliar, e o arquivo não trouxe o saldo do banco. Nada foi conciliado ainda. **Decisão do
  proprietário (21/12/2026): a conta começa pelo saldo do dia**, pedido em Financeiro → Configurações → Saldo inicial e aprovado por outro
  administrador da rede. Os lançamentos até o dia da aprovação passam a ignorados, e a conciliação segue com os novos.
- **Saldo inicial aprovado em 21/12/2026**, pedido às 10h14 pelo proprietário e aprovado por outra pessoa. Conferido no login dele: a conta mostra o
  saldo aprovado, a lista "A conciliar" está em zero e os lançamentos do extrato aparecem como "Anterior ao saldo inicial". O que o banco
  mostrar no próprio dia 21/12 depois da aprovação entra como ignorado e precisa ser resolvido à mão.
- **Ainda não conferido:** a primeira conciliação de verdade (nenhuma linha foi ligada a um lançamento do CRM).
- **Catálogo novo ligado só na Serraria em 20/12/2026 às 16h32**, por escolha do proprietário (`CATALOG_WORKSPACE_UNITS` com o id da
  unidade; reinício 133, mesma versão). Conferido no login dele, sem gravar nada: as mesmas 29 vacinas, estoque e preços iguais aos das telas
  de origem (zero nos dois), a busca por "gripe", as seis abas da ficha e o modo Atendimento. A Ponta Verde continua na tela anterior.
- **Validado pelo proprietário em 20/12/2026 às 17h51** ("Abriu certo"): o catálogo novo fica ligado na Serraria. Ligar a Ponta Verde pede
  novo OK.
- **Ligado também na Ponta Verde em 20/12/2026 às 18h33**, com o OK do proprietário (`CATALOG_WORKSPACE_UNITS` com os ids das duas unidades;
  reinício 134, mesma versão, saudável). Conferido no login dele às 21h47, sem gravar nada: as mesmas 29 vacinas, nenhuma com estoque
  (a contagem zerou a unidade) e nenhuma com preço, 6 sem SI-PNI, e a aba Estoque da ficha com as duas unidades em zero.
- **Ainda não conferido:** o catálogo com um login da Recepção, e com apresentações, saldo e preços reais, que a rede ainda não tem.

## No ar desde 20/12/2026 (publicação 132), ligado na Serraria e na Ponta Verde: catálogo de vacinas novo (ADR-0060, contratos 0.79.0, T-0097)

- **Onde:** `/catalogo`, o mesmo endereço. A tela nova só aparece com `CATALOG_WORKSPACE_UNITS` ligada (uma unidade, várias ou `*`). Vazia, vale a
  anterior. Como ligar, acompanhar e voltar: `docs/catalogo-vacinas/IMPLANTACAO.md`.
- **O que traz:** busca única por nome, sigla, nome popular, marca, fabricante e código; modos Atendimento e Gestão; lista e cartões; seis
  indicadores que abrem a própria lista; ficha com seis abas; comparação; oito atalhos para as telas oficiais; foto, bula e informação clínica
  em revisões, publicada só pelo responsável técnico.
- **"0 apresentações ativas":** a conta estava certa. As apresentações não foram cadastradas. A tela agora separa "nenhuma cadastrada" de "todas
  desativadas".
- **Recepção e Caixa** passam a ver o catálogo, só no Atendimento. Custo, margem, contrato e auditoria não saem da API para elas.
- **Duas revisões independentes** (`.ai/reports/T-0097-review.md`) e os testes T01 a T11 (`.ai/reports/T-0097-testes.md`).
- **Migração** `20261221090000_m04_catalogo_fichas`, só aditiva. Nenhum cadastro, preço ou saldo muda.

## No ar desde 20/12/2026 (publicação 132): etapa 7 do Lucro Real, Conciliação (ADR-0059, contratos 0.78.0)

- **Tela nova, Conciliação bancária e cartões** (`/financeiro/conciliacao`), com três abas:
  - **Banco:** a pessoa envia o extrato do banco (arquivo OFX). O CRM compara com o que foi lançado, sugere os pares certos e explica a
    diferença entre os saldos. Cada lançamento se resolve ali mesmo: ligar ao que já existe, dar baixa, confirmar depósito, transferir entre
    contas, lançar tarifa ou rendimento, anular estorno do banco ou ignorar.
  - **Cartões:** o que vence e o que entrou de cada adquirente, com a taxa combinada e a taxa de fato.
  - **Documentos:** as despesas do mês sem documento fiscal.
- **Nada é conciliado sozinho.** A soma precisa bater ao centavo, e o lançamento conciliado só se estorna depois de desfeita a conciliação.
- **Fechamento do mês:** dois avisos novos (lançamentos a conciliar e conta sem o extrato do mês), que não impedem o fechamento.
- **Transferência e depósito** passam a aceitar a data em que o dinheiro andou.
- **Muda um número:** a baixa de cartão com ajuste, estornada por inteiro, passa a devolver também o ajuste. Antes sobrava na conta. Vale para
  os estornos feitos depois da publicação.
- **Revisão independente** com 32 achados (2 altos, 15 médios, 15 baixos), todos tratados (`.ai/reports/etapa7-revisao.md`).
- **Migração** `20261220160000`, aditiva. Nenhuma permissão nova.
- **Ainda não testado com um extrato de banco de verdade:** o primeiro envio de cada banco deve ser conferido na prévia.

## Publicação 131 (20/12/2026, 11h41): contagem zerada na implantação e o menu Comercial

producao `c4a090ee`, main `1d54cbaf`, develop `9f99d1cd`, contratos 0.77.0, com o backup e o OK do proprietário. Não repetir, nem a migração
`20261220150000`.

- **Zerar o saldo inicial na implantação** (ADR-0045, adendo de 20/12/2026): a pedido do proprietário, o administrador da rede aprova a
  contagem que ele mesmo fez só quando ela zera o cadastro pendente de uma unidade sem outro movimento. É o caso da Ponta Verde (207
  doses fictícias). As demais contagens continuam com outra pessoa.
- **Menu:** o grupo "Comercial e marketing" passa a se chamar "Comercial", a pedido do proprietário.
- **Conferida sem sessão:** o contêiner subiu saudável, com a migração aplicada, e as telas pedem login.
- **Contagem da Ponta Verde aprovada em 20/12/2026 às 16h15**, no login do proprietário: 19 registros, 207 doses baixadas. O painel do
  estoque mostra 0 dose física, 0 cadastro pendente e R$ 0,00 de capital a custo.

## Publicação 130 (20/12/2026, 08h36): etapas 8 e 6 do Lucro Real no ar

producao `cee4f44a`, main `d9e55ad5`, develop `90b500c4`, contratos 0.77.0, com o backup e o OK do proprietário. Não repetir, nem as migrações
`20261220120000`, `20261220130000` e `20261220140000`.

- **Conferida sem sessão:** o contêiner subiu saudável, o que só acontece com as migrações aplicadas. As 140 rotas de leitura de contábil,
  financeiro, fiscal, estoque, vendas, empresas e painel e as 72 telas desses grupos pedem login, sem erro.
- **Validada:** o proprietário abriu Apuração, Retenções e Imobilizado em 20/12/2026 ("Abriram certas").
- **Não conferido:** se a rede tem conta própria no Ativo não circulante. A migração não depende disso: usa o próximo
  código livre e mantém a conta da rede, sem bem e sem depreciação.
- **Antes de janeiro:** cadastrar as alíquotas de CBS e IBS de 2027 em Configuração fiscal.
- **Antes do primeiro fechamento:** o proprietário escolhe o mês de início do Contábil (recomendado: 01/2027).
- **No plano do Lucro Real:** a etapa 7 (conciliação) está no ar, no bloco acima. Falta a etapa 9 (comercial), que só começa com novo OK.

## No ar desde 20/12/2026 (publicação 130): etapa 6 do Lucro Real, Imobilizado (ADR-0058, contratos 0.77.0)

- **Tela nova, Imobilizado** (`/contabil/imobilizado`): câmaras frias, geradores, móveis e computadores, com a vida útil da Receita, a
  depreciação do mês, o valor contábil e a ficha de cada bem. O mapa do mês sai em CSV e Excel.
- **De onde vem o bem:** de uma conta a pagar na categoria "Compra de imobilizado" ou do que já era da empresa. Uma compra pode virar vários
  bens, e a tela lista o que falta cadastrar.
- **Depreciação** linear, por mês inteiro, calculada no diário: não há rotina para rodar. Uso na vacinação é custo; administrativo, despesa.
- **Mudança de unidade** (Matriz → Filial sem afetar o resultado da empresa) e **baixa** por venda, descarte ou perda, que pode ser desfeita.
- **Painel gerencial:** a compra do bem sai das despesas; entram a depreciação e a baixa, como na DRE.
- **Revisão independente** com 17 achados, todos tratados (`.ai/reports/etapa6-revisao.md`).
- **Migração** `20261220140000`, aditiva.

## No ar desde 20/12/2026 (publicação 130): etapa 8 do Lucro Real, Apuração de impostos (ADR-0057, contratos 0.76.0)

- **Tela nova, Apuração de CBS e IBS** (`/fiscal/apuracao`): débitos, créditos, ajustes e saldo do mês, por empresa e por CNPJ. Desde
  janeiro de 2027 o mês fecha em ordem e gera uma conta a pagar por imposto, que outra pessoa aprova. 2026 é só para consulta.
- **Tela nova, Retenções na fonte** (`/fiscal/retencoes`): o que os clientes retiveram e o que a CCA reteve, por tributo, com o arquivo para
  a EFD-Reinf em CSV e Excel. O contador transmite.
- **Contrato da empresa** nasce sem retenção; ligar pede o motivo e fica na auditoria. **Baixa a receber e conta a pagar** separam a
  retenção por tributo.
- **Vacina e aplicação separadas:** só a comparação do imposto, por CNPJ e mês. Não há como ligar (ADR-0057 §7).
- **Contábil:** o fechamento do mês avisa quando a apuração ficou aberta, e a DRE recebe a CBS e o IBS.
- **Revisão independente** com 12 achados, todos corrigidos (`.ai/reports/etapa8-revisao.md`).
- **Migrações** `20261220120000` e `20261220130000`, aditivas.
- **Antes de janeiro:** cadastrar as alíquotas de CBS e IBS de 2027 em Configuração fiscal. O CRM não inventa alíquota.

## Publicação 129 (19/12/2026, 19h26): etapa 5 do Lucro Real, Contábil (ADR-0056, contratos 0.75.0)

- **Seis telas novas no grupo Contábil**, só para Administrador, Financeiro e Auditor (o Gerente de unidade não vê):
  - **DRE** (`/contabil/dre`): por CNPJ ou consolidada, mês a mês, com os indedutíveis à parte. A transferência Matriz → Filial não
    vira receita nem custo.
  - **Lançamentos** (`/contabil/lancamentos`) e **Balancete** (`/contabil/balancete`): débito e crédito gerados das vendas, aplicações,
    perdas, compras, contas e pagamentos. Ninguém digita lançamento.
  - **Perdas de vacina** (`/contabil/perdas`): a perda nasce indedutível e só muda com o laudo, a prova da inutilização e a conferência.
  - **Fechamento do mês** (`/contabil/fechamento`): cobra despesa sem documento, conta a conferir, categoria sem conta, caixa aberto e
    diferença com o Financeiro. O que muda depois entra no próximo mês aberto.
  - **Plano de contas** (`/contabil/plano-de-contas`): já preenchido para clínica de vacinas, com vínculos, centros de custo e o mês de
    início.
- **Exportação contábil** ganhou o diário em CSV e Excel, com Data, Conta Débito, Conta Crédito, Valor, Histórico, CNPJ, Centro de
  Custo e Chave/Número da NF.
- **Contas a pagar e a receber** têm o mês de competência, e o painel gerencial segue a mesma data. **Descartes** pedem o que cada
  arquivo comprova.
- **Revisão independente** com 11 achados: 10 corrigidos e 1 registrado para o contador (`.ai/reports/etapa5-revisao.md`). Junto saiu um
  defeito antigo: adiar o vencimento de uma despesa fixa fazia o job criar outra conta para o mesmo mês.
- **Migrações** `20261220100000` e `20261220110000`, aditivas. O início do Contábil é o mês da publicação e pode mudar até o primeiro
  fechamento.

**Conferido em 19/12/2026:** API (2.272 testes), telas (4.064), navegador com a API fictícia (144), desempenho e ensaio das duas migrações
sobre dados da versão que estava no ar, sem divergência.

producao `503b6771`, main `d5a51ee6`, develop `3390a464`, com o backup e o OK do proprietário. Não repetir. Conferida sem sessão: o
contêiner subiu saudável, o que só acontece com as migrações aplicadas, e as telas e as 124 rotas de leitura de contábil, financeiro,
fiscal, estoque, vendas e painel pedem login. O proprietário validou as telas em 19/12/2026. Falta ele escolher o mês de início (recomendado:
01/2027, antes do primeiro fechamento). A etapa 6 só começa com novo OK.

## Publicação 128 (19/12/2026, 13h41): etapa 4 do Lucro Real, pacotes: caixa x competência (ADR-0055, contratos 0.74.0)

- **A receita nasce na dose aplicada**, no mesmo dia do custo. O razão `sale_revenue_entries` só recebe inclusão, quem lança é o banco
  no fim da transação, e a conferência diária completa o que faltar.
- **Tela nova, Adiantamento de clientes** (`/financeiro/adiantamentos`): o que foi pago e ainda não virou dose, por mês, unidade e venda.
  O pacote vencido com dose sem uso fica como pendência e não vira receita sozinho.
- **Tela nova, Antecipação de CBS e IBS** (`/fiscal/antecipacao`): o imposto do pagamento antecipado e o acerto em cada dose, por CNPJ.
  Em 2026 os valores são para conferência (ano de teste).
- **Nota do pacote por CNPJ**: no pagamento (padrão, como hoje) ou em cada dose aplicada. Vale para as vendas quitadas a partir da
  mudança; as que já existirem na publicação ficam no pagamento. A nota autorizada nunca é cancelada sozinha: se a dose for estornada, ela aparece para conferir.
- **Painel gerencial**: receita, resultado e margem pela aplicação. O total vendido e o adiantamento ficam em Vendas.
- **Migrações** `20261219230000` (cria o razão e lança o ponto de partida das vendas já feitas) e `20261220000000`.

**Conferido em 19/12/2026:** suíte da API (2.222 testes), telas (4.007), desempenho, revisão independente com oito correções e ensaio das
duas migrações sobre a versão que estava no ar, sem divergência.

producao `55079c93`, main `8ce91396`, develop `f36045aa`, com o backup e o OK do proprietário. Não repetir. Conferida sem sessão: o
contêiner subiu saudável, o que só acontece com as migrações aplicadas, e as telas novas pedem login. O proprietário validou as
telas em 19/12/2026. A etapa 5 só começa com novo OK.

## Publicação 127 (19/12/2026, 11h21): CRM fora do menu

- O proprietário pediu para tirar o CRM de Comercial e marketing. Saiu só o item do menu: a lista de contatos e o histórico
  continuam em `/crm`, pelos atalhos de Pacotes e planos ("Retornos no CRM"), e nenhum registro de contato foi apagado.
- producao `7df2c6ec`, main `ca185c74`, sem migração. Não repetir. Conferida sem sessão: contêiner saudável na versão nova e
  `/crm` e `/vendas` pedem login.

## Publicação 126 (19/12/2026, 07h58): etapa 3 do Lucro Real inteira

- producao `27e4b9a1`, main `3fd145c9`, develop `5d036b23`, contratos 0.73.0, com o backup e o OK do proprietário. Não repetir.
- **Seis migrações**, todas aditivas: `20261218230000`, `20261219090000`, `20261219120000`, `20261219150000`, `20261219180000` e
  `20261219210000`. Antes, foram ensaiadas sobre dados de teste da versão que estava no ar (`c716e1eb`).
- Conferida sem sessão: o contêiner subiu saudável, o que só acontece com as migrações aplicadas, e as 124 rotas de leitura de
  fiscal, estoque, insumos, compras, vacinas e financeiro pedem login. O proprietário validou as telas em 19/12
  ("Abriram certas").
- Decisão pendente: quem emite a NF-e de transferência. Por enquanto ela é emitida fora e o XML vem para o CRM.

## No ar (19/12/2026, 07h58): etapa 3 do Lucro Real, parte 3.3, créditos de CBS e IBS (ADR-0054 §14, contratos 0.73.0)

- **Tela nova, Créditos de CBS e IBS** (`/fiscal/creditos`, grupo Fiscal): cada item de NF-e de compra e cada NFS-e recebida traz uma
  sugestão (com direito, a conferir ou sem direito), com a regra, a vigência e a base legal.
- **Só o Financeiro confirma.** Um a um ou vários de uma vez, nunca acima do destacado na nota. Recusa e estorno pedem o motivo, e o
  histórico mostra quem decidiu.
- **Nota de 2026 não dá crédito** (ano de teste), e vacina também não (alíquota zero). Na prática, os créditos começam com as compras
  de insumos e serviços de 2027.
- **Perda de insumo com crédito confirmado** aparece na aba **Perdas** com o estorno proposto.
- **Nota de serviço cancelada** depois da confirmação pede o estorno.
- **Fora desta parte:** a apuração do mês, o recolhimento do fornecedor e o cancelamento da NF-e de compra.
- **Migração `20261219210000`**, aditiva.

**No ar desde 19/12/2026** (publicação 126, `producao` 27e4b9a1). Com isto a etapa 3 está construída.

## No ar (19/12/2026, 07h58): etapa 3 do Lucro Real, parte 3.3, nota recebida vira conta a pagar (ADR-0054 §13, contratos 0.72.0)

- **NFS-e recebida do Ambiente Nacional:** a busca lança a conta a pagar sozinha, a conferir, para a nota emitida a partir do dia em que
  esta versão entrar no ar. As anteriores, como as 13 da Serraria, entram pelo botão **Lançar conta a pagar** na nota, e o filtro
  "Só as recebidas sem conta a pagar" mostra o que falta.
- **NF-e de compra que não passou pelo estoque:** o mesmo botão em Notas de entrada (XML), com uma conta por duplicata.
- **Nada em dobro:** a nota que já virou conta não gera outra no recebimento, nem o contrário. A conta parecida com uma lançada à mão
  ganha o aviso.
- **Nota cancelada:** a conta por pagar é cancelada junto; a já paga ganha o aviso e aparece nos alertas.
- **No Financeiro:** origem **Nota recebida**, a conferência pede categoria e vencimento, outra pessoa aprova, e o título tem o
  link da nota.
- **Migração `20261219180000`**, aditiva.

**No ar desde 19/12/2026** (publicação 126, `producao` 27e4b9a1).

## No ar (19/12/2026, 07h58): etapa 3 do Lucro Real, parte 3.2, catálogo fiscal e insumos (ADR-0054 §10 a §12, contratos 0.71.0)

- **Catálogo fiscal:** NCM, CEST e classificação da CBS e do IBS na apresentação da vacina e no insumo; UF, inscrição estadual e
  regime no fornecedor. A última nota em XML sugere, e a pessoa confere e salva. Nada é obrigatório.
- **Insumos:** cadastro na aba **Insumos** de `/catalogo`, que passou a se chamar **Catálogo de vacinas e insumos**, e tela nova
  **Insumos** (`/estoque/insumos`) com saldo, custo médio, uso, perda, contagem, saldo inicial, histórico e estorno.
- **Nota com vacina e insumo juntos:** a conferência separa as duas listas. Na primeira vez, a pessoa diz que o item é insumo; nas
  próximas, o código do fornecedor já identifica, com o fator da embalagem. A nota só de insumos dispensa a temperatura.
- **O uso é registrado quando o insumo sai do estoque ou pela contagem.** O CRM não baixa seringa por dose aplicada.
- **Insumo na transferência:** a Matriz envia insumo junto com a vacina, ou sozinho, na mesma transferência e com a mesma NF-e. Quem
  envia aponta o item da nota de cada insumo. A contagem no destino é cega, e o custo da Matriz vai junto.
- **Correções:** a nota em XML com dois ou mais itens mostrava só o primeiro na conferência (defeito que está no ar); o motivo da
  bonificação sem pedido era pedido e não ficava gravado.
- **Migrações `20261219090000`, `20261219120000` e `20261219150000`**, aditivas.

**No ar desde 19/12/2026** (publicação 126, `producao` 27e4b9a1). Com isto a parte 3.2 está construída.

## No ar (19/12/2026, 07h58): etapa 3 do Lucro Real, parte 3.1, notas de entrada e transferência com NF-e (ADR-0054, contratos 0.68.0)

**Pedido do proprietário (18/12):** "Pode começar", depois de validar a etapa 2. A etapa 3 sai em três partes: **3.1** (esta),
**3.2** (catálogo fiscal e insumos no estoque) e **3.3** (crédito sugerido e nota que vira conta a pagar a conferir).

- **XML guardado cifrado**, com os impostos de cada item (ICMS, ICMS-ST, IPI, PIS, COFINS, IBS e CBS) lidos pela API. O que a
  nota não informa fica vazio, nunca zero. Só entra NF-e autorizada, destinada a um CNPJ da rede.
- **Tela nova, Notas de entrada (XML)** (`/fiscal/entradas`, grupo Fiscal): enviar, filtrar, ver os impostos por item, baixar o
  arquivo e acompanhar as pendências. O recebimento no estoque guarda o XML junto; sem ele, o recebimento segue e vira
  pendência.
- **Matriz → Filial:** o envio só sai com o XML da NF-e. A API confere emitente, destinatário, CFOP, lotes e doses. Não há
  cobrança entre os dois CNPJs e a contagem no destino continua cega.
- **Nota a ajustar:** cancelamento, devolução ou perda depois da nota abre uma pendência fiscal na transferência.
- **Compra na Filial:** aviso e motivo obrigatório. Nota emitida por um CNPJ da rede não entra como compra.
- **Migração `20261218230000`**, aditiva: três tabelas novas e duas colunas.

**No ar desde 19/12/2026** (publicação 126, `producao` 27e4b9a1). A NF-e de transferência é emitida fora do CRM, e o XML é
enviado a ele; emitir pelo CRM seria módulo novo e pede a decisão do proprietário.

## No ar (18/12/2026, 22h42): etapa 2 do Lucro Real, custo gravado em cada saída (ADR-0053, contratos 0.67.0)

**Pedido do proprietário (18/12):** "Pode começar", depois de validar a etapa 1.

- **Custo médio ponderado móvel por vacina e CNPJ.** Cada entrada recalcula a média. Cada aplicação, perda ou transferência
  grava o custo do momento na própria movimentação, e ele não muda mais. O estorno devolve a dose pelo custo que ela levou.
- **Ponto de partida:** o estoque do dia em que a etapa entrar no ar. As saídas anteriores não são recalculadas.
- **Tela nova, Custo médio** (`/estoque/custo-medio`, grupo Inteligência): o valor do estoque, a média por vacina e as doses
  sem custo, com **Informar custo**. Dose sem custo fica fora da média e do valor; o sistema avisa e não inventa.
- **Uma só conta** para o painel, a rentabilidade, os relatórios e a central do estoque (`stock-costs.ts`).
- **Migração `20261218190000`**, aditiva: duas tabelas e colunas novas no razão e no saldo.

**Publicação 125** (producao `c716e1eb`, main `9bc0800c`, develop `adaa4d81`), com o backup e o OK do proprietário. Não repetir.
Conferida sem sessão: as 49 rotas de leitura de estoque, vendas, pacotes e relatórios pedem login. O valor da tela Custo médio
foi conferido pelo proprietário, que validou a etapa no mesmo dia.

## No ar (18/12/2026, 18h09): etapa 1 do Lucro Real (ADR-0052, contratos 0.66.0)

**Diretrizes do proprietário (18/12):** a empresa começa do zero no Lucro Real e o contador ainda será contratado. As
decisões estão no ADR-0052, e o que ele pode mudar vira configuração. O proprietário validou a etapa 1 no mesmo dia.

**Etapa 0 cancelada:** o estoque em uma data e a planilha do crédito presumido saíram do código sem terem sido publicados.

**Etapa 1**

- **Matriz ou Filial no menu lateral**, com o CNPJ e a troca de unidade ali mesmo. No celular ou com o menu recolhido, o
  seletor fica no cabeçalho.
- **Transferências entre unidades** no menu, abaixo de Estoque e lotes. O envio entre a matriz e a filial vem com a etapa 3.
- **Menu em oito grupos.** Frente de caixa em `/caixa`, separada de Vendas; `/vendas/caixa` redireciona. Exportação
  contábil em tela própria, no grupo Contábil.
- **Acessos:** o Gerente vê o Financeiro e o Fiscal da unidade e não vê o Contábil. Leitura de módulo novo não entra mais
  sozinha no papel dele. Um teste confere cada papel em cada módulo.
- **Corrigido:** a nota substituta depois da devolução parcial era recusada. Agora sai pelo valor que ficou, com teste
  automático.
- **Corrigido junto:** ao voltar à aba com a tela de venda ocupada ou sem rede, a conferência da versão se perdia. O teste
  que cobria isso falhava de vez em quando na CI.

**Publicação 124** (producao `d23bb125`, main `7f68e780`, develop `09c90bf4`), com o backup e o OK do proprietário. Leva também
os tributos aproximados do IBPT e a migração `20261218120000`. Não repetir. Conferida sem sessão; as telas internas ficam para
o proprietário conferir.

## No ar (18/12/2026, 14h50): notas emitidas e recebidas no Ambiente Nacional (ADR-0050, contratos 0.62.0)

**Pedido do proprietário (18/12):** "Faça a integração com o NFSe da saude livre serraria buscando as notas emitidas e
recebidas".

- **Canal:** a API de distribuição do Ambiente Nacional (ADN), com o A1 do CNPJ que o CRM já guarda. Traz emitidas e
  recebidas. O GISS Online de Maceió só consulta as emitidas, e por isso fica como complemento.
- **API:** duas tabelas com RLS, purga e exportação da rede
  (migração `20261218100000`, aditiva); a rotina que busca de hora em hora, por CNPJ ligado; sete rotas, todas no teste
  de isolamento. O XML fica cifrado e o CPF só sai mascarado.
- **Desligada por padrão.** Com dados reais lê a Produção; em qualquer outro ambiente, a Produção Restrita. Não muda a
  emissão, que continua travada.
- **Tela** (T-0092, `/fiscal/emitidas-e-recebidas`): ligar a busca por CNPJ, "Buscar agora", totais do mês, lista com
  filtros e o detalhe com o XML. Pede `fiscal.read` num vínculo de rede; ligar e desligar pede `fiscal.settings.manage`.
  Revisão em `.ai/reports/T-0092-review.md`.
- **Publicação 123** (producao `2d6ab416`, main `5a1d7ac2`), com a migração `20261218100000`. Não repetir.
- **Busca da Serraria ligada às 14h51.** Primeiro resultado: 13 recebidas, de março a dezembro, e nenhuma emitida.
- **Falta decidir:** se a matriz emitiu no GISS neste período, as emitidas de Maceió não chegam ao ADN. O caminho é consultar
  as emitidas no GISS Online (ADR-0050 §6), com o OK do proprietário.

## Decisão de 18/12/2026: o projeto segue só com o Claude Code (ADR-0051)

**Pedido do proprietário:** retirar as instruções do trabalho em conjunto com o Codex e prosseguir com o Claude Code.

- Saíram as regras, os prompts, as políticas de escopo, o `pnpm codex:task` e o scope guard (script, hook e CI).
- As regras técnicas das telas foram para `apps/web/CLAUDE.md`; a do layout raiz (CSP) virou teste.
- As menções ao Codex daqui para baixo são histórico. Trabalho futuro atribuído a ele é do Claude Code.

## No ar e desligada (18/12/2026, publicação 124): tributos aproximados pela tabela do IBPT (ADR-0049 etapa 2, contratos 0.63.0)

**Pedido do proprietário (item 6 de 15/12, retomado em 16/12 e 18/12).** No ar desde as 18h09 de
18/12/2026.

- **Por CNPJ:** token cifrado que nunca volta, consulta à API oficial do IBPT, importação do CSV oficial, preenchimento
  manual com motivo, volta à tabela automática e histórico. Matriz e filial não se misturam.
- **Na nota:** a prévia, a DPS e o retrato usam a tabela vigente na competência, com a fonte e a versão. Sem tabela, valem os
  percentuais digitados na configuração, como hoje. Nada é zerado nem inventado.
- **Rotina diária**, com espera crescente depois de falha. A queda do IBPT não atrasa nenhuma nota.
- **Migração** `20261218120000`, aditiva: duas tabelas novas, nenhum dado muda. Tudo nasce desligado.
- **Tela (T-0093, `.ai/reports/T-0093-review.md`):** a aba 7 da configuração fiscal mostra a tabela em uso, o vencimento, o
  texto que sai na nota, o token, as ações e o histórico.
- **Falta:** o teste com a API real, que espera o token gratuito (pergunta 6 do ADR-0049). Nada é consultado até lá.

## No ar desde 16/12/2026 (publicação 119): NFS-e com descrição automática, retrato da nota e IBS/CBS por vigência (ADR-0049, contratos 0.60.0, etapa 1)

**Pedido do proprietário (15/12):** configuração fiscal por CNPJ, descrição automática com vacina, lote, validade e
valores, vínculo venda → lote → nota, IBS/CBS da LC 214/2025, série da DPS por ambiente, prévia, diagnóstico e tela em
11 abas. A análise, as etapas, os riscos e as 10 perguntas ao proprietário estão no **ADR-0049**.

- **Achado principal:** a SEFAZ Maceió mantém o GISS Online; a regra E0039 recusa a DPS do Lucro Real em município não
  parametrizado. O canal do emissor passa a ser configurável por CNPJ, e nada foi inventado para o GISS.
- **Etapa 1 pronta** (API e telas; branch `feature/claude-fiscal-nfse-descricao`, depois `develop` e `main`):
  - o motor da descrição em `@sl/contracts` (`fiscal-description.ts`), o mesmo na API e na tela;
  - seis tabelas novas, com RLS e purga (migração `20261216100000`, aditiva: nada já gravado muda), e a
    `20261216110000`, que refaz rede a rede as cópias da numeração (o `sl_owner` não passa pelo RLS forçado);
  - **NBS de vacinação 123019900** (1.2301.99.00, LC 214/2025, Anexo III, item 20; decisão do proprietário de 15/12) no
    preenchimento de 2026 e nos testes; o script avulso `infra/production/correcoes/20261215-nbs-vacinacao.sql` corrige
    o que já foi gravado, só nos perfis de vacinação, e ainda não rodou em produção;
  - o retrato imutável da nota, com o lote e a validade da aplicação; o CPF do paciente (só com o interruptor ligado)
    fica mascarado no banco e inteiro só cifrado;
  - a espera opcional pela aplicação (padrão 0 = como hoje);
  - a série da DPS por ambiente, que só avança; as regras do IBS/CBS por vigência, sem alíquota no código;
  - a prévia sem valor fiscal e o painel de diagnóstico;
  - 11 rotas novas, todas no teste de isolamento.
- **Telas, T-0090 (Codex), aprovada na rodada 2** (`.ai/reports/T-0090-review.md`):
  - a configuração fiscal em 11 abas, com o diagnóstico e o "Validar configuração fiscal";
  - o editor da descrição com o exemplo fictício ao vivo, as alíquotas e classificações do IBS/CBS por vigência, a série da DPS;
  - a prévia "SEM VALOR FISCAL" na venda;
  - o retrato no detalhe da nota.
  Revisada em 375 px (axe, claro e escuro). Os 358 E2E com mocks passaram.
- **Testes:** `fiscal-description.e2e` (12 cenários, com a regressão de R$ 580,00: ISS 17,40; base 562,60; CBS 2,03; IBS
  estadual 0,23; total 2,26), os outros testes fiscais, o isolamento das rotas e das tabelas, a purga e a exportação da
  rede passaram no `sl_test`.
- **Nada emite nota real.** A produção continua travada; a emissão automática não liga sozinha.
- **Etapas 3 e 4 esperam o proprietário:** lote escolhido na venda e emissor de Maceió. A etapa 2 está acima.

## No ar desde 15/12/2026, 16h51 (`producao` 6019c3a1, `main` 5f4e71a9): o saldo inicial na implantação, sem outra pessoa que aprove (ADR-0045, adendo de 15/12)

**Publicação (15/12):** com o backup feito e o OK do proprietário ("Backup feito, pode", que autorizou também a T-0089),
a `main` 5f4e71a9 (CI 49623329062 verde; na `develop`, a 1ª CI de 2132801e falhou em dois testes antigos que esperavam a
regra sem a exceção, corrigidos em c3b06b1c, cuja CI passou na 2ª tentativa depois de um teste instável da tela de
relatórios) foi para o `producao` às 16h34 (6019c3a1, deploy 118). Os dois builds se alternaram até as 16h51; desde
então, só o build `mufuhjXS` (antes `LeJgL5bp`). Contêiner saudável, migração aplicada.

**Ponta Verde (15/12, 17h05):** o administrador aprovou o próprio saldo inicial pela tela de Aprovações, com o motivo da
implantação. Conferido pela API: o pedido está aprovado, e as 19 linhas viraram 19 registros no Cadastro pendente (207
doses, 12 com lote, 1 sem custo, todos abertos). O valor é R$ 48.862,01, igual à planilha. Nenhum lote real ainda: as
doses entram no físico e no valor, fora do disponível, até completar o cadastro de cada uma (apresentação, lote e
validade). Esse completar também pode ser aprovado pelo administrador enquanto ele for o único que aprova.

**Decisão do proprietário (15/12):** "ESTAMOS EM IMPLANTACAO NAO PRECISA DE APROVACAO NESTE MOMENTO CADASTRE". O saldo
inicial da Ponta Verde (19 linhas pendentes, 207 doses) estava parado desde as 10h04: o administrador da rede é o único
usuário, e quem pede não decide o próprio pedido.

- **A regra:** o administrador da rede decide o próprio saldo inicial (`opening`) e o completar do cadastro pendente
  (`pending_completion`) só enquanto ninguém mais pode aprovar o estoque da unidade. Quando a rede cadastrar o gerente,
  o controle duplo volta sozinho. Perda, estorno, devolução, correção de validade e inventário não mudam.
- **Onde:** `apps/api/src/modules/stock/stock-onboarding.ts`, a decisão, a fila "aguardando minha decisão" e o
  `canDecide` em `stock-ops.service.ts`. A auditoria marca `selfApproval: 'implantacao'` e passa a gravar também
  `pendingDoses` e `pendingItemId` (antes saíam como "[oculto]"). A tela de Aprovações não muda.
- **Migração:** `20261215150000_estoque_saldo_inicial_implantacao` troca o CHECK `stock_requests_decision_check` para
  aceitar a mesma pessoa só nesses dois tipos. Nenhum dado muda.
- **Testes:** `stock-pending.e2e.test.ts` com o caso novo; os 20 arquivos de `test/supplies/` (136 testes) passaram no
  `sl_test`, e o teste da máscara da auditoria também.

## No ar desde 15/12/2026, 16h51 (`producao` 6019c3a1, `main` 5f4e71a9): a consulta de CPF preenche também o sexo e o e-mail (ADR-0048, contratos 0.59.0, T-0089)

Publicada junto com o saldo inicial na implantação (acima), com o OK do proprietário. A consulta já está ligada; falta o
primeiro teste real, com o CPF do proprietário.

**Pedido do proprietário (15/12):** "Falta incluir o sexo e o e-mail atualizado".

- **A mesma consulta à Assertiva** (finalidade 1, sem custo a mais) passa a ler:
  - **o sexo** (`dadosCadastrais.sexo`): `Masculino`/`M` ou `Feminino`/`F`; outro valor fica vazio, e a consulta
    nunca devolve "Não informado";
  - **o primeiro e-mail válido** de `emails[]`, pela regra do cadastro. A Assertiva não informa a data dos e-mails:
    conferir no teste real se o primeiro é o atual.
- **Contratos 0.59.0:** `PatientCpfLookupResult` ganha `sex` e `email`.
- **Tela (T-0089, Codex, aprovada sem ajustes):**
  - as mesmas regras da T-0088: vazio preenche; diferente vai para "Usar os dados da consulta?", inclusive o sexo
    "Não informado";
  - o sexo vale para todas as idades; menor de idade não recebe o e-mail, como já não recebe os telefones.
- **Sem migração e sem variável nova.** A consulta já está ligada no ar; isto entra na próxima publicação.
- **LGPD:** a política de privacidade e o inventário passam a citar também o sexo e o e-mail (ADR-0048).
- **Revisão:** `.ai/reports/T-0089-review.md`. **Relatório:** `.ai/reports/cpf-assertiva-relatorio.md`, seção da tarde
  de 15/12.

## No ar desde 15/12/2026, 12h20 (`producao` c36101e5, `main` d9daa8c5): a consulta de CPF preenche também a mãe, os telefones e o endereço (ADR-0047, contratos 0.58.0, T-0088)

**Publicação (15/12):** com o OK do proprietário ("Pode publicar"), a `main` d9daa8c5 (CI 49555325556 verde) foi para o
`producao` às 12h04 (c36101e5, deploy 117); os dois builds se alternaram das 12h10 às 12h20; desde as 12h20 só o build
`LeJgL5bp` (antes `exuia6MA`). Sem migração; contêiner saudável; `/patients/cpf-lookup` responde 401 sem sessão. A
consulta já está ligada: o proprietário colou no Coolify as duas chaves e `CPF_LOOKUP_PROVIDER=assertiva` (redeploy 116,
14/12 às 22h48). Falta o primeiro teste real, com o CPF do proprietário.

**Pedido do proprietário (15/12):** "Quando digitar o cpf deverá também cadastrar o nome da mae os dados telefonicos e
endereco mais recente".

- **A mesma consulta à Assertiva,** com a finalidade 1 e sem custo a mais, passa a ler da resposta:
  - o nome da mãe (`maeNome`);
  - até dois telefones da própria pessoa, só com a relação "Direto" ou sem relação: o WhatsApp é o primeiro celular
    com WhatsApp, e o telefone, o primeiro outro número;
  - o primeiro endereço da lista. A Assertiva não informa a data dos endereços: conferir no primeiro teste real se o
    primeiro é o atual.
- **Contratos 0.58.0:** `PatientCpfLookupResult` ganha `motherName`, `phones` e `address`.
- **Tela (T-0088, Codex, aprovada com um ajuste do revisor):**
  - campo vazio é preenchido; o que é igual sem diferença de caixa ou acento fica como foi digitado; o diferente vai
    para "Usar os dados da consulta?";
  - o endereço é um bloco, "Mãe não declarada" entra na escolha e menor de idade não recebe telefone;
  - o CEP preenchido não dispara a consulta do CEP.
- **Sem migração e sem variável nova.** Continua desligada no ar até as chaves no Coolify (ver a seção de 14/12 da
  consulta de CPF).
- **LGPD (pendências do proprietário, ADR-0047):**
  - política de privacidade e inventário com os dados novos;
  - confirmar que a finalidade 1 cobre o preenchimento dos contatos.
- **Relatório:** `.ai/reports/cpf-assertiva-relatorio.md`, seção de 15/12. Revisão da tela:
  `.ai/reports/T-0088-review.md`.

## Na `develop` (14/12/2026): a CI com o E2E num job próprio, em paralelo aos testes

Até aqui a CI era um job só, com limite de 60 min: de 46 a 57 min por execução (preparação ~3 min, testes de unidade
e integração 16 a 23 min, E2E 26 a 31 min). A release 82b9e470 foi cancelada no limite, no meio do E2E, sem falha
nenhuma. Agora são três jobs em paralelo (`.github/workflows/ci.yml`, commit 19a49583, merge 4e56c448):
**Qualidade (lint, tipos, testes, contratos)**, com limite de 45 min; **E2E (build de produção + axe; com mocks e de
ponta a ponta)**, com o próprio Postgres e limite de 50 min; e o gitleaks. Os passos e as variáveis efêmeras são os
mesmos de antes; nenhuma verificação mudou. Primeira execução (49415990876, develop f9875389): qualidade em 20 min, E2E
em 27 min, **27 min no total**. Entra na `main` na próxima release.

## No ar desde 14/12/2026, 20h05 (`producao` c499b6fe, `main` 1415dc76): estoque, cadastro pendente no saldo inicial (ADR-0045, contratos 0.57.0, T-0087)

**Publicação (14/12):** o proprietário fez o backup ("Backup feito"); a `main` 1415dc76 (CI 49374707388 verde) foi para
o `producao` às 19h48 (c499b6fe, deploy 115); os dois builds se alternaram das 19h55 às 20h05; desde as 20h05 só o build
`exuia6MA` (antes `1ilAjoCZ`). O contêiner novo subiu saudável, o que confirma a migração aplicada na partida;
`/stock/pending-items`, `/stock/pending-items/:id`, `/stock/pending-items/:id/completion`, `/stock/openings` e
`/patients/cpf-lookup` respondem 401 sem sessão (uma rota inexistente, 404).

Pedido do proprietário (14/12): "Criar a pendência", para a carga da Ponta Verde (MCZ-02), que traz doses sem a
apresentação e, em parte, sem lote e validade. Relatório em `.ai/reports/estoque-cadastro-pendente-relatorio.md`.
**Migração** `20261214100000_estoque_cadastro_pendente`, aditiva, com a conciliação
(`.ai/reports/estoque-cadastro-pendente-conciliacao.sql`), aplicada no ar em 14/12.

- **Saldo inicial:** além das linhas completas, linhas só com a vacina, a descrição da planilha e o código antigo; o
  lote e a validade só quando se sabem. Outra pessoa aprova; lançar pendentes não fecha a implantação.
- **Doses pendentes:** no físico e no valor da unidade, fora do disponível; não reservam, não aplicam, não vendem, não
  transferem e não vão à RNDS. Nenhum lote nem data inventados. Alerta "Cadastro pendente" (crítico, travado) por
  unidade e vacina, no resumo do dia e no aviso da implantação.
- **Completar** (Estoque → Cadastro pendente): apresentação da mesma vacina, lote, validade e doses, por pedido que
  outra pessoa aprova; as doses passam ao lote pelo razão (só INSERT, com auditoria); validade vencida entra bloqueada.
- **Inventário:** a contagem cega também do pendente; zero encerra o pendente sem lote.
- **Telas (T-0087, Codex, uma rodada, aprovada com um ajuste do revisor; `.ai/reports/T-0087-review.md`).**

## No ar desde 14/12/2026, 20h05 (`producao` c499b6fe, `main` 1415dc76): consulta de CPF pela Assertiva, só com o CPF (ADR-0046, contratos 0.56.0, T-0086), ligada desde 14/12 às 22h48

Publicada junto com o cadastro pendente (acima). O proprietário colou no Coolify `ASSERTIVA_CLIENT_ID`,
`ASSERTIVA_CLIENT_SECRET` e `CPF_LOOKUP_PROVIDER=assertiva` e refez o deploy (116) às 22h48 de 14/12; o primeiro teste
real é com o CPF do próprio proprietário.

Na `develop` ff427d40 (merge 62994603 e o prazo do axe da agenda real; CI 49340450955 verde) e na `main` 82b9e470
(release; CI 49350703304 verde na 2ª tentativa: a 1ª bateu o limite de 60 min do job). Relatório em
`.ai/reports/cpf-assertiva-relatorio.md`. **Sem migração.** No ar nada muda enquanto `CPF_LOOKUP_PROVIDER` não for trocado: o padrão em produção continua `disabled`.

Decisão do proprietário (14/12): "Na tela, buscar só pelo CPF. O nome e a data de nascimento vêm preenchidos, e a data
continua obrigatória para salvar." A Assertiva (Localize) entra no lugar do Serpro, com a finalidade 1 (confirmação de
identidade); da resposta só o nome e a data de nascimento são usados, e telefones, e-mails e endereços são descartados.

- **API:** `CPF_LOOKUP_PROVIDER=assertiva` com `ASSERTIVA_CLIENT_ID` e `ASSERTIVA_CLIENT_SECRET` (a API não sobe sem as
  duas, nem fora de produção); token na memória até perto do `expires_in`, renovado uma vez no 401; `fetch` nativo, 5 s
  no total, sem nova tentativa; URL (com o CPF), corpo e token nunca em log, erro ou auditoria; não encontrado vira
  `matched: false`, e qualquer falha vira `patient.cpf_lookup_unavailable`, sem travar o cadastro. A simulada funciona
  só com o CPF e devolve um nome e uma data fictícios.
- **Contratos 0.56.0:** a data no pedido ficou opcional; o resultado traz `birthDate`; a fonte ganhou `assertiva`.
- **Tela (T-0086, Codex, uma rodada, aprovada com dois ajustes do revisor; `.ai/reports/T-0086-review.md`):** o botão
  funciona só com o CPF; nome e data vêm preenchidos; o que diverge do digitado abre "Usar os dados da consulta?", e a
  escolha é da pessoa; a data do paciente é conferida antes de enviar (a mesma regra da API).
- **Pendências do proprietário (LGPD, antes de ligar):** o contrato com a Assertiva como operadora, o aviso na política
  de privacidade e o registro no inventário de dados.

## No ar desde 12/12/2026, 15h33 (`producao` be7938bb, `main` 187f64d8): estoque, etapa 5 — inteligência gerencial (ADR-0045, contratos 0.55.0)

Na `develop` 1818200b (merge 28d4662d; CI 48987621467 verde) e na `main` 187f64d8 (release; CI 48998574920
verde). Vão juntas as correções dos testes da quarentena (`1f1e08d7`) e da rede de frio (`5c90084e`), só testes.

**Publicação:** o proprietário fez o backup e deu o OK ("Backup feito"). O envio foi às 15h17 (deploy 114); de 15h23 a
15h33 o contêiner antigo e o novo atenderam juntos, e a partir de 15h33 ficou só o novo (build `1ilAjoCZ`, antes
`Oi6i5qKy`; contêiner saudável com o commit be7938bb). A migração
`20261212100000_estoque_etapa5_inteligencia_gerencial` (aditiva, três tabelas) rodou na subida: o `start.sh` só sobe o
contêiner depois do `prisma migrate deploy`. Sem login, as rotas novas (`/api/v1/stock/alert-rules`, `routines`,
`routines/runs`, `daily-summary`, `scheduled-reports`, `audit/movements`, `insights` e `assistant/:question`)
respondem 401, e uma rota que não existe responde 404. A primeira passada das rotinas é 20 minutos depois da subida e
só grava contagens e relatórios; nenhuma muda saldo. O proprietário conferiu as telas no ccasaude.com ("Abriu certa").

Etapa 5 do pedido do proprietário para o estoque (seções 40, 41, 43 — os relatórios programados —, 44, 45, 47 e 51),
aprovada em 12/12/2026 ("Sim, começar a etapa 5"); os gráficos e o assistente entraram no mesmo dia ("1 e 2"). **Regra:**
a automação avisa, conta e guarda; quem decide é uma pessoa. Nenhuma rotina movimenta estoque, compra, muda preço ou
descarta, e nada sai do servidor (sem e-mail, WhatsApp, SMS, agendador externo nem pacote novo).

- **API:**
  - a central de alertas com quatro prioridades, a chave sem duplicata e nove alertas novos (zerado, ruptura, acima do
    máximo, pacotes sem cobertura, compra atrasada, aumento de custo, margem abaixo da meta, sem movimentação e
    reservas inconsistentes); as regras por rede (ligar, prioridade, limite), com seis tipos travados;
  - 12 rotinas automáticas (8 diárias, 1 semanal, 3 mensais), cada execução registrada, com novas tentativas em 15
    min, 1 h e 4 h e o "Reprocessar" auditado; o resumo do dia;
  - os relatórios programados (estoque semanal; perdas, rentabilidade e fornecedores mensais), guardados no sistema,
    com impressão e CSV;
  - o histórico das movimentações com o saldo do lote antes e depois, o documento, quem registrou e quem autorizou;
  - os gráficos (`GET /stock/insights`) e o assistente sem IA (`GET /stock/assistant/:question`, 14 perguntas numa
    lista fechada, contas no servidor, sem provedor e sem ação).
- **Migração `20261212100000_estoque_etapa5_inteligencia_gerencial`:** aditiva (`stock_alert_rules`,
  `stock_routine_runs`, `stock_scheduled_reports`, com RLS forçada). A conciliação antes e depois está no relatório.
- **Telas** (Codex, uma rodada cada, revisadas pelo Claude; pareceres em `.ai/reports/T-0083-review.md`,
  `T-0084-review.md` e `T-0085-review.md`):
  - **T-0083:** alertas, regras, rotinas, relatórios programados e o resumo do dia;
  - **T-0084:** o histórico das movimentações, com filtros, impressão e CSV;
  - **T-0085:** os gráficos (cada um com a tabela, a imagem rotulada e o clique para o detalhe) e o assistente.
- **Ajustes do Claude na revisão e nos testes:**
  - o histórico sem rolagem lateral em 768 e 1024 px (os textos para leitor de tela escapavam da tabela);
  - o clique do preço de aquisição abre as entradas do mês no histórico;
  - o investido em estoque mostra "—" para a vacina sem custo, e não R$ 0,00;
  - a limpeza do banco de teste (`scripts/lib/tenant-data.sh`) com as três tabelas novas, sem as quais o E2E de
    ponta a ponta falhava;
  - um teste novo da seção 51: a mesma nota reenviada não duplica o recebimento nem a conta a pagar.
- **Testes:** contratos 442; API 1.750 (30 ignorados); web 3.610; E2E com a API fictícia 386 de 391 (3 falhas fora da
  etapa: o cartão CNPJ, a troca de unidade no Firefox, que falha igual na `develop`, e uma de carga que passou
  sozinha); E2E de ponta a ponta 98 (4 pulados); OpenAPI sem diferença; conciliação sem diferença. Detalhes na seção
  13 do relatório.
- **Relatório da etapa** (20 itens, com a conciliação e as decisões do proprietário):
  `.ai/reports/estoque-etapa5-relatorio.md`.

## No ar desde 11/12/2026, 21h45 (`producao` 8f269dcf, `main` a723262f): estoque, etapa 4 — gestão sanitária (ADR-0045, contratos 0.54.0)

Na `develop` pelo merge `--no-ff` da `feature/claude-estoque-inteligente` (d7614360) e na `main` pelo release, com a CI
verde. O proprietário fez o backup e deu o OK ("Backup feito, publicar"). O envio foi às 21h29 (deploy 113); de 21h35 a
21h44 o contêiner antigo e o novo atenderam juntos, e a partir de 21h45 ficou só o novo (build `Oi6i5qKy`, antes
`ooKT3oE0`). A migração `20261209180000_estoque_etapa4_gestao_sanitaria` rodou na subida (o `start.sh` só sobe o
contêiner depois do `prisma migrate deploy`, e ele ficou saudável). Sem login, `GET /stock/losses/summary`,
`GET /stock/disposals/pending`, `GET /stock/disposals` e `GET /stock/attachments` passaram de 404 para 401. A primeira
passada da rotina do vencido (uns 15 minutos depois da subida) só mexe no bloqueado; a Ponta Verde ainda não tinha o
saldo inicial do estoque. A correção do teste da quarentena (`1f1e08d7`, só teste) está na `develop` e vai no próximo
release. O proprietário conferiu as telas no ccasaude.com ("Abriu certa").

Etapa 4 do pedido do proprietário para o estoque (seções 10 e 36 a 39, e os relatórios sanitários da 43). **Regra:**
bloquear é fácil e liberar é difícil. Quem está no estoque bloqueia na hora; só quem tem `stock.quality.release`
libera, com a avaliação técnica registrada. O sistema nunca decide sozinho que uma dose continua boa e nunca descarta
sozinho.

- **API:**
  - a quarentena com o motivo, e a avaliação técnica (`POST /stock/blocks/:id/evaluations`): liberar ou descartar,
    com a justificativa e o documento. Os bloqueios de temperatura também só terminam por ela
    (`stock.evaluation_required`);
  - o detalhe do bloqueio, com os agendamentos afetados (o nome só com `patients.read`);
  - a rotina do vencido (de hora em hora): bloqueia as doses livres ou reservadas dos lotes vencidos, sem descartar;
  - a rede de frio: o cadastro completo do equipamento, as ocorrências e o lote no equipamento;
  - a central de perdas, os descartes (com o cancelamento), o rastreio do lote e o relatório do recolhimento (as
    pessoas só com as permissões, com auditoria);
  - os arquivos (PDF, JPEG, PNG, WebP, até 5 MB), baixados sempre como anexo;
  - dois alertas, quatro relatórios sanitários e a perda por vencimento na sugestão de compra;
  - **doses comprometidas (§52):** as doses de um pedido pendente ficam presas a ele; a avaliação, a liberação, a perda
    e a devolução com o mesmo bloqueio só usam o resto.
- **Migração `20261209180000_estoque_etapa4_gestao_sanitaria`:** aditiva (7 tabelas e colunas que aceitam vazio). A
  conciliação antes e depois está no relatório.
- **Telas** (Codex, uma rodada cada, revisadas pelo Claude; pareceres em `.ai/reports/T-0081-review.md` e
  `T-0082-review.md`):
  - **T-0081:** a quarentena, o detalhe do bloqueio com a avaliação técnica, e a rede de frio (equipamento,
    ocorrências, lotes, gráfico e a quarentena depois da leitura fora da faixa);
  - **T-0082:** perdas, descartes, o rastreio do lote, o relatório do recolhimento, os arquivos e a perda por
    vencimento na sugestão de compra.
- **Ajustes do Claude na revisão:**
  - os arquivos da avaliação e da ocorrência abrem por um botão, sem carregar todos de uma vez;
  - o texto para leitor de tela de quem não pode ver o nome do paciente;
  - o singular e o plural (agendamentos afetados, perdas selecionadas, doses vencidas, doses disponíveis);
  - os gráficos da temperatura e das perdas com o papel de imagem (o axe recusava o rótulo sem papel).
- **Fora do estoque, no mesmo envio:** o teste `finance-titles.e2e.test.ts` vencia em 11/12 (data fixa); corrigido
  só no teste, com o OK da sessão principal. A lista das outras datas fixas que podem vencer está na seção 16 do
  relatório.
- **Testes:** contratos 434; API 1.722 (30 ignorados) e o teste novo da perda por vencimento; web 3.492; E2E com a API
  fictícia 375 de 379 (uma falha de carga e a do cartão CNPJ, fora do estoque); E2E de ponta a ponta 97 (4 pulados);
  conciliação sem diferença. Detalhes na seção 13 do relatório.
- **Relatório da etapa** (20 itens, com a conciliação): `.ai/reports/estoque-etapa4-relatorio.md`.
- **Etapa 5:** aprovada em 12/12/2026; ver a seção acima.

## No ar desde 09/12/2026, 14h02 (`producao` 5f6375cb, `main` 833ee4f6): estoque, etapa 3 — inteligência comercial e financeira (ADR-0045, contratos 0.53.0)

O proprietário fez o backup e deu o OK ("Backup feito, publicar"). O envio foi às 13h44; de 13h51 a 14h01 o contêiner
antigo e o novo atenderam juntos, e a partir de 14h02 ficou só o novo (build `ooKT3oE0`, antes `F9cuBJ5c`). A migração
`20261209100000_estoque_etapa3_compras_e_margens` rodou na subida. Sem login, `GET /stock/minimums/suggestions`,
`GET /purchase-quotes` e `GET /stock/profitability` passaram de 404 para 401. O proprietário conferiu as telas no
ccasaude.com ("Abriu certa").

Etapa 3 do pedido do proprietário para o estoque (seções 23 a 34), aprovada com o "continue" depois da etapa 2. Tudo
é leitura e sugestão: nenhuma compra, preço, transferência ou mínimo muda sem uma pessoa confirmar no formulário de
sempre.

- **API:**
  - a sugestão de compra corrigida (erro 7). A demanda é a maior entre a média e o comprometido; os usáveis não contam
    o que vence antes do uso; os pedidos ficam à parte do físico. A tela mostra ainda o que dá para transferir, a
    ruptura, o "pedir até" e o prazo do fornecedor;
  - `GET /stock/minimums/suggestions`: o mínimo, o ideal e o máximo sugeridos, pelo nível de serviço, pelo ciclo e
    pelo prazo de entrega;
  - `GET /stock/transfer-suggestions`: a sobra e o vencimento de uma unidade contra a falta de outra, com os lotes
    FEFO;
  - `GET /stock/supplier-comparison`: o custo por dose de cada fornecedor nos recebimentos;
  - as cotações (`/purchase-quotes`): os itens, até 10 fornecedores, as propostas e os rascunhos dos pedidos (um por
    fornecedor, com a alçada de sempre);
  - `GET` e `PUT /stock/margin-settings`: os percentuais por CNPJ, com versão;
  - `GET /stock/profitability`: o realizado, o potencial por vacina e os recortes;
  - `GET /stock/abc`: a curva ABC.
- **Migração `20261209100000_estoque_etapa3_compras_e_margens`:** aditiva (5 tabelas e `purchase_orders.quote_id`).
  A conciliação antes e depois não achou diferença. Precisa do backup do dono da VPS antes da produção.
- **Telas** (Codex, uma rodada cada, revisadas pelo Claude; pareceres em `.ai/reports/T-0078-review.md` e
  `T-0079-review.md`):
  - **T-0078:** a sugestão de compra, as cotações, o comparativo de fornecedores, a sugestão de mínimos e as sugestões
    de transferência;
  - **T-0079:** o grupo "Resultados" (rentabilidade com o simulador de preço, margens e tributos, curva ABC).
- **Ajustes do Claude na revisão:**
  - o crédito parcelado do simulador usa as regras do parcelado (pela clínica ou pelo emissor), e não as do crédito à
    vista;
  - os textos para leitor de tela não alargam mais a página nas tabelas do estoque;
  - a lista de definições do realizado ficou válida;
  - o singular e o plural na curva ABC.
- **Testes:** os números estão na seção 13 do relatório.
- **Relatório da etapa** (20 itens, com a conciliação): `.ai/reports/estoque-etapa3-relatorio.md`.

## No ar desde 09/12/2026, 12h08 (`producao` c6e8bbee, `main` bf672f77): cadastrar a pessoa sem sair do agendamento (T-0080)

O proprietário deu o OK ("Pode publicar"). O envio foi às 11h50, sem migração; de 11h58 a 12h07 o contêiner antigo
e o novo atenderam juntos, e a partir de 12h08 ficou só o novo (build `F9cuBJ5c`, antes `KscbhfFp`). O proprietário
conferiu no ccasaude.com ("Abriu certa").

O proprietário mandou a captura de "Novo agendamento" › "1. Pessoa" e pediu: "Nesta tela crie um botao onde o
atendente nao precisa sair da tela para cadastrar o paciente". Não há contrato novo nem migração: o cadastro usa
`POST /patients` (`patients.write`), que já existia.

- **Tela (T-0080, Codex, aprovada na primeira rodada):**
  - a seção "1. Pessoa", em "Novo agendamento" e no "+ Encaixe", ganha "Cadastrar nova pessoa", só para quem tem
    `patients.write` (Recepção, Gerente e administrador);
  - o mesmo formulário de "Pacientes › Novo cadastro" abre ali mesmo, com o nome digitado na busca;
  - ao salvar, a pessoa nova já fica escolhida, e o agendamento segue em "2. Qual vacina?";
  - um CPF ou uma pessoa parecida que já existe oferece "Agendar para esta pessoa", sem sair da tela.
  - Na revisão, o título "Comece pelo CPF" desce a `h3` no cadastro embutido.
- **Testes:**
  - telas: 3.325;
  - E2E com mocks da agenda e de pacientes: 25, com axe e 375 px;
  - E2E de ponta a ponta: 95, com 4 pulados, já com o cadastro feito na agenda e o agendamento da pessoa nova.

## No ar desde 09/12/2026, 01h32 (`producao` 2f6e202f, `main` fa7f7748)

O proprietário fez o backup e deu o OK ("Backup feito publicar"). O envio foi às 01h16, depois da janela de 00h55 a
01h15. De 01h25 a 01h31 o contêiner antigo e o novo atenderam juntos; a partir de 01h32 ficou só o novo (build
`KscbhfFp`, antes `XHfMTNCw`). A migração `20261208160000_estoque_etapa2_automacao` rodou na subida. Sem login,
`POST /stock/scan`, `GET /stock/reservations` e `GET /stock/supplier-codes` passaram de 404 para 401.

- **Escolher a vacina ao agendar** (contratos 0.52.0, T-0077). O proprietário escreveu: "No agendamento faltou incluir
  qual vacina ou vacinas o paciente vai tomar". A seção de doses só oferecia as doses compradas e as vacinas com preço
  na unidade; sem preço cadastrado, não havia o que escolher. A Recepção, que agenda, não lê o catálogo do estoque.
  - **API:** `GET /appointments/vaccine-options` (`appointments.manage`), com todas as vacinas ativas e o preço da
    unidade, ou sem preço. Tem teste da API e entrou na matriz de isolamento. Não há migração.
  - **Tela:** "2. Qual vacina?", com o catálogo inteiro e busca, as sugeridas pelo cartão primeiro e o aviso de
    cadastrar o preço antes da chegada (T-0077, Codex, aprovada na primeira rodada). O proprietário conferiu no
    ccasaude.com em 09/12 ("Abriu certa").
  - **Testes:**
    - API 1.656 (30 pulados), contratos 407 e telas 3.309;
    - E2E de ponta a ponta: 94, com 4 pulados, já com a vacina sem preço agendada pela tela e conferida a 375 px;
    - E2E com mocks: 358.
- **Estoque, etapa 2 — automação operacional** (ADR-0045, contratos 0.51.0, T-0076), da sessão paralela, no ar junto,
  com o detalhe mais abaixo.

## No ar desde 08/12/2026, 16h54 (`producao` cf39d19b, `main` 3e922bc4)

- **M07c — agenda automática, encaixe e fila, fase 1** (ADR-0044, contratos 0.49.0). O proprietário fez o backup, deu o
  OK e conferiu no ccasaude.com ("Abriu certa"). As 3 migrações rodaram na subida do contêiner (a da agenda,
  `20261208100000_m07c_agenda_automatica`, e as duas da etapa 1 do estoque):
  - a tela nova (T-0074, Codex, com as rodadas 2 e 3): cinco visões (dia, semana, mês, lista e fila), indicadores,
    painel de ações, encaixe em três modos, "Próximo horário disponível", várias unidades e atualização a cada 20 s;
  - testes, já com a etapa 1 do estoque:
    - API 1.635 (30 pulados), contratos 392 e telas 3.242;
    - E2E de ponta a ponta: 92, com 4 pulados (o dia fechado, porque a unidade do teste abre hoje, e a redefinição de
      senha, que não roda com `CI=1`);
    - E2E com mocks da agenda, do design system e do estoque: 104, com axe em 375, 768 e 1440 px, claro e escuro;
  - desempenho: o formatador de fuso passou a ser reaproveitado (12 mil horários em 0,07 s em vez de 0,8 s). Antes, a
    leitura da agenda levava de 1,6 a 2,8 s com a grade de 5 em 5 minutos dos E2E;
  - fases 2 a 5 do ADR-0044 (profissional, transferência, bloqueios, lista de espera, integrações no painel, lembretes
    pelo WhatsApp oficial e relatórios) ainda não começaram.
- **Central do estoque, etapa 1** (ADR-0045, contratos 0.50.0, T-0075), da sessão paralela, no ar junto, com o detalhe
  mais abaixo.

## Situação em 05/12/2026

Resumo; o detalhe por parte está no `ROADMAP.md`.

- **Homologado:** Fundação, M01 a M04 e a Etapa 4a (até 14/11/2026). Nenhum dos 12 roteiros foi homologado depois.
- **Implementado e publicado, esperando homologação:**
  - a 4b e a revisão do financeiro;
  - o M07a com o calendário;
  - o M08, o M09 e o M10;
  - o M11 modo A;
  - o M12;
  - o M13 até a exportação contábil;
  - o M14;
  - o M15, com a eliminação da rede encerrada (no ar desde 03/12);
  - a importação de planilhas e a redefinição de senha;
  - os acréscimos de 03 e 04/12, descritos abaixo: a lista completa de pacientes, a leitura de documentos e da
    DANFE, o "Adicionar" no cartão, a conferência do estoque, o login no Firefox e a consulta do CEP.
- **Carga inicial da rede real (03/12):** a Ponta Verde (MCZ-02), os 4 fornecedores e 2.364 pacientes.
- **Roteiros de homologação:** 12 roteiros em `docs/homologacao/`, de 02/12/2026, com a preparação local, a ordem sugerida e o registro do "homologado". Os roteiros antigos do `README.md` (4b, Etapa 5 e fiscal) ficaram com rótulos desatualizados e são substituídos pelos novos; os das etapas homologadas continuam como referência.
- **Percentual (17 partes):** implementado cerca de **83%** (14,2 de 17; era 81% em 02/12) e homologado cerca de
  **35%** (6 de 17).
- **Integração e produção:**
  - `develop` 6c05a5d, contratos 0.42.0;
  - `main` 5238484;
  - `producao` d8586a1, no ar desde 04/12 às 23h29.

  A verificação da junção da DANFE com o CEP teve contratos 345, web 3.110 e API 1.601 (30 ignorados), com a CI do
  `develop` e da `main` verde.
- **Falhas achadas ao conferir os roteiros com o código (02/12):** as três que travavam a homologação foram
  corrigidas (contratos 0.37.0, no ar desde 03/12; o detalhe está em "Correções da aplicação e da suspensão",
  abaixo):
  1. a dose vendida em outra unidade, aberta pela agenda;
  2. o Aplicador em menor;
  3. a rede suspensa com a tela aberta.

  Falta o ajuste dos textos da tela, que está no `ROADMAP.md`, em "Técnico".
- **Leitura de documentos (ADR-0037, contratos 0.39.0, 03/12/2026), primeira etapa com as telas:**
  - "Ler documento" em Contas a pagar: o PDF ou a foto abre o lançamento preenchido. A leitura grátis do código e do
    texto vem primeiro; a IA Claude Opus 5.5 só entra quando falta algo, com limite por pessoa e por rede e o custo
    registrado;
  - "Ler a conta do mês" na despesa fixa;
  - o código de pagamento no título, com "Copiar código";
  - o fornecedor pelo CNPJ, cadastrado no mesmo lançamento;
  - o limite mensal da IA em Configurações.

  As telas são a T-0063 (Codex, duas rodadas; `.ai/reports/T-0063-review.md`), e o E2E de ponta a ponta lê um
  boleto em PDF. Em seguida vêm as etapas 2 (estoque pela DANFE) e 3 (cartão de vacina, com a autorização do
  paciente). A IA em produção depende da conta paga na Anthropic e da chave entregue ao dono da VPS; até lá, só a
  leitura grátis.
- **Cartão de vacinas, clicar e adicionar (T-0064, contratos 0.39.1, 03/12/2026):** cada espaço vazio da grade tem
  "Adicionar" para quem tem `applications.write`. O formulário da dose de outro local abre com a vacina da linha, a
  dose do espaço, a rede pública e o cartão de vacinas, e o operador digita só a data ("Ao nascer" já vem com o
  nascimento). A impressão não mostra o botão. A dose de outro local continua sem envio ao DataSUS (decisão L9). Tela
  do Codex numa rodada (`.ai/reports/T-0064-review.md`), com E2E de ponta a ponta no `applications-real.spec.ts`.
- **Conferência do estoque físico (ADR-0038, contratos 0.40.0, 03 e 04/12/2026), API e telas prontas (T-0065):**
  - a conferência do dia: conta os lotes que movimentaram e os de frasco aberto. Sem diferença, fecha sozinha; com
    diferença, vai para quem aprova e não contou, com as aplicações do dia como pista;
  - a contagem enviada só é cancelada por quem aprova;
  - quatro avisos ao gerente: contagem esperando aprovação, conferência de hoje (ou de ontem) pendente, inventário
    completo atrasado e frasco aberto vencido. Cada um tem uma rotina para ligar e desligar;
  - o frasco multidose aberto: a aplicação abre e usa o frasco, e o FEFO põe o frasco aberto primeiro. O estorno
    devolve a dose, e a perda ou a aprovação do inventário fecham o frasco vencido.

  A baixa da dose aplicada já era garantida pelo banco, na mesma transação da aplicação e do envio ao DataSUS. A
  conferência acha o que acontece fora do sistema. Migração `20261204100000_conferencia_do_estoque`, a avisar ao
  dono da VPS antes da produção.

  As telas (Codex, uma rodada, `.ai/reports/T-0065-review.md`): "Conferir o dia" com os lotes do dia primeiro, as
  pistas da falta para quem aprova, a seção "Frascos abertos" com a perda já preenchida, os links dos avisos, as
  rotinas novas e o selo do frasco aberto na escolha do lote. E2E de ponta a ponta no `supplies-real.spec.ts`.
- **A marca da Saúde Livre na barra e na capa do cartão (04/12/2026):** desde a marca por rede (ADR-0029), a rede sem
  logotipo próprio aparecia só com o nome em texto, e a logo da Saúde Livre sumia do sistema (no login ela aparecia).
  Agora a rede com logotipo usa o dela, e a sem logotipo mostra a marca da Saúde Livre. O recibo, em preto e branco,
  continua com o nome.
- **O login no Firefox (04/12/2026, relato do proprietário):** no Firefox, quem entra sem MFA clicava em "Entrar" e
  ficava no login. A logo da tela pré-carregava o `/dashboard`, que sem sessão respondia "vá para o login"; depois da
  senha, o roteador reaproveitava essa resposta. Agora a sessão aberta entra no painel por navegação completa, e a logo
  das telas do login não pré-carrega o painel. No navegador, o Zod roda sem compilar validadores (`jitless`), porque o
  teste de `eval` dele esbarrava na CSP e o Firefox registrava erro no console. Os E2E com mocks ganharam o projeto
  `firefox` (login, sessão, credenciais e smoke), também na CI.
- **Recebimento do estoque pela nota (ADR-0037 etapa 2, contratos 0.41.0, 04/12/2026):**
  - no recebimento, um botão só, **"Enviar a nota (XML, PDF ou foto)"**, no lugar do campo de arquivo cru (pedido do
    Luis: "crie um botao de envio da nota");
  - o XML continua lido no navegador. O PDF e a foto da DANFE vão a `POST /stock/receipts/read-document`, que devolve
    o mesmo rascunho do XML, mais a sugestão do produto de cada item. Nada é recebido sem o "Confirmar recebimento";
  - a chave vem de graça do texto do PDF (conferida pelos dígitos) ou do código de barras da foto, lido no navegador.
    Com a chave, o número, a série e o emitente vêm dela;
  - os itens, os lotes e as validades vêm pela IA, com os mesmos limites da leitura de contas (por pessoa e por rede,
    o mês compartilhado) e o custo em `document_ai_reads` (`stock_receipt`). Tudo é conferido no servidor: o lote
    normalizado, a validade, o CNPJ, a chave e o GTIN. O que não confere volta vazio, com o aviso;
  - sem a IA (a produção ainda não tem a chave da Anthropic), a foto ou o PDF trazem só a chave e os dados dela, e a
    tela diz que os itens ficam para digitar;
  - sem migração.

  Tela do Codex em duas rodadas (`.ai/reports/T-0066-review.md`). A r2 foi o botão único. Verificação: contratos 345,
  web 3.083, API 1.576 (30 ignorados), com a matriz de isolamento das duas rotas novas. E2E da DANFE:
  - com a API fictícia (`stock.spec.ts`): a nota lida com os itens, o XML pelo mesmo botão e o arquivo recusado, em
    375, 768 e 1440 px, nos dois temas;
  - de ponta a ponta (`supplies-real.spec.ts`): com a API em produção, a IA fica desligada como no ar hoje. O PDF
    sintético traz a chave e os dados dela, e o teste digita a emissão, o total e o item até o recebimento.
- **A consulta do CEP no cadastro de endereço (ADR-0039, contratos 0.42.0, 04/12/2026, T-0067):** no cadastro do
  paciente e no da unidade, a pessoa digita o CEP e a tela preenche o logradouro, o bairro, a cidade e a UF; o foco vai
  para o Número. O que a pessoa digitou não é apagado.
  - **Provedor:** a BrasilAPI ("BrasilAPI agora"), com o ViaCEP de reserva, ambos gratuitos e sem chave. Só os 8
    dígitos do CEP saem do servidor. O Serpro (Conecta gov.br) fica para quando houver adesão e credenciais.
  - **Sem migração:** cache e limite (120 consultas novas por pessoa por hora) em memória; nada é gravado nem auditado.
  - **Telas:** T-0067 (Codex, aprovada na rodada 1 com dois ajustes do Claude; `.ai/reports/T-0067-review.md`).
- **A mãe já cadastrada como responsável legal do menor (ADR-0040, contratos 0.43.0, 05/12/2026, T-0068):** pedido
  do proprietário: "nos cadastros a responsável legal do menor é a mae cadastrada no sistema"; escolha: "Ligar a mãe já
  cadastrada (Recomendado)". A carga inicial gravou o nome da mãe sem ligar ninguém, e a aplicação no menor exige o
  responsável.
  - **Administrador (Importar planilhas):** a prévia só com contagens (`GET /patients/mother-links/preview`) e
    "Ligar N mães" (`POST /patients/mother-links`, com o número da prévia), como mãe, responsável legal e financeira.
    Homônimos, mãe sem data de nascimento e cadastro que não serve não são ligados.
  - **Balcão:** o cadastro do menor sem responsável legal sugere a mãe encontrada (ligar com um clique), pede para
    completar a data da mãe ou abre "Cadastrar a mãe" com o nome já preenchido.
  - **Regra única** nos contratos (`motherMatch`): o nome normalizado igual, a candidata ativa, não masculina, adulta e
    de 12 a 60 anos mais velha que o menor. Sem migração.
  - **Telas:** T-0068 (Codex, aprovada na rodada 1 com o singular ajustado pelo Claude;
    `.ai/reports/T-0068-review.md`).
- **O cadastro mais simples (05/12/2026, T-0069), sem mudança de contrato:**
  - o formulário de cadastro novo não tem mais os consentimentos; eles ficam na página do paciente, e sem registro
    nada é enviado;
  - "Endereço" e "E-mail" sem "(opcional)";
  - Contatos com Telefone, WhatsApp e E-mail, que viram os até 2 telefones do contrato sem perder o que já está
    gravado;
  - a unidade do cadastro não aparece mais na lista, na busca, no cabeçalho do cadastro nem na janela de duplicidade
    (o filtro da lista fica);
  - **Telas:** T-0069 (Codex, duas rodadas aprovadas; `.ai/reports/T-0069-review.md`).
- **Confirmar por telefone com o WhatsApp desligado (05/12/2026, contratos 0.44.0, melhoria A1):** achado da análise
  do eAgenda, aprovado pelo proprietário. No ar, o canal está desligado e a confirmação da véspera ficava parada na
  fila, fora da lista de pendências. Agora os horários de hoje e de amanhã ainda não confirmados aparecem como
  "Confirmar por telefone"; a recepção liga e registra o contato. Sem migração e sem mudança de tela (o rótulo vem do
  contrato).
- **A carteira de vacinas do adulto (05/12/2026, contratos 0.45.0, T-0070):** pedido do proprietário com o PDF do
  modelo impresso ("coloque exatamente esta"; o modelo fica em `docs/modelos/`).
  - **O modelo:** a aba "Cartão de vacinas" tem "Infantil · Adulto". Abre no adulto a partir de 18 anos e pode ser
    trocado.
  - **O cartão do adulto:** a frente tem a grade de 6 colunas e a capa da marca, com o nome e a data de nascimento. O
    verso tem a grade de 9 colunas. Cada espaço tem Data, Lote, Unid. e Ass.
  - **A impressão:** em duas folhas A4 paisagem (frente e verso), no tamanho do impresso.
  - **Adicionar:** funciona pelo espaço vazio nos dois modelos.
  - **Detalhes:** sem migração e sem mudança na API. A distribuição das vacinas nas colunas fica a validar pelo
    responsável técnico (ADR-0014).
  - **Telas:** T-0070 (Codex, aprovada na rodada 1 com o contraste e a impressão ajustados pelo Claude;
    `.ai/reports/T-0070-review.md`).
- **Faltas e ocupação à vista (06/12/2026, contratos 0.46.0, melhoria A5, ADR-0041):** escolha do proprietário na
  pergunta E2 da análise do eAgenda ("A5 e A2"). Sem migração.
  - **Ao agendar:** a nota "Faltou N vezes nos últimos 12 meses" (em toda a rede), em tom neutro. Não bloqueia nada
    (AG5), e a leitura fica na auditoria sem a contagem.
  - **"Faltou: remarcar" nas pendências:** do dia seguinte à falta até 7 dias depois, com "Agendar de novo" e o
    contato da recepção ("Não atendeu" mantém; "Não quer remarcar", "Contato errado" e "Não quer mais mensagens"
    tiram). A falta sai sozinha quando a pessoa ganha outro horário depois dela. Todo item mostra as faltas da pessoa.
  - **A ocupação da grade:** o cartão "Ocupação da grade · próximos 7 dias" no painel (vagas usadas ÷ oferecidas e a
    taxa de confirmação) e cinco colunas novas no REL-05. A capacidade usa a grade de hoje, também nos dias passados.
  - **Telas:** T-0071 (Codex, aprovada na rodada 1; `.ai/reports/T-0071-review.md`), com E2E de ponta a ponta no
    `appointments-real.spec.ts`.
- **Agendar o esquema inteiro (06/12/2026, contratos 0.47.0, melhoria A2, ADR-0042):** a segunda melhoria da escolha
  "A5 e A2". Sem migração.
  - **A proposta:** ao marcar uma dose, as seguintes do esquema (até 4 por vacina), pela situação vacinal (as doses
    tomadas e as já agendadas, sem a dose anual nem o reforço de 10 anos) ou, sem ela, pelo intervalo do pacote. Cada
    uma cai no próximo dia aberto com vaga, perto do horário de origem; a que passa do limite da agenda fica sem
    horário. Quem paga: a dose já vendida da mesma vacina, ou a vender na chegada (AG2).
  - **A marcação em lote:** a recepção confere, muda o dia e a hora e marca todas de uma vez, numa transação, pelas
    regras do agendamento comum. A leitura da proposta fica na auditoria sem as datas.
  - **Telas:** T-0072 (Codex, aprovada na rodada 1; `.ai/reports/T-0072-review.md`): no resultado do novo agendamento e,
    sob demanda, no detalhe. E2E de ponta a ponta no `appointments-real.spec.ts`.
- **O cadastro autoriza a comunicação (06/12/2026, contratos 0.48.0, ADR-0043):** decisão do proprietário ("Não
  precisa de consentimento o paciente ao cadastrar já autoriza"). Sem migração.
  - **A regra:** sem registro, a pessoa está autorizada em todos os canais e finalidades; o registro vazio (pediu para
    não receber) é sempre respeitado; o registro antigo com canais limita enquanto quem o fez vale.
  - **CRM:** as listas partem das pessoas ativas; as oportunidades não dependem mais do termo; o menor é contatado pela
    mãe (responsável legal com contato).
  - **Telas:** T-0073 (Codex): sai a seção de consentimentos da ficha e os termos de Configurações.
- **Central do estoque, etapa 1 (08/12/2026, contratos 0.50.0, ADR-0045, T-0075), no ar desde 08/12 (`producao` cf39d19b):**
  pedido do proprietário para o estoque de vacinas ("central inteligente de gestão de imunobiológicos"), em cinco
  etapas.
  - **A análise** (no ADR-0045) achou 8 erros no estoque. Os erros 1 a 5 e o 8 estão corrigidos, com testes que
    falhavam antes. O erro 6 (recusar a perda de um lote vencido) fica para a etapa 2, e o 7 (sugestão de compra) para
    a etapa 3.
  - **API:** `GET /stock/center` e `GET /stock/center/lots`, que dão o físico, o reservado, o bloqueado e o
    disponível por unidade e da rede, os valores (só com permissão financeira), o giro, a cobertura, o risco de
    ruptura e os lotes em ordem FEFO. O mínimo ganhou o ideal e o máximo. O custo por dose do lote ficou numa regra
    só (`stock/lot-cost.ts`) para a central, os relatórios e o painel gerencial.
  - **Migrações:**
    - `20261208120000_estoque_central_etapa1`: só colunas novas que aceitam vazio;
    - `20261208130000_estoque_aplicacao_com_direito_agendado`: a guarda da aplicação aceita a dose agendada sem
      reserva, que antes dava erro 500.

    As duas precisam do backup do dono da VPS antes da produção.
  - **Telas (T-0075, Codex, uma rodada; `.ai/reports/T-0075-review.md`):**
    - o painel do estoque, com cada indicador levando à lista que o explica;
    - o estoque atual (por unidade e da rede);
    - os lotes e vencimentos;
    - o mínimo, ideal e máximo;
    - a navegação em grupos;
    - o cartão "Vencem em até 30 dias" na página inicial.
  - **Decisão pendente do proprietário:** o custo do repasse entre CNPJs (ADR-0045, decisão 7).
  - **Relatório da etapa** (20 itens, com a conciliação dos saldos antes e depois das migrações):
    `.ai/reports/estoque-etapa1-relatorio.md`.
- **Estoque, etapa 2 — automação operacional (08/12/2026, contratos 0.51.0, ADR-0045, T-0076), no ar desde 09/12 às
  01h32 (`producao` 2f6e202f):**
  - **API:**
    - `POST /stock/scan`: o leitor GS1 (GTIN, lote e validade do código do frasco ou da caixa);
    - `POST /stock/receipts/match`: o casamento da nota pelo código do fornecedor, pelo GTIN ou pela ANVISA. O nome só
      sugere;
    - os códigos do fornecedor (`GET` e `DELETE /stock/supplier-codes`);
    - `GET /stock/reservations`: a central de reservas;
    - `GET /stock/outflows`: as saídas num lugar só;
    - a retenção do lote na conferência do recebimento;
    - o erro 6: o vencido recusado na perda fica bloqueado até o descarte, pela `stock_block_move`.
  - **Migração `20261208160000_estoque_etapa2_automacao`:** aditiva. Precisa do backup do dono da VPS antes da produção.
  - **Telas (T-0076, Codex, uma rodada, revisada pelo Claude; `.ai/reports/T-0076-review.md`):**
    - a fila de vários XML;
    - o leitor de código no recebimento, na aplicação, no inventário, na transferência e na consulta dos lotes;
    - as telas de reservas, de saídas e de códigos do fornecedor.
  - **Ajustes do Claude na verificação:**
    - a validade divergente não marca o lote como conferido;
    - com um XML só, lançar abre os detalhes do recebimento;
    - as saídas não piscam os totais;
    - o singular e o plural nas telas do estoque;
    - no celular, a aba atual à vista e a lista vazia sem tabela solta;
    - a limpeza do E2E de ponta a ponta inclui `stock_supplier_codes`.
  - **Relatório da etapa** (20 itens, com a conciliação dos saldos): `.ai/reports/estoque-etapa2-relatorio.md`.
- **Em aberto, técnico:**
  - a eliminação da rede encerrada (ADR-0034) está no ar desde 03/12. Antes do primeiro encerramento real: o ensaio
    numa cópia da maior rede e o `lock_timeout` do `sl_app`;
  - em 12/12/2026, o override do cross-spawn (7.1.1 ou mais novo), que tira os três avisos ignorados;
  - o `node-forge` 1.4.4, quando passar da idade mínima;
  - os ajustes de texto da tela (lista no `ROADMAP.md`).
- **Documentos que divergem do código (para alinhar):**
  - `.ai/architecture/M06-revisao-financeiro.md`:
    - a seção 1 dá a 4b como homologada;
    - a seção 7 promete roteiros no README, e eles estão em `docs/homologacao/`;
    - fala em `cash.request_pending`, `supply_withdrawn` e na origem `recurring`, mas o código usa `cash.reversal_pending`, `cash.supply_cancelled` e a origem `manual` com o modelo.
  - `M07-calendario-externo.md`: o link é `/api/v1/calendar-feeds/…` e não `/calendar/`; o texto do aviso de LGPD mudou; o cabeçalho ainda espera a T-0058.
  - `M07-agendamentos.md`: fala em "dia e semana"; hoje são Lista, Semana e Mês, com a semana de domingo a sábado.
  - `M08-aplicacoes.md` e ADR-0013:
    - a tabela `application_reversals` não existe: o estorno grava as colunas `reversed_*` da aplicação;
    - a permissão é `applications.configure`, não `clinical.configure`;
    - a tabela de papéis está desatualizada;
    - o ESAVI, o frasco multidose e os alertas de intervalo e de idade estão previstos e não foram feitos.
  - `M08-datasus.md`: a espera por falta de CNES ou de CNS não existe no envio simulado.
  - ADR-0017 e `M11-chatbot.md`: "Doses compradas" mostra só a dose pendente, e os nomes dos resultados do contato são os da tela.
  - `M12-relatorios.md` e ADR-0021:
    - o evento é `report.exported`;
    - o limite é de 20.000 linhas;
    - são duas rotas (`/export` e `/print`);
    - as consultas compartilhadas com o painel não existem.
  - `M13-fiscal.md`:
    - as permissões são `fiscal.settings.manage`, `fiscal.write` e `fiscal.export`;
    - o cancelamento não tem controle duplo;
    - as tabelas `fiscal_document_events` e `fiscal_queue` não existem;
    - o cabeçalho e a 5.3 estão com a situação antiga.
  - `M14-automacoes-ia.md`: as seções 3.1 a 3.3 foram superadas pelo ADR-0025 e pela seção 9, sem nota. O ADR-0025 cita alertas de pacotes e da agenda, mas a central lê só o estoque, o financeiro e as vendas.
  - `M15-administracao-saas.md`:
    - a 9.1 ainda fala em "T-M15", que virou a T-0059;
    - o catálogo na criação da rede e o tamanho da rede na listagem não existem;
    - o aviso de demonstração segue o `DATA_ENVIRONMENT` (ADR-0029).
  - ADR-0026: os comandos recusados não ficam em `platform_events`.
  - Vacinas do catálogo: `README.md`, ADR-0014 e a ajuda do `catalog:import-vaccines` falam em 26 vacinas; o catálogo tem 29 desde a decisão de 22/11 (raiva e anticorpos contra o VSR).
  - `infra/production/README.md`:
    - o cabeçalho ainda descreve o ccasaude.com como homologação só com dados fictícios;
    - "Antes de dados reais" manda tirar o `MFA_SENSITIVE_ROLES=off`, mas o proprietário decidiu em 01/12 deixar o MFA opcional.
  - O exemplo do `NfeAccessKeySchema` (`packages/contracts/src/nfe.ts`) tem o dígito verificador errado: o certo termina em 3.
  - A central de avisos não mostra o título a pagar do acerto entre CNPJs esperando a aprovação: `finance-reports.service.ts` exclui a origem `intercompany`, e o título exige a aprovação.

## Etapa 3 — M03 Fornecedores e compras + M04 Estoque de vacinas · ✅ homologada pelo proprietário em 13/11/2026 (`develop` → `main`)

| Item | Status | Evidência |
|---|---|---|
| Início autorizado | ✅ Proprietário (12/11/2026, "Homologo e autorizo") | — |
| Fases A–C (análise, arquitetura, contratos) | ✅ Aprovadas pelo proprietário (12/11/2026), com as 15 decisões como recomendadas; a revisão independente adversarial (R1–R22) foi incorporada antes | `.ai/architecture/M03-M04-suprimentos-estoque.md` (seção 5) |
| C-08 (ADR-0010, contratos 0.4.0, migração, permissões pelo seed, APIs de catálogo e fornecedores) | ✅ Concluída em 12/11/2026 | ADR-0010 (livro-razão com `stock_post()` como único escritor); `packages/contracts` 0.4.0 (`catalog.ts`, `suppliers.ts`, `purchases.ts`, `stock.ts`, `nfe.ts`, `money.ts`); migração `20261112230000_m03_m04_suprimentos_estoque` (21 tabelas); `modules/catalog`, `modules/suppliers`; testes `test/tenancy/m03m04-schema.test.ts`, `test/access/m03m04-rollout.test.ts`, `test/supplies`, suíte de isolamento com as 18 rotas novas e as 21 tabelas |
| C-09 (pedidos, transições, alçadas e aprovação) | ✅ Concluída em 13/11/2026 | `modules/purchases` (12 rotas, contratos 0.4.1); regras puras em `purchase-rules.test.ts`; `test/supplies/purchase-orders.e2e.test.ts` (rascunho, licença, apresentação desativada, edição, autor não aprova, fila, alçada acima e sem configuração, pedido fracionado, rejeição, envio, cancelamento, encerramento, cursor); suíte de isolamento com as rotas de compras |
| T-0008 (telas de catálogo, fornecedores, pedidos e alçadas, Codex) | ✅ Aprovada na rodada 3 e integrada em 13/11/2026 | `.ai/reports/T-0008-review.md`; `/catalogo`, `/fornecedores`, `/compras` (fila de aprovação, novo, edição, detalhe, alçadas) sobre as fachadas, com a API fictícia `mocks/supplies`; 816 testes do web e 147 E2E com axe; a revisão achou e o Claude corrigiu a chave do nome da vacina e o contato na lista de fornecedores (contratos 0.4.2) |
| C-10 (estoque: recebimento, razão, controle duplo, perdas, bloqueios, recolhimentos, inventário cego, mínimos, cadeia de frio, alertas) | ✅ Concluída em 13/11/2026 | `modules/stock` (40 rotas, contratos 0.4.3); migração `20261113120000_c10_estoque_estorno_do_pedido` (o estorno devolve o pedido à situação anterior); `test/supplies/stock.e2e.test.ts` e `stock-more.e2e.test.ts`; suíte de isolamento com todas as rotas de estoque e cadeia de frio (varredura com `Idempotency-Key` nas rotas que o exigem); rota `GET /stock/receipts/options` para o Aplicador receber sem ler fornecedores nem compras. A rotina diária de conferência do razão entrou na C-11. |
| T-0009 (telas de estoque, recebimento e cadeia de frio, Codex) | ✅ Aprovada na rodada 3 e integrada em 13/11/2026 | `.ai/reports/T-0009-review.md`; `/estoque/**` (visão geral com FEFO e razão, recebimentos com o XML da NF-e, aprovações com controle duplo, perdas e bloqueios, recolhimentos, inventário cego, saldo inicial, mínimos, cadeia de frio) sobre as fachadas, com a API fictícia `mocks/supplies`; 1.004 testes do web e 36 cenários E2E de estoque com axe; a revisão achou e o Claude corrigiu na API a liberação de bloqueio em lote recolhido (`stock.lot_recalled`, `daa9737`) |
| C-11 (integração: telas na API real, API fictícia dos E2E, E2E de ponta a ponta, conferência diária, roteiro) | ✅ Concluída em 13/11/2026 | **Fachadas:** as 5 fachadas (catálogo, fornecedores, compras, estoque, cadeia de frio) estão na API real, com `src/lib/api/params.ts`; `tests/api/supplies-data-layer.test.ts` cobre as 70 operações (rota, filtros, X-Unit-Id, CSRF, Idempotency-Key só nas criações, corpo pelo contrato, id fora do formato). **Testes de componente:** continuam na API fictícia em memória pelo `src/test/setup.ts`. **E2E com mocks:** `e2e/support/fake-supplies-api.ts` serve as mesmas rotas por HTTP, com uma massa por contexto do navegador. **E2E de ponta a ponta:** `e2e/supplies-real.spec.ts` (projeto `fullstack-supplies`) percorre pedido → aprovação pelo Gerente → envio → recebimento pelo XML com o item do pedido → perda aprovada → inventário cego aprovado → recolhimento, com `stock.lot_recalled`. **Conferência diária do razão:** `StockReconciliationService`, com a função `job_tenant_ids()` da migração `20261113180000_c11_conferencia_diaria_do_razao`; grava a divergência na auditoria uma vez por dia. **Inventário:** o E2E de ponta a ponta mostrou que a API revelava o esperado a quem contou. Agora quem contou (inclusive quem teve a contagem substituída, `counter_ids`, migração `20261113190000_c11_inventario_quem_contou`) não vê o esperado e não aprova; o gatilho do banco também recusa. **Roteiro:** README, "Testar a Etapa 3 sozinho", com a NF-e sintética `docs/homologacao/nfe-sintetica-etapa3.xml` |
| Revisão final independente (segurança/LGPD e funcional) | ✅ Corrigida em 13/11/2026 (API, banco e roteiro pelo Claude; telas e mock na T-0010, Codex, aprovada na rodada 1) | `.ai/reports/etapa3-revisao-final.md`: 35 achados (2 ALTOS). Correções da API e do banco em `f26e7f0` (migração `20261113200000_revisao_final_etapa3`, 9 testes em `stock-review.e2e.test.ts`). Roteiro do README corrigido, com a segunda NF-e sintética. Pendências e **5 decisões do proprietário** nas seções 3 e 4 do relatório |
| Decisões 16 a 20 do proprietário (bonificação justificada, saldo inicial na implantação, confirmação da correção de temperatura, auditoria do contato do fornecedor, alerta de 12 h) | ✅ Concluídas em 13/11/2026: API em `3eed3c4` (contratos 0.4.5); telas e mock na T-0011 (Codex, aprovada na rodada 1) | Documento de arquitetura, decisões 16 a 20 (aprovadas em 13/11/2026) |
| Homologação pelo proprietário | ✅ "homologo" (13/11/2026) | Roteiro "Testar a Etapa 3 sozinho" no `README.md` |

**Deploy (M03/M04):** depois das migrações, `pnpm --filter @sl/api db:seed` concede os 13 códigos novos aos papéis do sistema das redes existentes (e as leituras de estoque, compras e fornecedores do Financeiro) e semeia as alçadas padrão (Gerente até R$ 20 mil; Financeiro e Administrador sem limite).

## Etapa 2 — M02 Pacientes e clientes · ✅ homologada pelo proprietário em 12/11/2026 (`develop` → `main`)

| Item | Status | Evidência |
|---|---|---|
| Início autorizado | ✅ Proprietário (12/11/2026) | — |
| Fases A–C (análise, arquitetura, contratos 0.3.0) | ✅ Aprovadas pelo proprietário (12/11/2026), com dois ajustes: CPF obrigatório também para menores (exceção "ainda sem CPF") e unidades com CNPJs diferentes do mesmo grupo | `.ai/architecture/M02-pacientes-clientes.md` (seção 5), ADR-0009 (aceito) |
| C-05 (contratos 0.3.0 em código, migração, cifragem, índice cego, permissões novas, idempotência sem dado pessoal, limites de uso, "MFA para todos") | ✅ Concluída em 12/11/2026 | `packages/contracts` 0.3.0 (`patients.ts`, `consents.ts`, `.ai/contracts/CHANGELOG.md`); migração `20261112150000_m02_pacientes_clientes`; `apps/api/src/core/crypto`, `core/usage`, `core/maintenance`; testes `test/tenancy/m02-schema.test.ts`, `test/access/permission-rollout.test.ts`, `test/usage` |
| C-06 (APIs, regras, isolamento, concorrência, vazamento) | ✅ Concluída em 12/11/2026 | 17 rotas em `apps/api/src/modules/patients` (contratos 0.3.1); suíte de isolamento estendida (`test/isolation`, inclusive CSRF no GET); `test/patients` (cadastro, duplicidade, busca e limites, abertura, "mostrar completo", alteração, responsáveis, inativação e unificação, consentimentos, termos, concorrência, vazamento, pessoas de demonstração); regras puras em `patient-rules.test.ts`; desempenho com 100 mil pessoas em `test/perf` (p95 ≤ 50 ms) |
| T-0005 (telas de pacientes, Codex) | ✅ Aprovada na rodada 2 e integrada em 12/11/2026 | `.ai/reports/T-0005-review.md`; `apps/web/src/features/patients`, `src/mocks/patients`, rotas `/pacientes/**`, busca global; 526 testes do web e 118 E2E (axe claro e escuro) |
| T-0006 (consentimentos e configurações, Codex) | ✅ Aprovada na rodada 2 e integrada em 12/11/2026 | `.ai/reports/T-0006-review.md`; quadro, "Autorizar" e "Retirar canais", histórico, consentimentos iniciais; Configurações (MFA para todos, limites, termos); a revisão achou e corrigiu na API a revogação parcial que virava autorização de outra pessoa (contratos 0.3.2) |
| C-07 (integração e E2E) | ✅ Concluída em 12/11/2026 | Fachada `features/patients/data.ts` na API real (`tests/api/patients-data-layer.test.ts`); rotas de paciente na API fictícia dos E2E; `e2e/patients-real.spec.ts` (9 testes contra a API real: busca no corpo, mostrar completo `no-store`, criança com a mãe, consentimento e revogação parcial, CPF repetido, provável duplicidade, edição simultânea, limite de buscas, nada na URL); roteiro de homologação no README |
| Revisão independente final (segurança/LGPD e funcional) | ✅ Corrigida em 12/11/2026 | **Segurança S1–S10:** <br>• conferência de duplicidade com limite e auditoria; <br>• nenhuma leitura de cadastro fora do limite; <br>• nome do paciente na auditoria só ao filtrar um cadastro; <br>• teto diário de buscas; <br>• unificação sem perder o responsável legal; <br>• revogação no duplicado vale no correto; <br>• termo com o CNPJ da unidade; <br>• nascimento para a autorização do próprio titular; <br>• papéis de pacientes com a consulta. <br>Contratos 0.3.3 e 0.3.4. <br>**Funcional F1–F15:** "quem abriu este cadastro", busca global sem gastar o limite, família e responsável existente, auditoria legível, idade e maioridade, roteiro do README corrigido (T-0007 e commit `e0218c5`) |
| Homologação pelo proprietário | ✅ "Homologo e autorizo" (12/11/2026) | Roteiro "Testar o Módulo 02 sozinho" no `README.md` |
| T-0007 (ajustes de tela da revisão final, Codex) | ✅ Aprovada na rodada 2 e integrada em 12/11/2026 | `.ai/reports/T-0007-review.md` |

## Etapa 1 — M01 Núcleo administrativo · ✅ homologada pelo proprietário em 12/11/2026 (`develop` → `main`)

| Item | Status | Evidência |
|---|---|---|
| Fases A–C (análise, arquitetura, contratos 0.2.0) | ✅ Aprovadas pelo proprietário (06/11/2026) | `.ai/architecture/M01-nucleo-administrativo.md` |
| C-01 a C-03 (dados/RLS, autenticação, APIs de administração) + suíte de isolamento | ✅ Integradas em `develop` | `apps/api`, `apps/api/test/isolation` |
| T-0002, T-0003, T-0004 (telas, Codex) | ✅ Aprovadas e integradas | `.ai/reports/T-000{2,3,4}-review.md` |
| C-04a/C-04b (integração web ↔ API real, E2E de ponta a ponta) | ✅ Integradas em `develop` | `apps/web/e2e/fluxo-real.spec.ts`, `admin-real.spec.ts` |
| Revisão final (rodadas 1 e 2) | ✅ Corrigida | commits `3679bf5`, `7466aa5` |
| Pendências finais (TRUST_PROXY, rebaixamento de sessão sem rotação, limite por IP, papéis concedíveis em lote — contratos 0.2.1 —, mensagens do editor de papéis, documentação) | ✅ Concluídas em 11/11/2026 | `.ai/contracts/CHANGELOG.md` (0.2.1), M01 seção 5.1, ADR-0005 |
| Revisão independente final (segurança e funcional) | ✅ Corrigida em 11–12/11/2026 | segurança S1–S9 (bloqueio do login por origem, senha no cadastro do MFA, teto do MFA, contratos 0.2.2); funcional F1–F3 (área logada sem dados fictícios, selo do MFA, `pnpm db:reset:dev` e roteiro de teste no README) |
| Homologação (fase J) | ✅ Homologado pelo proprietário em 12/11/2026 | decisões registradas em `.ai/architecture/M01-nucleo-administrativo.md`, seção 5.2 |

## Etapa 0 — Fundação · ✅ homologada pelo proprietário em 06/11/2026 (`develop` → `main`)

| Item | Status | Evidência |
|---|---|---|
| Diagnóstico inicial e aprovação da arquitetura | ✅ Concluído | `.ai/reports/DIAGNOSTICO_INICIAL.md`; aprovado pelo proprietário em 06/11/2026 |
| Ferramentas locais (Node 26.13 LTS, pnpm 12.15, Docker, gitleaks) | ✅ Concluído | — |
| Monorepo pnpm + políticas de cadeia de suprimentos | ✅ Concluído | `pnpm-workspace.yaml`, ADR-0002 |
| PostgreSQL 18.6 em Docker com papéis `sl_owner`/`sl_app`/`sl_readonly` | ✅ Concluído | `infra/docker/`, teste de papel em `apps/api/test/health.e2e.test.ts` |
| API NestJS 12 (health, helmet, throttler, logs com redação, Prisma 7, OpenAPI) | ✅ Concluído | `apps/api` |
| Contratos Zod → OpenAPI → cliente tipado | ✅ Concluído | `packages/contracts`, ADR-0003 |
| Web Next.js 16 (CSP com nonce, cabeçalhos, proxy de mesma origem, shadcn/ui) | ✅ Concluído | `apps/web`, ADR-0005 |
| Scripts, hooks, scope guard, CI | ✅ Concluído | `scripts/`, `.github/workflows/ci.yml` |
| Repositório privado no GitHub (`main` e `develop` enviadas) | ✅ Concluído | <https://github.com/gustavoleao1206-arch/saude-livre-crm> |
| Primeira CI completa no GitHub Actions (qualidade + E2E de produção + gitleaks) | ✅ Verde | execução 42250618751 (disparo manual) |
| T-0001 — Design system + App Shell (Codex, 2 rodadas) | ✅ Aprovado e integrado em `develop` | `.ai/reports/T-0001-review.md` |
| Piloto do protocolo Claude ↔ Codex (`codex exec` + worktree + scope guard) | ✅ Validado | ADR-0006; E2E roda fora do sandbox (o Claude executa na revisão) |

## Bloqueios e pendências

- **Junção de 01/12/2026 (autorizada pelo proprietário: "Sim pode juntar e pode enviar para o GitHub"):** o M15 (0.30.x), o calendário do M07 (0.31.0), o M13 F6 (0.32.0) e o M10c (0.33.0) entraram no `develop`. Os números ficaram assim: ADR-0027 (exportação da rede), ADR-0030 (entre CNPJs), ADR-0031 (limites) e ADR-0032 (exportação contábil, antes 0027 no M13). As respostas Q1 a Q4 do M10c e M15-5 a M15-8 foram as recomendadas. Na junção, o link .ics passou a não servir a agenda de uma rede suspensa, e a exportação da rede deixa de fora os links da agenda. Telas: T-0055, T-0056 e T-M15, com o Codex, depois de 02/12/2026 às 12h54.
- **Aviso ignorado no `pnpm audit` até 12/12/2026:** GHSA-ghv9-86vm-4v8m (cross-spawn <7.1.0, só no Windows, pelo eslint). Em 12/12/2026 a correção 7.1.x passa da idade mínima de 14 dias: trocar o aviso ignorado por um override no `pnpm-workspace.yaml`.
- **Importação dos pacientes do SuaERPWeb (28/11/2026, ADR-0023):** o comando `patients:import` está pronto e testado só com dados sintéticos. Ele faz a simulação com contagens, a carga pelo serviço de pacientes, a idempotência por `patient_legacy_refs` e a lista de revisão 0600, sem dados pessoais. A carga real é uma vez, na produção, pelo roteiro `infra/production/importar-pacientes.md`, que é o passo f da carga inicial da rede real (`infra/production/carga-inicial.md`: backup, rede e administrador, catálogo, a segunda unidade e os endereços pela tela, os 4 fornecedores pela tela, os pacientes e o MFA obrigatório). **Antes dela:** os itens "Antes de dados reais" do `infra/production/README.md`, principalmente chaves novas fora do backup. E o proprietário decide, pelo `--dry-run`, sobre os adultos sem CPF válido, que ficam de fora.
- **Importação de planilhas pela tela (01/12/2026, ADR-0033, contratos 0.34.0, juntada ao `develop` e publicada em 01/12; a tela na T-0057, integrada em 02/12):** a API recebe a planilha de pacientes (o relatório do SuaERPWeb) ou a de fornecedores, em CSV ou XLSX (leitor próprio, sem dependência nova), confere, mostra a prévia e cadastra depois de "Cadastrar", em segundo plano, pelos serviços de sempre. O arquivo fica só na memória da API. Uma importação aberta por rede; a prévia vence em 30 min. Só o Administrador da rede (`admin.data.import`). Os pacientes só com `DATA_ENVIRONMENT=real`, ou seja, depois de "Antes de dados reais". Testes `test/admin/data-imports.e2e.test.ts`, `core/import/xlsx.test.ts` e a matriz de isolamento com as 5 rotas. Tela: T-0057, aprovada e integrada em 02/12 (`.ai/reports/T-0057-review.md`); roteiro 11 de `docs/homologacao/`.
- Os eventos de push do GitHub às vezes chegam atrasados ou não chegam. O `pnpm push` espera até 60 s, dispara a CI manualmente se preciso e, se a execução manual for cancelada pela do push (mesmo grupo de concorrência), passa a acompanhar a mais nova do mesmo commit.
- Decisões de negócio listadas em `ROADMAP.md`.
- Ambiente de produção definido em 27/11/2026: a VPS com Coolify (ccasaude.com, `infra/production/README.md`), com os dados reais desde 01/12/2026.
- A pasta do projeto fica na Mesa, sincronizada pelo iCloud, que cria cópias de conflito ("… 2"). Em 12/11/2026, três pastas vazias "… 2" em `apps/api/prisma/migrations` faziam o Prisma acusar migrações pendentes; foram removidas, e o `pnpm setup` agora recusa seguir se encontrar cópias assim nas migrações. As cópias com conteúdo (arquivos "… 2.ts", "… 2.json") ficam fora do Git pelo `.gitignore`.
- **Deploy (M02):** depois das migrações, rodar `pnpm --filter @sl/api db:seed`. É ele que concede `patients.write` e `patients.identifiers.reveal` aos papéis do sistema das redes existentes (uma vez, auditado). A `BLIND_INDEX_KEY` precisa estar no cofre antes de a API subir.
- O iCloud também cria cópias "… 2" dentro de `apps/web/.next` (pasta gerada), e elas quebram o `typecheck` do web. Em 12/11/2026, 43 cópias foram movidas para fora do projeto.
- Limpeza futura (migração de contração): colunas legadas `users.failed_attempts`, `locked_until` e `last_failed_at`, sem uso desde a revisão final do M01.
- Incidente sem impacto (11/11/2026): um agente de correção zerou o `sl_dev` (só dados fictícios, já zerado a cada `pnpm test:e2e:fullstack`). O `pnpm db:reset:dev` agora faz backup antes de apagar.

## Próxima etapa

**Etapa 4 — M05 Vendas e frente de caixa + M06 Financeiro (base)**, com as empresas clientes (decisão 2 do M02). Autorizada pelo proprietário em 13/11/2026, logo após a homologação da Etapa 3.
- ✅ **Etapa 4a homologada pelo proprietário em 14/11/2026** ("Homologado"), com a CI verde do `develop` em `fafa518`.
- **Fases A–C aprovadas em 14/11/2026** (`.ai/architecture/M05-M06-vendas-financeiro.md`), com as 19 decisões como recomendadas. A proposta passou por duas revisões independentes (negócio e finanças; segurança, LGPD e arquitetura; 52 achados, seção 8).
- **Dividida em 4a e 4b** (decisão 18), cada uma com homologação.
- **C-12 concluída** (14/11/2026):
  - ADR-0011: `finance_post()` é o único escritor do saldo e tira valor, conta e unidade da referência;
  - contratos 0.5.0 (`sales.ts`, `cash.ts`, `finance.ts`, rateios em `money.ts`);
  - migração `20261114100000` (21 tabelas, RLS, gatilhos, privilégios por coluna);
  - seed das permissões novas nas redes existentes (com alçadas de desconto e categorias do sistema);
  - decisão 17;
  - APIs de configuração: contas, saldo inicial, configurações da unidade, adquirentes e taxas, categorias, serviços, preços e alçadas de desconto;
  - suíte de isolamento com as 34 rotas novas.
- **C-13 concluída** (14/11/2026), em cinco partes:
  - caixa da unidade: sessão, revisão da abertura, sangria pela conta de trânsito com recebimento no cofre por outra pessoa, suprimento, despesa, fechamento cego com tolerância, conferência, recontagem e fechamento forçado;
  - venda a pessoa: preço da tabela, desconto com alçada e rateio, cortesia, pedido de desconto, confirmação com número e direitos de dose, cancelamento sem pagamento, troca de beneficiário;
  - pagamento no balcão (dinheiro pela `finance_post`; PIX e transferência a confirmar; cartão em recebíveis por parcela com a taxa vigente e a data em dia útil bancário), recibos e comprovantes com 2ª via;
  - correção de pagamento, cancelamento com devolução (dinheiro, estorno no cartão com débito do adquirente, PIX como conta a pagar), troca da forma da devolução, troca de itens; chave PIX cifrada com subchave própria;
  - resumo de vendas, alertas da 4a, unificação com doses pendentes (`sales.approve`), matriz de isolamento com as 39 rotas novas;
  - migração `20261114130000` (a conferência do razão desconta o estorno no cartão);
  - achados da revisão da T-0012 na API corrigidos (sigilo do esperado para quem confere e também opera caixa, sessão aberta preferida, período no fuso da unidade, suprimento depois da meia-noite, cancelamento com pagamento corrigido).
- **T-0012 concluída** (Codex, aprovada na rodada 2; `.ai/reports/T-0012-review.md`): telas da 4a sobre mocks alinhados à API real; 1.282 testes do web e 200 E2E com axe.
- **C-15a concluída** (14/11/2026):
  - contratos 0.5.2: o desconto do item como foi informado, a alçada de quem vende e a recontagem da abertura;
  - fachadas de vendas, caixa e financeiro na API real (78 operações conferidas em `tests/api/commerce-data-layer.test.ts`, inclusive contra o OpenAPI);
  - API fictícia HTTP dos E2E com mocks (`e2e/support/fake-commerce-api.ts`);
  - E2E de ponta a ponta `e2e/commerce-real.spec.ts` (fluxos A e B, pagamentos, troca, correção, cancelamento com devolução e fechamento cego com diferença);
  - roteiro "Testar a Etapa 4a sozinho" no README.
- **T-0013 concluída** (Codex, aprovada na rodada 2; `.ai/reports/T-0013-review.md`): reedição do desconto, aviso da alçada, recontagem da abertura e a correção de uma corrida no detalhe da venda achada pelo E2E.
- **Revisão independente da 4a** (14/11/2026; `.ai/reports/etapa4a-revisao.md`): três revisores, 50 achados (3 de gravidade alta: o total da venda com a impressão do recibo, a chave contra envio duplicado e o cofre recebendo a mais).
  - O Claude corrigiu o banco, a API, os contratos (0.5.3) e o cliente do navegador.
  - As telas vieram na T-0015 (Codex, aprovada na rodada 1; `.ai/reports/T-0015-review.md`), com a tela do resumo de vendas.
  - Decisões 20 a 27 com o proprietário.
- **Decisões 20 a 27** aprovadas pelo proprietário em 14/11/2026 ("Aprovo"):
  - API e banco: contratos 0.5.4 e migração `20261114190000_m05_decisoes_4a`;
  - telas: T-0016 (Codex, aprovada na rodada 1; `.ai/reports/T-0016-review.md`).
- **Release da 4a na `main`** (1e17c94), com a CI verde.
- **Etapa 4b iniciada** em 14/11/2026 ("Pode começar"). Plano e decisões de implementação em `.ai/architecture/C-14-execucao.md`.
  - **C-14, parte 1 concluída:** contratos 0.6.0 (empresas clientes e contratos); permissões `companies.read` e `companies.manage` (o Financeiro passa a gerir as empresas); migração `20261114210000_m05_empresas_contratos` (3 tabelas, regras de transição no banco, FKs das colunas de empresa e contrato da 4a); API `/client-companies` e `/company-contracts` (12 rotas, na matriz de isolamento); `test/commerce/companies.e2e.test.ts`.
  - **C-14, parte 2 concluída:** venda à empresa pelo contrato (preço do contrato, beneficiário opcional, `companies.read` na unidade), fatura na confirmação (títulos `sale_invoice` nas parcelas e no prazo do contrato), cancelamento que reduz a fatura a partir da última parcela; migração `20261114220000_m05_venda_empresa` (contexto da fatura, contrato vigente na confirmação, fatura × total no commit e na conferência do razão); `test/commerce/company-sales.e2e.test.ts`. O mock do web só compila com o contrato (a venda à empresa nas telas vem na T-0014).
  - **C-14, parte 3 concluída:** títulos a receber e a pagar (`/finance/titles`, 8 rotas): lista por vencimento, lançamento manual com parcelas, edição só dos títulos do Financeiro, conferência, aprovação e cancelamento por outra pessoa, chave PIX da devolução com o titular (S5, auditada); migração `20261114230000_m06_titulos`; `test/commerce/finance-titles.e2e.test.ts`.
  - **C-14, parte 4 concluída:** baixas simples e agrupadas (empresa, fornecedor, adquirente com débito e ajuste), estorno por outra pessoa, crédito da empresa no cancelamento da venda já paga, devolução por PIX concluída pela baixa (N8), PIX do balcão confirmado pela baixa, transferências, depósito pelo trânsito e extrato por unidade (S11); migração `20261115000000_m06_baixas`; `test/commerce/settlements.e2e.test.ts`.
  - **C-14, parte 5 concluída:** contas a pagar das notas do M04 (duplicatas, marcas, aprovação dispensada pela decisão 12, estorno do recebimento), fluxo de caixa (`/finance/cash-flow`) e alertas da 4b (`/finance/alerts`); S12 pelo alerta do débito do adquirente. **C-14 concluída.**
  - **Decisão 28** (N2, PIX do balcão que nunca chegou) aprovada em 15/11/2026 ("aprovo") e implementada: `POST /finance/titles/:id/not-received`, migração `20261115010000_m06_pix_nao_recebido`.
  - **T-0014** (telas da 4b, Codex):
    - **rodada 1:** aprovada com correções (`.ai/reports/T-0014-review.md`). As 5 falhas do E2E eram de localizadores;
    - **revisão independente:** nenhum vazamento de LGPD. Os achados viraram a rodada 2;
    - **rodada 2:** interrompida pelo limite de uso do Codex. A parte feita está salva no WIP `076e384`, e a rodada **retoma em 18/11**, como o proprietário decidiu.
  - **Contratos 0.6.1** (pedidos da T-0014):
    - o detalhe do título traz as baixas e a multa e os juros do contrato (`suggestLateCharges()`);
    - os serviços passam a ser visíveis para quem gere empresas;
    - a lista de vendas mostra a razão social.
  - **Achados da revisão na API, corrigidos:**
    - o estorno que gerava 500 agora responde 409;
    - a linha de baixa negativa é recusada;
    - o alerta de vencido usa o dia da unidade.
  - **Decisão 28 estendida** em 15/11/2026 ("estender"): a devolução com o Financeiro ainda não paga cai junto com o "não recebido". Migração `20261115020000_m06_nao_recebido_devolucao`.
  - **Homologação:** a NF-e sintética com duplicatas está em `docs/homologacao/`. O roteiro da 4b no README fica para depois da rodada 2.
  - **Revisão independente da API da 4b** (15/11/2026; `.ai/reports/etapa4b-revisao.md`):
    - **achados ALTA corrigidos:**
      - extrato do caixa em uso;
      - dispensa de aprovação depois da mudança de valor;
      - cancelamento com parcela paga em parte;
      - linha num lote já lançado;
    - **migração:** `20261115030000_m06_revisao_4b`;
    - **decisões do proprietário:** seção 3 do relatório;
    - **prompt da rodada 3 da T-0014:** traz as regras novas para o mock.
  - **Decisões 29 a 33** aprovadas em 15/11/2026 ("aprovo recomendações"). As de 29 a 32 já estão implementadas (contratos 0.6.2, migração `20261115040000_m06_decisoes_29_32`):
    - **29:** teto da baixa, com a autorização de outra pessoa;
    - **30:** depósito com diferença confirmado por outra pessoa;
    - **31:** abatimento;
    - **32:** busca de empresa no corpo e CNPJ mascarado na auditoria.

    A 33 (reparcelamento) fica para depois.
  - **Pendências baixas da revisão** (16/11/2026; contratos 0.6.3): S6, S7, S8, N12 e D9 resolvidos; N8 e "vendido × recebido" decididos sem mudança.
  - **Pendências da revisão, 17/11/2026:**
    - S9, D5/S11 e D12 (em parte) resolvidos, com a migração `20261117000000_m06_travas_marcas_devolucao`;
    - ficam pendentes o estorno do ajuste do adquirente e o cancelamento por origem no banco.
  - **T-0014 aprovada na rodada 3** (18/11/2026):
    - commit `9b9e030`, mesclado no `develop` em `9ec4e96`;
    - E2E com 215 de 215;
    - os ajustes do revisor seguem na T-0017, com os contratos 0.6.4.
  - **T-0017 aprovada** (19/11/2026; `.ai/reports/T-0017-review.md`):
    - commit `9ae564c`, mesclado no `develop` em `992bb0a`;
    - fila de aprovações sem ler vendas, botões de decisão pelos contratos 0.6.4, depósito com diferença sem o botão, baixa estável e o teste instável de CNPJ corrigido;
    - web 1.719 testes, API 958 e E2E com 215 de 215.
  - **C-15b:** o roteiro "Testar a Etapa 4b sozinho" está no README (`300101e`), com os rótulos reais das telas e as decisões 28 a 31.
  - **C-15b concluída:** E2E de ponta a ponta da 4b (`apps/web/e2e/finance-real.spec.ts`, projeto `fullstack-finance`):
    - empresa e contrato pela tela, venda à empresa com fatura, baixa agrupada e estorno por outra pessoa;
    - conta a pagar com o teto de juros (decisão 29) e o abatimento (decisão 31);
    - depósito com diferença confirmado por outra pessoa (decisão 30), extrato, fluxo de caixa e alertas;
    - 51 de 51 no `sl_test`, numa worktree à parte.
  - **Revisão final da 4b** (20/11/2026; `.ai/reports/etapa4b-revisao-final.md`), com um revisor funcional:
    - 12 achados, 10 no roteiro e 2 nas regras de dinheiro;
    - o roteiro foi corrigido: o Gerente recebe a nota, o fornecedor da Etapa 3 vem antes, o débito da maquininha entra sozinho, e o fluxo de caixa e os alertas estão como a tela mostra;
    - o teto da decisão 29 passou a somar as baixas do título (migração `20261120000000_m06_teto_acumulado`);
    - F7 aprovado pelo proprietário (20/11): na conta a pagar, o desconto acima de 5 % do principal entra no teto (contratos 0.6.5, migração `20261120010000_m06_desconto_a_pagar`);
    - as telas e o mock seguiram na T-0018.
  - **T-0018 aprovada** (21/11/2026; `.ai/reports/T-0018-review.md`):
    - o aviso do teto nas telas e o mock somam as baixas do título e contam o desconto a pagar (F6/F7);
    - o aviso "Você alterou o valor" fica só antes da aprovação;
    - web 1.729 testes, API 958 e E2E com 215 de 215.
  - **T-0019 aprovada** (21/11/2026, rodada 2; `.ai/reports/T-0019-review.md`):
    - identidade visual do manual da marca: cores, degradê e fonte Cabin;
    - marca em texto até chegarem os arquivos oficiais do logotipo;
    - web 1.760 testes, API 958 e E2E com 215 de 215.
  - **Consulta de CPF no cadastro** (21/11/2026, ADR-0012; contratos 0.7.0):
    - feita a API: rota `POST /patients/cpf-lookup`, fornecedor simulado fora de produção, limite próprio e auditoria sem o CPF;
    - telas feitas na T-0025 (22/11, `.ai/reports/T-0025-review.md`): o novo cadastro começa pelo CPF e pelo nascimento, e a consulta preenche o nome;
    - em 14/12/2026 o Serpro deu lugar à Assertiva, e a tela passou a buscar só pelo CPF (ADR-0046, contratos 0.56.0, T-0086; ver o topo).
  - **Catálogo SBIm 2026/2027** (21/11/2026): comando `catalog:import-vaccines` com as 26 vacinas da rede privada aprovadas pelo proprietário ("só as 26").
    - Importadas no `sl_dev`.
    - BCG, raiva e os anticorpos contra o VSR esperavam a decisão dele. Em 22/11, a raiva e os anticorpos entraram (o catálogo tem 29 vacinas), e a BCG ficou de fora.
  - **T-0020 aprovada** (21/11/2026): logotipo oficial, extraído da letra-caixa, na barra lateral, no login e no ícone da aba. A aprovação do departamento de publicidade fica com o proprietário.
  - **Novos módulos em análise** (21/11/2026, a pedido do proprietário):
    - M08 Registro de aplicações (`.ai/architecture/M08-aplicacoes.md`): D1–D7 aprovadas;
      - contratos 0.8.0, banco e API commitados (ADR-0013); o fluxo de aplicar e estornar tem teste de ponta a ponta;
      - telas na T-0021, aprovada em 22/11;
      - C-17 feita em 22/11: E2E de ponta a ponta (`applications-real.spec.ts`) e roteiro "Testar a Etapa 5 sozinho" no README;
        - a fila da sala de vacina lê `GET /dose-entitlements` também com `applications.write` (ADR-0013 §4), sem ver as vendas;
        - API com 987 testes e E2E de ponta a ponta com 56 de 56;
      - **cartão de vacinas** (22/11, pedido do proprietário):
        - base do Claude `24b71b1` (contratos 0.9.0, `vaccines.card_group`, `placeOnVaccinationCard`, catálogo SBIm com a linha);
        - telas na T-0022, aprovada na rodada 2 (`.ai/reports/T-0022-review.md`): aba na ficha, impressão A4 e campo no catálogo;
        - web 1.808 testes, API 988, E2E com 215 de 215 e de ponta a ponta com 56 de 56 (o cartão com a dose da gripe e o estorno);
      - **doses de outro local e situação vacinal** (22/11; o proprietário quer o cartão como registro de tudo o que a pessoa tomou e base do chatbot):
        - base do Claude `dfe30bf` (ADR-0014, contratos 0.10.0): `external_doses`, `vaccines.also_covers`, regras SBIm v1 em `vaccinationStatus` e a leitura `GET /patients/:id/vaccination-record`;
        - telas na T-0023, aprovada (`.ai/reports/T-0023-review.md`);
        - web 1.818 testes, API 995, E2E com 215 de 215 e de ponta a ponta com 56 de 56;
      - falta a validação da triagem, das linhas do cartão e das regras da situação vacinal pelo responsável técnico;
    - **Fornecedores sem AFE e sem licença sanitária** (23/11, "No cadastro de fornecedores pode excluir: Número da AFE, Número da licença sanitária e a validade da licença"):
      - contratos 0.13.1 e migração `20261123110000_fornecedores_sem_afe_e_licenca`, que tira as três colunas de `suppliers`;
      - a decisão 5 do M03/M04 fica revogada: a licença não recusa mais pedido nem põe o recebimento em quarentena; os recebimentos e bloqueios antigos com quarentena continuam no histórico;
      - telas na T-0030, aprovada (`.ai/reports/T-0030-review.md`);
      - contratos 177, web 1.856, API 1.077, E2E 215 de 215 e de ponta a ponta 56 de 56;
    - M07 Agendamentos (`.ai/architecture/M07-agendamentos.md`): Fase A feita em 23/11 ("Continue o módulo de agendamento");
      - AG1, AG2, AG3, AG5 e AG6 aprovadas como recomendadas: grade com vagas por horário, agendar sem venda (vende na chegada), reserva a 7 dias da data, falta volta a pendente, Recepção e Gerente agendam;
      - AG4: confirmação automática pelo WhatsApp oficial, com emissor simulado até a contratação (custo a aprovar pelo proprietário);
      - AG7: domicílio incluído (parte M07b); AG8–AG10 respondidas em 24/11 (AG8 e AG10 como recomendadas; AG9 sem limite fixo de área nem de visitas por turno); o RT ainda confere as regras da vacinação em domicílio;
      - **Fase B e C-20 (M07a) feitas em 23/11**, sem push (ADR-0018, ADR-0019, contratos 0.13.0, migração `20261123100000_m07a_agendamentos`; seção 3 do documento):
        - grade da unidade com exceções; agendamento com doses vendidas ou a vender na chegada; remarcar, cancelar, chegada e falta; lista de pendências e o contato sem texto livre;
        - reserva no razão sem coluna nova: `appointment_reservations` aponta os movimentos `reserve`/`release`/`consume`, FEFO puro (`fefoPick`) no lote que vale na data, conferência `appointment_reservation_divergences()`; bloqueio e recolhimento trocam a reserva de lote; a entrada de estoque reserva o que faltava;
        - M05: a venda confirmada entra na dose "a vender"; o cancelamento tira a dose do agendamento; M08: consome a reserva; CRM: a lista "Doses compradas" só mostra a pendente;
        - canal do WhatsApp (simulado, desligado em produção, oficial só com a contratação), fila só de inclusão das 8h às 20h, webhook com a assinatura conferida, respostas "Confirmar", "Preciso remarcar" e "SAIR";
        - job de hora em hora: falta, fim do dia, reservas a 7 dias e confirmação da véspera;
        - `appointments.manage` (Recepção e Gerente) e `appointments.settings` (Gerente) pela regra do papel (não precisou de `ROLE_RULE_ROLLOUTS`: os códigos são novos);
        - testes: contratos 188, API 1.077 (2 pulados), web 1.864, E2E com mocks 215 de 215 e de ponta a ponta 56 de 56 (no `sl_test`, numa worktree temporária);
        - **telas na T-0028, aprovada em 24/11** (`.ai/reports/T-0028-review.md`, três rodadas): agenda do dia e da semana, novo agendamento, detalhe com chegada e venda, pendências, grade, cartões do painel e a fila de aplicação com a dose agendada ou reservada (aberta pelo link "Aplicar");
        - testes depois da T-0028: contratos 188, API 1.077 (2 pulados), web 1.911, E2E com mocks 225 (10 novos) e de ponta a ponta 60 de 60 (4 novos, no `sl_test`);
        - **próxima dose para a Recepção (27/11)**: `GET /appointments/next-doses` (contratos 0.13.2, `appointments.manage`, leitura auditada, sem o histórico do cartão); o aviso "antes do intervalo" e a leitura usam o mesmo cálculo; tela na T-0031, aprovada (`.ai/reports/T-0031-review.md`); testes com o M09 (C-18) já no `develop`: contratos 206, API 1.099 (2 pulados), web 1.927; antes da integração, E2E com mocks 225 de 225 e de ponta a ponta 60 de 60;
        - pendente: a contratação do WhatsApp oficial (custo, Meta, modelos, contrato de operador) e o RT antes do M07b;
    - M11 CRM comercial, chatbot e ofertas pelo cartão (`.ai/architecture/M11-chatbot.md`): análise feita em 22/11, decisões C1–C8 com o jurídico;
      - **modo A, lista de contatos da recepção** (22/11, "Comece a trabalhar o módulo Pacotes e CRM"; C9–C12 aprovadas como recomendadas):
        - API do Claude (ADR-0017, contratos 0.12.0, migração `20261122040000_m11_crm_lista_de_contatos`):
          - finalidade de consentimento nova `vaccine_history_offers`;
          - `GET /crm/contact-list`, calculada sob demanda pelo cartão, em duas listas: doses compradas e oportunidades;
          - `POST /crm/contacts`, sem texto livre; "não quer mais receber" revoga a finalidade;
          - `GET /crm/contacts`;
          - `crm.contact` para a Recepção e o Gerente;
        - testes: `test/crm/crm.e2e.test.ts` (3 casos), a matriz de isolamento com as 3 rotas e a de RLS com `crm_contacts`;
        - desempenho com 5 mil pessoas: p95 355 ms;
        - telas na T-0026, aprovada em 27/11 (`.ai/reports/T-0026-review.md`): as duas listas da unidade, o registro do contato sem texto livre e o histórico, com o aviso do termo na aba Oportunidades; E2E `e2e/crm.spec.ts` (7 casos);
        - para o uso da lista de oportunidades, falta o termo aprovado pelo jurídico (`.ai/legal/termo-historico-vacinal-minuta.md`);
    - M09 Pacotes de vacinação (`.ai/architecture/M09-pacotes.md`):
      - Fase A e decisões P1–P7 aprovadas em 22/11, como recomendadas;
      - Fase B e ADR-0016 feitos em 22/11: o pacote é item da venda, com o preço avulso e o rateio gravados em cada dose e a devolução por `packageRefund()`;
      - minuta do termo do pacote para o jurídico (`.ai/legal/termo-pacote-vacinas-minuta.md`);
      - C-18 feita em 27/11 (contratos 0.14.0): catálogo da rede com a composição versionada (só inclusão, conferida no banco), termo do pacote (rascunho e publicação), permissão `packages.manage` (Administrador) e `packages.read` para a Recepção e o Caixa; testes `test/packages/packages.e2e.test.ts` (4 casos), as 10 rotas na matriz de isolamento e as 4 tabelas na de RLS;
      - C-19a feita em 27/11 (contratos 0.14.1): o pacote na tabela de preços e na venda a pessoa (versão e termo gravados), doses com o preço avulso e o rateio conferido no banco, e a 1ª dose só com o pacote pago; testes `test/packages/package-sale.e2e.test.ts` (2 casos);
      - C-19b feita em 27/11 (contratos 0.14.2): troca de vacina pela mesma linha (pedido `package_swap`, aprovado por outra pessoa), cancelamento das doses escolhidas com a devolução do P4 pela forma do pagamento, avisos do rascunho (faixa etária e vacina já tomada), previsão das doses e alertas de dose atrasada e de pacote parado; testes `test/packages/package-changes.e2e.test.ts` (3 casos) e a rota nova na matriz de isolamento;
      - T-0027 aprovada em 27/11 (`.ai/reports/T-0027-review.md`): telas do catálogo com as versões, do termo, do pacote no preço e na venda (composição, economia e avisos), das doses com a previsão, da troca de vacina e do cancelamento pelo P4; a leitura das vacinas da troca para quem vende (contratos 0.14.3); E2E `e2e/packages.spec.ts` (8 casos, axe e largura em 375/768/1440, claro e escuro);
      - pedido de 28/11 (módulo completo, decisões Q1–Q4; plano na seção 6 do M09):
        - C-25 feita em 28/11 (contratos 0.19.0): prazo de uso e unidades autorizadas gravados na versão; duplicar o modelo; resumo comercial na unidade; o prazo de cada dose na confirmação; a dose vencida não é aplicada nem agendada (alerta `package_expired`); a unidade autorizada do mesmo CNPJ vê o mesmo saldo, aplica e agenda (migrações `20261128200000_m09_condicoes_do_pacote` e `20261128200100_m09_agenda_entre_unidades`); testes `test/packages/package-conditions.e2e.test.ts` (3 casos) e as 2 rotas novas na matriz de isolamento;
        - C-26 feita em 28/11 (contratos 0.19.1): a leitura "Meus pacotes" (resumo e uma linha por dose, com o agendamento e a aplicação), o estorno com o produto descartado (a pessoa recupera a dose e o lote registra a perda; migração `20261128210000_m09_estorno_com_descarte`), as pessoas vacinadas com um lote e a origem da dose (pacote ou avulsa) no histórico; testes `test/packages/package-statement.e2e.test.ts` (3 casos) e as 2 rotas novas na matriz de isolamento;
        - C-27a feita em 28/11 (contratos 0.19.2): o resumo dos pacotes da unidade (vendidos, recebido e a receber, doses aplicadas, pendentes, agendadas e vencidas, pessoas a chamar, por pacote e por vacina) e a demanda para as compras (a entregar, agendadas e o estoque por unidade); teste `test/packages/package-reports.e2e.test.ts` e as 2 rotas na matriz de isolamento;
        - C-27b feita em 28/11 (contratos 0.19.3): o envio oficial à RNDS pela fila `rnds_outbox` (ADR-0013), com o transmissor simulado (`RNDS_PROVIDER`, desligado em produção): situação, identificador, erro e reprocessar sem duplicar, e o cancelamento no estorno (migração `20261128220000_m09_rnds_envio_simulado`; a tabela nas duas listas e na matriz de RLS); teste `test/packages/package-official-record.e2e.test.ts` (2 casos);
        - C-28 feita em 28/11: os 10 testes de aceite do pedido automatizados (`test/packages/package-acceptance.e2e.test.ts`), 10 de 10, com o resultado observado em `.ai/reports/M09-aceite-2026-11-28.md` e o roteiro de acesso na seção 6.9 do M09;
        - T-0036 aprovada em 28/11 (`.ai/reports/T-0036-review.md`): as telas do modelo (condições, duplicar e resumo comercial), a aba "Meus pacotes" e o extrato, "Coberto pelo pacote" (pelo item do agendamento, contratos 0.19.4), o estorno com descarte, as pessoas por lote, os relatórios, a demanda e o envio oficial; E2E `e2e/packages-complete.spec.ts` (7 casos, axe e largura em 375/768/1440, claro e escuro);
      - P8 (a lista de pacotes do SuaERPWeb) e P10 (o contador) pendentes; o jurídico aprova o termo do pacote antes do uso;
    - M13 Fiscal (`.ai/architecture/M13-fiscal.md`, decisões F1–F7):
      - Fase B iniciada em 22/11 ("pode começar", com o emissor simulado);
      - base do Claude `b4c7ff2` (ADR-0015, contratos 0.11.0): configuração por CNPJ, a NFS-e entra na fila quando a venda fica paga, processamento a cada 30 s e emissor simulado (desligado em produção);
      - telas na T-0024, aprovada (`.ai/reports/T-0024-review.md`): notas da unidade, configuração e a nota na venda;
      - C-21a em 28/11 (ADR-0020, contratos 0.15.0): o certificado A1 cifrado por CNPJ;
      - **C-21b em 29/11** (branch `feature/claude-nfse-b`, contratos 0.24.0): o emissor nacional na configuração do CNPJ (ambiente, NBS, regime especial, série e número da DPS, alíquota na DPS, tributos aproximados e o IBS/CBS), a DPS v1.01 montada e assinada em XML-DSig (`modules/fiscal/national`), validada contra o XSD oficial com o `xmllint` nos testes e com o A1 sintético; a produção fica travada no servidor (`NFSE_PRODUCTION_ENABLED`);
      - **C-21c em 29/11** (mesma branch): o adaptador `national` (TLS mútuo com o A1, envio da DPS, consulta antes de reenviar, cancelamento por evento), testado só contra a Sefin falsa local; nenhum envio real;
      - **T-0048 aprovada em 29/11** (`.ai/reports/T-0048-review.md`, commit 5e68cde na mesma branch): as telas do certificado A1 (envio, troca e remoção, sem guardar o arquivo nem a senha no navegador), do emissor nacional por CNPJ e o motivo nacional no cancelamento; web 2.355 e E2E de produção 276;
      - **XML cifrado e DANFSe em 29/11** (ADR-0020 §5, mesma branch): o XML autorizado guardado cifrado (na autorização ou no primeiro download) e o DANFSe pedido ao ADN sob demanda, os dois com `fiscal.read` e auditados; testados contra a Sefin e o ADN falsos;
      - **T-0050 aprovada em 29/11** (`.ai/reports/T-0050-review.md`, commit 521a81d): os botões Baixar XML e Baixar DANFSe no detalhe da nota do emissor nacional, só com `fiscal.read`; web 2.480 e E2E de produção 272 (mais 4 instáveis fora do fiscal);
      - **C-35 em 01/12** (branch `feature/claude-m13-exportacao-contabil`, ADR-0032, contratos 0.32.0 provisório): o backend da exportação contábil mensal por CNPJ (F6). Um ZIP com os CSV dos lançamentos do mês e os XML das notas lidos do armazenamento cifrado:
        - os CSV: notas, recebimentos, contas a pagar e pagas, livro-razão e saldos das contas;
        - a permissão nova `fiscal.export` (rede, MFA);
        - o gerador de ZIP próprio (`core/export`, sem dependência nova);
        - a competência pelo fuso da unidade, auditada com o SHA-256 e limitada a 10 por hora;
        - a T-0055 (o botão "Exportar para o contador") foi aprovada e integrada em 02/12 (`.ai/reports/T-0055-review.md`);
      - falta o primeiro envio à Produção Restrita (com o A1 enviado pelo proprietário e o OK dele e do contador);
    - **Revisão do financeiro, "Alterar e Excluir" e painel gerencial** (27/11, pedido do proprietário; `.ai/architecture/M06-revisao-financeiro.md`):
      - o caixa, as despesas e as receitas já cobrem a maior parte do pedido; as lacunas G1–G15 estão na seção 2 (estorno no caixa aberto, receita extra no caixa, receita recebida e despesa já paga em um passo, despesa fixa mensal, estorno de transferência, padrão "Alterar" e "Excluir", painel gerencial);
      - decisões 34 a 41 aprovadas como recomendadas em 27/11;
      - plano: C-22 e T-0033 (caixa e despesas, contratos 0.16.0), C-23 e T-0034 ("Alterar" e "Excluir", 0.17.0), C-24 e T-0035 (painel gerencial, 0.18.0);
      - **C-22a feita em 28/11** (branch `feature/claude-financeiro-gerencial`, sem merge no `develop`): receita extra em dinheiro no caixa e pedido de estorno (despesa, receita extra, sangria a receber) decidido por outra pessoa, suprimento retirado pelo operador; contratos 0.16.0, migração `20261128000000_m06_caixa_receita_e_estorno`; testes no banco próprio `sl_fin_test`: contratos 210, API 1.117 (2 pulados), web 2.028; E2E ainda não rodados (vão com a T-0033). **C-22b feita em 28/11** (mesma branch): receita recebida e despesa já paga num passo só, conferência posterior por outra pessoa e despesa fixa mensal (modelo aprovado que gera o título de cada mês); contratos 0.16.1, migração `20261128010000_m06_receita_recebida_despesa_paga_e_fixa`. **T-0033 aprovada em 28/11** (rodada 2; `.ai/reports/T-0033-review.md`): as telas da frente 1 (receita extra e pedido de estorno no caixa, retirada do suprimento, estornos na conferência, receita recebida, despesa já paga com a conferência posterior e despesas fixas), commit `a23583e`, e o E2E com mocks `e2e/finance-front-one.spec.ts`; na revisão, a lista de títulos passou a trazer a conferência posterior e o modelo, com os filtros (contratos 0.19.5, `4cf2c40`). **C-23 feita em 29/11** (contratos 0.23.0, migração `20261129100000_m06_frente2_estornos_e_anulacoes`): o estorno da transferência entre contas e do depósito por outra pessoa, o cancelamento do preço agendado e a anulação do registro de contato do CRM (permissão nova `crm.void`), com as fachadas do web; **T-0034 aprovada em 29/11** ("Alterar" e "Excluir", parte 1; `.ai/reports/T-0034-review.md`): o componente único do design system (menu de ações e confirmação com o efeito real) e as telas do estorno da transferência, do cancelamento do preço agendado e da anulação do contato do CRM, com a regra nos mocks; **T-0049 aprovada em 29/11** (parte 2, o financeiro inteiro: a pagar e a receber, despesas fixas, baixas, contas, categorias, adquirentes, configurações e saldo inicial no menu de ações; `.ai/reports/T-0049-review.md`); **T-0051 aprovada em 29/11** (parte 3: caixa, vendas, cadastros, estoque, compras, agenda, pacientes, aplicações e administração; `.ai/reports/T-0051-review.md`), e com ela a frente 2 está completa, menos o fiscal e os pacotes (outras sessões); **C-24 feita em 29/11** (`5d24e0f`, o backend do painel gerencial: permissão `dashboard.management.read`, `GET /dashboard/management` e o detalhamento, contratos 0.29.0 provisório; p95 de 220 ms no painel da rede com 60 mil aplicações e 20 mil vendas); a T-0053 (as telas) foi aprovada e integrada em 02/12 (`.ai/reports/T-0053-review.md`);
  - **Próximo:** a homologação pelo proprietário, com os roteiros de `docs/homologacao/` (02/12): o 01 (4b e revisão do financeiro) e o 09 (painel gerencial).
- **M10, M14 e M15 iniciados** (29/11/2026, "Inicie os módulos não iniciados"): Fase A dos três e as decisões do proprietário (M10-1 a M10-7, M14-1 a M14-4, M15-1 a M15-4), em `.ai/architecture/M10-multiunidade.md`, `M14-automacoes-ia.md` e `M15-administracao-saas.md`. A Fase B segue nessa ordem.
  - **M10a, transferência entre unidades** (29/11/2026, ADR-0024, contratos 0.27.0, migração `20261129100000_m10a_transferencias`): pedido, envio com a temperatura, recebimento com a contagem cega, diferença resolvida por outra pessoa, cancelamento e a chave da NF-e entre CNPJs; seção 9.1 do M10. Testes `test/supplies/stock-transfers.e2e.test.ts` (8 casos), matriz de RLS e de isolamento. As telas e os alertas vieram na T-0046 e na T-0047 (abaixo).
  - **M10b, dose avulsa e pagamento em outra unidade do mesmo CNPJ** (29/11/2026, decisões M10-2 e M10-3; migrações `20261129110000` e `20261129110100`): a dose avulsa paga é agendada e aplicada em qualquer unidade do mesmo CNPJ, e o caixa de outra unidade do mesmo CNPJ acha a venda pelo número e por quem paga e recebe o saldo na própria sessão; seção 9.2 do M10. Testes `test/commerce/other-unit.e2e.test.ts` (3 casos).
  - **M10c, entre CNPJs** (01/12/2026, juntado ao `develop` na junção de 01/12; ADR-0030 e contratos 0.33.0; migração `20261201100000_m10c_entre_cnpjs`; decisões M10-4 a M10-7): a chave da rede (desligada por padrão, para doses e transferências entre CNPJs), a taxa por dose, o razão do acerto só de inclusão (o repasse da dose aplicada em outro CNPJ, o estorno dele e o custo da transferência entre CNPJs), a chave da NF-e de transferência conferida pelo dígito no banco, pelo emitente e sem repetição, o extrato, a prévia e o fechamento mensal com um título a pagar e um a receber no M06 por par, e o estorno do fechamento; seção 9.3 do M10. Testes `test/commerce/intercompany.e2e.test.ts` (4 casos), o M10a ajustado, a matriz de RLS e a de isolamento com as tabelas e as 8 rotas novas. As perguntas Q1 a Q4 (seção 9.3) foram respondidas em 01/12, como recomendado. Telas: T-0056, aprovada e integrada em 02/12 (`.ai/reports/T-0056-review.md`).
  - **T-0046 aprovada** (29/11/2026; `.ai/reports/T-0046-review.md`): as telas da transferência (lista, pedido, envio, recebimento cego, diferença, recusa e cancelamento) e o caixa que recebe a venda de outra unidade do mesmo CNPJ. Web com 2.337 testes; E2E com mocks com 264 passando e 1 instável de tempo, fora da T-0046. E2E de ponta a ponta `e2e/multiunit-real.spec.ts` (projeto `fullstack-multiunit`) com 14 de 14 no `sl_m10_test`, com axe e largura em 375, 768 e 1440 px, claro e escuro. A suíte da API rodou inteira de novo, com 1.222 de 1.222.
  - **Alertas da transferência** (a receber e com diferença) na API e, com a T-0047 aprovada (`.ai/reports/T-0047-review.md`), o link para o detalhe na visão geral do estoque. Web com 2.340 testes.
- **M14a e M14c, central de avisos e rotinas prontas** (29/11/2026, ADR-0025 aceito; contratos 0.28.0 provisório; migração `20261129140000`): avisos calculados na hora pelos alertas dos módulos, o "visto" por pessoa e as rotinas da rede; seção 9.1 do M14. A API passou nos 1.286 testes; o p95 ficou em 30 ms. As telas vieram na T-0052, aprovada: o E2E de ponta a ponta deu 12 de 12, e o web passou nos 2.491 testes.
  - **M14b, sugestão de compra** (29/11/2026, contratos 0.28.1 provisório): `GET /purchase-suggestions`, com a conta à vista, e o rascunho pela rota de pedidos de sempre; seção 9.2 do M14. A API passou nos 1.289 testes. Telas na **T-0054**, aprovada e integrada em 02/12 (`.ai/reports/T-0054-review.md`).
- **M15, Administração SaaS** (juntado ao `develop` na junção de 01/12; contratos 0.30.x):
  - **M15a e M15c, comandos e auditoria da plataforma** (29/11, `408f860`, ADR-0026): criar, suspender, reativar e
    listar redes; `platform_events`; trava da rede de fora do grupo.
  - **Exportação da rede** (01/12, `90ebf72`, ADR-0027): pedida pelo administrador no sistema, gerada pela plataforma no
    servidor; ZIP AES-256 (WinZip AE-2, sem dependência nova) com um CSV por tabela, manifesto e LEIA-ME; senha por
    outro canal; o arquivo some na confirmação, no cancelamento ou no vencimento. A classificação das colunas falha
    fechada.
  - **M15b, o mesmo e-mail em várias redes** (01/12, `743bb62`, ADR-0028, revê o ADR-0008): e-mail único por rede; a
    senha é conferida em cada conta, e com mais de uma a pessoa escolhe a rede (cookie cifrado de 2 minutos). Suíte de
    isolamento com o mesmo e-mail em três redes.
  - **M15d, marca por rede (API)** (01/12, `e82f046`, ADR-0029): nome e logotipo na sessão, marca do endereço no login,
    "Ambiente de demonstração" só fora de produção (`DATA_ENVIRONMENT`).
  - **M15e, limites por rede** (01/12, `863ef84`, ADR-0031): unidades e usuários ativos, gravados pela plataforma, com aviso a 80%;
    o `sl_app` só muda as colunas das configurações em `tenants`.
  - **Encerramento e eliminação da rede: sexta versão, na branch `feature/claude-m15-eliminacao-da-rede`, sem junção nem publicação** (03/12, ADR-0034, decisão M15-6 A; a revisão final desta versão deu "pode ir para a produção", com as correções em `.ai/reports/ADR-0034-correcoes-7.md`; as da quinta revisão em `ADR-0034-correcoes-6.md`, e as das anteriores em `-5.md` e `-4.md`; a migração `20261202110000`, só de metadados, mais 63 de um comando só: os índices com `CREATE INDEX CONCURRENTLY` e duas conferências de que eles estão válidos). Os passos 2 e 3 do encerramento:
    - `platform tenant-close --start`: a rede entra em encerramento e não recebe mais dado novo. As rotinas e as filas a
      pulam, o WhatsApp que chega fica guardado (`held_message_events`), as telas recusam (menos o login, o perfil e a
      exportação, só para quem tem `admin.data.export`), os comandos, os scripts e o seed recusam ou pulam;
    - a exportação final, 5 minutos depois e sem envio externo em andamento, grava a impressão digital (versão 2);
    - `platform tenant-close`: grava a marca de "lacrando" (as sessões caem, o login não acha mais a rede), compara a
      impressão sem travar nada e, se bate, trava a linha só no fim, suspende e lacra. Se mudou, não grava nada, e
      basta outra exportação final. `tenant-close --reopen` desfaz o lacre e volta ao encerramento;
    - `platform tenant-addendum`: a oposição (SAIR) que chegou depois da exportação final vai à rede num ZIP cifrado,
      e a plataforma registra a confirmação do recebimento;
    - `platform tenant-purge`: 30 dias depois da confirmação, só com o lacre, sem ação nem linha nova depois dele, com
      as oposições entregues e a impressão refeita só com as listas gravadas no dia (na conferência e no começo).
      Elimina sem DDL (política do dono e gatilhos
      com `app.purge_tenant_id`), em etapas e lotes na ordem das chaves estrangeiras, com VACUUM e retomada; as outras
      redes continuam usando o sistema;
    - o `deploy-gate` do `start.sh` não começa durante as operações longas da plataforma (sem espera, por padrão); o
      README de produção explica o horário do deploy, o health check e o que fazer com uma migração que falhou.
      **No deploy desta versão, o dono aumenta o início do health check no Coolify** (por exemplo, para 600 s).

    Testes em `test/platform/` (`tenant-purge`, `tenant-closing`, `tenant-purge-ensaio`, `platform-lock` e
    `tenant-export`), `test/isolation/same-email` e `test/auth/password-reset`. Falta a revisão independente desta
    versão e o ensaio numa cópia restaurada da maior rede real.
  - **Rotinas e rede suspensa** (01/12, correção do ADR-0026, achada na revisão do ADR-0034; revisada por 23 revisores e céticos):
    - as filas fiscal, da RNDS e de mensagens, o job da agenda, as despesas fixas, as conferências do razão e a
      importação de planilhas conferem a rede na própria transação (`tenantStillActive`, `FOR SHARE`);
    - as filas conferem também antes de cada chamada externa, e o emissor nacional confere na reserva da DPS;
    - a rede suspensa no meio da rodada não recebe mais nota, registro, mensagem nem linha da planilha;
    - a reserva não feita é desfeita sem contar a tentativa;
    - o webhook continua gravando as respostas, que são fatos de mensagens já enviadas.

    Testes nas suítes fiscal, do emissor nacional, da agenda, da RNDS e da importação.
  - **Telas (T-0059, antes T-M15):** aprovadas e integradas em 02/12 (`.ai/reports/T-0059-review.md`): a escolha da
    rede no login, a marca da rede (login, barra lateral e impressos), `/configuracoes/marca`, `/configuracoes/exportacao`
    e o aviso dos limites. O aviso de demonstração passou a vir da API (`demonstration`), não do `NODE_ENV`. Sem
    logotipo cadastrado, o cartão de vacinas e os recibos mostram o nome da rede.
  - **Próximo:**
    - o E2E de ponta a ponta com duas redes;
    - a eliminação da rede encerrada (ADR-0034, em revisão na branch);
    - as perguntas M15-5 a M15-8 já foram respondidas em 01/12, como recomendado.
- **Telas do calendário (M07):** preparadas na **T-0058** em 01/12 e aprovadas e integradas em 02/12 (`.ai/reports/T-0058-review.md`). Ela tem ficha, prompt, escopo e as fachadas `features/appointments/calendar-data.ts` (a contagem do mês e a grade) e `features/profile/calendar-feeds-data.ts` (os links .ics, os do próprio usuário e os da rede). As telas são:
  - o mês e a semana em Agendamentos;
  - o mês sem nomes no Dashboard;
  - "Meu perfil → Calendários";
  - "Calendários assinados" para o administrador.

  Roda depois da T-0053, porque as duas mexem no Dashboard.
- **Ordem do Codex combinada com o proprietário (01/12):** T-M15 (T-0059), T-0057, T-0053, T-0055, T-0056, T-0054 e T-0058. As fichas pendentes passaram a ter o `develop` do dia como base.
  - **02/12 — as sete concluídas:** a T-0059, a T-0057, a T-0053 (painel gerencial), a T-0055 (exportar para o contador), a T-0056 (acerto entre CNPJs), a T-0054 (sugestão de compra) e a T-0058 (agenda no calendário) estão aprovadas e integradas, cada uma com o parecer em `.ai/reports/` e o E2E de ponta a ponta. Os sete specs novos rodam numa fila depois do `multiunit` e do `notifications`, porque todos entram como o administrador e cada login gasta um passo TOTP.
  - **Pendências achadas na revisão, resolvidas em 02/12 a pedido do proprietário ("SIGA"):**
    - os `.module.css`: a regra do Turbopack em `next.config.ts` passou a excluí-los do Tailwind (`condition`), e eles voltam a ser CSS Modules. O `features/finance/table.module.css` (T-0033) passou a valer: as listas de títulos e de despesas fixas, a conferência do caixa e o acerto entre CNPJs viram cartões abaixo de 1024 px (as contas, as transferências, o extrato e o fluxo de caixa continuam tabela). A T-0054 continua com CSS global;
    - as permissões por unidade: os contratos 0.35.0 trazem `SessionUnit.permissions`, e o `GET /me` as preenche. A **T-0060** (Codex) fez o painel gerencial e o link do calendário oferecerem as unidades com a permissão, sem trocar a unidade ativa. As seções continuam só com a permissão na unidade ativa ou de rede. Parecer em `.ai/reports/T-0060-review.md`.
- **Redefinição de senha por e-mail (ADR-0035, 02/12/2026, pedido do proprietário):** revê a decisão do M01 só para a senha esquecida. Contratos 0.36.0, tabela `password_reset_tokens` (RLS, só o HMAC do token), `POST /auth/password/forgot` e `/reset`, envio por `MAIL_PROVIDER` (`disabled` padrão, `simulated` fora de produção, `smtp` com TLS em produção, `nodemailer` 10.6.0) e as telas da **T-0061** (Codex), com o E2E de ponta a ponta pelo e-mail simulado. Parecer em `.ai/reports/T-0061-review.md`.
  - **Para valer em produção:** o dono define `MAIL_PROVIDER=smtp`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` (segredo) e `MAIL_FROM` (`infra/production/README.md`); o remetente é decisão do proprietário. Até lá, o "Esqueci a senha" continua mandando procurar o administrador.
  - **Pendências:** a tabela já está na lista da eliminação da rede na branch do ADR-0034 (apagada antes de `users`); o aviso baixo do `node-forge` (GHSA-w73w-hhm4-q25p, corrigido na 1.4.4) espera a idade mínima.
- **Correções da aplicação e da suspensão (contratos 0.37.0, 02/12/2026):** três defeitos achados ao escrever os roteiros de homologação.
  - A dose vendida numa unidade e agendada em outra (M10-2) não abria pela agenda: `GET /dose-entitlements` aceita `entitlementId` (só aquela dose, se vale na unidade) e a fila da sala de vacina a abre com uma chamada, sem a pessoa na URL. O `POST /applications` já aceitava a dose de outra unidade autorizada (`doseUseAt`).
  - O Aplicador não aplicava em menor (a tela lia a ficha, e o papel não tem `patients.read`): `ApplicationOptions.patient.guardians` traz só o id e o nome dos responsáveis ativos; o registro confere o `guardianId` contra a mesma lista (vínculo e pessoa ativos; para o adulto, um responsável fora da lista é recusado).
  - Rede suspensa com a tela aberta caía no erro genérico: `auth.tenant_suspended` leva ao `/login?suspensa=1`, com o aviso do catálogo, no servidor e no navegador.
- **Lista completa de pacientes (ADR-0036, contratos 0.38.0, 03/12/2026, pedido do proprietário):** depois da carga de 2.364 pacientes, a tela só tinha a busca e o proprietário achou que eles não tinham entrado. Revê a decisão 7 do M02 para quem tiver a permissão nova `patients.list` (por padrão, só o Administrador da rede). `GET /patients` em páginas de 25, 50 ou 100, com o total, pela ordem do nome exibido sem acento e com filtros de unidade do cadastro, inicial e situação. Cada página conta uma busca no limite e grava `patient.listed`, sem nomes. A tela é a **T-0062** (Codex), aprovada na rodada 1: a aba "Todos os pacientes" (padrão para quem tem a permissão) e a aba "Buscar", com o estado só na URL (aba, página, tamanho, unidade, inicial e situação, sem nomes). Parecer em `.ai/reports/T-0062-review.md`.
- **Decisão 17** (aprovador "sósia"): só um vínculo de rede concede papel com permissão de aprovação. Vale também para o estoque e as compras da Etapa 3.

Antes de dados reais (ROADMAP; a produção com dados reais começou em 01/12/2026):
- documentos jurídicos da LGPD;
- `HAWK_API_KEY` para a varredura de segurança;
- o MFA ficou opcional por decisão do proprietário (01/12/2026), e o ambiente já está definido (VPS com Coolify, ccasaude.com).
