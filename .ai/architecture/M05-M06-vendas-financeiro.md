# Etapa 4 — M05 Vendas e frente de caixa + M06 Financeiro (base)

> **Etapa 4a HOMOLOGADA pelo proprietário em 14/11/2026** ("Homologado"). A 4b começa pela C-14.

> **Revisão de 27/11/2026** (pedido do proprietário): lacunas do caixa, das receitas e das despesas, o padrão "Alterar" e "Excluir" e o painel gerencial em `.ai/architecture/M06-revisao-financeiro.md`, com as **decisões 34 a 41** (aprovadas como recomendadas). A decisão 37 ajusta a 12 em dois casos: despesa fixa mensal e despesa já paga.

> **Fases A (análise), B (arquitetura) e C (contratos) — APROVADAS pelo proprietário em 14/11/2026**, com as 19 decisões da seção 5 exatamente como recomendadas. A etapa é dividida em 4a e 4b (decisão 18). Execução a partir da C-12 (seção 6).
>
> **C-12 concluída em 14/11/2026** (ADR-0011 aceito; contratos 0.5.0; migração `20261114100000_m05_m06_vendas_caixa_base`). Ajustes de implementação em relação a esta proposta:
> - **Decisão 17:** a recusa reaproveita `access.cannot_grant_permission` e `access.cannot_manage_target`, com a regra `approval_network_only` nos detalhes; o código `access.approval_grant_network_only` da seção 4.5 não foi criado.
> - **Tipos da `finance_post`:** `opening`, `sale_payment`, `sale_refund`, `cash_expense`, `payment_reversal`, `transfer_dispatch` (para o trânsito), `transfer_direct`, `transfer_receive` (do trânsito) e as diferenças da sessão (abertura e fechamento). A sangria já passa pela conta de trânsito na 4a.
> - **Configurações da unidade:** sem linha gravada, valem os padrões das decisões 6 e 19 com a versão 1; a primeira gravação nasce na versão 2.
> - **Filtro por unidade:** também para quem tem permissão de rede, só aceita unidade da própria rede (achado pela suíte de isolamento).
>
> **C-13 concluída em 14/11/2026** (venda, caixa, pagamentos e recibos). Ajustes de implementação:
> - **Dia útil do recebível (2.4.10):** além de sábado, domingo e feriados nacionais, também os dias sem expediente bancário que dependem da Páscoa (segunda e terça de Carnaval, Sexta-feira Santa e Corpus Christi). Continua sendo estimativa.
> - **Maquininha sem taxa vigente** para o modo e as parcelas, e **unidade sem conta de recebimento** de PIX e transferência: recusa `validation_failed` no campo (`installments`/`acquirerId` e `method`), com o motivo para a recepção; nenhum código novo.
> - **Conta que vai receber** (a de liquidação do adquirente e a de recebimento da unidade): ativa e do CNPJ da venda, senão `finance.account_inactive` ou `finance.entity_mismatch` (decisão 5).
> - **Recibo:** numeração própria por unidade para pagamentos e outra para devoluções; o saldo em aberto mostrado é o do momento da impressão.
> - **Impressão do recibo e do comprovante:** `POST /sales/:id/receipts/:paymentId/print` e `POST /sale-refunds/:id/receipt/print` (a impressão conta e vai para a auditoria, então não é `GET`).
> - **Estorno no cartão:** o valor do título não muda depois de criado (gatilho e `GRANT` por coluna). Por isso, o estorno cancela as parcelas em aberto inteiras, da última para a primeira, enquanto couberem; o que sobra vira **débito do adquirente** (título a pagar, compensado na próxima baixa). A conferência do razão desconta os estornos (migração `20261114130000_m05_conferencia_estorno_cartao`).
> - **Plano de devolução:** a forma de cada linha é a do pagamento (decisão 4); outra forma só pela troca de forma, por outra pessoa com `sales.approve` que não é autora da venda nem pediu o cancelamento.
> - **Devolução por PIX ou transferência:** ao executar, vira conta a pagar ao pagador (`origin = refund`, a pessoa como contraparte, categoria "Devoluções a clientes") e fica "com o Financeiro". Se o pagamento original foi PIX ou transferência, só depois da confirmação dele (`sale.payment_unconfirmed`).
> - **Revisão da T-0012 (achados na API, corrigidos):** quem confere não vê a própria sessão não fechada (lista, detalhe, relatório) nem o saldo do caixa que opera (`/finance/accounts`); o pagamento usa a sessão **aberta** da pessoa quando há também uma submetida; o período da lista de vendas é em dias da unidade; o suprimento não entra depois da meia-noite; o cancelamento sem pagamento ignora os pagamentos corrigidos.
> - **Chave PIX:** subchave própria (`sl:payment-key:v1`), com dados associados presos ao pedido e, na aprovação, cifrada de novo para cada devolução; a tela recebe só os 4 últimos caracteres.
>
> **C-15a concluída em 14/11/2026** (integração da 4a). Ajustes de implementação:
> - **Contratos 0.5.2:** `SaleItem.discount` (o desconto do item como foi informado, para a reedição), `SaleCurrentPriceList.discountLimitPercent` (a alçada de quem consulta na unidade, para o aviso antes de confirmar) e `CashSession.openingReview` (a recontagem de quem conferiu a abertura). Fecham as pendências de contrato da revisão da T-0012; as telas vieram na T-0013.
> - **Fachadas** de vendas, caixa e financeiro na API real, com `Idempotency-Key` nova a cada envio nas rotas que a exigem (criações e ações). Um teste confere a lista contra o OpenAPI.
> - **API fictícia HTTP** dos E2E com mocks (`e2e/support/fake-commerce-api.ts`): por mundo, no mesmo tenant fictício de suprimentos.
> - **E2E de ponta a ponta** (`e2e/commerce-real.spec.ts`): fluxos A e B, pagamentos, troca, correção, cancelamento com devolução em dinheiro e no cartão, e fechamento cego com diferença.
> - **Corrida no detalhe da venda** (achada pelo E2E e corrigida na T-0013-r2): logo depois de um recebimento, o pedido de cancelamento aberto durante a recarga ia sem o pagamento no plano de devolução.
>
> **Revisão independente da 4a (14/11/2026)**: `.ai/reports/etapa4a-revisao.md`, com 50 achados de três revisores (segurança e LGPD; negócio e finanças; banco e concorrência).
> - **Corrigido pelo Claude:** migração `20261114170000_m05_revisao_4a`, contratos 0.5.3, a chave contra envio duplicado por intenção no navegador e a conferência diária do razão.
> - **Telas:** T-0015, com a tela do resumo de vendas.
> - **Decisões 20 a 27:** aprovadas em 14/11/2026 (seção 5); API e banco nos contratos 0.5.4, telas na T-0016.
>
> Autor: Claude · 13/11/2026 · início autorizado pelo proprietário em 13/11/2026, logo após a homologação da Etapa 3.
>
> **Revisada em 13/11/2026 depois de duas revisões independentes adversariais**, só de leitura:
> - **negócio e finanças:** 26 achados (N1–N26), 11 de gravidade alta;
> - **segurança, LGPD e arquitetura:** 26 achados (S1–S26), 6 de gravidade alta.
>
> O Claude conferiu cada achado no documento e no código. A seção 8 diz o que entrou e onde, e o que ficou de fora e por quê. As mudanças principais:
> - venda faturada ligada aos títulos;
> - totais de cancelamento com devolução pendente;
> - correção de pagamento lançado errado;
> - PIX e transferência a confirmar pelo Financeiro;
> - caixa só troca dinheiro com o cofre, com recebimento confirmado;
> - fechamento forçado, recontagem e tolerância;
> - função de lançamento que deriva o valor da referência;
> - aprovador "sósia" (decisão 17);
> - regras das duplicatas;
> - troca de item e de beneficiário;
> - máquinas de estado completas;
> - divisão em 4a e 4b (decisão 18).
>
> Base já decidida:
> - **Briefing, seção 11:** dois fluxos de venda (A, aplicação imediata; B, aplicação futura agendada); venda, pagamento, reserva e aplicação são eventos distintos; financeiro independente por unidade; o financeiro identifica separadamente a unidade de venda, a de recebimento e a de aplicação.
> - **`ARCHITECTURE.md` §5:** `Sale` (unidade de venda), `Payment` (unidade de recebimento) e `DoseEntitlement` (uma linha por dose contratada). A venda antecipada **não** baixa estoque: a baixa ocorre no consumo, na unidade executora.
> - **M02, decisão 2:** a rede atende empresas (vacinação in company), que entram com vendas, com contrato, preço e faturamento.
> - **`CLAUDE.md` §5:** livros-razão (estoque, financeiro, auditoria) só recebem inclusão; correções por estorno.

## 1. Objetivo

Registrar o que a clínica vende, receber o dinheiro e saber onde ele está:
- **o que se vende e por quanto:** vacinas e serviços, com a tabela de preços da rede e da unidade;
- **a venda:** para uma pessoa (pagador e beneficiários) ou para uma empresa (pelo contrato), com desconto dentro da alçada e os **direitos de dose** que a aplicação vai consumir;
- **o pagamento no balcão:** dinheiro, PIX, cartão e transferência, inclusive parcial, sempre num caixa aberto;
- **o caixa da unidade:** abertura, sangria para o cofre, fechamento com contagem cega e conferência;
- **correção, troca, cancelamento e devolução**, com controle duplo quando há dinheiro envolvido;
- **as empresas clientes:** cadastro, contrato com preços e prazo, e a fatura como conta a receber;
- **o financeiro de cada unidade:** contas (banco, caixa, cofre) com saldo igual à soma do livro-razão, contas a receber (empresas, cartões, PIX a confirmar) e a pagar (notas de vacina do M04 e lançamentos), baixas e fluxo de caixa realizado e previsto.

A aplicação (consumo do estoque), a agenda e a reserva entram na Etapa 5 (M07 e M08). Os direitos de dose já nascem com os estados delas.

## 2. Fase A — Análise

### 2.1 Dentro do escopo

A coluna "Fase" segue a decisão 18: a **4a** (comercial) é homologada antes da **4b** (financeiro).

