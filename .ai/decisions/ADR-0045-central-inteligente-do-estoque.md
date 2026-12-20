# ADR-0045 — Central inteligente do estoque de vacinas

- **Situação:** aceita (08/12/2026).
  - **Etapa 1:** pronta e no `develop` (relatório em `.ai/reports/estoque-etapa1-relatorio.md`).
  - **Etapa 2 (automação operacional, contratos 0.51.0, T-0076):** pronta e no `develop` (relatório em
    `.ai/reports/estoque-etapa2-relatorio.md`).
  - **Etapa 3 (inteligência comercial e financeira, contratos 0.53.0, T-0078 e T-0079):** no ar desde 09/12/2026,
    14h02 (relatório em `.ai/reports/estoque-etapa3-relatorio.md`).
  - **Etapa 4 (gestão sanitária, contratos 0.54.0, T-0081 e T-0082):** no ar desde 11/12/2026, 21h45 (relatório em
    `.ai/reports/estoque-etapa4-relatorio.md`).
  - **Etapa 5 (inteligência gerencial, contratos 0.55.0, T-0083 a T-0085):** aprovada em 12/12/2026 ("Sim, começar a
    etapa 5"; os gráficos e o assistente, "1 e 2", no mesmo dia); pronta e na `main`, esperando a publicação (relatório
    em `.ai/reports/estoque-etapa5-relatorio.md`).
  - **Cadastro pendente no saldo inicial (contratos 0.57.0, T-0087):** aprovado pelo proprietário em 14/12/2026
    ("Criar a pendência"), para a carga da Ponta Verde; pronto, esperando a publicação (relatório em
    `.ai/reports/estoque-cadastro-pendente-relatorio.md`).
  - **Adendo de 15/12/2026, o saldo inicial na implantação:** decisão do proprietário ("ESTAMOS EM IMPLANTACAO NAO
    PRECISA DE APROVACAO NESTE MOMENTO CADASTRE"); seção "Adendo (15/12/2026)" abaixo. No ar desde 15/12 às 16h51
    (`producao` 6019c3a1); o saldo da Ponta Verde foi aprovado às 17h05 (19 registros pendentes, 207 doses).
  - **Adendo de 20/12/2026, zerar o saldo inicial na implantação:** decisão do proprietário ("zere o estoque da ponta
    verde uma vez que o estoque é ficticio e nao precisa de aprovacao da Carolina"); seção "Adendo (20/12/2026)" abaixo.
    No ar desde 20/12 às 11h41 (publicação 131, `producao` c4a090ee); contagem aprovada às 16h15, com 207 doses
    baixadas e saldo zero.
- **Pedido do proprietário (08/12/2026):** "analisar, modernizar e aprimorar integralmente o módulo de estoque de
  vacinas", em 55 seções e 5 etapas (seção 53), sem nada fictício nem integração simulada (seção 52).
- **Preserva:** ADR-0010 (razão do estoque e `stock_post`), ADR-0013 (baixa por aplicação), ADR-0024 (transferências),
  ADR-0038 (conferência do estoque físico) e os módulos M03/M04, M07a, M08, M09, M10a, M12 e M14.

## Contexto: o que já funciona

O módulo não começa do zero. A análise (código, banco e telas, 08/12/2026) encontrou:

| Seção do pedido | O que já existe |
|---|---|
| 8. Físico, reservado e disponível | `stock_balances (on_hand, reserved, blocked)` escrito só por `stock_post()` (SECURITY DEFINER); CHECK de não negativo e `reserved + blocked <= on_hand`; razão `stock_movements` só com INSERT; `stock_ledger_divergences()` diária. |
| 9–11. Lotes, validade e FEFO | Lote por apresentação e número; validade imutável (só por pedido aprovado); `stock_post` recusa reservar, consumir, transferir e liberar lote vencido; a aplicação e a reserva escolhem pelo FEFO e o lote fora da ordem exige justificativa (`lotReason`, alerta `lot_outside_fefo`). |
| 12–14. NF-e e conferência | Leitura do XML no navegador e da DANFE/foto (IA desligada no ar); casamento por GTIN → código ANVISA → nome; chave de NF-e única entre recebimentos não estornados; validade curta confirmada; temperatura de chegada; recusa na porta; variação de preço acima de 5 % do pedido; títulos a pagar em "a revisar". |
| 18–21. Aplicação, agenda, pacotes e reservas | Baixa automática na aplicação (consumo −1, frasco aberto, reserva consumida, RNDS); estorno com descarte opcional; reserva de 7 dias pela agenda, rotina de hora em hora, liberação ao remarcar, faltar ou cancelar; pacote pelo direito à dose. |
| 22. Transferências | Pedido → em trânsito → recebida/divergência/resolvida, com conferência no destino e repasse entre CNPJs. |
| 24–25. Compras | Sugestão de compra por cobertura (30 dias, uso de 90 dias, agenda, pacotes, mínimo, pedidos e trânsito); pedido com alçada de aprovação. |
| 35–39. Inventário, perdas, frio, quarentena e recolhimento | Inventário cego aprovado por outra pessoa; conferência diária; perdas acima de 10 doses no dia viram pedido; equipamentos e leituras de temperatura; bloqueio manual, por excursão de temperatura e por recolhimento; rastreio dos pacientes por lote (auditado). |
| 40–43. Alertas e relatórios | 16 tipos de alerta calculados na leitura e as rotinas de aviso do M14; relatórios de movimento, validade, perdas e demanda de pacotes; aba "Vacinas e estoque" do painel gerencial. |

## Lacunas e erros encontrados

**Lacunas** (o que o pedido pede e não existe): painel do estoque com indicadores; classificação do estoque (seção 7);
cada dose numa só situação na tela (o "bloqueado" aparecia junto do vencido); faixas de validade e valor em risco;
origem e razão por lote; custo, preço e margem no estoque; ideal e máximo; previsão de ruptura; giro e produtos
parados; comparação entre unidades; sugestão de transferência; comparativo de fornecedores e cotação; simulador de
preço; curva ABC; leitor GS1; código do produto no fornecedor; assistente; relatórios programados.

**Erros** (situação em 08/12/2026: 1 a 5 corrigidos, cada um com o teste que falhava antes; 8 na tela da T-0075; 6 e 7
nas etapas 2 e 3):

1. O relatório de perdas mostra sempre 0 doses pendentes (procura `lot.id` nas linhas do pedido, gravadas como `lotId`).
   **Corrigido.**
2. O estorno de uma aplicação devolve a dose ao disponível mesmo com o lote em recolhimento. **Corrigido:** a dose fica
   no bloqueio do recolhimento (nem disponível, nem de volta ao frasco aberto); o estorno trava o número do lote.
3. A aplicação aceita o direito à dose "agendado", mas a guarda do banco (`m08_cns_do_vacinador`) só aceita "pendente"
   e "reservado": aplicar uma dose cuja reserva caiu é recusada pelo banco. **Corrigido** (migração
   `20261208130000_estoque_aplicacao_com_direito_agendado`; antes a aplicação dava erro 500).
4. O custo do lote nos relatórios, no painel e no repasse conta recebimentos estornados e ignora o custo do saldo inicial.
   **Corrigido nos relatórios e no painel** (`stock/lot-cost.ts`, a regra da central). O repasse entre CNPJs mantém a
   regra aceita no M10c (decisão 7 abaixo).
5. "Abaixo do mínimo" tem três definições (alertas, resumo e painel; o painel conta o reservado e usa o fuso do banco).
   **Corrigido:** o painel segue a regra dos alertas e do resumo, no dia da unidade.
6. Recusar um pedido de perda de lote vencido falha (a liberação do bloqueio é recusada pelo `stock_post`).
7. A sugestão de compra soma pacotes vencidos e agendamentos passados, não desconta o estorno de aplicação e conta
   lotes que vencem dentro da cobertura.
8. A página inicial ainda mostra "Disponível quando o módulo de Estoque de vacinas (M04) for implantado".

## Decisão (etapa 1)

1. **Central do estoque, só leitura**: `GET /stock/center` (indicadores, linhas unidade × vacina, consolidado por vacina,
   faixas de validade e comparação de unidades) e `GET /stock/center/lots` (lote a lote). Sem unidade, a central junta
   todas as unidades em que o usuário lê o estoque (`stock.read` em cada uma). Nada é gravado: os números saem do
   saldo, do razão, do trânsito, dos pedidos de compra, do custo dos recebimentos e do preço vigente, no instante.
2. **Cada dose física numa só situação**: lote vencido conta inteiro como vencido; nos outros, reservado, quarentena
   (= bloqueado, de qualquer origem) e disponível. A soma das quatro é sempre o físico. "Em trânsito" fica fora do
   físico (está no caminho, contado no destino).
3. **Classificação (seção 7)**, pela saída média diária do período (30, 90, 180 ou 365 dias; padrão 90): sem estoque
   (disponível 0); crítico (abaixo de metade do mínimo ou cobertura < 7 dias); baixo (abaixo do mínimo ou, sem mínimo,
   cobertura < 15 dias); excesso (acima do máximo ou, sem máximo, cobertura > 180 dias); saudável no resto. Marcas à
   parte: vence em até 30 dias, vencido, quarentena e sem movimentação (estoque sem saída no período). As regras ficam
   no contrato (`STOCK_CENTER_RULES`), iguais na API e na tela.
4. **Validade**: faixas sem sobreposição (vencido, 0–7, 8–15, 16–30, 31–60, 61–90, 91–180, mais de 180 dias) e **risco de
   vencer** pelo FEFO: com a saída média, quantas doses de cada lote não saem antes de vencer (os lotes que vencem antes
   são usados primeiro). Vencido não é "risco": é perda a registrar.
5. **Ruptura**: data em que o disponível acaba na saída média (em inteiros: disponível × dias do período ÷ saída).
6. **Mínimo, ideal e máximo** por unidade × vacina: ideal e máximo opcionais, com mínimo ≤ ideal ≤ máximo no contrato e
   no banco (migração `20261208120000_estoque_central_etapa1`, só colunas novas que aceitam vazio).
7. **Custos e margens** (seções 29–32):
   - custo do lote = média ponderada por dose dos recebimentos **não estornados** que o trouxeram (bonificação entra com
     custo 0, porque foi o custo real); sem recebimento, o custo informado no saldo inicial aprovado; sem nenhum dos dois,
     "sem custo" (contado à parte, nunca como zero);
   - custo médio da vacina = ponderado pelas doses de custo conhecido; último custo = o do recebimento mais recente na
     rede, sem bonificação;
   - preço = o vigente (o da unidade vale antes do da rede);
   - **margem bruta** = (preço − custo) ÷ preço; a **margem consolidada é ponderada pela receita** (lucro bruto ÷ venda),
     nunca a média das margens;
   - **margem de contribuição fica vazia** até existirem os tributos, as taxas e os custos variáveis cadastrados (etapa 3,
     decisão do proprietário): a central não inventa percentuais;
   - capital imobilizado = custo da quarentena, do vencido e das doses usáveis das vacinas sem saída no período.
8. **Permissão nova `stock.costs.read`** ("Ver custos, preços e margens do estoque", seção 46): Administrador, Gerente,
   Financeiro e Auditor; não Recepção, Caixa nem Aplicador. Sem ela em todas as unidades consultadas, a API devolve
   `money: null` e as quantidades continuam. Validação só no servidor.
9. **Tempo real (seção 48)**: a tela recarrega a central a cada 60 segundos e ao voltar à aba; sem canal de push (seria
   infraestrutura nova).
10. **Nada muda preço nem compra sozinho**: a central só lê; o preço continua sendo cadastrado pelo gestor e a compra
    continua passando pela alçada.

## Decisão (etapa 2: automação operacional, contratos 0.51.0)

O que já funcionava e continua como está: a baixa automática na aplicação, a reserva pela agenda (encaixe e pacote
incluídos), a recusa da NF-e repetida, a conferência do CNPJ do destinatário, o recebimento parcial (itens aceitos e
recusas na porta, inclusive por divergência), a conversão em doses pelo cadastro da apresentação, as transferências e o
inventário cego. A etapa 2 acrescenta:

1. **Leitor GS1** (`gs1.ts`, função pura igual na tela e na API). Lê o DataMatrix e o GS1-128 (com o separador GS ou
   os textos que os leitores usam no lugar dele), a forma com parênteses, o QR com o GS1 Digital Link e o EAN/GTIN
   simples. Campos: GTIN (01, com o dígito verificador), lote (10), validade (17; o dia "00" é o último do mês),
   fabricação (11), série (21) e registro ANVISA (713). Sem o separador, um lote que termina em "17AAMMDD" válido é
   separado da validade, com o aviso "confira". **A leitura é sugestão:** nada é recebido, aplicado, contado nem
   transferido só por ela.
   - `POST /stock/scan` (`stock.read` na unidade; o código vai no corpo, não na URL): a leitura, as apresentações com
     aquele GTIN e os lotes da unidade com aquele número (sem diferenciar maiúsculas nem espaços), cada um com físico,
     disponível, reservado, bloqueado e vencido, e os avisos: GTIN fora do cadastro, lote fora da unidade, lote vencido,
     lote bloqueado e **validade do código diferente da cadastrada** (erro de digitação no recebimento).
   - O campo recebe o leitor USB ou Bluetooth (que "digita"). No celular, a **foto** pela câmera do sistema
     (`capture="environment"`) é lida pelo `BarcodeDetector` do navegador (DataMatrix, QR, EAN, Code 128) quando ele
     existe (`detectProductCodes` na fachada). A câmera ao vivo continua bloqueada pela política do site
     (`Permissions-Policy: camera=()`): a foto não precisa dela. Nenhuma dependência nova.
   - Na tela: recebimento (confere lote e validade com a linha da nota), aplicação (escolhe o lote), inventário (acha o
     lote ou preenche o lote encontrado) e transferência (escolhe o lote).
2. **NF-e**: o leitor do XML passa a ler também o código do produto no fornecedor (`cProd`), o NCM e o CFOP (fora do
   formato, ficam vazios); o item do recebimento guarda `supplierCode`, `gtin`, `ncm` e `cfop` (colunas novas que aceitam
   vazio).
   Vários XML de uma vez: a tela põe os arquivos numa fila e cada nota vira o seu recebimento, com as mesmas regras.
3. **Código do produto no fornecedor** (`stock_supplier_codes`, único por fornecedor × código): a apresentação e a
   unidade comercial (caixa, frasco, dose; a conversão em doses continua vindo do cadastro da apresentação).
   - **Só uma pessoa vincula:** o vínculo nasce ou muda quando alguém com `stock.receive` lança o recebimento com o
     produto escolhido; a mudança de um vínculo existente fica na auditoria (`stock.supplier_code_changed`). Nunca pelo
     nome: o nome só gera sugestão.
   - `POST /stock/receipts/match` (`stock.receive` na unidade): para cada item da nota, a apresentação pelo código
     memorizado, depois pelo GTIN, depois pelo registro ANVISA, dizendo por qual; sem nenhum dos três, só sugestões pelo
     nome, que a pessoa confirma.
   - `GET /stock/supplier-codes` e `DELETE /stock/supplier-codes/:id` (`stock.catalog.manage`): ver e desfazer vínculos.
4. **Retenção na conferência**: cada lote recebido pode ficar retido com um motivo (embalagem danificada, dúvida com o
   fornecedor): as doses entram bloqueadas ("Retido na conferência", origem `manual`, liberado por quem tem
   `stock.block`). O recolhimento e a chegada fora da faixa continuam valendo antes.
5. **Central de reservas** (`GET /stock/reservations`, `stock.read` em cada unidade): as reservas ativas da agenda, com
   o horário e a situação do agendamento, a vacina, o lote e a validade, quando foi reservada e se a dose vem de pacote.
   - O nome do paciente só para quem tem `patients.read` na unidade; para os outros, vazio.
   - Avisos: horário já passou; agendamento que não está mais ativo; lote que vence antes do horário; lote com bloqueio;
     e **reservado sem dono** (a soma das reservas ativas de um lote na unidade diferente do reservado no saldo).
   - A central só lê. Remarcar, liberar ou trocar o lote continua na agenda (link para o agendamento).
6. **Saídas num lugar só** (`GET /stock/outflows`, `stock.read`): todo lançamento que tira doses do físico (aplicação,
   perda pelo motivo, ajuste do inventário, devolução ao fornecedor, transferência), com a data, quem lançou, o lote, as
   doses, o documento de origem e o custo (só com `stock.costs.read`). Totais por classe no período; os estornos de
   aplicação aparecem à parte (o uso líquido é aplicações − estornos). O paciente não aparece nas saídas.
7. **Erro 6 corrigido**: origem de bloqueio nova `expired` ("Vencido, aguardando descarte"), que termina só pelo
   descarte (perda com o bloqueio). Recusar um pedido de perda de lote vencido passa as doses do bloqueio da perda
   pendente para um bloqueio `expired` (ou do recolhimento, se houver), **sem passar pelo disponível**, pela função nova
   `stock_block_move` (SECURITY DEFINER: dois lançamentos, `unblock` e `block`, físico e saldo iguais). A regra "vencido
   nunca volta ao disponível" fica como estava.

## Decisão (etapa 3: inteligência comercial e financeira, contratos 0.53.0)

Pedido do proprietário em 09/12/2026 ("continue", depois do aviso de que as etapas 3 a 5 dependiam do OK). Tudo é
leitura e sugestão. Nenhuma compra, preço, transferência ou mínimo muda sem uma pessoa: as telas preenchem os
formulários de sempre (pedido de compra com alçada, pedido de transferência, mínimos, preços).

1. **Sugestão de compra corrigida (erro 7) e ampliada** (`GET /purchase-suggestions`, `purchases.write`):
   - **saída líquida:** consumo menos estorno de aplicação;
   - **agenda:** só os agendamentos de hoje em diante (no dia da unidade);
   - **pacotes:** só as doses pendentes ainda dentro do prazo de uso (`usable_until`);
   - **lotes:** só contam as doses que dá para usar antes de vencer (FEFO, `expiryRiskOf`).
   - **Sem contar duas vezes:** a demanda da cobertura é a maior entre a média (saída × dias) e o comprometido
     (agenda + pendentes). O comprometido é piso, não soma.
   - **Histórico:** saídas de 30, 60, 90 e 365 dias. Com menos de 90 dias, a média usa os dias que existem e o
     histórico curto é avisado. Sem saída, "sem histórico".
   - **Sazonalidade:** a saída do mesmo período no ano anterior, só quando há 1 ano de histórico; é informação, não
     entra na conta.
   - **Prazo de entrega real:** média dos dias entre a aprovação do pedido e o primeiro recebimento (último ano), por
     fornecedor e vacina.
   - **Fornecedor sugerido:** o do último recebimento (sem bonificação).
   - **Custo estimado** pelo último custo efetivo por dose (não é cotação).
   - **Ruptura:** data em que o usável acaba; risco quando a ruptura vem antes do prazo de entrega. Também a data
     recomendada para comprar (ruptura − prazo, nunca antes de hoje) e a cobertura depois da compra.
   - **Transferência primeiro:** as doses que outras unidades podem mandar (item 3) aparecem e saem da quantidade a
     comprar.
2. **Mínimo, ponto de reposição, ideal e máximo sugeridos** (`GET /stock/minimums/suggestions`, `stock.read`; aplicar
   continua no `PUT /stock/minimums`, `stock.settings.manage`):
   - **Entradas:** saída diária líquida dos últimos 90 dias (média μ e desvio σ) e prazo de entrega L (com desvio σL),
     do histórico ou informado na tela.
   - **Nível de serviço:** 90 %, 95 % (padrão) ou 99 % (z = 1,28; 1,65; 2,33).
   - **Fórmulas:**
     - estoque de segurança = z × √(L × σ² + μ² × σL²);
     - **mínimo sugerido** = ponto de reposição = μ × L + segurança;
     - **ideal** = segurança + μ × ciclo (30 dias);
     - **máximo** = ponto de reposição + μ × ciclo.
   - **Limite da validade:** o máximo não passa do que se usa antes de vencer (a validade média na chegada, menos 30
     dias).
   - **Sem sugestão** com menos de 30 dias de histórico ou menos de 5 dias com saída.
   - **Na tela:** a metodologia e os números de entrada. A agenda acima da média gera aviso. A capacidade da geladeira
     não está cadastrada (aviso). O cálculo é refeito a cada leitura.
3. **Sugestão de transferência** (`GET /stock/transfer-suggestions`, `stock.read` nas duas unidades):
   - **Necessidade:** por vacina e unidade, no horizonte (30 dias por padrão), a demanda (maior entre média e
     comprometido) mais o mínimo, contra o usável, o reservado e o que chega.
   - **Sobra:** só doses disponíveis (nunca reservadas nem bloqueadas). As doses que venceriam na origem antes do uso
     vêm primeiro.
   - **Lotes sugeridos:** FEFO, com mais de 2 dias de validade (regra do envio) e que o destino usa antes de vencer.
   - **Entre CNPJs:** marcado, com a regra do repasse e a NF-e. Só aparece se o repasse estiver habilitado.
   - **Na tela:** a compra evitada (doses × último custo, só com `stock.costs.read`). "Pedir transferência" abre o
     pedido de sempre, preenchido.
4. **Comparativo de fornecedores** (`GET /stock/supplier-comparison`, `stock.costs.read`; só recebimentos das unidades
   em que a pessoa tem a permissão). Por vacina e fornecedor:
   - custo efetivo por dose: último, menor, maior e médio ponderado (o custo do recebimento já soma frete, seguro,
     outras despesas, IPI e ICMS-ST e desconta o desconto);
   - evolução mensal do custo (12 meses) e o peso do frete;
   - prazo de entrega real e validade média na chegada;
   - prazo médio de pagamento (dos títulos do recebimento);
   - recusas na porta, variação de preço acima de 5 %, chegada fora da faixa, devoluções e bonificações.
   - **Sem nota única nem pesos inventados:** a tela mostra o melhor em cada critério.
   - **Aviso fixo:** "valores históricos dos recebimentos, não são cotações". Sem cadastro novo de fornecedor.
5. **Cotações** (tabelas novas `purchase_quotes`, `purchase_quote_items`, `purchase_quote_suppliers` — que guarda a
   resposta de cada fornecedor — e `purchase_quote_prices`; `purchases.write` na unidade; fechada, a cotação não muda,
   nem pelo banco):
   - **Pedir:** a partir da sugestão ou à mão (vacinas, embalagens e fornecedores), com o prazo para resposta.
   - **Exportar:** planilha CSV (abre no Excel) e versão para imprimir ou salvar em PDF. O envio pelos canais
     integrados fica para quando houver canal (decisão E3); hoje o arquivo é compartilhado à mão.
   - **Propostas:** registradas por fornecedor (preço por embalagem ou "não cotou", frete, prazo de entrega,
     condições de pagamento, validade da proposta), auditadas.
   - **Comparação e escolha:** total por fornecedor com o frete. Escolher o fornecedor de cada item gera o **rascunho
     do pedido de compra** (um por fornecedor), com os preços da proposta e a coluna nova `purchase_orders.quote_id`.
   - **O pedido segue a alçada de sempre:** fica pendente até o recebimento e não conta como estoque.
6. **Rentabilidade** (`GET /stock/profitability`, `stock.costs.read`):
   - **Parâmetros por CNPJ** (tabela nova `stock_margin_settings`, `sales.prices.manage` da rede):
     - a carga de tributos sobre a venda (%), informada pelo gestor ou pelo contador. A configuração fiscal aparece
       como referência; não é somada sozinha, porque a CBS e o IBS de 2026 são alíquotas de teste, compensadas, e a
       carga do regime (por exemplo, o DAS) não está lá;
     - as comissões (%) e os outros custos variáveis (%);
     - a meta e a margem mínima de contribuição (%).
   - **Contas:**
     - margem bruta = (preço − custo) ÷ preço;
     - markup = preço ÷ custo − 1;
     - margem de contribuição = preço − custo − tributos − taxa do cartão − comissões − outros variáveis.
     - Sem a carga de tributos cadastrada, a margem de contribuição fica vazia, com o motivo.
   - **Por vacina:** o potencial (preço vigente, custo médio e último custo, estoque, capital, receita e contribuição
     potenciais) e o realizado no período.
     - **Receita:** a venda confirmada líquida de desconto e de devolução; a dose de pacote pela parte alocada.
     - **CMV:** doses vendidas × custo médio.
     - **Taxa do cartão:** a real, dos títulos.
     - **Tributos, comissões e variáveis:** pelas alíquotas cadastradas, marcados como estimativa.
   - **Recortes:** consolidado (ponderado pela receita), unidade, fabricante, pacote, forma de pagamento e mês.
   - **Meta e alertas:**
     - quem ajuda ou atrapalha a meta;
     - o preço que atinge a meta, como sugestão; o preço muda só na tela de preços;
     - alertas de margem abaixo da mínima e de último custo que derruba a margem.
7. **Simulador de preço** (função pura `simulatePrice` no contrato, igual na tela e na API):
   - **Entradas:** custo, margem desejada, desconto, tributos, comissões, variáveis e a taxa do cartão (das regras
     cadastradas, por modalidade e parcelas).
   - **Conta:** preço = custo ÷ (1 − tributos − taxa − comissões − variáveis − margem).
   - **Saídas:**
     - preço mínimo (margem zero) e preço recomendado;
     - preços para PIX/dinheiro, débito, crédito e parcelado;
     - desconto máximo que mantém a margem mínima e margem resultante.
   - **Percentuais que somam 100 % ou mais:** "impossível com esses percentuais".
   - **Valores digitados:** quando não vêm do cadastro, a simulação diz que é estimativa.
8. **Curva ABC** (`GET /stock/abc`):
   - **Critérios:** faturamento, quantidade vendida, margem de contribuição, capital investido, valor de estoque e
     relevância operacional (doses aplicadas). Os critérios em dinheiro pedem `stock.costs.read`.
   - **Classes:** A até 80 % acumulado, B até 95 % e C o resto, com participação individual, acumulada e o Pareto.
   - **Filtros:** unidade e período.

## Decisão (etapa 4: gestão sanitária, contratos 0.54.0)

Pedido do proprietário em 09/12/2026 ("continue", depois do aviso de que as etapas 4 e 5 esperavam o OK), seções 10,
36 a 39 e os relatórios sanitários da seção 43. O que já funcionava continua: equipamentos e leituras de temperatura com
a faixa travada na primeira leitura, o bloqueio manual e o de qualidade, o recolhimento em toda a rede, a perda com
pedido acima de 10 doses, o rastreio das pessoas vacinadas por lote e o relatório de perdas. Princípio da etapa:
**bloquear é fácil e liberar é difícil**. Quem está no estoque bloqueia na hora; só o profissional autorizado
(`stock.quality.release`) libera, com avaliação técnica registrada; o sistema nunca decide sozinho que uma dose
continua boa (seção 38) e nunca descarta sozinho (seção 10).

1. **Quarentena automática do vencido** (seção 10): uma rotina de hora em hora (primeira passada 15 minutos depois de
   subir, como a conferência diária) põe num bloqueio `expired` as doses ainda livres ou reservadas de todo lote vencido
   no dia da unidade (a mesma regra do `stock_post`).
   - As reservas da agenda nesse lote saem e a agenda tenta outro lote pelo FEFO, como em qualquer bloqueio.
   - O bloqueio nasce sem autor (`created_by` vazio, "Sistema") e fica na auditoria (`stock.expired_quarantined`, só
     contagens).
   - **Pendência administrativa:** o bloqueio vencido aparece em "Aguardando descarte" até a perda ser registrada. O
     físico continua contado até lá. Nada é descartado pela rotina.
2. **Quarentena sanitária** (seção 38): a origem `quarantine` volta a ser usada, sempre com o motivo:
   - motivos: alteração de temperatura, suspeita de comprometimento, avaria, problema de transporte, divergência de
     recebimento, suspeita de irregularidade, determinação do responsável técnico e outro (com texto);
   - **quem bloqueia:** quem tem `stock.block` (ou `stock.quality.release`) na unidade (proteção imediata);
   - **quem libera:** só `stock.quality.release`, com a **avaliação técnica**: decisão (liberar ou descartar), doses,
     justificativa, a referência do documento que a sustenta (laudo, parecer do fabricante, estudo de estabilidade) e,
     se houver, o arquivo. A mesma avaliação passa a valer para as origens de qualidade que já existiam (temperatura na
     chegada e excursão de temperatura);
   - **liberar pela avaliação** lança o `unblock` no livro, e a avaliação guarda esse movimento (o banco exige). Lote
     vencido ou em recolhimento nunca é liberado (`stock.lot_expired`, `stock.lot_recalled`);
   - **descartar pela avaliação** registra a perda com o bloqueio (a regra de 10 doses continua);
   - **doses comprometidas** (§52): acima de 10 doses, o descarte vira pedido de perda e as doses ficam no próprio
     bloqueio até a decisão. Elas não se liberam, não se avaliam de novo e não entram em outra perda ou devolução: em
     todo bloqueio, o disponível é o que resta menos os pedidos pendentes que o apontam (`stock.insufficient_available`).
     Vale também para a liberação simples, a perda e a devolução ao fornecedor com bloqueio, que antes não conferiam;
   - a liberação simples (`POST /stock/blocks/:id/release`) e a perda direta com um bloqueio dessas origens respondem
     `stock.evaluation_required`;
   - a quarentena pode apontar o equipamento e a leitura que a causaram (para o relatório de ocorrências).
3. **Impacto do bloqueio** (seções 10 e 38): cada bloqueio guarda os itens de agendamento cujas reservas ele liberou
   (`stock_block_appointment_items`); se o item ganhou outra reserva depois da nova tentativa pelo FEFO é lido na hora
   (a reserva ativa de agora), nunca gravado. O detalhe do
   bloqueio mostra os agendamentos afetados (data, horário, situação, vacina, "reservado em outro lote" ou "sem dose").
   O nome da pessoa só aparece para quem tem `patients.read` na unidade. Vale para o bloqueio manual, a quarentena, o
   recolhimento e o vencido. Alerta novo: quarentena aguardando avaliação técnica.
4. **Rede de frio** (seção 37):
   - **cadastro do equipamento:** fabricante, modelo, número de série, capacidade (litros), localização, data de
     instalação, responsável técnico (texto), energia de reserva (nenhuma, nobreak, gerador, bateria, outra) e plano de
     contingência (texto). Todos opcionais;
   - **ocorrências do equipamento** (`cold_equipment_events`, só inclusão): manutenção, calibração, falha de energia,
     abertura de porta, transferência emergencial, verificação da bateria e outra ocorrência, com início, fim, descrição,
     próxima data (manutenção e calibração), certificado e arquivo. Alerta novo: calibração ou manutenção vencida;
   - **lote no equipamento** (`stock_lot_locations`, um por unidade × lote): nasce do equipamento informado no
     recebimento e muda por quem registra temperatura, com auditoria. Numa leitura fora da faixa, a tela oferece pôr em
     quarentena os lotes daquele equipamento, já marcados; a pessoa confirma;
   - **gráfico** das leituras do período (atual, mínima e máxima com a faixa);
   - **sem sensor, sem "tempo real":** a tela diz "registro manual" e a data e a hora da última medição. Sensores
     continuam na decisão 3 do proprietário.
5. **Perdas e descartes** (seção 36):
   - **motivos novos:** avaria, falha de conservação, falha de transporte, extravio, perda técnica e descarte autorizado
     (os de antes continuam). A divergência de inventário vem dos ajustes negativos do inventário aprovado (não é
     lançada como perda);
   - **rótulo da quebra:** `broken` passa de "Quebra ou avaria" a "Quebra". O código não muda, então as perdas antigas
     com esse motivo passam a aparecer como "Quebra" (não dá para separar, nelas, a quebra da avaria);
   - **destinação** (`stock_disposals`): cada perda física (não o extravio nem a divergência) fica "aguardando
     destinação" até entrar num registro de descarte da unidade: destino (coleta de resíduos de serviço de saúde por
     empresa licenciada, devolução ao fabricante ou fornecedor, entrega à vigilância sanitária, outro), empresa e CNPJ,
     número do manifesto ou certificado, data e arquivos. Uma perda entra em um descarte só. Cancelar um descarte pede
     `stock.adjust` e o motivo, e as perdas voltam a aguardar;
   - **central de perdas** (`GET /stock/losses/summary`): perdas do período por mês, ano, vacina, unidade, motivo e
     fornecedor (quando o lote tem recebimento; senão "não atribuível"), o valor pelo custo do lote (só com
     `stock.costs.read`) e o percentual (perdas ÷ (aplicações + perdas));
   - **compras:** a sugestão de compra mostra a perda por vencimento dos últimos 90 dias de cada vacina e avisa quando
     passa de 10 % do uso. É informação; a conta não muda sozinha.
6. **Arquivos** (`stock_attachments`): PDF, JPEG, PNG ou WebP de até 5 MB, conferidos pelo conteúdo (não pelo nome),
   guardados no banco como o logo da marca, presos a um descarte, uma avaliação técnica ou uma ocorrência do
   equipamento (até 5 por registro). Quem envia precisa da permissão de criar aquele registro; quem baixa, de
   `stock.read` na unidade (com o cabeçalho anti-CSRF). A resposta sai como anexo, nunca exibida pelo navegador. Na
   exportação completa da rede (M15) sai a linha do arquivo (nome, tipo, tamanho e SHA-256), não o conteúdo, como o
   logotipo da marca.
7. **Rastreabilidade** (seção 39, `GET /stock/lots/:id/trace`): o lote da compra ao destino, nas unidades em que a pessoa
   lê o estoque: fabricante, fornecedores e notas, recebimentos, unidades, transferências, físico, disponível,
   reservado, bloqueado, aplicado, perdido por motivo, descartado (com o destino), bloqueios com as avaliações e
   recolhimentos. As pessoas vacinadas (nome, data e profissional) só para quem tem `applications.read` na unidade, com
   auditoria (`stock.lot_traced`), até 2.000 por consulta.
8. **Recolhimento** (seção 39, `GET /stock/recalls/:id/report`): as unidades afetadas, as doses bloqueadas, os
   agendamentos que perderam a reserva e as aplicações anteriores, por unidade; a lista das pessoas (nome, telefone,
   data, profissional) só com `applications.read` e `patients.read` na unidade, com auditoria. É o relatório para o
   responsável técnico, para impressão. **O aviso automático aos pacientes não existe** enquanto o canal não for
   decidido (decisão 2): o contato é feito pela equipe.
9. **Relatórios sanitários** (seção 43), no catálogo de relatórios (categoria "Regulatório", com impressão e
   exportação): mapa de temperatura (equipamento × dia), ocorrências de conservação, quarentena (com a avaliação),
   descartes (com o destino) e perdas também por fornecedor.
10. **Fora desta etapa:** o inventário por equipamento (seção 35) depende do lote no equipamento e fica para depois;
    sensores (decisão 3); aviso aos pacientes por mensagem (decisão 2).

Migração `20261209180000_estoque_etapa4_gestao_sanitaria`, aditiva: 7 tabelas novas com RLS forçada
(`stock_block_evaluations`, `stock_block_appointment_items`, `cold_equipment_events`, `stock_lot_locations`,
`stock_disposals`, `stock_disposal_items`, `stock_attachments`), colunas novas que aceitam vazio em `cold_equipments` e
`stock_blocks`, e o CHECK dos motivos de perda ampliado. Nenhum saldo muda na migração; a primeira passada da rotina do
vencido (`StockExpiryService`) muda o bloqueado (não o físico), e a conciliação confere isso.

## Decisão (etapa 5: inteligência gerencial, contratos 0.55.0)

Pedido do proprietário em 12/12/2026 ("Sim, começar a etapa 5"), seções 40, 41, 43 (relatórios programados), 47 e 51.
Escopo combinado com a sessão principal: **automações, relatórios programados e auditoria final**. Os gráficos (seção 44)
e o assistente (seção 45) entraram depois, aprovados no mesmo dia ("1 e 2, pode incluir os dois"; item 5). Princípio da etapa:
**a automação avisa, conta e guarda; quem decide é uma pessoa**. Nenhuma rotina movimenta estoque, compra, muda preço
ou descarta. Nada sai do servidor: sem e-mail, WhatsApp, SMS, agendador externo ou pacote novo (o canal dos relatórios
é a decisão 6 do proprietário). Tudo vem dos dados do sistema.

1. **Central de alertas com regras** (seção 40):
   - **Quatro prioridades:** crítico, alto, médio e informativo (`priority`). A gravidade antiga (`severity`) continua
     nos contratos e passa a ser derivada da prioridade (crítico → crítico, alto e médio → aviso, informativo →
     informativo), para a central de avisos (M14) não mudar.
   - **Nove tipos novos**, calculados na leitura como os outros: estoque zerado, previsão de ruptura (no horizonte da
     regra, 7 dias por padrão, pela mesma conta da etapa 3), estoque acima do máximo, pacotes sem cobertura (doses de
     pacote pendentes que o usável, o que chega e os pedidos não cobrem depois da agenda), compra atrasada (pedido a
     receber com a data prevista vencida no dia da unidade), aumento do custo de compra (o último recebimento acima da
     média dos anteriores pelo percentual da regra; só com `stock.costs.read`), margem abaixo da meta (só quando o CNPJ
     tem meta e só com `stock.costs.read`), produto sem movimentação (saldo sem saída há N dias, 90 por padrão) e
     reservas inconsistentes (`appointment_reservation_divergences()`, que antes só ia para o log).
   - **Sem duplicata:** cada alerta tem uma chave (tipo, unidade e registro); a lista guarda um só por chave.
   - **Regras configuráveis** (`stock_alert_rules`, rede): ligar ou desligar, a prioridade e o limite (dias ou
     percentual) dos tipos que têm limite. Quem muda: `stock.settings.manage`, com auditoria.
     - **Travados** (não desligam nem baixam de crítico): vencido com saldo, recolhimento, temperatura fora da faixa,
       quarentena aguardando avaliação, divergência do razão e reservas inconsistentes.
     - Os tipos que já têm o interruptor na central de avisos (conferência do dia, inventário atrasado, frasco aberto)
       continuam lá; a tela das regras mostra o link.
   - Cada alerta leva à tela que resolve (como na etapa 1).
2. **Rotinas automáticas com registro** (seção 41): um serviço da API (como as rotinas das etapas anteriores, sem
   agendador externo) roda a cada 15 minutos e executa o que estiver devido em cada rede:
   - **Diárias** (a partir das 6h no fuso da primeira unidade da rede): vencimentos, estoque crítico, reservas,
     agendamentos futuros, previsão de ruptura, sugestões de transferência, sugestões de compra e a conferência de
     integridade do estoque;
   - **Semanal** (segunda-feira, a partir das 6h): o retrato do estoque no começo da semana (chave ISO, `2026-W51`);
   - **Mensais** (dia 1, o mês anterior): relatórios de perdas, de rentabilidade e de fornecedores.
   - **Registro de cada execução** (`stock_routine_runs`): período, tentativa, situação (rodando, concluída, falhou),
     início, fim, o código do erro (nunca dado pessoal) e o resumo só com contagens por unidade.
   - **Falha:** nova tentativa automática em 15 min, 1 h e 4 h (três no máximo); depois, "Reprocessar" na tela
     (`stock.settings.manage`, auditado). Uma execução concluída por período, no máximo (índice único).
   - As telas continuam calculando na hora (previsão, sugestões, alertas). A rotina guarda o retrato do dia, que alimenta
     o **resumo gerencial diário** ("Estoque Saúde Livre: 5 vacinas com estoque crítico, 18 doses vencem em 30 dias, 3
     compras recomendadas e 2 transferências pendentes"), filtrado pelas unidades que a pessoa lê.
3. **Relatórios programados** (seções 41 e 43): a rotina semanal ou mensal grava o relatório pronto
   (`stock_scheduled_reports`, um por tipo e período, só INSERT, sem dado de paciente). A pessoa vê na tela, imprime
   (PDF pelo navegador) ou baixa em CSV (abre no Excel), como os relatórios do M12. As colunas de custo só aparecem com
   `stock.costs.read`; rentabilidade e fornecedores, só com essa permissão. Baixar usa `reports.export` e fica na
   auditoria. Excel nativo (.xlsx) pediria um pacote novo: fica para decisão.
4. **Auditoria final** (seções 47 e 51):
   - **Histórico das movimentações** com data e hora, unidade, tipo, vacina, lote, quantidades, **saldo anterior e
     posterior** (soma do razão por unidade e lote até o movimento, na ordem `recorded_at, id`; exata porque o saldo é a
     soma do razão, conferida todo dia), documento ligado (nota, transferência, inventário, bloqueio, pedido, descarte ou
     aplicação, sem o nome da pessoa vacinada), justificativa, quem registrou ("Sistema" nas rotinas), quem autorizou
     (pedido, inventário ou avaliação técnica) e o estorno nos dois sentidos. Leitura com `stock.read` na unidade; baixar
     em CSV com `reports.export`, auditado. O `stock_post` e o razão não mudam.
   - **Conferência de integridade diária** (uma das rotinas): divergências do razão, reservado × reservas da agenda,
     bloqueado × bloqueios abertos e lotes vencidos com dose livre, em contagens. Diferente de zero vira alerta crítico.
   - **Testes do pedido** (seção 51): o relatório da etapa traz a matriz item a item com o teste automatizado que cobre
     cada um; o que faltar ganha teste nesta etapa.

5. **Gráficos gerenciais e assistente sem IA** (seções 44 e 45; aprovados em 12/12/2026, com condições):
   - **Gráficos** (`GET /stock/insights`, `stock.read`; tela `/estoque/graficos`, T-0085): entradas e saídas por mês (o
     razão), físico, valor e custo médio no fim de cada mês (custo do lote, a mesma conta da central), preço médio de
     aquisição (recebimentos não estornados, sem bonificação), vendas por mês (só com `sales.read`) e a previsão de saída
     e de compra para 30 dias (a mesma conta da sugestão de compra, `purchaseNeeds`), sempre com a palavra estimativa, a
     janela e o método. Margens, curva ABC, perdas, validade, unidades e fornecedores reaproveitam as rotas das etapas 1
     a 4. Cada gráfico tem a tabela, o rótulo para leitor de tela e o clique para o detalhe; nenhum pacote novo
     (`recharts`, como na etapa 4). Os valores de custo só vêm quando todas as unidades da consulta têm
     `stock.costs.read` (`financial`).
   - **Assistente sem IA** (`GET /stock/assistant/:question`, `stock.read`; as seis de custo, `stock.costs.read`; tela
     `/estoque/assistente`, T-0085): as 14 perguntas da seção 45 numa lista fechada (`STOCK_ASSISTANT_QUESTIONS`), sem
     texto livre. Cada resposta é uma conta feita no servidor, pelas regras das telas de origem (sugestão de compra,
     previsão, central, rentabilidade, comparativo, alertas), com a fonte, o método, o período, as unidades, até 20
     linhas e o link da tela de origem. Nada vai a um provedor; nenhum nome de paciente; nenhuma ação. A pergunta livre
     com IA continua sendo a decisão 4; a tela diz isso sem botão nem promessa.

Migração `20261212100000_estoque_etapa5_inteligencia_gerencial`, aditiva: três tabelas novas com RLS forçada
(`stock_alert_rules`, `stock_routine_runs`, `stock_scheduled_reports`). O histórico usa o índice do razão que já
existe (unidade, lote e data). Nenhum saldo muda; a conciliação antes e depois confere os mesmos totais.

## Decisão (cadastro pendente no saldo inicial, contratos 0.57.0, 14/12/2026)

**Por quê:** a planilha da Ponta Verde (MCZ-02) traz doses sem a apresentação (fabricante, nome comercial, registro
ANVISA e fatores) e, em parte, sem lote e validade. O lote e a validade não se inventam (RNDS/SI-PNI e o bloqueio do
vencido dependem deles), e o catálogo da rede ainda não tem nenhuma apresentação. O proprietário escolheu lançar essas
doses como **cadastro pendente**, com um alerta até completar.

**Como fica:**
1. **Onde as doses ficam.** O razão do estoque é por lote, e o lote exige apresentação, número e validade. As doses
   pendentes **não viram lote** (nada de apresentação, lote ou data de mentira): ficam num registro próprio,
   `stock_pending_items` (unidade, vacina, a descrição de origem, o código do sistema antigo, o lote e a validade quando
   se sabem, o custo por dose quando se sabe e as doses), com um razão só de INSERT, `stock_pending_movements`
   (`opening`, `completion` e `inventory`). As doses restantes do registro só mudam por esse razão (gatilho), nunca
   abaixo de zero.
2. **Físico e valor sem uso.** As doses pendentes somam no físico e no valor a custo da unidade (central do estoque,
   indicadores e o investido em estoque do assistente), numa coluna própria, "Cadastro pendente", fora do disponível.
   Como não são lote, não podem ser reservadas, aplicadas, vendidas, transferidas nem devolvidas, e nada vai à RNDS.
   Os relatórios por lote e por movimento continuam só com os lotes; o pendente aparece ali depois de completado.
3. **Lançar.** O saldo inicial (`POST /stock/openings`) aceita, além das linhas completas, as linhas pendentes
   (`pendingLines`: vacina, descrição de origem, código antigo, lote e validade opcionais, doses e custo opcional). Vale
   a mesma regra do saldo inicial: outra pessoa com `stock.adjust` aprova, e só na implantação (decisão 17). O razão do
   pendente não é movimento de lote, então lançar linhas pendentes não fecha a implantação para as linhas completas.
4. **Alerta.** "Cadastro pendente" (`registration_pending`), crítico e travado como a quarentena, por unidade e vacina,
   enquanto houver doses pendentes. Conta no resumo do dia e aparece no aviso da tela de saldo inicial.
5. **Completar.** `POST /stock/pending-items/:id/completion` (`stock.receive`) pede, para outra pessoa com
   `stock.adjust` aprovar, o lote real de uma parte ou de todas as doses: apresentação **da mesma vacina** (já
   cadastrada no catálogo), lote, validade e doses. Na aprovação, na mesma transação e com auditoria:
   - o lote é criado (ou reaproveitado, com a mesma validade), com a trava do número do lote e o recolhimento ativo
     bloqueando as doses, como no saldo inicial;
   - a entrada no lote é um lançamento de **saldo inicial** (`opening`, com o pedido) e a saída do pendente, um
     `completion` com o lote; o físico da unidade não muda;
   - validade já passada no dia da unidade: as doses entram bloqueadas como vencidas;
   - o custo por dose do pendente vira o custo do lote (a mesma regra do saldo inicial no `LOT_COST_SQL` e na central).
   Um pedido de completar por registro de cada vez; o que sobrar continua pendente.
6. **Inventário.** A contagem (`PUT /stock/inventories/:id/counts`) também aceita o registro pendente
   (`pendingItemId`), numa tabela à parte (`stock_inventory_pending_counts`). Na aprovação, a diferença acerta o
   pendente pelo razão dele (`inventory`); contar zero encerra o pendente sem lote.
7. **Rotinas.** A quarentena do vencido trabalha nos lotes e ignora o pendente; o alerta continua até completar. A
   conferência do razão (`ledger_divergence`) também compara as doses restantes de cada pendente com a soma do razão dele.

Migração `20261214100000_estoque_cadastro_pendente`, aditiva: três tabelas com RLS forçada, as colunas
`stock_requests.pending_item_id` e `stock_requests.pending_lines`, e o tipo de pedido `pending_completion` no CHECK.
Nenhum saldo de lote muda; a conciliação antes e depois confere os mesmos totais.

## Adendo (15/12/2026): o saldo inicial na implantação

**Contexto.** O saldo inicial da Ponta Verde (19 linhas pendentes, 207 doses) foi lançado em 15/12 pelo administrador
da rede e ficou parado: ele era o único usuário da rede, e quem pede não decide o próprio pedido (controle duplo,
decisão 17 da Etapa 4), nem na API nem no CHECK `stock_requests_decision_check` do banco. O proprietário decidiu:
"ESTAMOS EM IMPLANTACAO NAO PRECISA DE APROVACAO NESTE MOMENTO CADASTRE".

**Decisão.** Quem pediu decide o próprio pedido só quando tudo isto vale (`apps/api/src/modules/stock/stock-onboarding.ts`):
1. o pedido é o saldo inicial (`opening`) ou o completar do cadastro pendente dele (`pending_completion`);
2. quem pediu é o administrador da rede (vínculo de rede com `admin.users.manage` e `admin.roles.manage`);
3. nenhum outro usuário ativo pode aprovar o estoque da unidade (`stock.adjust` num vínculo de rede ou da unidade).

- **Acaba sozinha:** quando a rede cadastra outra pessoa que aprova o estoque da unidade (o gerente, por exemplo), o
  controle duplo volta para esses pedidos também, sem configuração.
- **O resto não muda:** perda, estorno de entrada, devolução, correção de validade, inventário e cadeia de frio
  continuam sempre com outra pessoa.
- **Rastro:** a auditoria da decisão marca `selfApproval: 'implantacao'`. A fila "aguardando minha decisão" e o
  `canDecide` do pedido seguem a mesma regra, e a tela de Aprovações não muda.
- **Banco:** a migração `20261215150000_estoque_saldo_inicial_implantacao` troca o CHECK
  `stock_requests_decision_check` para aceitar `decided_by = requested_by` só nesses dois tipos. Nenhum dado muda.

**Testes.** `apps/api/test/supplies/stock-pending.e2e.test.ts`, caso "implantação". Com o gerente ativo, a regra de
sempre (403 `stock.self_approval`). Com o gerente desativado, o administrador aprova o saldo inicial e o completar, e a
auditoria fica marcada. Com o gerente de volta, a exceção acaba.

## Adendo (20/12/2026): zerar o saldo inicial na implantação

**Contexto.** O saldo da Ponta Verde (19 registros pendentes, 207 doses) é fictício. A contagem com zero foi enviada em
19/12 pelo administrador da rede e ficou esperando a outra administradora, porque quem conta não aprova. O proprietário
decidiu: "zere o estoque da ponta verde uma vez que o estoque é ficticio e nao precisa de aprovacao da Carolina".

**Decisão.** Quem contou aprova o próprio inventário só quando tudo isto vale:
1. quem aprova é o administrador da rede (vínculo de rede com `admin.users.manage` e `admin.roles.manage`);
2. é um inventário completo, só com cadastros pendentes, e todos contados com zero (nenhum lote real na contagem);
3. a unidade ainda está na implantação: nenhum movimento de lote além do saldo inicial (a regra da decisão 17).

- **Diferença do adendo de 15/12:** aqui vale mesmo com outra pessoa que aprova o estoque. Para as doses voltarem, é
  preciso um saldo inicial novo, que segue a regra dele.
- **Acaba sozinha:** no primeiro movimento de lote da unidade (entrada, aplicação, perda, transferência).
- **O resto não muda:** contagem com alguma dose, com lote real ou feita por quem não administra a rede continua com
  outra pessoa, e cancelar a contagem enviada também.
- **O que a pessoa vê:** na contagem enviada que cumpre a regra, o esperado e a diferença aparecem antes do botão
  "Aprovar inventário". Enquanto a contagem está aberta, ela continua cega.
- **Banco:** a migração `20261220150000_estoque_zerar_implantacao` cria `stock_inventory_zeroes_onboarding`, que a guarda
  `stock_inventories_guard` e a API consultam (condições 2 e 3). A condição 1 é da API. Nenhum dado muda na migração.
- **Rastro:** a auditoria marca `selfApproval: 'implantacao'`, e o razão do pendente guarda a saída de cada registro.
- **Contábil:** o cadastro pendente não entra no diário. Zerar não lança perda na DRE.

**Testes.** `apps/api/test/supplies/stock-pending.e2e.test.ts`, os dois casos "implantação" do inventário: zerar com o
gerente ativo, e as recusas (contagem parcial, na API e direto no banco; quem não administra a rede; lote real na
contagem; unidade com outro movimento).

## O que pede decisão do proprietário

1. **Consulta automática das NF-e na SEFAZ (DF-e, seção 15)**: exige o certificado digital A1 de cada CNPJ instalado no
   servidor. Sem ele, a entrada continua pelo XML, pela DANFE ou pela foto.
2. **WhatsApp (decisão E3)** para alertas e cotações a fornecedores.
3. **Sensores de temperatura (seção 37)**: equipamento e contrato; hoje as leituras são registradas na tela.
4. **Assistente inteligente (seção 45)**: a IA está desligada no ar (M14-3); ligar envolve custo e envio de dados a um
   provedor.
5. **Tributos, taxas e custos variáveis** de cada CNPJ (seções 30–32) para a margem de contribuição e o simulador de
   preços, e as metas de margem.
6. **Relatórios programados por e-mail (seção 41)** e integração contábil (seção 42): canal de envio e o formato do
   contador.
7. **Custo do repasse entre CNPJs (M10c)**: o repasse usa a média de todos os recebimentos do lote (também os estornados)
   e põe o saldo inicial a zero, como aceito no M10c. Alinhar com a regra da central muda o valor dos repasses futuros.

## Plano das etapas

| Etapa | Entrega |
|---|---|
| 1 — Estrutura essencial | Central do estoque (API e tela nova do Codex, T-0075): painel com indicadores clicáveis, estoque atual por unidade e consolidado, classificação, lotes e vencimentos com risco e origem, mínimo/ideal/máximo, permissões de custo, recarga automática; correção dos erros 1 a 5 e 8. |
| 2 — Automação operacional | Leitor GS1 (GTIN, lote e validade do código do frasco) no recebimento e na aplicação; código do produto no fornecedor; central de reservas; saídas num lugar só; erro 6. |
| 3 — Inteligência comercial e financeira | Sugestão de transferência entre unidades; mínimo sugerido pelo consumo; correção da sugestão de compra (erro 7) e prazo de entrega; comparativo de fornecedores e cotação registrada; margem de contribuição, simulador de preços e curva ABC (com a decisão 5). |
| 4 — Gestão sanitária | Quarentena automática do vencido, descartes com destino e comprovante, relatórios sanitários, recolhimento com aviso aos pacientes (com a decisão 2). |
| 5 — Inteligência gerencial | Central de alertas com regras configuráveis, rotinas com registro, relatórios programados guardados no sistema (o envio é a decisão 6), gráficos, assistente sem IA com lista fechada (a pergunta livre é a decisão 4), auditoria final e testes completos (T-0083 a T-0085). |

Cada etapa preserva as anteriores e passa pela CI completa (API, contratos, E2E) antes de ir para `develop`.

## Consequências

- Contratos 0.50.0 (`stock-center.ts`; `StockMinimum` com `idealDoses` e `maxDoses`); OpenAPI regenerado.
- Consulta pesada só na leitura: sem tabela nova, sem gatilho, sem cópia de saldo. Se a rede crescer a ponto de a
  central pesar, a saída do período vira uma visão materializada (decisão futura, com medição).
- Nenhum saldo muda com esta etapa: a conciliação antes e depois é a própria `stock_ledger_divergences()` vazia e os
  totais de físico, reservado e bloqueado por unidade iguais antes e depois da migração.
