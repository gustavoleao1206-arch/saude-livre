# Suprimentos e estoque — mock em memória (T-0008 / T-0009)

Desde a C-11 as fachadas (`features/{catalog,suppliers,purchases}/data.ts` e `features/stock/{data,cold-chain-data}.ts`) falam com a API real. Estes módulos são a API fictícia em memória com as mesmas regras, usada pelos testes de componente (`src/test/setup.ts` troca as fachadas por eles) e, por HTTP, pelos E2E com mocks (`e2e/support/fake-supplies-api.ts`, uma massa por contexto do navegador). Dados são inteiramente sintéticos. Uma loja por `session.tenant.id`, compartilhada pelos perfis no mesmo contexto JavaScript. Navegação pelo Next preserva a loja; recarregar a página, abrir outra aba ou reiniciar o processo restaura as sementes. Nenhum dado é colocado em storage, URL ou console.

## Sementes

- Quatro vacinas, uma desativada; seis apresentações (uma multidose, uma travada pelo uso nos pedidos e uma desativada).
- Quatro fornecedores ativos, com CNPJ, razão social, nome fantasia e contato comercial.
- Oito pedidos, um por situação do contrato. O pedido 2 foi submetido pelo Gerente (Bruno Modelo): Administrador e Financeiro podem aprová-lo; o pedido 5 tem 40 de 100 doses recebidas.
- Gerente: R$ 20.000,00. Financeiro e Administrador: sem limite. A atualização substitui a tabela inteira; papéis omitidos ficam sem alçada.

## Regras

Validação de entrada/saída pelos contratos 0.13.1; cópias nas respostas; tenant e unidades visíveis; permissão de rede para catálogo, fornecedores e alçadas; versões nas alterações; nome de vacina normalizado sem acentos/caixa e com dígitos (`normalizeCatalogName`); GTIN e CNPJ únicos; validação conjunta da faixa e multidose inclusive em PATCH parcial; fatores travados após primeiro pedido; vacina/apresentação/fornecedor inativos; 1–50 itens sem repetição; dinheiro em texto, cálculos com BigInt e `lineTotalCents`; transições do contrato, motivos obrigatórios; autores, editores e todos os submetedores não aprovam; maior alçada entre vínculos aplicáveis; ações e fila calculadas para o usuário; aviso somente em pedido submetido que cabe na alçada com valor, quando a soma em 30 dias de submetidos, aprovados, enviados, parcialmente recebidos, recebidos e encerrados do mesmo fornecedor/unidade passa dessa alçada. Rejeição exige permissão e não autoria, sem exigir alçada. Submissão e aprovação revalidam fornecedor; edição só o revalida quando muda. Submissão não revalida apresentações.

Criação de pedido exige `purchases.write` na unidade ativa (`access.forbidden` se ausente); com essa permissão, unidade do corpo sem escrita retorna `validation_failed` em `unitId`. Busca por nome comercial, fabricante, razão social e nome fantasia ignora caixa, mas preserva acentos; nome de vacina continua usando `normalizeCatalogName`.

Lista de fornecedores usa `SupplierListItem`, sem contato. Edições sem mudança retornam `validation_failed` no caminho vazio; situação idêntica e primeiro uso da apresentação não incrementam versão. `editorIds` exclui o criador, cresce na edição de outra pessoa e na rejeição com quem havia submetido; submeter não o altera. Datas/filtros usam o fuso da unidade ativa.

`SessionContext` não expõe IDs de papéis/vínculos. O mock associa explicitamente os IDs sintéticos de usuário aos papéis (não usa `roleLabel` ou permissões para adivinhar papel). `suppliesMockControls.memberships[userId]` permite simular múltiplos vínculos e unidades. Usuários desconhecidos não têm alçada configurada. O backend real calcula estes vínculos; a interface só consome `allowedActions` e `approvalBlockedBy`.

## Testes

- `suppliesMockControls.latencyMs`: latência por verificação de permissão (padrão 150 ms; testes usam 0).
- `suppliesMockControls.now`: relógio ISO opcional para testes de data.
- `suppliesMockControls.memberships`: vínculos sintéticos explícitos para testar alçada e maior limite.
- `resetSuppliesStore()`: limpa todas as lojas, vínculos de teste e relógio. Não muda a latência escolhida.
- `getSuppliesStore(session)` e `supplyId(n)`: inspeção e sementes determinísticas exclusivamente para testes. Telas não importam a loja.

Os E2E alternam perfis por cookie e navegação RSC, preservando a memória. Uma navegação completa reinicia o mock.

## Estoque e cadeia de frio — T-0009, rodada 2