| # | Capacidade | Fase | Detalhe |
|---|---|---|---|
| 1 | Serviços vendáveis | 4a | Catálogo da rede de serviços sem estoque (ex.: taxa de aplicação domiciliar). As vacinas vêm do catálogo do M03. |
| 2 | Tabela de preços | 4a | Preço por vacina (por dose) e por serviço, **da rede**, com preço próprio opcional **por unidade**. Cada mudança é uma linha nova, com vigência a partir de agora ou depois (nunca retroativa). |
| 3 | Venda a pessoa | 4a | Pagador (pessoa do M02) e, em cada vacina, o **beneficiário**. Itens de vacina e de serviço, com a intenção: **aplicar agora** (fluxo A) ou **agendar** (fluxo B). Rascunho editável até a confirmação. |
| 4 | Direitos de dose | 4a | Uma linha por dose vendida (vacina, beneficiário ou empresa, unidade da venda). Nesta etapa: **pendente** ou **cancelado**. Os estados agendado, reservado, aplicado e expirado entram com o M07, o M08 e o M09. |
| 5 | Descontos | 4a | Por item ou na venda, em valor ou percentual. **Alçada por papel**; acima dela, ou com total zero (cortesia), a venda espera a aprovação de outra pessoa (decisão 2). |
| 6 | Pagamento no balcão | 4a | Dinheiro (com troco), PIX, cartão de débito e de crédito (com parcelas) e transferência, inclusive dois ou mais pagamentos na mesma venda. Pagamento parcial na venda a pessoa (decisão 3). Registro manual: NSU da maquininha e código do PIX (decisão 7). |
| 7 | Correção de pagamento | 4a | Pagamento lançado errado (forma, valor, NSU, cartão recusado depois) é **corrigido** enquanto a sessão está aberta, com aprovação de outra pessoa, sem devolução de dinheiro (N3). |
| 8 | Caixa | 4a | Caixas por unidade. Sessão do operador: abertura com a contagem do fundo de troco, **sangria para o cofre** (recebimento confirmado por outra pessoa), despesa paga pelo caixa (decisão 19), **fechamento com contagem cega**, tolerância, recontagem, conferência e fechamento forçado (decisão 6). |
| 9 | Troca, cancelamento e devolução | 4a | **Troca** de item e de beneficiário sem devolução não precisa de aprovação (N10). Cancelamento total ou parcial com devolução: aprovado por outra pessoa; a devolução sai pela forma do pagamento (decisão 4). |
| 10 | Recibos | 4a | Recibo numerado por pagamento e comprovante de devolução para a assinatura do cliente; reimpressão marcada como 2ª via. Sem valor fiscal. |
| 11 | Livro-razão e contas | 4a | Contas bancárias (do CNPJ), caixas e cofres (da unidade) e a conta de trânsito (do CNPJ). Saldo igual à soma do livro-razão, escrito só por uma função do banco. Saldo inicial na implantação, com controle duplo. |
| 12 | Recebíveis do balcão | 4a | O cartão gera os recebíveis do adquirente (uma parcela por título). O PIX e a transferência geram um título **a confirmar** na conta de recebimento da unidade. A baixa vem na 4b. |
| 13 | Empresas clientes | 4b | CNPJ, razão social, nome fantasia, inscrições, e-mail de cobrança, endereço e o contato (pessoa natural, com a leitura auditada). |
| 14 | Contratos e venda à empresa | 4b | Unidade responsável, vigência, prazo, parcelas, multa e juros de mora, modalidade e preços por item. A venda pelo contrato gera a fatura: títulos a receber pelo prazo (decisão 8). As doses podem ficar sem o nome do funcionário (decisão 9). |
| 15 | Contas a receber | 4b | Faturas de empresas, recebíveis de cartão, PIX e transferências a confirmar e lançamentos manuais. Baixa total ou parcial, com juros, multa, desconto e **retenções** de tributos; **baixa agrupada** de vários títulos por um depósito; linha de ajuste na baixa do adquirente. |
| 16 | Contas a pagar | 4b | Criadas **automaticamente pelo recebimento de vacinas** (M04), "a conferir", com as duplicatas lidas do XML e as marcas de divergência (decisão 11). Lançamentos manuais com categoria. Aprovação conforme a decisão 12. Devolução por PIX ao cliente também vira conta a pagar. |
| 17 | Transferências e depósitos | 4b | Entre contas do mesmo CNPJ. Depósito do cofre no banco em dois passos: sai do cofre para a conta de trânsito e entra no banco quando o Financeiro confirma no extrato (N15). |
| 18 | Categorias | 4b | Plano de categorias de receita e despesa da rede, em dois níveis, com as categorias do sistema (venda de vacinas, serviços, taxas de cartão, ajuste de adquirente, compra de vacinas, devoluções a clientes, diferença de caixa, despesas do caixa, retenções). |
| 19 | Fluxo de caixa e relatórios | 4a/4b | **4a:** vendas por período, operador, forma e item; fechamento de cada sessão; cancelamentos e diferenças por operador. **4b:** fluxo de caixa realizado e previsto, a receber e a pagar por vencimento e extrato de cada conta. Por unidade, e consolidado para quem tem permissão de rede. |
| 20 | Três unidades | 4a | A venda guarda a **unidade de venda**; o pagamento, a **de recebimento**; o direito de dose, a **de aplicação** (preenchida no M08). Nesta etapa, recebe-se na unidade da venda (decisão 5). |
| 21 | Alertas | 4a/4b | Separados por módulo e filtrados pela permissão. **4a:** caixa aberto de outro dia, fechamento a conferir, sangria a receber no cofre, pedidos pendentes, devoluções a executar e vendas confirmadas sem pagamento há mais de 24 h. **4b:** PIX e transferências não confirmados, contas a pagar a conferir e a aprovar, títulos vencidos e divergência do livro-razão. |
| 22 | Unificação de cadastros | 4a | O "marcar como duplicado" do M02 **não reescreve** vendas, pagamentos nem títulos; as leituras resolvem a pessoa pelo `duplicate_of_id` (S19). |
| 23 | Base técnica | 4a | RLS, FKs compostas, livro-razão financeiro com dupla barreira, função de lançamento `SECURITY DEFINER` que deriva valores da referência, totais por gatilho, travas em ordem fixa, `Idempotency-Key` com `replayById`, `numeric` e `Decimal`, suíte de isolamento, permissões novas pelo seed e auditoria. |

### 2.2 Fora do escopo

- **Aplicação, agenda e reserva:** Etapa 5 (M07 e M08). A venda **não** mexe no estoque nesta etapa.
- **Pacotes, validade das doses compradas e crédito do cliente:** Etapa 6 (M09), decisões 4 e 15.
- **Recebimento e aplicação em outra unidade, repasse e transferência entre CNPJs:** Etapa 7 (M10), decisão 5.
- **Faturamento pós-pago da empresa** (doses aplicadas no mês): Etapa 5, com as aplicações (decisão 8).
- **NFS-e, cálculo de impostos, escrituração e integração contábil:** Etapa 10 (M13). As retenções são só registradas. Ver a decisão 16.
- **Integrações pagas ou com contrato:** maquininha (TEF), PSP de PIX, registro de boleto, extrato bancário (OFX), conciliação automática e antecipação de recebíveis. Só com autorização e orçamento (decisão 7).
- **Chargeback e contestação de cartão:** entram como débito manual do adquirente (2.4.11), sem fluxo próprio.
- **Convênios de planos de saúde** (operadoras, TISS), comissões, folha de pagamento, orçamento anual, DRE contábil e centros de custo além da unidade.
- **Exportação de planilhas:** M12.
- **Lista de funcionários enviada pela empresa:** M08, com a assessoria jurídica (decisão 10).
- **Importação dos títulos abertos e das doses pagas e não aplicadas do SuaERPWeb:** marco ★. O modelo já prevê a origem `legacy` e o saldo inicial das contas.

### 2.3 Quem faz o quê (permissões)

A regra 0.3.3 vale aqui também: escrever ou aprovar num módulo exige a leitura dele. As empresas ficam num módulo próprio (`companies`) para que o Financeiro as gira sem ler as vendas, que trazem dado de saúde.

| Código | Módulo | O que permite | Sensível (MFA) | Só de rede |
|---|---|---|---|---|
| `sales.read` *(existe)* | sales | Consultar vendas, direitos de dose, preços, serviços e a **própria** sessão de caixa (sem o esperado enquanto aberta) | — | — |
| `sales.write` | sales | Criar e editar rascunho, confirmar (dentro da alçada), receber pagamento no próprio caixa, trocar item e beneficiário sem devolução, cancelar venda sem pagamento, pedir desconto, correção e cancelamento, executar devolução aprovada, imprimir recibo | — | — |
| `sales.cash.operate` | sales | Abrir e fechar o próprio caixa (contagem cega), sangria para o cofre, despesa do caixa (decisão 19) | — | — |
| `sales.approve` | sales | Aprovar desconto, cortesia, correção, cancelamento e devolução; conferir fechamento, pedir recontagem e fechar à força; confirmar o recebimento da sangria no cofre; ver sessões e saldos de caixa e cofre da unidade (nunca os próprios pedidos nem a própria sessão) | ✅ | — |
| `sales.prices.manage` | sales | Serviços vendáveis e tabela de preços (rede e unidade) | ✅ | ✅ |
| `companies.read` | companies | Consultar empresas (lista mínima) e os contratos das unidades com a permissão | — | — |
| `companies.manage` | companies | Cadastrar empresas, ver o contato, criar, ativar, encerrar e cancelar contratos | ✅ | ✅ |
| `finance.read` *(existe, sensível)* | finance | Consultar contas, extratos, a receber, a pagar e fluxo de caixa das unidades com a permissão | ✅ | — |
| `finance.write` | finance | Lançar e conferir títulos, confirmar PIX e transferências, registrar baixas, transferências e depósitos, pedir saldo inicial, ver a chave PIX da devolução | ✅ | — |
| `finance.approve` | finance | Aprovar conta a pagar, cancelamento de título, estorno de baixa e saldo inicial (nunca os próprios) | ✅ | ✅ |
| `finance.settings.manage` | finance | Contas financeiras, categorias, adquirentes e taxas, conta de recebimento da unidade, limite da despesa do caixa | ✅ | ✅ |

- **Alçada de desconto** por papel em Configurações, com `admin.settings.manage` (como a alçada de compras).
- **Permissões de aprovação** (`stock.adjust`, `stock.quality.release`, `purchases.approve`, `sales.approve`, `finance.approve`) ganham a marca `approval` no catálogo. Pela decisão 17, só um vínculo de rede concede papel que tenha alguma delas (S5).

Papéis do sistema:

| Papel | Vendas | Caixa | Empresas | Financeiro |
|---|---|---|---|---|
| Administrador da rede | tudo | tudo | tudo | tudo |
| Gerente de unidade | ler, vender, aprovar | operar e conferir | ler (contratos da unidade) | ler (da unidade) |
| Financeiro (rede) | — | — | ler, gerir | tudo |
| Recepção | ler, vender | operar | — | — |
| Caixa | ler, vender (+ `patients.read`, decisão 14) | operar | — | — |
| Aplicador (enfermagem) | — | — | — | — |
| Auditor | ler | — | ler | ler |

- **Seed** (regra de 3.6 do M02, com teste num tenant que já existe):
  - o Gerente passa a selecionar o módulo `sales` inteiro; `sales.prices.manage` fica de fora pelo escopo;
  - o Caixa ganha `patients.read` explícito;
  - o Financeiro passa a selecionar também o módulo `companies`;
  - as alçadas de desconto padrão nascem com a decisão 2 (Administrador = 100 %).
- **Contenção do M01 (3.6):** o Gerente continua contendo a Recepção e o Caixa, e cria esses usuários. Pela decisão 17, deixa de criar outro Gerente.
- **Um usuário pode ter mais de um papel na mesma unidade** (vínculo único por usuário, papel e unidade): a recepcionista que também opera o caixa recebe os dois.
- **Venda à empresa:** exige `sales.write` e `companies.read` na unidade do contrato. Por padrão, o Gerente e o Administrador.

### 2.4 Regras de negócio

#### 2.4.1 Eventos distintos

- A **venda** registra o que foi vendido, a quem e por quanto, na unidade de venda.
- O **pagamento** registra o dinheiro recebido no balcão, na unidade de recebimento e no caixa de quem recebeu. A venda à empresa não tem pagamento no balcão: é paga pela baixa da fatura (2.4.10).
- O **direito de dose** é a dose que a pessoa ou a empresa tem a receber. A aplicação (M08) o consome na unidade executora, e só então o estoque baixa.

#### 2.4.2 Itens e preços

- Vacina é vendida por dose (`quantity` = doses); o lote só é escolhido na aplicação, pelo FEFO.
- O preço vigente é o da unidade, se houver; senão, o da rede. Vacina ou serviço sem preço vigente não é vendido (`sale.price_not_found`).
- **Vigência:** só a partir de agora ou depois, e única por item, unidade e início. A tela de preços avisa quando o preço da unidade é anterior ao último reajuste da rede (N19).
- O **rascunho copia** o preço de tabela (`list_price`). Na confirmação, o servidor confere se ainda é o vigente; se mudou, recusa com `sale.price_changed` e o rascunho é reprecificado na tela.
- O preço praticado (`unit_price`) é **sempre calculado no servidor** (tabela ou contrato, menos o desconto); o corpo do item não o traz. CHECK `0 ≤ unit_price ≤ list_price`.
- Venda pelo contrato usa o preço do contrato. Item que o contrato não tem não entra (`contract.item_not_covered`).

