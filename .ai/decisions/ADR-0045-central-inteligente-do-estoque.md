# ADR-0045 — Central inteligente do estoque de vacinas

- **Situação:** aceita (08/12/2026). A etapa 1 está pronta e no `develop` (relatório em
  `.ai/reports/estoque-etapa1-relatorio.md`). As etapas 2 a 5 estão no plano abaixo.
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
| 5 — Inteligência gerencial | Central de alertas com regras configuráveis, relatórios programados (decisão 6), gráficos, assistente (decisão 4), auditoria final e testes completos. |

Cada etapa preserva as anteriores e passa pela CI completa (API, contratos, E2E) antes de ir para `develop`.

## Consequências

- Contratos 0.50.0 (`stock-center.ts`; `StockMinimum` com `idealDoses` e `maxDoses`); OpenAPI regenerado.
- Consulta pesada só na leitura: sem tabela nova, sem gatilho, sem cópia de saldo. Se a rede crescer a ponto de a
  central pesar, a saída do período vira uma visão materializada (decisão futura, com medição).
- Nenhum saldo muda com esta etapa: a conciliação antes e depois é a própria `stock_ledger_divergences()` vazia e os
  totais de físico, reservado e bloqueado por unidade iguais antes e depois da migração.