`stock.ts` implementa a fachada de estoque; `stock-state.ts` concentra sementes, livro-razão e transações; `stock-receipts.ts` valida e lança recebimentos; `cold-chain.ts` mantém equipamentos e leituras na mesma loja por tenant. As telas importam somente as fachadas.

### Sementes de estoque

Na primeira consulta são criados lotes com 20, 45 e 80 dias para vencer, um vencido com saldo e lotes com recolhimento, excursão e perda pendente. O recolhimento retém todas as 100 doses do lote; a excursão e a perda retêm 20 doses cada. Há dois recebimentos (um com pedido enviado e outro sem pedido), mínimos por vacina, saldo e inventário aberto em outra unidade, duas câmaras (uma com leitura fora da faixa e outra sem leitura, atrasada). Datas relativas usam o relógio configurável. Os recebimentos históricos são semeados com o cadastro ativo naquele momento: desativar o fornecedor/apresentação antes de visitar o estoque não impede carregar o histórico.

### Regras do livro-razão

- `post` é o único escritor dos movimentos e do saldo restante de cada bloqueio. Valida `STOCK_MOVEMENT_SIGNS`, doses não negativas, `reserved + blocked <= onHand` e referência do bloqueio. Saldo é calculado somando os três deltas; não existe saldo editável separado. Vencidos não reservam, não são consumidos nem liberados.
- Mutações de estoque executam uma transação síncrona depois da autorização: uma falha restaura estoque, itens dos pedidos e apresentações. Respostas são cópias validadas pelo contrato.
- Recebimento valida chave, CNPJs, total (tolerância de cinco centavos, dispensada com recusas), conversão, lotes, fabricação/validade, confirmação abaixo de 30 dias, bonificação, justificativa sem pedido, equipamento da unidade e saldo do item de compra. Custos usam BigInt e funções de `@sl/contracts`; preços são textos decimais. Novos recebimentos têm `quarantine: false`; chegada fora da faixa e recolhimento criam bloqueios identificados. A quarentena dos recebimentos e bloqueios históricos continua preservada.
- `receiptOptions({ unitId, issuerCnpj })` exige `stock.receive` na unidade; erros apontam `unitId` ou `issuerCnpj`. Não depende das fachadas de fornecedores/compras. Retorna somente dados mínimos do fornecedor (sem contato), ou nulo, e itens pendentes dos pedidos aprovados/enviados/parciais do fornecedor e unidade. Inativo não traz itens. A projeção `receivedDoses` dos pedidos é incrementada no recebimento e descontada no estorno aprovado; opções e tela de compras compartilham essa projeção, inclusive os saldos históricos da T-0008.
- Estorno, devolução, saldo inicial, correção de validade e perda acima do limite passam por outra pessoa com `stock.adjust`. Pedidos decididos não mudam; estorno revalida disponível e bloqueios do próprio recebimento, lança novos movimentos e libera a chave. Sem `suppliers.read`, devolução exige recebimento e usa o fornecedor dele. Com leitura de fornecedores, admite seleção pela listagem.
- Perdas somam perdas/devoluções/estornos já lançados no lote, unidade e dia civil da unidade. Acima de dez doses, retêm doses até decisão; descarte/liberação respeitam a permissão da origem. Recolhimento compara fabricante sem diferenciar caixa, alcança unidades e entradas futuras e preserva reservas. Nenhum bloqueio do lote pode ser liberado enquanto o recolhimento estiver ativo (`stock.lot_recalled`); perdas rejeitadas e sobras do inventário ficam em novos bloqueios do recolhimento. Encerramento libera esses bloqueios e mantém vencidos retidos. Segundo recolhimento ativo do mesmo número aponta `validation_failed` em `lotNumber`.
- Inventário tem um aberto/submetido por unidade. Contagem captura físico no instante; esperado/diferença são nulos enquanto aberto e continuam ocultos de quem contou. Todos os contadores anteriores permanecem impedidos de aprovar, mesmo após recontagem. Aprovação lança a diferença capturada, sem contar movimentos posteriores duas vezes. Lotes encontrados só entram no saldo na aprovação. Submissão parcial aceita lotes não contados e só ajusta os contados; `uncountedLots` é zero fora do estado aberto. Cancelamento aberto/submetido aceita `stock.count` ou `stock.adjust`, inclusive de quem contou.
- Mínimos substituem a tabela inteira e usam disponível. A reconciliação dos bloqueios com o razão produz alerta crítico de divergência. Alertas têm gravidade textual, entidade e permissão: pedidos de estoque só para quem ajusta e não é solicitante; compras só para quem aprova e não criou, editou ou submeteu. Recebimentos sem pedido alertam por sete dias; preço acima do pedido, por trinta dias.
- Equipamentos travam faixa na primeira leitura. Leitura registra faixa histórica, atual/mínima/máxima, janela de 24 h e fora da faixa. Correções preservam a original e ligam ambas. Atraso é ausência de leitura nas últimas 12 h, provisório até definição técnica dos horários.