#### 2.4.3 Descontos, cortesia e alçada

- O desconto é por item ou na venda, em valor ou percentual. O desconto da venda é **rateado** nos itens pelo maior resto: cada item recebe a parte proporcional arredondada, e os centavos que sobram vão aos itens de maior resto (N12).
- O **percentual efetivo** é o desconto total sobre o total de referência: a tabela na venda a pessoa e o contrato na venda à empresa.
- Cada papel tem um limite percentual (`sale_discount_limits`). Vale o maior limite entre os papéis da pessoa na unidade e os de rede. Sem limite configurado: 0 %.
- **Acima do limite, ou total zero (cortesia, mesmo para quem tem 100 %):** a confirmação cria um **pedido de desconto**, e a venda fica `awaiting_approval`, travada para edição por gatilho.
- **Quem aprova:** outra pessoa, com `sales.approve` e limite suficiente. Não pode ter criado nem editado a venda, nem ter pedido o desconto (lista de autores guardada na venda, conferida no banco como no M03).
- **O que a aprovação confere:** a `version` da venda vista na tela. Se a venda mudou, recusa com 409.
- **Saídas do pedido:** a aprovação confirma a venda; a rejeição a devolve a rascunho, com o motivo; o autor pode **retirar** o pedido (N9).

#### 2.4.4 Cliente

- **Pessoa:**
  - o pagador é uma pessoa ativa com CPF e telefone (decisão 4 do M02);
  - cada vacina tem o beneficiário: pessoa ativa marcada como paciente; o pagador pode ser um dos beneficiários.
- **Empresa:** empresa ativa e contrato ativo, na vigência, da **mesma unidade** da venda. O beneficiário é opcional (decisão 9).
- **Unificação de cadastros:** os registros guardam a pessoa original; as leituras e o M08 juntam a pessoa e as que foram marcadas como duplicadas dela. Marcar como duplicada uma pessoa com direitos de dose pendentes exige também `sales.approve` (S19).

#### 2.4.5 Situações da venda

Transições conferidas por gatilho; fora do rascunho, itens e cabeçalho não se editam (só por função).

| De | Para | Quem | Condição |
|---|---|---|---|
| rascunho | confirmada | `sales.write` | desconto dentro da alçada, total > 0 e preços vigentes |
| rascunho | aguardando aprovação | `sales.write` | desconto acima da alçada ou cortesia |
| aguardando aprovação | confirmada | `sales.approve`, outra pessoa (2.4.3) | mesma `version`; alçada de quem aprova |
| aguardando aprovação | rascunho | `sales.approve` (rejeição) ou o autor (retirada) | motivo na rejeição |
| rascunho | descartada | `sales.write` | — |
| confirmada | cancelada | `sales.write`, com motivo | nada pago, todos os direitos pendentes, sem fatura baixada |
| confirmada | cancelada | `sales.approve`, outra pessoa | pedido de cancelamento total aprovado |
| confirmada | cancelada | sistema | cancelamentos parciais zeraram os itens |

- **Na confirmação:**
  - número da venda por unidade (sequencial, sem buraco);
  - CNPJ da unidade copiado;
  - direitos de dose criados;
  - na venda à empresa, a fatura (2.4.10).
- **Situação do pagamento** (calculada por gatilho a partir das linhas filhas, guardada para filtro):
  - venda a pessoa: pelos pagamentos e devoluções;
  - venda à empresa: pela soma das baixas dos títulos da fatura (N1).
  - Valores: em aberto, parcial, paga, devolvida (total ou parcial).
- **Venda confirmada sem pagamento:** sem expiração automática. Depois de 24 h, aparece no alerta da unidade e pode ser cancelada por quem vende, com motivo, sem aprovação, porque não há dinheiro envolvido (N9).

#### 2.4.6 Pagamento no balcão

- **Onde:** só em venda confirmada **a pessoa**, na **unidade da venda** (decisão 5) e numa **sessão de caixa aberta da própria pessoa** nessa unidade, no **dia da sessão** (2.4.7), qualquer que seja a forma.
- **Limite:** a soma dos pagamentos, menos as devoluções feitas e as pendentes, não passa do total da venda (`sale.payment_exceeds_balance`). A venda fica travada.
- **Dinheiro:** valor entregue ≥ valor pago; o troco é só informativo. Entra no **caixa da sessão** (movimento).
- **PIX:** código E2E **obrigatório e único no tenant**. Gera um **título a receber "a confirmar"** na conta de recebimento da unidade, que o Financeiro baixa contra o extrato (decisão 7; N7, S2).
  - A venda conta o pagamento, e o fluxo A segue.
  - A devolução daquele pagamento só sai depois da confirmação.
  - PIX sem confirmação depois de um dia útil alerta o Financeiro e o Gerente.
- **Transferência:** como o PIX, com a referência bancária opcional.
- **Cartão:**
  - informa o adquirente, a bandeira, as parcelas e o modo do parcelamento: débito; crédito à vista; parcelado pela clínica (a clínica recebe em parcelas); parcelado pelo emissor (a clínica recebe à vista);
  - informa também o NSU, único por adquirente e data;
  - gera os **recebíveis** (2.4.10), sem movimento de conta até a baixa.
- **Mais de uma forma** na mesma venda: um pagamento por forma.
- **Recibo:** cada pagamento tem recibo com número sequencial por unidade.

#### 2.4.7 Caixa

- Cada caixa é uma conta financeira (`cash_register`) da unidade, e cada unidade tem um **cofre** (`safe`). O operador **só troca dinheiro entre o próprio caixa e o cofre da mesma unidade** (S3). Banco é com o Financeiro.
- **Sessões** (índices únicos parciais):
  - uma sessão não fechada por caixa (aberta, em recontagem ou submetida);
  - uma sessão aberta por operador na unidade.
- **Data:** a sessão recebe pagamentos só no **dia da abertura**, no fuso da unidade. Depois da meia-noite, só aceita sangria e fechamento (N4). Cada movimento leva a própria data, no fuso da unidade.
- **Abertura:**
  - o operador informa o valor contado;
  - igual ao saldo do caixa: abre;
  - diferente: a sessão fica **em revisão da abertura** até outra pessoa com `sales.approve` recontar e confirmar. A diferença vira o movimento **diferença de caixa**, e só então a sessão abre (N5, S17).
- **Sangria:**
  - do caixa para o cofre, com nota; não passa do saldo do caixa;
  - o dinheiro sai do caixa na hora para a conta de trânsito e fica **a receber no cofre** até outra pessoa com `sales.approve` (ou `finance.write`) confirmar o valor recebido, quando entra no cofre;
  - diferença no recebimento: diferença de caixa, com justificativa.
- **Suprimento:** do cofre para o caixa, com nota.
- **Despesa do caixa (decisão 19):** até o limite configurado por lançamento, com categoria, descrição e número do comprovante. Aparece no fechamento, e o Gerente confere toda sessão que tenha despesa.
- **Fechamento cego:**
  - o operador faz a sangria final, deixa o fundo de troco e informa o dinheiro contado, sem ver o esperado;
  - o **esperado** é o saldo do caixa no razão: saldo de abertura conferido mais os movimentos da sessão;
  - ao submeter, a sessão não aceita mais movimento;
  - **diferença dentro da tolerância** da unidade (decisão 6): fecha na hora, e a diferença vira movimento registrado;
  - **acima da tolerância, ou com despesa do caixa:** fica **submetida** até a conferência de outra pessoa com `sales.approve`, que não operou a sessão. Ela **confirma** (com justificativa, e a diferença vira movimento) ou **pede recontagem** (a sessão volta para o operador só para contar de novo).
- **Fechamento forçado:** o Gerente (outra pessoa, `sales.approve`) fecha a sessão de quem saiu sem fechar, contando o dinheiro, com justificativa, auditado (N4).
- **Sigilo do esperado** (S1):
  - o saldo do caixa e do cofre, o relatório da sessão e o resumo por operador e forma só aparecem para `sales.approve` ou `finance.read`;
  - o operador vê as próprias vendas, mas não o total esperado;
  - teste: com a sessão aberta, o operador não obtém o esperado por nenhuma rota.

#### 2.4.8 Correção, troca, cancelamento e devolução

- **Correção de pagamento (N3):**
  - só com a sessão aberta;
  - o operador pede: forma, valor ou NSU errados, ou cartão recusado depois;
  - outra pessoa com `sales.approve` aprova;
  - a aprovação estorna o lançamento (movimento reverso no caixa, ou cancelamento dos recebíveis e do título a confirmar) sem devolução de dinheiro; o pagamento certo é lançado de novo;
  - é diferente de devolução, porque nenhum dinheiro sai.
- **Troca (N10):**
  - trocar a vacina de um item, ou trocar um item por outro, é cancelar a parte do item e incluir o novo na mesma transação;
  - **sem aprovação** quando o novo total fica maior ou igual ao valor já pago (não há devolução), dentro da alçada de desconto;
  - com devolução, vira pedido de cancelamento.
- **Trocar o beneficiário** de um direito de dose pendente: `sales.write`, com motivo, auditado; só na venda a pessoa e para paciente ativo.
- **Pedido de cancelamento:**
  - itens e quantidades, motivo e o **plano de devolução** (quanto devolver de cada pagamento confirmado);
  - um pedido pendente por venda;
  - só cancela direitos **pendentes** (na Etapa 5, os agendados liberam a reserva; os aplicados nunca).
- **Valor a devolver** (N2): `max(0, pago − devolvido − devolução pendente − novo total)`. A soma do plano é igual a esse valor, conferida no servidor.
- **Valor da dose cancelada:** o do item dividido pelas doses, e a última dose recebe o saldo (N12).
- **Aprovação:** outra pessoa com `sales.approve`, que não pediu, na mesma `version`. Numa transação só, ela:
  - cancela os direitos;
  - ajusta os totais;
  - cria as devoluções **pendentes**, somadas em `refund_pending_total`.
- **CHECK da venda:** `pago − devolvido − devolução pendente ≤ total`.
- **Execução da devolução:**
  - **dinheiro:** por quem tem uma sessão aberta na unidade, saindo do caixa da sessão. O comprovante de devolução é impresso para a assinatura do cliente e arquivado;
  - **cartão:** quem fez o estorno na maquininha informa o NSU do estorno. Os recebíveis em aberto daquele pagamento são reduzidos a partir da última parcela. Recebível já baixado vira **débito do adquirente**, compensado na baixa seguinte (2.4.10);
  - **PIX e transferência:** vira **conta a pagar ao pagador**, com a chave PIX **do pagador** (titular do pagamento, conferida pelo Financeiro no nome do recebedor), cifrada (S7), que o Financeiro paga.
- **Ao executar,** a devolução sai de pendente para feita (`refunded_total`).
- **Devolução que não sai** (chave errada, cliente que não volta): outra pessoa com `sales.approve` troca a forma da devolução pendente. Ela nunca some.

#### 2.4.9 Empresas e contratos (4b)

- CNPJ único na rede (inclusive alfanumérico).
- **Contrato:**
  - situações: rascunho → ativo → encerrado (pela data ou à mão); rascunho ou ativo → cancelado, só sem venda;
  - a confirmação de venda trava o contrato para leitura; encerrar e cancelar o travam para escrita e contam as vendas sob a trava (S12);
  - preço por item, único;
  - multa (%) e juros de mora (% ao mês) sugeridos na baixa (N24).
- **Visibilidade:** a lista de empresas é mínima (CNPJ e razão social). Os contratos aparecem só das unidades em que a pessoa tem `companies.read`. O contato só no detalhe, para `companies.manage`, com a leitura auditada.
- **Fatura (pré-pago, decisão 8):** a venda confirmada pelo contrato gera os títulos a receber da empresa, com o total dividido nas parcelas do contrato (os centavos que sobram na primeira) e vencimento a partir da confirmação, pelo prazo do contrato.
- **Cancelamento** de venda à empresa: reduz os títulos em aberto a partir da última parcela. O que já foi baixado vira conta a pagar à empresa.
- **Encerramento do contrato:** as doses pendentes continuam valendo até o fim da vigência. Depois, o Gerente decide caso a caso pelo cancelamento com devolução; nada expira sozinho (decisões 8 e 15).
- **Regra do M08 registrada já:** venda à empresa aplica com contrato ativo e fatura sem atraso (a quitação da decisão 3 vale só para pessoa; N21).

#### 2.4.10 Contas a receber (4a cria, 4b baixa)

- **Títulos:** fatura de empresa, recebível de cartão, PIX e transferência a confirmar, débito de adquirente (negativo, compensável) e lançamento manual (com categoria).
- **Recebível de cartão:**
  - **parcelas:** uma por título. O bruto é dividido nas parcelas, e os centavos que sobram ficam na primeira;
  - **regra do adquirente:** vem a vigente (modo, faixa de parcelas, taxa percentual, dias até a primeira parcela, intervalo), **copiada no título**;
  - **taxa:** por parcela, arredondada meio para cima; líquido = bruto − taxa;
  - **data prevista:** ajustada para o próximo dia útil (sábado, domingo e feriados nacionais). É estimativa; a baixa usa a data real;
  - **parcelado pelo emissor:** recebe-se como crédito à vista.
- **Baixa:**
  - total ou parcial, numa conta do **mesmo CNPJ e da mesma unidade** do título, ou com permissão de rede;
  - campos: principal, juros, multa, desconto e **retenções** (tributos retidos pela empresa, só registrados; N11);
  - o recebível de cartão baixa pelo líquido; a taxa vai para a categoria "taxas de cartão" pelo próprio título.
- **Baixa agrupada** (N6, N11): um depósito, um movimento na conta e várias baixas ligadas.
  - Serve para os títulos de uma empresa ou de um adquirente.
  - Na do adquirente, entram os débitos de adquirente em aberto e uma **linha de ajuste** (diferença entre o depositado e a soma dos líquidos, com categoria). A linha exige justificativa acima de R$ 1,00.
- **Estorno de baixa:** por outra pessoa com `finance.approve`, que não registrou a baixa, com motivo, por movimento novo.
- **Cancelamento de título** em aberto: `finance.approve`, outra pessoa, com motivo. Título de venda ou de nota só se cancela pela origem.

#### 2.4.11 Contas a pagar (4b)

- **Notas de vacina (M04), criadas na mesma transação do recebimento, "a conferir":**
  - **com duplicatas do XML** (`cobr/dup`: número, vencimento, valor): um título por duplicata. A soma é conferida no servidor contra o total da nota (tolerância de R$ 0,05, como no M04); nenhum título passa do total da nota;
  - **sem duplicatas:** um título com o total dos itens aceitos e sem vencimento;
  - **bonificação** (custo zero) não gera título;
  - **marcas para o Financeiro** (N8): "soma das duplicatas diferente do total", "nota com recusa na porta", "vacina em quarentena ou bloqueada", "devolução ao fornecedor aprovada" (marcada quando a devolução é aprovada);
  - **a resposta** do recebimento não traz títulos nem valores financeiros. O Aplicador não lê o financeiro (S20);
  - **conferência:** o Financeiro (`finance.write`) corrige valores, vencimentos e parcelas, e o título fica "em aberto";
  - **estorno aprovado do recebimento:** trava os títulos em ordem crescente e cancela os não pagos. O título já pago gera alerta a `finance.approve` (cobrar o fornecedor, com conta a receber manual).
- **Manuais:** fornecedor do M03 ou contraparte em texto (ex.: concessionária de energia), categoria, documento, vencimento, valor e parcelas. Frete (CT-e) entra assim.
- **Aprovação (decisão 12):** outra pessoa com `finance.approve`, que não lançou nem conferiu o título.
  - **Manual:** sempre.
  - **Nota com pedido aprovado:** dispensada quando o título não passa do valor dos itens pelo preço do pedido mais 5 % (decisão 8 do M03). O pedido já foi aprovado por outra pessoa.
- **Baixa:** de conta bancária ou cofre do mesmo CNPJ e da mesma unidade; o saldo do cofre não fica negativo.
- **Débito do adquirente** (estorno de cartão já baixado, chargeback): título negativo, compensado na próxima baixa agrupada daquele adquirente.

#### 2.4.12 Contas e livro-razão

- **Tipos de conta:**
  - conta bancária: pertence a um CNPJ e pode ter uma unidade padrão;
  - caixa e cofre: pertencem a uma unidade;
  - conta de trânsito: uma por CNPJ, do sistema; guarda o dinheiro entre a saída e a chegada (sangria a receber no cofre, depósito a confirmar no banco).
- **Cada movimento** leva a unidade (o "centro de custo"). Tipo, CNPJ e unidade da conta ficam imutáveis depois do primeiro movimento; a conta só se desativa (S11).
- **Saldo:** soma dos movimentos, gravada só pela função `finance_post` (ADR-0011). Caixa, cofre e trânsito nunca ficam negativos; a conta bancária pode.
- **Extrato e saldo de conta bancária:** quem tem permissão de unidade vê só os movimentos das próprias unidades; o saldo total só a rede (S11).
- **Saldo inicial:**
  - pedido por `finance.write`, aprovado por outra pessoa com `finance.approve`;
  - só antes do primeiro movimento da conta, conferido dentro da função, sob a trava do saldo;
  - o caixa da unidade recebe o dele antes da primeira sessão;
  - é o caminho da migração (★).
- **Transferência:** entre contas do mesmo CNPJ, com `finance.write` nas unidades das duas contas (ou de rede); dois movimentos ligados.
- **Depósito:** do cofre ou do caixa para o banco, passando pela conta de trânsito. Sai na hora e entra quando o Financeiro confirma no extrato. O valor em trânsito aparece no fluxo de caixa.
- **Entre CNPJs:** proibido nesta etapa (decisão 5).

#### 2.4.13 Três unidades

- **Venda:** `sales.unit_id` e o CNPJ copiado.
- **Recebimento:** `sale_payments.unit_id`. Nesta etapa é sempre a da venda (decisão 5).
- **Aplicação:** `dose_entitlements.application_unit_id`, preenchida pelo M08.
- Os relatórios já filtram e agrupam pelas três, para que a etapa 7 só acrescente o repasse.

#### 2.4.14 Fluxo de caixa (4b)

- **Realizado:** os movimentos por data, por conta e por unidade, mais o valor em trânsito.
- **Previsto:** os títulos em aberto pelo vencimento (o recebível de cartão pelo líquido, na data prevista).
- **Saldos em aberto das vendas a pessoas:** ficam fora da série por data, num total à parte, **só agregado** (unidade e valor, sem pessoa; S6, N16). O detalhe abre a venda, que exige `sales.read`.
- **Vendido × recebido:** o relatório separa o vendido (data da confirmação) do recebido (data do dinheiro).
- **Alcance:** por unidade para quem tem `finance.read` nela; consolidado para quem tem `finance.read` de rede.

#### 2.4.15 Dinheiro

- `numeric(14,2)` no banco, `Prisma.Decimal` na API e string decimal no contrato (`^\d{1,12}(\.\d{1,2})?$`); percentuais com duas casas.
- **Arredondamento** meio para cima, nos centavos.
- **Rateios** (desconto da venda, parcelas, taxa por parcela) fecham a soma pela regra do maior resto ou da primeira parcela, sempre definida.
- **Totais:** calculados por gatilho a partir das linhas filhas e conferidos por CHECK:
  - total = bruto − desconto;
  - pago − devolvido − pendente ≤ total;
  - baixado ≤ valor a baixar.

#### 2.4.16 LGPD

- **Venda:** liga a pessoa à vacina, portanto é **dado de saúde**.
  - Só quem tem `sales.read` na unidade vê a venda.
  - As listas mostram nome e itens, sem CPF.
  - Nada pessoal em URL: filtro por id; texto livre por `POST …/search` (S23).
- **Financeiro:**
  - não lê vendas (não tem `sales.read`);
  - os títulos trazem o número da venda, a contraparte e os valores, nunca as vacinas, com a descrição gerada pelo servidor;
  - o PIX a confirmar mostra o E2E, o valor e a data, sem o nome.
  - **Título de devolução:** mostra o nome do pagador, necessário para conferir o recebedor do PIX.
- **Chave PIX da devolução:** fica só em coluna cifrada (ADR-0009), nunca no JSON do pedido nem na auditoria. Aparece mascarada; mostrá-la exige `finance.write` (com MFA) e fica na auditoria (S7).
- **Empresa:**
  - o contato (pessoa natural) fica fora das listas, da auditoria e da idempotência;
  - a leitura do detalhe com contato é auditada;
  - a fatura e os relatórios mostram só quantidades por vacina (decisão 10).
- **Tomador da futura NFS-e:** é referenciado por `person_id` ou `company_id`; o CPF não é copiado (S24).
- **Logs:** `REDACT_PATHS` ganha `paymentKey`, `refundPlan`, `contactName`, `contactEmail` e `contactPhone`.
- **Idempotência:** as rotas novas guardam só o id (`replayById`). A rota de recebimento do M04 passa a fazer o mesmo (pendência S13a da Etapa 3).
- **Retenção:** documentos fiscais e financeiros não se apagam. A anonimização de quem pede eliminação, tendo vendas, segue a política de retenção da assessoria jurídica (pendência LGPD já registrada).

### 2.5 Base legal e fiscal (a validar)

| Tema | Situação |
|---|---|
| Nota fiscal de serviço (NFS-e) | **Não é emitida nesta etapa** (M13, etapa 10). A venda guarda tomador, serviços e valores. Ver a decisão 16 e o risco da virada. |
| Recibo | Comprovante de pagamento com a frase "Este documento não é nota fiscal". |
| Retenções na fonte (empresas) | Só registradas na baixa; o cálculo é do M13, com o contador. |
| Cancelamento, arrependimento e validade das doses | Código de Defesa do Consumidor; regra com o jurídico no M09 (decisão 15). |
| Funcionários vacinados de empresa cliente | LGPD (dado de saúde de empregado ao empregador); base legal com a assessoria jurídica (decisão 10). |
| Preço diferente por forma de pagamento | Permitido pela Lei 13.455/2017; nesta etapa, o preço é único, e o desconto à vista é desconto comum, dentro da alçada. |

## 3. Fase B — Arquitetura

### 3.1 Modelo de dados

Todas as tabelas de tenant têm `tenant_id`, `ENABLE` + `FORCE ROW LEVEL SECURITY` e FKs compostas `(tenant_id, id)`. **Todas as tabelas novas ficam fora do `sl_readonly`** (precedente do M02): vendas trazem dado de saúde, e o financeiro traz chave PIX e contatos.