### Verificação e limites

As respostas de recebimentos, movimentos, bloqueios, pedidos e inventários resolvem o lote pela fonte canônica `db.lots`, incluindo correções de validade. Operações exigem permissão na sessão ativa (`access.forbidden`); unidade do corpo/filtro sem a permissão aponta `validation_failed` em `unitId`.

`tests/stock/round3.test.ts` cobre permissões locais/de rede, inventário parcial e cancelamento, alertas, recolhimentos e validade em todas as projeções. `tests/stock/domain.test.ts` confere regras e, após cada caso, reconcilia razão/saldo/bloqueios e sinais. `options.test.ts` cobre contratos 0.4.3, parcial/estorno e Aplicador; `cold-chain.test.ts` cobre janela, trava, faixa, correção e permissões; `screens.test.tsx` cobre as 13 telas com/sem acesso, XML sintético, mensagens por campo, contagem cega e operações. `e2e/stock.spec.ts` contém recebimento de dois lotes, perda/aprovação entre perfis, bloqueio/liberação, inventário e excursão; axe nos dois temas e em 375/768/1440 px, com espera das animações e `toPass`.

Não há XML persistido ou enviado: o arquivo é lido localmente pelo leitor do Claude e apenas o formulário tipado vai à fachada. Não há dados reais, rede, dependências adicionais ou alteração das permissões dos papéis. As autorizações do mock são uma simulação; a API real é responsável pela segurança, isolamento, idempotência e concorrência entre processos. Os testes de navegador dependem de conseguir abrir a porta local; ver o relatório T-0009 para o resultado efetivamente executado.

## Inteligência comercial e financeira — ADR-0045, etapa 3 (0.53.0)

`stock-intelligence.ts` responde, na fachada do estoque, pelo mínimo sugerido, a sugestão de transferência, o comparativo de fornecedores, os parâmetros de margem do CNPJ, a rentabilidade e a curva ABC; `purchase-quotes.ts` é a fachada das cotações de compra (`features/purchases/quotes-data.ts`). As contas usam as mesmas funções puras do contrato da API real (`demandOf`, `ruptureDateOf`, `expiryRiskOf`, `stockLevelsOf`, `simulatePrice`, `abcOf`). Nada daqui muda mínimo, preço de venda, pedido ou transferência; as cotações só geram RASCUNHOS de pedido pela API fictícia de compras.

- **Histórico sintético de saídas** (o razão fictício não tem aplicações): por unidade e vacina ativa, quatro perfis pela posição da unidade e da vacina — diário (2 a 4 doses, 90 dias), a cada três dias (90 dias), só os últimos 20 dias (histórico insuficiente) e sem saída. Na MCZ-01: Hepatite B diária, Influenza a cada três dias e Tríplice viral com 20 dias. As saídas lançadas no razão fictício (`consume` e estornos) somam por cima.
- **Prazo de entrega** medido entre a aprovação do pedido e o primeiro recebimento dele (fornecedor e vacina → fornecedor → vacina); sem amostra, só o informado na tela.
- **Transferência:** só entre unidades do mesmo CNPJ (MCZ-01 e ARA-01; REC, JPA e NAT são do outro) — o repasse está desligado.
- **Rentabilidade:** preços e vendas da API fictícia do comércio; as estimativas de tributos, comissões e outros custos pelas alíquotas cadastradas. Diferenças assumidas: sem taxa do cartão no realizado (os títulos do cartão não estão aqui), sem doses de pacote, sem configuração fiscal e sem o recorte por canal.
- **Cotações:** loja por tenant, sem semente; a comparação ignora a proposta vencida; "Gerar pedidos" fecha a cotação (`purchase_quote.closed` depois). `quoteCsv` exporta o pedido de cotação (separador `;`, BOM, fórmulas neutralizadas, sem preço).

`tests/stock/intelligence-mock.test.ts` cobre as regras; `tests/api/supplies-data-layer.test.ts`, as 13 rotas novas da fachada real.

## Gestão sanitária — ADR-0045, etapa 4 (0.54.0)