| Tabela | Campos principais | Observações |
|---|---|---|
| `sale_services` | name, name_key, description, status, version | rede; `name_key` único |
| `sale_prices` | item_kind, vaccine_id?, service_id?, unit_id? (nulo = rede), price, valid_from, created_at/by | só inclusão; `valid_from` ≥ agora; único por item, unidade e início |
| `sale_discount_limits` | role_id, max_percent | alçada por papel |
| `client_companies` | cnpj, corporate_name, trade_name, state_registration?, municipal_registration?, billing_email, endereço, contact_name, contact_email, contact_phone, status, version | CNPJ único |
| `company_contracts` | company_id, unit_id (responsável), number, starts_on, ends_on?, payment_term_days, installments, late_fine_percent, late_interest_percent, modality, status, notes, activated/ended/cancelled (at, by, reason), version | número por tenant; transições por gatilho |
| `company_contract_prices` | contract_id, item_kind, vaccine_id?, service_id?, price | único por item |
| `sales` | unit_id, legal_entity_id (copiado), number (por unidade), customer_kind, payer_person_id?, company_id?, contract_id?, billing (counter, invoice), status, payment_status, gross_total, discount_total, total, paid_total, refunded_total, refund_pending_total, author_ids, notes, created/confirmed/discarded/cancelled (at, by, reason), version | totais por gatilho; CHECKs; transições e congelamento por gatilho |
| `sale_items` | sale_id, item_kind, vaccine_id?, service_id?, beneficiary_person_id?, quantity, list_price, discount_amount, unit_price, total, intent (immediate, scheduled), cancelled_quantity, replaced_by_item_id? | editável só no rascunho; `cancelled_quantity` só por função |
| `dose_entitlements` | sale_id, sale_item_id, vaccine_id, beneficiary_person_id?, company_id?, dose_index, status, sold_unit_id, application_unit_id?, cancelled_at/by | uma linha por dose; estados do M07/M08/M09 já no CHECK |
| `sale_requests` | sale_id, kind (discount, payment_correction, cancellation), status (pending, approved, rejected, withdrawn), sale_version, requested_percent?, payment_id?, items (jsonb validado), refund_plan (jsonb sem dado pessoal), reason, requested/decided (at, by), decision_note | um pendente por venda (índice parcial) |
| `sale_payments` | sale_id, unit_id (recebimento), session_id, method, card_mode?, amount, tendered?, change?, acquirer_id?, card_brand?, installments?, nsu?, pix_e2e_id?, bank_reference?, receipt_number, received_at/by, corrected_at/by, correction_request_id? | só inclusão, salvo as colunas da correção (uma vez, por coluna); únicos: `pix_e2e_id`; `(acquirer_id, nsu, data)` |
| `sale_refunds` | sale_id, payment_id, request_id, method, amount, status (pending, sent_to_finance, done, rerouted), payment_key_ciphertext?, session_id?, reversal_nsu?, payable_title_id?, receipt_number?, executed_at/by | a chave PIX só aqui, cifrada |
| `cash_sessions` | account_id (caixa), unit_id, operator_id, business_date, opened_at, opening_counted, opening_expected, status (opening_review, open, recount, submitted, closed), closing_counted, closing_expected, difference, submitted_at, closed_at/by, close_kind (auto, confirmed, forced), confirmation_note, version | índices únicos parciais (2.4.7) |
| `cash_expenses` | session_id, amount, category_id, description, document_number, recorded_at/by | despesa do caixa (decisão 19) |
| `finance_accounts` | legal_entity_id, unit_id?, kind (bank, cash_register, safe, transit), name, bank_code?, branch?, account_number?, status, version | imutáveis depois do primeiro movimento: kind, CNPJ, unidade |
| `finance_unit_settings` | unit_id, receiving_account_id, cash_tolerance, cash_expense_limit | por unidade |
| `finance_balances` | account_id, non_negative, balance | o `sl_app` só lê; `CHECK (NOT non_negative OR balance >= 0)` (S21) |
| `finance_movements` | account_id, unit_id, kind, amount (com sinal), business_date, refs (payment, refund, settlement_batch, session, transfer, opening, expense), reverses_id?, note, recorded_at/by | **livro-razão**; CHECK de sinal e de referência por tipo; `UNIQUE (tenant_id, reverses_id)` |
| `finance_transfers` | kind (transfer, cash_withdrawal, cash_supply, deposit), from_account_id, to_account_id, amount, status (pending_receipt, in_transit, done), session_id?, received_amount?, note, recorded/confirmed (at, by) | sangria a receber, depósito em trânsito |
| `finance_openings` | account_id, amount, status, requested/decided (at, by) | controle duplo |
| `finance_categories` | direction, name, parent_id?, system_key?, status | dois níveis; as do sistema são imutáveis |
| `card_acquirers` · `card_fee_rules` | name, settlement_account_id, status · acquirer_id, mode, installments_from/to, fee_percent, first_settlement_days, interval_days, valid_from | regra só por inclusão; copiada no recebível |
| `finance_titles` | direction, unit_id, legal_entity_id, origin (sale_invoice, card, counter_pix, counter_transfer, acquirer_debit, stock_receipt, refund, manual, legacy), referências de origem, counterparty_kind, company_id?, person_id?, supplier_id?, acquirer_id?, counterparty_name, document_number, description, category_id, issued_on, due_on?, amount, fee_amount?, net_amount?, settled_amount, installment_number/count, group_id, flags, status, created/reviewed/approved/cancelled (at, by, reason), version | `settled_amount` por gatilho; CHECK de origem e contraparte por tipo |
| `finance_settlement_batches` | account_id, settled_on, amount, adjustment_amount, adjustment_category_id?, adjustment_note?, recorded_at/by | um movimento por lote |
| `finance_settlements` | batch_id, title_id, principal, interest, fine, discount, withheld, amount, reversed_at/by/reason | o estorno é movimento novo |

- **Gatilhos de proteção** (como no M03/M04, S14):
  - transições por tabela fixa (venda, pedido, sessão, título, contrato, transferência, saldo inicial);
  - congelamento da venda e dos itens fora do rascunho;
  - só inclusão em pagamentos, devoluções, baixas, lotes, transferências e saldos iniciais, salvo as colunas de fechamento, com `GRANT UPDATE` por coluna e gatilho de "preenche uma vez";
  - totais derivados (`paid_total`, `refunded_total`, `refund_pending_total`, `payment_status`, `settled_amount`) calculados por gatilho a partir das linhas filhas;
  - gatilho de restrição **deferido**: cada pagamento e devolução em dinheiro tem exatamente um movimento de mesmo valor no caixa da sessão.
- **Numeração:**
  - venda e recibo: por unidade;
  - contrato: por tenant;
  - técnica: trava consultiva e o maior número + 1 (como os pedidos de compra), logo depois da trava da venda.

### 3.2 ADR-0011 — Livro-razão financeiro (proposta, fechado antes da migração)

- **Tipos de movimento fechados**, com o sinal de cada um (como `STOCK_MOVEMENT_SIGNS`):

  | Tipo | Sinal | Referência obrigatória |
  |---|---|---|
  | `opening` | + | saldo inicial |
  | `sale_payment` | + | pagamento em dinheiro |
  | `sale_refund` | − | devolução em dinheiro |
  | `cash_expense` | − | despesa do caixa |
  | `transfer_out` | − | transferência |
  | `transfer_in` | + | transferência |
  | `settlement_in` | + | lote de baixa a receber |
  | `settlement_out` | − | lote de baixa a pagar |
  | `cash_difference` | ± | sessão ou transferência |
  | `reversal` | oposto do original | movimento estornado |

- **Dupla barreira:**
  - privilégio: só INSERT e SELECT em `finance_movements`; nada de UPDATE em `finance_balances` para o `sl_app`;
  - gatilho: recusa alteração e exclusão do razão.
- **Função única `finance_post(tipo, referência)`**, `SECURITY DEFINER`, dona `sl_owner`, `search_path` fixo. **Deriva da referência** o valor, a conta e a unidade, sem aceitá-los como parâmetro (S4). Dentro dela:
  - conta ativa;
  - unidade do movimento igual à do caixa ou cofre, ou do mesmo CNPJ na conta bancária;
  - as duas contas da transferência ativas e do mesmo CNPJ;
  - sessão aberta para os movimentos de caixa (a diferença só em revisão de abertura, submetida ou fechamento forçado);
  - estorno com valor oposto, mesma conta, uma vez só;
  - saldo inicial só sem movimento anterior, sob a trava;
  - valor diferente de zero, com teto;
  - trava os saldos das contas em ordem crescente de id e confere o saldo não negativo.
  - O `sl_app` tem EXECUTE e SELECT; o UPDATE fica só dentro da função.
  - Testes chamam a função com parâmetros hostis: referência de outro tenant, outra unidade, já estornada, valor forjado.
- **Ordem global das travas** (S16):
  1. estoque (só no recebimento do M04, que cria títulos e **nunca** chama `finance_post`);
  2. contrato;
  3. venda;
  4. número;
  5. pedido da venda;
  6. sessão de caixa;
  7. títulos (crescente);
  8. lote de baixa;
  9. saldos das contas (crescente).
  - Leituras de configuração (regra do adquirente, conta de recebimento, categoria) não travam.
  - A baixa de título de fatura trava a venda antes do título; a **baixa agrupada do adquirente nunca lê nem atualiza vendas**.
  - Teste de transações cruzadas por par de fluxos: estorno do recebimento × baixa; baixa do adquirente × devolução no cartão; sangria × pagamento; cancelamento × pagamento.
- **Conferência** (S15), alerta a `finance.approve` e `admin.audit.read` (nunca ao operador):
  - **o que confere:**
    - saldo = soma dos movimentos;
    - pago da venda = pagamentos − devoluções;
    - baixado do título = baixas não estornadas;
    - cada pagamento e devolução em dinheiro com o seu movimento;
    - pares de transferência;
    - unidade do movimento coerente com a conta;
    - sessão fechada: contado = razão;
    - direitos de dose = doses vendidas − canceladas;
    - recebível de cartão: bruto = soma das parcelas, líquido = bruto − taxa;
  - **quando:** a cada fechamento de sessão (só a sessão) e no job diário do estoque (primeira execução 15 min depois do início, depois a cada 24 h).
- **Estorno:** sempre por movimento novo (`reverses_id`), nunca por alteração. O estoque ganha o mesmo índice único em `stock_movements.reverses_id`, como defesa em profundidade.

### 3.3 Organização

```
apps/api/src/modules/
  companies/   empresas clientes e contratos (preços do contrato)                       [4b]
  sales/       serviços, preços, alçadas, vendas, direitos de dose, pedidos (desconto, correção,
               cancelamento), troca, pagamentos, devoluções, recibos, resumo de vendas      [4a]
  cash/        sessões de caixa, sangria, suprimento, despesa, fechamento cego, conferência,
               recontagem e fechamento forçado                                             [4a]
  finance/     FinanceLedger (chama finance_post), contas, saldo inicial, recebíveis do balcão [4a];
               títulos, baixas e lotes, transferências e depósitos, categorias, adquirentes,
               contas a pagar da nota (API pública usada por stock/), fluxo de caixa,
               conferência                                                                 [4b]
apps/api/src/core/access/   marca `approval` e a regra da decisão 17                      [4a]
packages/contracts/src/
  sales.ts, cash.ts, finance.ts (4a) · companies.ts, duplicatas em stock.ts (4b)
apps/web/src/lib/nfe/  leitura das duplicatas (cobr/dup) do XML, do Claude, com nota sintética [4b]
```

### 3.4 Segurança aplicada e testes obrigatórios

- **Idempotência:** `Idempotency-Key` obrigatório em todo POST que cria ou muda situação, inclusive as transições. Entram confirmar, aprovar, rejeitar, retirar, executar, submeter, conferir, recontar, fechar à força, conferir título, baixar, estornar e cancelar. A resposta guardada é só o id (`replayById`), relida com o escopo de agora (S10).
- **Isolamento:**
  - **entre tenants** e **entre unidades do mesmo tenant:** id de outra unidade sem permissão nela → `resource.not_found`; filtros só aceitam unidades com a permissão;
  - **rede:** serviços, preços da rede, empresas, categorias e adquirentes;
  - **CNPJ e unidade no financeiro:** baixa, transferência e extrato só nas unidades com a permissão (teste: o financeiro da unidade A tenta conta, título e caixa da unidade B do mesmo CNPJ → 404);
  - **contratos:** só os das unidades com `companies.read`.
- **Concorrência** (cada caso com teste):
  - dois pagamentos do último saldo;
  - pagamento × cancelamento;
  - pagamento × submissão do fechamento;
  - sangria × pagamento;
  - duas aberturas do mesmo caixa ou do mesmo operador;
  - dupla execução da mesma devolução;
  - aprovação do cancelamento × pagamento novo;
  - aprovação do desconto × edição do rascunho;
  - aprovação dupla;
  - duas baixas do mesmo título;
  - baixa do adquirente × devolução no cartão;
  - estorno do recebimento do M04 × baixa do título da nota;
  - saldo inicial × primeiro movimento;
  - cancelamento de contrato × venda.
- **Conferência:** depois de cada teste financeiro, a conferência de 3.2 passa sem divergência.
- **Controle duplo** (pessoa diferente conferida no banco):
  - quem cria, edita ou pede não aprova desconto, cortesia, correção nem cancelamento;
  - quem operou a sessão não confere o fechamento, não pede a recontagem, não fecha à força e não confirma a própria sangria;
  - quem lança ou confere conta a pagar não a aprova;
  - quem registra uma baixa não a estorna;
  - quem pede saldo inicial não o aprova.
- **Aprovador "sósia"** (S5, decisão 17): teste de que o Gerente não concede papel com permissão de aprovação.
- **Contagem cega** (S1): teste de que o operador com a sessão aberta não obtém o esperado.
- **Dado de saúde** (S6): teste de que `finance.read` não obtém vacina nem pessoa de venda a pessoa (salvo o nome do pagador no título de devolução).
- **Alertas:** separados por módulo e filtrados pela permissão.
- **Seed:** teste da distribuição das permissões novas num tenant que já existe, inclusive a contenção do Gerente, as alçadas padrão e a marca `approval`.

### 3.5 Integração com o frontend (Codex)

- **Menu "Comercial" (4a; empresas na 4b):**
  - Nova venda (pessoa ou empresa; preço vigente; desconto; aplicar agora ou agendar);
  - Vendas (lista, detalhe com pagamentos, direitos de dose, pedidos, trocas e devoluções; recibos e comprovantes para impressão);
  - Caixa (minha sessão: abrir, receber, sangria, suprimento, despesa, fechar às cegas);
  - Conferência (sessões da unidade, fechamentos a conferir, sangrias a receber no cofre, revisões de abertura, fechamento forçado);
  - Aprovações (descontos, cortesias, correções e cancelamentos, mostrando **tudo** o que se aprova; lição F1 da Etapa 3);
  - Preços e serviços;
  - Empresas e contratos (4b).
- **Menu "Financeiro" (4b):**
  - Fluxo de caixa (realizado e previsto, por unidade e consolidado);
  - A receber (empresas, cartões, PIX e transferências a confirmar; baixa e baixa agrupada);
  - A pagar (a conferir, a aprovar, em aberto; baixa);
  - Contas e extratos (saldo inicial, transferências, depósitos em trânsito);
  - Configurações financeiras (contas, categorias, adquirentes e taxas, conta de recebimento, tolerância e limite da despesa do caixa).
- **Do Claude:**
  - as fachadas `features/{sales,cash,companies,finance}/data.ts`;
  - a leitura das duplicatas em `lib/nfe`;
  - a API fictícia dos E2E.
- **Recebimento do M04:** o formulário passa adiante as duplicatas lidas, sem campo novo na tela.

## 4. Fase C — Contratos de API (`@sl/contracts` 0.5.0 na 4a, 0.6.0 na 4b; proposta)

Prefixo `/api/v1`, convenções do M01 ao M04:
- listas por cursor (`nextCursor`);
- `Problem` do catálogo;
- `X-Unit-Id`;
- CSRF;
- `version` nas edições;
- `Idempotency-Key` em todo POST.

### 4.1 Comercial

| Rota | Permissão | Observações |
|---|---|---|
| `GET /sale-services` · `POST`/`PATCH` · `POST /:id/deactivate|reactivate` | `sales.read` / `sales.prices.manage` | rede |
| `GET /sale-prices/current?unitId=` · `GET /sale-prices/history?itemKind=&itemId=` | `sales.read` | vigente (com a origem: rede ou unidade) e histórico |
| `POST /sale-prices` | `sales.prices.manage` | início ≥ agora |
| `GET/PUT /settings/sale-discount-limits` | `admin.settings.manage` (rede) | alçada por papel |
| `GET /client-companies` (cursor) · `POST /client-companies/search` · `GET /:id` | `companies.read` (contato: `companies.manage`) | 4b; lista mínima; leitura do contato auditada |
| `POST`/`PATCH /client-companies` · `deactivate|reactivate` | `companies.manage` | 4b |
| `GET /company-contracts` · `GET /:id` | `companies.read` | 4b; unidades com a permissão |
| `POST`/`PATCH /company-contracts` · `POST /:id/activate|end|cancel` | `companies.manage` | 4b |

### 4.2 Vendas

| Rota | Permissão | Observações |
|---|---|---|
| `GET /sales` (unidade, situação, pagamento, período, operador, pessoa por id, empresa) | `sales.read` | cursor |
| `GET /sales/:id` · `GET /sales/:id/receipts/:paymentId` | `sales.read` | recibo; 2ª via marcada |
| `POST /sales` · `PATCH /sales/:id` · `POST /sales/:id/discard` | `sales.write` | rascunho; o item não traz `unit_price`; venda à empresa exige `companies.read` |
| `POST /sales/:id/confirm` | `sales.write` | `sale.price_changed` se a tabela mudou |
| `POST /sales/:id/cancel` | `sales.write` | sem pagamento nem fatura baixada; motivo |
| `POST /sales/:id/payments` | `sales.write` | sessão aberta da pessoa, no dia |
| `POST /sales/:id/exchanges` | `sales.write` | troca de item sem devolução |
| `POST /dose-entitlements/:id/beneficiary` | `sales.write` | troca de beneficiário |
| `POST /sales/:id/requests` | `sales.write` | desconto, correção (`paymentId`) ou cancelamento (itens, motivo, plano) |
| `GET /sale-requests` (`awaitingMyApproval`) · `POST /sale-requests/:id/approve|reject|withdraw` | `sales.read` / `sales.approve` / o autor | `version` da venda no corpo |
| `GET /sale-refunds?status=` · `POST /sale-refunds/:id/execute` · `POST /:id/reroute` | `sales.read` / `sales.write` / `sales.approve` | PIX: chave do pagador, cifrada |
| `GET /dose-entitlements` (venda, pessoa por id, empresa, situação) | `sales.read` | a Etapa 5 acrescenta agenda e aplicação |
| `GET /sales/summary` (período, unidade, agrupamento) | `sales.read`; por operador e forma: `sales.approve` | o operador vê só as próprias vendas, sem o total do caixa |

### 4.3 Caixa

| Rota | Permissão | Observações |
|---|---|---|
| `GET /cash/sessions/current` | `sales.cash.operate` | a minha, sem o esperado |
| `GET /cash/sessions` · `GET /:id` · `GET /:id/report` | `sales.approve` (ou `finance.read`) | o operador não vê o esperado de nenhuma sessão |
| `POST /cash/sessions` | `sales.cash.operate` | caixa e valor contado; diferença → revisão da abertura |
| `POST /cash/sessions/:id/opening-review` | `sales.approve` | outra pessoa; recontagem da abertura |
| `POST /cash/sessions/:id/withdrawals` · `/supplies` · `/expenses` | `sales.cash.operate` | só o dono; caixa ↔ cofre da unidade |
| `POST /cash/transfers/:id/receive` | `sales.approve` ou `finance.write` | outra pessoa confirma a sangria no cofre |
| `POST /cash/sessions/:id/submit` | `sales.cash.operate` | contagem cega; só o dono |
| `POST /cash/sessions/:id/confirm|recount|force-close` | `sales.approve` | outra pessoa; justificativa |

### 4.4 Financeiro

| Rota | Permissão | Fase | Observações |
|---|---|---|---|
| `GET /finance/accounts` · `POST`/`PATCH` · `deactivate` | `finance.read` / `finance.settings.manage` | 4a | saldo de caixa e cofre também para `sales.approve` |
| `POST /finance/openings` · `POST /finance/openings/:id/approve|reject` | `finance.write` / `finance.approve` | 4a | saldo inicial |
| `GET/PUT /finance/unit-settings/:unitId` | `finance.read` / `finance.settings.manage` | 4a | conta de recebimento, tolerância, limite da despesa |
| `GET /finance/acquirers` · `POST`/`PATCH` · `POST /:id/fee-rules` | `finance.read` / `finance.settings.manage` | 4a | regra nova por inclusão |
| `GET /finance/categories` · `POST`/`PATCH` | `finance.read` / `finance.settings.manage` | 4a | |
| `GET /finance/accounts/:id/movements` | `finance.read` | 4b | extrato; só as unidades com a permissão |
| `POST /finance/transfers` · `POST /finance/transfers/:id/confirm` | `finance.write` | 4b | transferência e depósito em trânsito |
| `GET /finance/titles` (direção, situação, unidade, origem, vencimento, contraparte por id) · `GET /:id` | `finance.read` | 4b | |
| `POST /finance/titles` · `PATCH /:id` · `POST /:id/review` | `finance.write` | 4b | manual; conferência do título da nota |
| `POST /finance/titles/:id/approve|cancel` | `finance.approve` | 4b | outra pessoa |
| `POST /finance/settlement-batches` | `finance.write` | 4b | baixa simples ou agrupada; ajuste do adquirente |
| `POST /finance/settlements/:id/reversal` | `finance.approve` | 4b | outra pessoa que não registrou |
| `POST /finance/titles/:id/payment-key` | `finance.write` | 4b | chave PIX da devolução; auditado |
| `GET /finance/cash-flow` (unidade ou rede, período, agrupamento) | `finance.read` | 4b | realizado, previsto, em trânsito; vendas a pessoas só agregadas |
| `GET /finance/alerts` · `GET /sales/alerts` | `finance.read` · `sales.read` | 4a/4b | separados por módulo |
| `POST /stock/receipts` *(muda)* | `stock.receive` | 4b | aceita `installments` (duplicatas); a resposta não traz títulos; `replayById` |

### 4.5 Códigos de erro novos (principais)