`stock-sanitary.ts` responde, na fachada do estoque, pelo detalhe e pela avaliação técnica do bloqueio, o local do lote, a central de perdas, o descarte formal, a rastreabilidade do lote, o relatório do recolhimento e os arquivos; `cold-chain.ts` ganhou o cadastro completo do equipamento, as ocorrências (manutenção, calibração, falha de energia…) e os lotes guardados. As regras são as da API real (`stock-sanitary.service.ts`, `stock-trace.service.ts`, `stock-ops.service.ts` e `cold-chain.service.ts`), na mesma ordem de erros.

- **Bloquear é fácil, liberar é difícil.** Quem tem `stock.block` (o Aplicador inclusive) bloqueia em qualquer origem; a quarentena pede `quarantineReason`; equipamento e leitura precisam ser da unidade. As reservas da agenda que não cabem saem do lote (as de horário mais distante primeiro), vão para outro lote da vacina pelo FEFO quando há e ficam no detalhe do bloqueio (o nome da pessoa só com `patients.read`). A quarentena e os bloqueios de temperatura terminam só pela avaliação técnica (`stock.quality.release`): `releaseBlock` e a perda com o bloqueio devolvem `stock.evaluation_required`. Liberar respeita vencimento e recolhimento; descartar é a perda com o motivo (acima de 10 doses no dia, o pedido de perda, guardado na avaliação). A evidência vai como observação no razão. As doses de um pedido pendente sobre o bloqueio (perda acima do limite ou devolução) ficam nele até a decisão: a avaliação, a liberação, a perda e a devolução usam só o resto (`stock.insufficient_available`), e a aprovação do próprio pedido não se conta.
- **Descarte formal:** as perdas físicas (todas menos o extravio) da unidade, ainda sem descarte ativo, com a data entre o dia da perda e hoje. Cancelar (`stock.adjust`) guarda o registro e devolve as perdas à fila.
- **Arquivos:** o tipo vem do conteúdo (PDF, JPEG, PNG, WebP; até 5 MB) e precisa ser o declarado; até 5 por registro; quem envia tem a permissão de criar o registro (descarte `stock.loss`, avaliação `stock.quality.release`, ocorrência `stock.temperature.record`); descarte cancelado não recebe. Os bytes ficam na loja em memória.
- **Central de perdas:** perdas do razão (motivo do catálogo, ou "Outro") e ajustes negativos de inventário aprovado; custo pela média dos recebimentos do lote, só com `stock.costs.read` em todas as unidades da consulta.
- **Rastreabilidade e recolhimento:** aplicações = baixas `consume` menos os estornos. Diferenças assumidas: as pessoas vacinadas não existem nesta massa (`people` sempre vazio; `peopleRestricted` segue as permissões), não há transferências e o custo não usa o saldo inicial.
- **Alertas novos:** `quarantine_awaiting_evaluation` (crítico, por bloqueio de quarentena ou temperatura ativo) e `equipment_service_due` (aviso, calibração ou manutenção com a próxima data da última ocorrência já passada).

**Sementes:** no DEMO-6 (o lote da excursão), uma quarentena de 10 doses por divergência de recebimento e uma quebra de 2 doses de dois dias atrás esperando o descarte; na Câmara sintética 1, uma manutenção preventiva de 10 dias atrás com a próxima em 170 dias; as câmaras têm o cadastro completo fictício. Ficam no DEMO-6 porque os testes antigos leem o DEMO-7 com 100 doses; o E2E do inventário conta 98 no DEMO-6.

`tests/stock/sanitary-mock.test.ts` cobre as regras; `tests/api/supplies-data-layer.test.ts`, as 16 rotas novas das fachadas reais (com os bytes do arquivo intactos no envio e o nome do `Content-Disposition` no download); `e2e/support/fake-supplies-api.ts`, as mesmas rotas na API fictícia dos E2E.

## Custo médio por CNPJ — ADR-0053 (0.67.0)

`stock-costs.ts` responde, na fachada do estoque, pela média por apresentação e CNPJ e pelo custo informado depois. Dose de lote sem custo fica fora da média e do valor até alguém informar o custo, com o motivo; a quantidade precisa ser a que a pessoa viu (`stock.cost_changed`), e cada lote se informa uma vez (`stock.cost_not_pending`). Ler pede `stock.costs.read`; informar pede também `stock.adjust` na unidade.

**Diferença assumida:** a massa calcula a média com o saldo de hoje e o custo de cada lote. Ela não grava o custo em cada lançamento, como faz a `stock_post` na API real.

`tests/stock/costs-screens.test.tsx` cobre as regras e a tela; `tests/api/supplies-data-layer.test.ts`, as duas rotas da fachada real.