| Código | Status |
|---|---|
| `sale.invalid_transition`, `sale.request_pending`, `sale.entitlement_not_cancellable`, `sale.price_changed`, `sale.version_mismatch` | 409 |
| `sale.price_not_found`, `sale.beneficiary_required`, `sale.payer_incomplete`, `sale.payment_exceeds_balance`, `sale.refund_plan_mismatch`, `sale.unit_mismatch`, `sale.payment_unconfirmed`, `sale.duplicate_payment_reference` | 422 |
| `sale.self_approval`, `sale.over_discount_limit` | 403 |
| `company.cnpj_duplicate`, `company.inactive`, `contract.inactive`, `contract.invalid_transition`, `contract.has_sales` | 409 |
| `contract.item_not_covered` | 422 |
| `cash.session_required`, `cash.session_already_open`, `cash.session_not_open`, `cash.session_day_over`, `cash.register_busy`, `cash.insufficient_balance` | 409 |
| `cash.session_not_owner`, `cash.self_confirmation` | 403 |
| `finance.invalid_transition`, `finance.account_inactive`, `finance.insufficient_balance`, `finance.opening_closed`, `finance.account_locked_after_use` | 409 |
| `finance.settlement_exceeds_open`, `finance.entity_mismatch`, `finance.category_required`, `finance.installments_mismatch` | 422 |
| `finance.self_approval` | 403 |
| `access.approval_grant_network_only` | 403 |

### 4.6 Auditoria

- **Ações com rótulos pt-BR,** sempre com `unit_id` e `legal_entity_id` quando houver (S25):
  - **comercial:**
    - `sale_service.*`, `sale_price.created`, `sale_discount_limit.updated`;
    - `client_company.*` (com `client_company.contact_viewed`), `company_contract.*` (cada transição);
  - **vendas:**
    - `sale.created|updated|discarded|confirmed|cancelled|exchanged`;
    - `sale.request_created|request_approved|request_rejected|request_withdrawn` (desconto, correção e cancelamento);
    - `sale.payment_received|payment_corrected|refund_executed|refund_rerouted`;
    - `dose_entitlement.beneficiary_changed`;
  - **caixa:** `cash.session_opened` (com a diferença), `cash.opening_reviewed|withdrawal|withdrawal_received|supply|expense|session_submitted|session_confirmed|session_recount|session_forced_close`;
  - **financeiro:**
    - `finance.account_*`, `finance.opening_*`, `finance.transfer|transfer_confirmed`;
    - `finance.category_*`, `finance.acquirer_*`, `finance.fee_rule_created`, `finance.unit_settings_updated`;
    - `finance.title_created|reviewed|approved|cancelled`, `finance.settlement_batch_recorded|settlement_reversed`;
    - `finance.payment_key_viewed`, `finance.ledger_divergence`;
  - **acesso:** `access.self_approval_refused`, `access.approval_grant_refused`.

## 5. Decisões do proprietário

Aprovadas pelo proprietário em 14/11/2026, todas como recomendadas.

| # | Pergunta | Recomendação do Claude (aprovada) |
|---|---|---|
| 1 | **Preço** igual na rede ou por unidade? Quem altera? | **Tabela da rede, com preço próprio opcional por unidade.** Altera quem tem `sales.prices.manage` (Administrador), sem preço retroativo. A venda copia o preço. |
| 2 | **Desconto:** até quanto sem aprovação? | **Alçada por papel em Configurações:** Recepção e Caixa até 5 %, Gerente até 15 %, Administrador até 100 %. Acima, outra pessoa aprova, com MFA. **Cortesia (total zero) sempre com aprovação.** |
| 3 | **Pagamento parcial (sinal)** na venda a pessoa para aplicação futura? | **Sim**; o saldo fica em aberto na venda. No M08, a aplicação à pessoa vai exigir a venda quitada, salvo autorização do Gerente. A venda à empresa segue o contrato (2.4.9). |
| 4 | **Cancelamento e devolução:** quem autoriza e como se devolve? | **Com devolução, sempre outra pessoa aprova** (Gerente, com MFA). Sai pela forma do pagamento: dinheiro do caixa (com comprovante assinado), estorno na maquininha, ou PIX/transferência para a chave **do pagador**, como conta a pagar. Troca sem devolução não precisa de aprovação. **Sem "crédito do cliente"** nesta etapa (M09). |
| 5 | **Receber em outra unidade** (venda em A, pagamento em B) ou **mover dinheiro entre CNPJs**? | **Não nesta etapa.** O modelo já guarda as três unidades. Recebimento e aplicação em outra unidade, repasse e transferência entre CNPJs entram na etapa 7. |
| 6 | **Fechamento do caixa** | **Contagem cega sempre.** **Tolerância de R$ 1,00** por unidade (configurável): dentro dela fecha na hora, registrada. Acima, o Gerente confere com justificativa ou pede recontagem. Relatório de diferenças por operador. O Gerente fecha à força o caixa esquecido. |
| 7 | **Maquininha, PIX e boleto** integrados? | **Registro manual, sem serviço pago:** NSU único no cartão; **código E2E obrigatório no PIX**, que fica a confirmar até o Financeiro baixar contra o extrato. Previsão dos recebíveis com taxa e prazo por adquirente. Integração só com autorização e orçamento. |
| 8 | **Empresas:** como se fatura? Quem gere? | **Pré-pago nesta etapa:** a empresa compra N doses pelo contrato, e a fatura vira conta a receber pelo prazo. Doses não usadas valem até o fim do contrato; depois, o Gerente decide caso a caso. Pós-pago (doses aplicadas no mês) com o M08. Empresas e contratos geridos pelo **Administrador e pelo Financeiro**; a venda, pela unidade responsável. |
| 9 | **Doses da empresa sem o nome do funcionário?** | **Sim**: o funcionário é identificado na aplicação (M08). Na venda a pessoa, o beneficiário de cada vacina é obrigatório. |
| 10 | **O que a empresa vê** dos funcionários vacinados (LGPD) | **Só quantidades por vacina.** A lista nominal fica pendente da base legal confirmada pela assessoria jurídica. |
| 11 | **Contas a pagar das notas de vacina** | **Criadas automaticamente no recebimento (M04)**, "a conferir" pelo Financeiro, com as duplicatas do XML e as marcas de divergência. O estorno do recebimento cancela as não pagas. |
| 12 | **Aprovação de pagamentos** | **Conta a pagar manual: sempre aprovada por outra pessoa** (`finance.approve`). **Nota de vacina com pedido aprovado:** a conferência do Financeiro basta, se o valor não passar do pedido mais 5 %; acima disso, aprovação. |
| 13 | **Quem opera o financeiro** | **Centralizado no papel Financeiro (rede).** O Gerente só consulta o financeiro da unidade. `finance.approve` fica só de rede. |
| 14 | **O papel Caixa consulta pacientes?** | **Sim** (`patients.read`), para escolher o pagador e o beneficiário. Cadastrar continua com a Recepção. |
| 15 | **Validade das doses compradas** | **Sem expiração automática nesta etapa.** A regra (com o jurídico, pelo Código de Defesa do Consumidor) vem com os pacotes (M09). |
| 16 | **NFS-e antes da virada do ERP** | A NFS-e está na etapa 10, mas a virada (★) vem depois da etapa 6. **Registrar como pendência que bloqueia o marco ★**, a decidir até a Etapa 6: antecipar a emissão da NFS-e ou emitir no emissor nacional até lá. |
| 17 | **Quem cria usuários com poder de aprovação?** Hoje o Gerente pode criar outro usuário com o mesmo papel e aprovar os próprios pedidos por meio dele (vale também para estoque e compras). | **Só o Administrador (vínculo de rede)** concede papel com permissão de aprovação. O Gerente continua criando Recepção, Caixa e Aplicador. A correção vale para todos os módulos. |
| 18 | **Dividir a Etapa 4?** | **Sim:** **4a** (vendas, caixa, pagamentos, correções, trocas, devoluções, livro-razão e recebíveis do balcão) com homologação própria, depois **4b** (empresas e contratos, contas a receber e a pagar, baixas, depósitos, notas do M04, fluxo de caixa). |
| 19 | **Despesa paga com dinheiro do caixa** (motoboy, material) | **Permitida até R$ 100 por lançamento** (configurável por unidade), com categoria e comprovante. Aparece no fechamento, e o Gerente confere toda sessão com despesa. |
| 20 | **Fechamento forçado** (revisão da 4a, S2; aprovada em 14/11/2026) | **Só para sessão de outro dia ou sem movimento há 2 h**, e quem fecha **conta às cegas**: informa o contado antes de ver o esperado. Sessão em uso → `cash.session_active`. |
| 21 | **Suprimento** (S3) | **Confirmado por outra pessoa** (`sales.approve` ou `finance.write`), como a sangria: o operador pede, o dinheiro só sai do cofre na confirmação, e o pedido não revela o saldo do cofre. |
| 22 | **Quem recebeu o pagamento** (S4) | **Não aprova a correção nem o cancelamento com devolução daquele pagamento.** Com um só aprovador na unidade, decide o Administrador da rede. |
| 23 | **Troca da forma da devolução** (S5) | **Não é feita por quem aprovou o cancelamento** (nem pelos autores da venda nem por quem pediu): é uma terceira pessoa. Na 4b, o Financeiro confere o titular da chave antes de pagar. |
| 24 | **Despesa do caixa** (S10) | **Teto por sessão de 3× o limite por lançamento.** Comprovante com número repetido na unidade gera aviso para quem confere (não recusa). |
| 25 | **Tetos da configuração** (S11) | **Tolerância do caixa até R$ 10,00 e limite da despesa até R$ 1.000,00**; acima disso, só o Administrador da rede (`admin.settings.manage`). |
| 26 | **Recibo com vacina e beneficiário** (S15, LGPD) | O nome da vacina e o beneficiário aparecem **só quando o beneficiário é o próprio pagador ou dependente dele** (o pagador é responsável ativo no cadastro). Para outra pessoa, "Vacina" e a quantidade de doses. |
| 27 | **24/12 e 31/12** (N13) | **Sem expediente bancário** na previsão do recebível do cartão. |
| 28 | **PIX ou transferência do balcão que nunca chegou** (N2; aprovada em 15/11/2026, "aprovo") | O Financeiro (outra pessoa com `finance.approve`, que não recebeu o pagamento) marca o título como **"não recebido"**: o título é cancelado com a marca, o pagamento é anulado como uma correção (a venda volta a ter saldo em aberto) e a devolução pendente sobre ele é cancelada junto. O alerta `counter_pix_unconfirmed` (3 dias) avisa antes. Auditado (`finance.payment_not_received`). **Estendida em 15/11/2026 ("estender"):** a devolução que já está com o Financeiro e ainda não foi paga também é cancelada, com o título a pagar dela; a devolução já paga impede a marcação. |
| 29 | **Teto de juros, multa, desconto e retenções na baixa** (S3/D3 da revisão da 4b; aprovada em 15/11/2026, "aprovo recomendações") | Acima do teto, a baixa exige a **autorização de outra pessoa** com `finance.approve`, dada antes no próprio título (`POST /finance/titles/:id/charges-authorization`, com o valor máximo e o motivo). Quem registra a baixa não pode ser quem autorizou. O teto: na conta a pagar, juros + multa acima de zero (fornecedor e nota não trazem encargos) e, desde 20/11/2026 (F7 da revisão final, "aprovo a recomendação"), o desconto acima de 5 % do principal, que então entra inteiro; na conta a receber, desconto + retenções acima de 5 % do principal. O teto soma as baixas não estornadas do título (F6). Os encargos e descontos entram na auditoria da baixa. |
| 30 | **Depósito com diferença** (S10; aprovada em 15/11/2026) | A confirmação de um depósito com valor diferente do enviado é feita por **outra pessoa**, que não registrou o depósito. Sem diferença, quem enviou pode confirmar. |
| 31 | **Abatimento do saldo** (N9; aprovada em 15/11/2026) | O saldo que sobra de um título pago em parte se encerra por um **abatimento** com motivo, sem dinheiro. Quem faz é outra pessoa com `finance.approve`, que não lançou o título nem registrou as baixas dele. Vale só para os títulos do Financeiro (manual, nota e sistema anterior); os de venda mudam pela venda. |
| 32 | **Busca de empresa e MEI** (S12; aprovada em 15/11/2026) | A busca por texto vai para `POST /client-companies/search` (o texto fora da URL, como na busca de pessoas). Na auditoria, o rótulo da empresa é o CNPJ mascarado, sem a razão social (a de MEI costuma trazer nome e CPF). |
| 33 | **Reparcelar a nota na conferência** (N7; aprovada em 15/11/2026 como melhoria) | Fica para depois da homologação: dividir o título sem vencimento ou juntar duplicatas, fechando com o total da nota. |

Sem dependência nova: `numeric`, `Decimal`, a cifragem do ADR-0009 e a leitura do XML no navegador já existem. Sem serviço pago.

## 6. Plano de execução (fases D–J)

| Tarefa | Responsável | Conteúdo | Depende de |
|---|---|---|---|
| **4a** | | | |
| C-12 | Claude | ADR-0011 fechado; contratos 0.5.0; migração da 4a (vendas, caixa, contas, razão, `finance_post`, gatilhos, RLS, privilégios); permissões pelo seed (marca `approval`, decisão 17, alçadas padrão) com teste num tenant existente; índice único de estorno no estoque; APIs de serviços, preços, alçadas, contas, adquirentes, categorias e configurações da unidade | aprovação |
| C-13 | Claude | Vendas a pessoa (rascunho, confirmação, alçada, cortesia, direitos de dose), pagamentos e recibos, recebíveis do balcão, caixa completo (sessão, revisão de abertura, sangria a receber, suprimento, despesa, fechamento cego, tolerância, conferência, recontagem, fechamento forçado), correção, troca, cancelamento e devolução, unificação, alertas da 4a; concorrência e conferência | C-12 |
| T-0012 | Codex | Telas da 4a: nova venda, vendas, caixa, conferência, aprovações, recibos e comprovantes, preços e serviços, sobre contratos e mocks | contratos 0.5.0 |
| C-15a | Claude | Fachadas da 4a na API real, API fictícia dos E2E, E2E de ponta a ponta (venda fluxos A e B → pagamentos → correção → troca → fechamento com diferença → cancelamento com devolução), roteiro do README | C-13, T-0012 |
| T-0013 | Codex | Reedição do desconto como foi informado, aviso da alçada de quem vende e recontagem da abertura na conferência (contratos 0.5.2) | contratos 0.5.2 |
| T-0015 | Codex | Telas e mock da revisão independente da 4a: resumo de vendas, recibos, sangria com nota, chave PIX e mensagens novas (contratos 0.5.3) | revisão da 4a |
| T-0016 | Codex | Telas e mock das decisões 20 a 27: fechamento forçado às cegas, suprimento confirmado, controle duplo, despesas e recibo (contratos 0.5.4) | decisões 20 a 27 |
| Revisão 4a | Claude + revisão independente | Segurança/LGPD e funcional | C-15a |
| J 4a | Proprietário | Homologação da Etapa 4a | Revisão 4a |
| **4b** | | | |
| C-14 | Claude | Contratos 0.6.0; migração da 4b; empresas e contratos com fatura; títulos, conferência, aprovação, baixas e lotes, estorno, débito do adquirente, transferências e depósitos, contas a pagar das notas (duplicatas em `lib/nfe`, marcas, `replayById` no recebimento), fluxo de caixa, alertas da 4b, conferência completa | J 4a |
| T-0014 | Codex | Telas da 4b: empresas e contratos, fluxo de caixa, a receber, a pagar, contas e extratos, configurações financeiras; o recebimento do M04 passa adiante as duplicatas | contratos 0.6.0 |
| C-15b | Claude | Fachadas da 4b, E2E (venda à empresa → fatura → baixa agrupada; PIX a confirmar → baixa; cartão → baixa do adquirente com ajuste; nota de vacina → conta a pagar → aprovação → pagamento; depósito em trânsito), roteiro do README | C-14, T-0014 |
| Revisão 4b · J 4b | Claude + revisão independente · Proprietário | Revisão e homologação da Etapa 4 completa | C-15b |

## 7. Riscos e mitigação

| Risco | Mitigação |
|---|---|
| Virada do ERP sem NFS-e | Pendência que bloqueia o marco ★ (decisão 16); a venda guarda tomador, serviços e valores |
| Dinheiro some do caixa | Contagem cega com o esperado em sigilo; sangria só para o cofre, com recebimento confirmado por outra pessoa; tolerância pequena; conferência; relatório de diferenças por operador; razão imutável |
| PIX ou transferência fictícios | E2E obrigatório e único; título a confirmar pelo Financeiro contra o extrato; devolução só de pagamento confirmado e só para a chave do pagador |
| Cancelamento para embolsar o dinheiro | Controle duplo; comprovante de devolução assinado pelo cliente; relatório de cancelamentos por operador |
| Gerente aprova por um "sósia" | Decisão 17: papel com aprovação só pelo Administrador |
| Desconto abusivo ou cortesia | Alçada por papel, cortesia sempre aprovada, aprovação na versão vista, auditoria e resumo por operador |
| Pagamento em duplicidade | `Idempotency-Key`, NSU e E2E únicos, venda travada, soma ≤ total por CHECK |
| Erro de lançamento vira devolução fictícia | Correção de pagamento sem saída de dinheiro, aprovada por outra pessoa |
| Conta a pagar fraudulenta ou duplicata adulterada | Soma das duplicatas conferida no servidor, marcas de divergência, aprovação por outra pessoa, auditoria |
| Saldo ou total alterado por fora | Função `SECURITY DEFINER` que deriva da referência; totais por gatilho; privilégios por coluna; conferência a cada fechamento e diária |
| Recebível de cartão divergente | Taxa e prazo copiados no título; baixa agrupada com linha de ajuste justificada |
| Arredondamento | `numeric` e `Decimal` ponta a ponta, regras de rateio definidas, conferência dos totais |
| Dado de saúde exposto ao financeiro ou à empresa | O Financeiro não lê vendas; saldos de pessoas só agregados; a empresa vê só quantidades; chave PIX cifrada; nada pessoal em URL |
| Operação simultânea quebra saldo ou total | Ordem global de travas, índices únicos parciais, testes de transações cruzadas |
| **Residual:** o operador descobre o esperado por tentativas (a sangria e a despesa recusam por saldo insuficiente) | Aceito na 4a: cada tentativa recusada exige uma sangria ou despesa que o próprio operador inicia, e as aceitas ficam no relatório da sessão. A revisão da 4a avalia auditar as recusas e alertar o Gerente quando se repetem. |
| Etapa grande demais | Divisão em 4a e 4b, cada uma com homologação (decisão 18) |

## 8. Revisão independente: o que entrou e o que não entrou

### 8.1 Incorporados

| Achados | Onde |
|---|---|
| N1 (fatura × pagamento) | 2.4.1, 2.4.5 (situação do pagamento), 2.4.6 (só venda a pessoa) |
| N2 (totais do cancelamento) | 2.4.8 (fórmula, `refund_pending_total`, CHECK), 3.1 |
| N3 (correção de pagamento) | 2.1.7, 2.4.8, 4.2 |
| N4, N5, S17 (sessão, data, abertura, fechamento) | 2.4.7, 3.1 (`cash_sessions`), 4.3 |
| N6 (cartão) | 2.4.6 (modos), 2.4.10 (taxa, dia útil, lote, ajuste, débito do adquirente) |
| N7, S2 (PIX e transferência) | 2.4.6, 2.4.8, decisão 7 |
| N8, S20 (duplicatas e notas) | 2.4.11, 4.4 |
| N9 (venda sem pagamento, retirada do pedido) | 2.4.3, 2.4.5 |
| N10 (troca de item e de beneficiário) | 2.1.9, 2.4.8, 4.2 |
| N11 (empresa: retenções, baixa agrupada, cancelamento, encerramento) | 2.4.9, 2.4.10, decisão 8 |
| N12 (rateio e arredondamento) | 2.4.3, 2.4.8, 2.4.15 |
| N13 (máquinas de estado) | 2.4.5, 3.1 (situações de pedido, devolução, sessão, título, transferência) |
| N14 (aprovação de contas a pagar) | decisão 12 |
| N15 (despesa do caixa, depósito em trânsito) | 2.4.7, 2.4.12, decisão 19 |
| N16, S6 (fluxo previsto, dado de saúde no financeiro) | 2.4.14, 2.4.16 |
| N17 (migração) | 2.2, 2.4.12 (origem `legacy`, saldo inicial do caixa) |
| N18 (escopo) | decisão 18, seção 6 |
| N19, S18 (preço e desconto) | 2.4.2, 2.4.3, decisão 2 |
| N20 (chave do pagador) | 2.4.8, decisão 4 |
| N21 (quitação × empresa) | 2.4.9, decisão 3 |
| N22 (tolerância) | 2.4.7, decisão 6 |
| N23 (recibo por pagamento) | 2.1.10, 2.4.6, 4.2 |
| N24 (juros e multa do contrato) | 2.4.9, 3.1 |
| N25 (entre CNPJs) | 2.4.12, decisão 5 |
| S1 (contagem cega derrotável) | 2.4.7 (sigilo do esperado), 4.3 |
| S3 (caixa só com o cofre) | 2.4.7, 2.4.12 |
| S4 (`finance_post` deriva da referência) | 3.2 |
| S5, S26 (aprovador sósia, `finance.approve` de rede) | 2.3, decisões 13 e 17 |
| S7 (chave PIX) | 2.4.16, 3.1 (`sale_refunds`) |
| S8 (`finance.write` sensível) | 2.3 |
| S9 (pessoa diferente, versão) | 2.4.3, 2.4.8, 3.4 |
| S10 (duplicidade, chave nas transições) | 2.4.6, 3.1 (índices únicos), 3.4 |
| S11 (unidade e CNPJ no financeiro) | 2.4.10, 2.4.12, 3.4 |
| S12 (contratos por unidade, trava) | 2.4.9, 3.2 |
| S13, S16 (concorrência, ordem de travas) | 3.2, 3.4 |
| S14 (gatilhos e totais) | 3.1 |
| S15 (conferência) | 3.2 |
| S19 (unificação) | 2.1.22, 2.4.4 |
| S21 (CHECK por tipo de conta) | 3.1 |
| S22 (seed) | 2.3 |
| S23, S24, S25 (URL, logs, CPF do tomador, auditoria) | 2.4.16, 4.6 |
| N26 (decisões que faltavam) | decisões 17, 18 e 19; as demais viraram regra (venda sem pagamento, caixa esquecido, retenções, troca) |

### 8.2 Não incorporados ou incorporados em parte

| Achado | Decisão do Claude |
|---|---|
| S9: devolução em dinheiro executada por pessoa diferente de quem pediu | **Não.** Numa unidade com um só caixa, travaria a operação. O controle fica na aprovação de outra pessoa (que vê o pedido inteiro), no comprovante assinado pelo cliente e no relatório de cancelamentos por operador. |
| N6: antecipação de recebíveis, aluguel da maquininha, taxa fixa por transação e chargeback com fluxo próprio | **Fora desta etapa.** A antecipação automática se configura como regra (dias e taxa); aluguel e taxa fixa entram como conta a pagar manual; chargeback, como débito do adquirente. |
| S15: conferência a cada hora | **Em parte:** a cada fechamento de sessão e diária. Uma divergência no razão só nasce de defeito, porque a função é o único escritor. |
| S18: alerta de queda de preço e controle duplo de preço | **Não.** O preço é ato do Administrador, auditado; o controle está na venda (alçada e cortesia). |
| N17: importação em lote dos títulos do ERP | **Marco ★.** O modelo já tem a origem `legacy` e o saldo inicial. |
