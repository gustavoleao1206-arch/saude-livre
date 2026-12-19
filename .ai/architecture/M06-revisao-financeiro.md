# M06 — Revisão do financeiro, "Alterar e Excluir" e painel gerencial

> Autor: Claude · 27/11/2026 · pedido do proprietário no mesmo dia: "revise o módulo financeiro onde tenha abertura e fechamento de caixa, controle de despesas, lançamento de receitas extras etc.; incluir em todos os módulos botões de excluir e alterar; os gráficos quero dinâmicos, com estrutura gerencial".
>
> **Decisões 34 a 41 aprovadas pelo proprietário em 27/11/2026, todas como recomendadas** (seção 3). Nenhum código foi escrito antes delas.
>
> Coordenação: a NFS-e (M13) está com outra sessão, nos contratos 0.15.x, em `apps/api/src/modules/fiscal` e `apps/web/src/features/fiscal`. Este trabalho usa os contratos **0.16.0 em diante** e não mexe nessas pastas.

## 1. O que já existe (M05 e M06, etapas 4a e 4b homologadas)

O financeiro está mais completo do que o pedido sugere: boa parte do que o proprietário citou já funciona, com outros nomes. A tabela diz onde.

| Área | O que existe | Onde na tela |
|---|---|---|
| **Abertura do caixa** | Contagem do fundo de troco; se o contado difere do saldo, a sessão espera a recontagem de outra pessoa (Gerente), e a diferença vira movimento. Uma sessão aberta por caixa e por operador. | Vendas e caixa › Caixa |
| **Sangria e suprimento** | Sangria do caixa para o cofre pela conta de trânsito, recebida no cofre por outra pessoa (com diferença justificada). Suprimento do cofre para o caixa, confirmado por outra pessoa (decisão 21). | Caixa; conferência do Gerente |
| **Despesa do caixa** | Em dinheiro, até R$ 100 por lançamento e 3× por sessão (configurável por unidade, decisões 19, 24 e 25), com categoria, descrição e comprovante. Toda sessão com despesa vai para a conferência. | Caixa |
| **Fechamento do caixa** | Contagem cega; tolerância de R$ 1,00 (configurável); acima dela ou com despesa, conferência por outra pessoa, que confirma ou pede recontagem. Fechamento forçado da sessão esquecida, também às cegas (decisão 20). Relatório da sessão. | Caixa; conferência do Gerente |
| **Despesas (contas a pagar)** | Lançamento manual com fornecedor ou contraparte livre, categoria, documento, vencimento e parcelas; aprovação por outra pessoa antes da baixa (decisão 12). Notas de vacina do M04 viram contas a pagar "a conferir", com as duplicatas do XML. Teto de juros, multa e desconto (decisão 29), abatimento (decisão 31). | Financeiro › A pagar |
| **Receitas (contas a receber)** | Vendas (balcão e empresas) geram os títulos sozinhas. Receita que não é venda: título manual a receber com categoria, depois a baixa — **dois passos**. | Financeiro › A receber |
| **Contas e saldos** | Banco (do CNPJ), caixa e cofre (da unidade), trânsito (do sistema). Saldo = soma do livro-razão, escrito só pela `finance_post` (ADR-0011). Saldo inicial com controle duplo. Extrato por conta. | Financeiro › Contas |
| **Transferências e depósitos** | Entre contas do mesmo CNPJ; depósito do cofre no banco pelo trânsito, confirmado no extrato; diferença confirmada por outra pessoa (decisão 30). | Financeiro › Transferências |
| **Conciliação do cartão** | Recebíveis por parcela com a taxa e o prazo vigentes do adquirente; baixa agrupada do adquirente com os débitos (estornos e chargebacks) e a linha de ajuste justificada. É conciliação manual, sem arquivo do adquirente (decisão 7). | Financeiro › A receber › baixa agrupada |
| **PIX e transferência do balcão** | Título "a confirmar" baixado contra o extrato; "não recebido" anula o pagamento (decisão 28). | Financeiro › A receber |
| **Relatórios** | Resumo de vendas (dia, item, operador, forma, cancelamentos e diferenças de caixa); fluxo de caixa realizado e previsto (dia, semana, mês) com um gráfico de linha; alertas do financeiro e de vendas; relatório de cada sessão de caixa. | Vendas › Relatórios; Financeiro (início) |
| **Configurações** | Categorias de receita e despesa (dois níveis, as do sistema imutáveis), adquirentes e taxas, conta de recebimento da unidade, tolerância e limite da despesa do caixa. | Financeiro › Categorias, Adquirentes, Configurações |

## 2. Lacunas encontradas

Gravidade: **A** atrapalha o uso diário; **M** falta para a gestão; **B** melhoria.

| # | Lacuna | Grav. | Frente |
|---|---|---|---|
| G1 | Lançamento errado no caixa aberto **não se desfaz**: não há estorno da despesa nem da sangria ainda não recebida no cofre, e o pedido de suprimento ainda não confirmado não pode ser retirado. Hoje o erro só aparece no fechamento, como diferença. | A | 1 |
| G2 | **Receita extra no caixa** (dinheiro que não é venda: reembolso, aluguel de sala, taxa avulsa) não existe; o caixa só recebe vendas. | A | 1 |
| G3 | Receita avulsa no Financeiro exige **dois passos** (título e baixa). | M | 1 |
| G4 | **Despesa fixa mensal** (aluguel, energia, internet) é lançada à mão todo mês, e cada uma espera a aprovação. | M | 1 |
| G5 | **Despesa já paga** (débito automático, boleto pago no banco) não tem caminho: a decisão 12 pede aprovação antes de pagar algo que já saiu. | M | 1 |
| G6 | **Transferência e depósito** lançados errado não se estornam. | M | 2 |
| G7 | **Preço agendado** (vigência futura) não se cancela; só se cria outro por cima. | B | 2 |
| G8 | Os nomes das ações variam por tela (Desativar, Cancelar, Estornar, Descartar), e algumas telas não têm nenhuma. Falta o padrão **"Alterar" e "Excluir"** pedido. | M | 2 |
| G9 | O **Dashboard** inicial ainda mostra "Ainda sem dados" em Vendas do dia, Aplicações do dia e Lotes vencendo, embora esses módulos já existam. | M | 3 |
| G10 | **Não há visão gerencial**: resultado por categoria (receita, despesas, margem), custo das vacinas aplicadas, comparação com o período anterior, detalhamento ao clicar, inadimplência por faixa de atraso, caixa por unidade. O único gráfico é a linha do fluxo de caixa. | M | 3 |
| G11 | Conciliação do cartão sem relatório de **previsto × recebido** e de **taxa efetiva × contratada** por adquirente. | B | 3 |
| G12 | O registro de contato do CRM não se anula quando lançado errado. | B | 2 |
| G13 | **Comprovante anexado** (foto ou PDF da despesa): o sistema não guarda arquivos. | B | fora |
| G14 | **Fechamento do mês** (trava de lançamentos retroativos depois da conferência contábil). | M | fora |
| G15 | **Importar o extrato** do banco (OFX ou CSV) para conciliar. | B | fora |

**Fora desta rodada** (G13–G15), com o motivo:
- **G13:** pede um lugar para os arquivos (disco do servidor ou serviço de armazenamento) e a política de retenção; é decisão de infraestrutura e custo, junto com o ambiente de produção (ROADMAP). Até lá, o número do comprovante continua obrigatório.
- **G14:** depende do contador e do M13 (exportação contábil, F6). Recomendado antes da virada do ERP (★).
- **G15:** o arquivo do banco é gratuito, mas é um importador próprio, com regras de casamento. Candidato a depois do painel.
- Continuam fora, como em 2.2 do M05/M06: orçamento, centros de custo além da unidade, DRE contábil, comissões e folha.

## 3. Decisões do proprietário (27/11/2026)

Continuam a numeração do M05/M06 (decisões 1 a 33). **Todas aprovadas como recomendadas.**

| # | Pergunta | Decisão |
|---|---|---|
| 34 | Como funciona o **"Excluir"** em todas as telas? | **Conforme o tipo.** "Alterar" e "Excluir" padronizados nas listas e nos detalhes. O "Excluir" abre uma confirmação que diz o efeito real: **cadastro** é inativado (sai das listas, fica no histórico, pode ser reativado); **lançamento de dinheiro ou de estoque** vira estorno ou cancelamento com motivo, com outra pessoa aprovando quando há dinheiro; **rascunho sem efeito** é apagado de verdade. Aplicação de vacina e NFS-e seguem as regras próprias (estorno do ADR-0013; cancelamento do M13). |
| 35 | **Lançamento errado no caixa aberto** | **O operador pede o estorno com motivo e outra pessoa (Gerente, `sales.approve`) aprova**, enquanto a sessão está aberta — o mesmo padrão da correção de pagamento. Depois do fechamento, só o Financeiro corrige, por lançamento de ajuste. |
| 36 | **Receitas extras** | **No caixa e no Financeiro.** No caixa, "Receita extra" em dinheiro, com categoria, descrição e comprovante, conferida no fechamento como a despesa. No Financeiro, "Receita recebida", que lança e baixa num passo só. |
| 37 | **Despesas** | **Despesa fixa mensal** (o modelo é aprovado uma vez e gera o título de cada mês já aprovado, até o valor do modelo) e **despesa já paga** (lançada e baixada junto, com conferência posterior por outra pessoa e alerta até conferir). Ajusta a decisão 12 só nesses dois casos. |
| 38 | **Regime do resultado** no painel | **Competência**, com o fluxo de caixa ao lado. _Mudou em 19/12/2026 (ADR-0055): a receita nasce na dose aplicada e no serviço._ Antes: receita = vendas confirmadas menos cancelamentos e devoluções; despesas pela data do lançamento; custo das vacinas = custo das doses aplicadas. |
| 39 | **Quem vê** o painel gerencial | **Permissão nova e sensível (MFA).** Administrador e Financeiro veem a rede e cada unidade; o Gerente, só as próprias unidades. Recepção, Caixa e Aplicador não veem. Nenhum nome de paciente no painel. |
| 40 | **Onde** fica o painel | **No Dashboard**, com abas (Visão geral, Financeiro, Vendas, Vacinas e estoque), filtros de período e unidade, comparação com o período anterior e detalhamento ao clicar. Quem não tem a permissão vê os blocos do dia da unidade, corrigidos (G9). |
| 41 | **Ordem** das entregas | **1)** caixa e despesas; **2)** "Alterar" e "Excluir" em todas as telas; **3)** painel gerencial. Cada entrega para com um relato. A API do painel pode começar enquanto o Codex faz as telas da entrega 2. |

## 4. Frente 1 — Caixa, receitas e despesas (contratos 0.16.0)

> **C-22a feita em 28/11/2026** (4.1 e 4.2): migração `20261128000000_m06_caixa_receita_e_estorno`, contratos 0.16.0, API e testes (`test/commerce/cash-corrections.e2e.test.ts`).
>
> **C-22b feita em 28/11/2026** (4.3 a 4.5): migração `20261128010000_m06_receita_recebida_despesa_paga_e_fixa`, contratos 0.16.1, API e testes (`test/commerce/finance-settled-recurring.e2e.test.ts`). Ajustes de implementação:
> - o título gerado pela despesa fixa tem a origem `manual` com o id do modelo (`recurring_id`), em vez de uma origem nova: as regras do título manual (edição, cancelamento, baixa) valem sem mudança;
> - a conferência posterior é uma coluna (`post_reviewed_at/by`), porque as marcas do título só crescem;
> - o título a pagar com a dispensa nasce "aprovado" (sem `approved_at`), como o banco exige para a baixa.
>
> As telas da frente 1 vêm na T-0033.

### 4.1 Receita extra no caixa (G2, decisão 36)

- `POST /cash/sessions/:id/incomes` — `sales.cash.operate`, só o dono, sessão **aberta e no dia** (como o pagamento); `Idempotency-Key`.
- Corpo: valor, categoria **de receita**, descrição e número do comprovante.
- **Categorias permitidas:** só as de receita ativas que **não são de venda**. As do sistema "venda de vacinas" e "serviços" são recusadas: venda entra pela venda (com direito de dose, recibo e NFS-e), nunca como receita extra.
- **Limite por lançamento**, configurável por unidade (`cash_income_limit`), com o mesmo teto de configuração da despesa (decisão 25: acima de R$ 1.000,00 só o Administrador). Padrão proposto: **R$ 500,00**.
- Livro-razão: tipo novo `cash_income` (+), com a referência `cash_incomes` (tabela nova, só inclusão), pela `finance_post`.
- **Toda sessão com receita extra vai para a conferência** do Gerente, como a despesa (decisão 19); o relatório da sessão lista as duas.
- Auditoria `cash.income`; alerta nenhum novo.

### 4.2 Estorno no caixa (G1, decisão 35)

- **Pedido:** `POST /cash/sessions/:id/reversal-requests` — `sales.cash.operate`, só o dono, sessão aberta. Alvo: despesa, receita extra ou sangria **ainda a receber no cofre**; motivo obrigatório. Um pedido pendente por lançamento.
- **Decisão:** `POST /cash/reversal-requests/:id/approve|reject` — `sales.approve`, **outra pessoa** que não operou a sessão (mesma regra do controle duplo da conferência). Retirada pelo autor: `…/withdraw`.
- **Efeito da aprovação**, numa transação, com as travas na ordem global (ADR-0011):
  - despesa ou receita extra: movimento `reversal` do original, no caixa da sessão; o lançamento fica marcado "estornado";
  - sangria a receber: o dinheiro volta do trânsito para o caixa (estorno dos dois movimentos) e a transferência fica "estornada".
- **Submissão do fechamento** com pedido pendente: recusada (`cash.request_pending`), para a conferência não ver um saldo que ainda vai mudar.
- **Suprimento ainda não confirmado:** o operador **retira o pedido** sozinho (`POST /cash/transfers/:id/cancel`), porque nenhum dinheiro saiu do cofre.
- **Depois do fechamento:** o erro já entrou na diferença da contagem cega (o dinheiro contado não bate com o esperado) e fica no relatório da sessão e no das diferenças por operador. A sessão fechada não muda e não há lançamento novo.
- Auditoria `cash.reversal_requested|reversal_approved|reversal_rejected|reversal_withdrawn|supply_withdrawn`.

### 4.3 Receita recebida no Financeiro (G3, decisão 36)

- `POST /finance/titles/received` — `finance.write` na unidade; corpo do lançamento manual a receber (unidade, categoria de receita, contraparte, descrição, documento, valor) mais a **conta** que recebeu (banco ou cofre do mesmo CNPJ e unidade) e a **data do recebimento** (até hoje).
- Numa transação: cria o título manual (uma parcela) e o lote de baixa, que chama a `finance_post`. O título nasce **baixado**.
- "Excluir" = **estornar a baixa** (o estorno que já existe: outra pessoa com `finance.approve`) e depois cancelar o título.

### 4.4 Despesa já paga (G5, decisão 37)

- `POST /finance/titles/paid` — `finance.write`; mesmo corpo, com a categoria de despesa e a conta de onde saiu (o cofre não fica negativo).
- Numa transação: título manual a pagar + baixa. O título nasce baixado e com a marca **`paid_to_review`**.
- **Conferência posterior:** `POST /finance/titles/:id/post-review` — `finance.approve`, outra pessoa que não lançou. Tira a marca.
- **Alerta novo** `payable_paid_to_review` para `finance.approve` enquanto houver despesa já paga sem conferência.
- "Excluir" = estornar a baixa (outra pessoa) e cancelar o título.

### 4.5 Despesa fixa mensal (G4, decisão 37)

- Tabela nova `finance_recurring_payables` (o **modelo**): unidade, categoria de despesa, contraparte, descrição, valor, dia do vencimento, início, fim opcional, conta prevista, situação e `version`.
- **Situações:** rascunho → a aprovar → ativo → encerrado; rascunho ou a aprovar → cancelado. Transições por gatilho, como os demais.
- **Aprovação do modelo:** `finance.approve`, outra pessoa que não criou nem alterou. **Alterar** o valor ou a contraparte de um modelo ativo volta-o para "a aprovar".
- **Geração:** o job diário (o mesmo da conferência do razão) cria o título do mês **30 dias antes do vencimento**, com a origem nova `recurring` e a marca `approval_waived` quando o valor ≤ o do modelo. Único por modelo e mês (índice), então rodar duas vezes não duplica.
- O título gerado segue as regras de hoje: se alguém muda o valor dele, a dispensa cai e volta a aprovação (regra da revisão da 4b).
- "Excluir" o modelo = **encerrar**: não gera mais; os títulos já criados ficam e se cancelam um a um.
- Rotas: `GET/POST /finance/recurring-payables`, `GET/PATCH /:id`, `POST /:id/submit|approve|reject|end|cancel`.

### 4.6 O que muda no banco e nos contratos

- **Contratos 0.16.0:** `cash.ts` (receita extra, pedido de estorno, retirada do suprimento), `finance.ts` (tipo `cash_income`, origem `recurring`, marca `paid_to_review`, alerta novo, receita recebida, despesa já paga, modelo recorrente).
- **Migração** `2026112…_m06_caixa_receitas_despesas`: `cash_incomes`, `cash_reversal_requests`, `finance_recurring_payables`; o CHECK de tipos e sinais da `finance_post`; a conferência do razão com os tipos novos; RLS e FKs compostas como as demais.
- **Tabelas novas nas duas listas:** `apps/api/test/support/db.ts` e `scripts/lib/tenant-data.sh`.
- **Seed:** a categoria do sistema "Receitas extras" (`other_income`); nenhuma permissão nova nesta frente.
- **Testes obrigatórios:** isolamento das rotas novas; concorrência (estorno × fechamento, estorno × recebimento da sangria no cofre, geração dupla do mês); controle duplo (quem pede não aprova; quem lança a despesa já paga não confere; quem cria o modelo não aprova); a conferência do razão sem divergência depois de cada teste.

## 5. Frente 2 — "Alterar" e "Excluir" em todas as telas (decisão 34)

### 5.1 O padrão de interface (Codex)

- Em toda **lista**, um menu de ações por linha com **"Alterar"** e **"Excluir"**; no **detalhe**, os mesmos botões no cabeçalho.
- Quando a ação não se aplica (situação ou permissão), o botão aparece desabilitado com o motivo em texto ("Venda paga: use Excluir para pedir o cancelamento com devolução"), em vez de sumir.
- O **"Excluir"** abre uma confirmação com o efeito real no título e no texto:
  - **Inativar:** "Excluir este fornecedor? Ele sai das listas e continua no histórico. Você pode reativá-lo depois.";
  - **Estornar ou cancelar:** "Excluir esta despesa? Será lançado um estorno com o motivo, e outra pessoa precisa aprovar.";
  - **Apagar:** só rascunho sem efeito: "Excluir este rascunho? Esta ação não pode ser desfeita.".
- Motivo obrigatório quando a API exige; a ação continua sendo a da API (a autorização real é do backend).
- Um componente único no design system (`components/ds`) para o menu e a confirmação, para todas as telas ficarem iguais.

### 5.2 Mapa por tela

Legenda: ✅ a API já faz · 🆕 a API nova desta rodada · — não se aplica.

| Tela | Alterar | Excluir = | API |
|---|---|---|---|
| Unidades e CNPJs | dados cadastrais | inativar (reativar) | ✅ |
| Usuários | dados, papéis e unidades | inativar (reativar) | ✅ |
| Papéis | permissões | apagar papel criado pela rede **sem usuário**; os do sistema, não | ✅ |
| Configurações, Meu perfil | dados | sessões e dispositivos: encerrar | ✅ |
| Auditoria | — | — (livro-razão) | — |
| Pacientes | cadastro, responsáveis | inativar; unificar duplicado; encerrar vínculo do responsável | ✅ |
| Consentimentos | autorizar | retirar a autorização (fica no histórico) | ✅ |
| Catálogo de vacinas | cadastro, apresentações | inativar | ✅ |
| Fornecedores | cadastro | inativar | ✅ |
| Compras (pedido) | rascunho | cancelar com motivo (o número fica) | ✅ |
| Alçadas de compra | limites | — | ✅ |
| Estoque › Recebimentos | correção de validade | pedir estorno (aprovado por outra pessoa) | ✅ |
| Estoque › Perdas e bloqueios | — | perda pendente: rejeitar na fila; bloqueio: liberar | ✅ |
| Estoque › Inventários | contagem | cancelar | ✅ |
| Estoque › Recolhimentos | — | encerrar | ✅ |
| Estoque › Mínimos | mínimo | zerar o mínimo | ✅ |
| Cadeia de frio | equipamento; leitura por correção com motivo | inativar equipamento | ✅ |
| Saldo inicial (estoque e financeiro) | — | rejeitar o pedido pendente | ✅ |
| Vendas (rascunho) | itens e desconto | descartar | ✅ |
| Vendas (confirmada) | trocar item, vacina ou beneficiário | cancelar sem pagamento; com pagamento, pedido de cancelamento com devolução | ✅ |
| Aprovações de vendas | — | retirar o próprio pedido | ✅ |
| Preços e serviços | preço novo com vigência; serviço | serviço: inativar; **preço agendado: cancelar** | ✅ / 🆕 (G7) |
| Caixa | — | despesa, receita extra e sangria a receber: **pedir estorno**; suprimento: **retirar** | 🆕 (G1) |
| Empresas | cadastro | inativar | ✅ |
| Contratos | rascunho | cancelar (sem venda) ou encerrar | ✅ |
| Pacotes (catálogo e termo) | nova versão; rascunho do termo | inativar o pacote | ✅ |
| Financeiro › A pagar e A receber | título do Financeiro (valor só "a conferir") | sem baixa: cancelar (outra pessoa); com baixa: estornar a baixa; saldo: abatimento | ✅ |
| Financeiro › Despesas fixas | modelo (volta a aprovar) | encerrar | 🆕 (G4) |
| Financeiro › Baixas | — | estornar (outra pessoa) | ✅ |
| Financeiro › Contas | nome e dados bancários (tipo, CNPJ e unidade travam no 1º movimento) | inativar | ✅ |
| Financeiro › Transferências | — | **estornar** (outra pessoa, como a baixa) | 🆕 (G6) |
| Categorias, adquirentes, configurações | dados; taxa nova por inclusão | inativar | ✅ |
| Agendamentos | remarcar | cancelar | ✅ |
| Grade da agenda | horários | apagar exceção | ✅ |
| Aplicações | — (guarda legal: corrige-se estornando e aplicando de novo) | estornar com motivo (ADR-0013) | ✅ |
| Doses de outro local | — | anular com motivo | ✅ |
| CRM › contatos | — (sem texto livre) | **anular o registro** com motivo (fica no histórico, marcado) | 🆕 (G12) |
| Fiscal (NFS-e) | — | cancelar, pelas regras do M13 | ✅ (sessão do M13; fora desta frente) |

### 5.3 API nova desta frente (contratos 0.23.0; reservados como 0.17.0)

Feita na C-23 (29/11/2026; `.ai/contracts/CHANGELOG.md`, 0.23.0). O "Gerente" da anulação do contato é a permissão nova `crm.void` (sensível; Gerente e Administrador pela regra dos papéis).

- **Estorno de transferência e depósito** (G6): `POST /finance/transfers/:id/reversal` — `finance.approve`, outra pessoa que não registrou nem confirmou; movimentos `reversal` dos dois lados (ou do trânsito, no depósito ainda não confirmado). Recusa se a conta de destino ficaria negativa (cofre e caixa).
- **Cancelar preço agendado** (G7): `POST /sale-prices/:id/cancel` — `sales.prices.manage`, só antes da vigência; a linha fica com a marca de cancelada (a tabela continua só de inclusão no valor).
- **Anular contato do CRM** (G12): `POST /crm/contacts/:id/void` — `crm.contact`, o autor nas primeiras 24 h ou o Gerente; motivo de uma lista fechada (sem texto livre, como o registro). Se o contato tinha "não quer mais receber", a anulação **não** devolve o consentimento: isso só pela autorização do titular.

## 6. Frente 3 — Painel gerencial (contratos 0.29.0, provisório; reservado como 0.18.0)

**Backend feito na C-24 (29/11/2026; `.ai/contracts/CHANGELOG.md`, 0.29.0).** A receita líquida usa o valor vigente da venda (a cancelada sai do período em que foi confirmada), porque a venda não guarda o total da data da confirmação. Caixa por unidade e cartões ficaram fora desta versão (já têm telas próprias). Desempenho com 60 mil aplicações e 20 mil vendas em 365 dias: p95 de 220 ms no painel da rede por mês (meta de 500 ms).

### 6.1 Permissão (decisão 39)

- Código novo `dashboard.management.read`, módulo `dashboard`, **sensível (MFA)**.
- Seed: Administrador e Financeiro (vínculo de rede: consolidado e cada unidade); Gerente (só as unidades do vínculo). Pela regra do papel, sem `ROLE_RULE_ROLLOUTS` (código novo).
- Nenhuma leitura do painel traz pessoa: só somas, contagens e médias por unidade, dia, categoria, vacina ou forma.
- O detalhamento que precisa de pessoa (a lista de vendas com saldo em aberto, por exemplo) **abre a tela do módulo**, que exige a permissão dela (`sales.read` etc.).

### 6.2 A API de agregação

- `GET /dashboard/management` — filtros: unidade (ou rede), período (até 400 dias, como o fluxo de caixa), agrupamento (dia, semana, mês) e comparação (**período anterior** de mesma duração, padrão; ou o **mesmo período do ano anterior**). Devolve cada indicador com o valor atual, o comparado e a variação, e as séries.
- `GET /dashboard/management/breakdown` — o detalhamento de um indicador por categoria, vacina, forma de pagamento, unidade ou dia, com os mesmos filtros.
- Consultas SQL somadas no banco, com o `tenant_id` da sessão (RLS) e as unidades validadas contra os vínculos; meta de p95 abaixo de 500 ms com a massa de desempenho (5 mil pessoas, 12 meses).

### 6.3 Indicadores

| Aba | Indicador | Como se calcula (competência, decisão 38) |
|---|---|---|
| Visão geral | **Receita líquida** | vendas confirmadas no período (data da confirmação) + receitas extras e recebidas − cancelamentos e devoluções do período |
| | **Custo das vacinas aplicadas** | doses aplicadas no período × custo médio por dose do lote, ponderado pelos recebimentos dele (`stock_receipt_items.unit_cost_per_dose`), mais as perdas aprovadas a custo. Lote sem custo (bonificação ou saldo inicial sem valor) entra a zero e aparece marcado no detalhamento |
| | **Despesas** | despesas do caixa, contas a pagar manuais, fixas e já pagas (data do lançamento), taxas de cartão; **as notas de vacina não entram** (viram custo quando a dose é aplicada) |
| | **Resultado e margem** | receita líquida − custo − despesas; margem = resultado ÷ receita líquida |
| | **Fluxo de caixa** | o realizado e o previsto que já existem, ao lado (regime de caixa) |
| Vendas | **Ticket médio** | receita das vendas a pessoas ÷ número de vendas confirmadas; empresas à parte |
| | **Vendas por forma de pagamento e por vacina** | soma e quantidade |
| | **Doses vendidas × aplicadas** | direitos de dose criados × aplicações, por vacina; doses pendentes (o que a clínica deve aplicar) |
| Financeiro | **Despesas por categoria** | os dois níveis do plano de categorias |
| | **Inadimplência** | a receber vencido por faixa de atraso (1–30, 31–60, 61–90, mais de 90 dias) e o saldo em aberto das vendas a pessoas há mais de 30 dias, só somado |
| | **Caixa por unidade** | saldo de caixas e cofres por unidade, diferenças de caixa do período; saldo dos bancos só para a rede (regra S11) |
| | **Cartões** | previsto × recebido por adquirente e taxa efetiva × contratada (G11) |
| Vacinas e estoque | **Estoque crítico** | vacinas abaixo do mínimo por unidade |
| | **Validade** | lotes vencendo em 30 e 60 dias, em doses e em custo |
| | **Perdas** | doses e custo das perdas aprovadas no período |

### 6.4 As telas (Codex)

- O web já usa **Recharts 3.10.1** pelo componente `components/ui/chart.tsx` (shadcn) e pelo `components/ds/chart-card`, no gráfico de linha do fluxo de caixa. **Sem dependência nova.**
- Cartões de indicador com a variação (seta e percentual, com texto, não só cor); barras, linhas e rosca; clique no ponto ou na barra abre o detalhamento num painel lateral, com tabela.
- Cada gráfico tem a **tabela equivalente** acessível (WCAG 2.2 AA), tema claro e escuro, e larguras de 375, 768 e 1440.
- O Dashboard de quem não tem a permissão ganha os blocos do dia da unidade pelas permissões que a pessoa já tem (G9), no lugar de "Ainda sem dados".

## 7. Plano de execução

Protocolo do CLAUDE.md §3 em cada passo: contrato antes da tela; tarefa e prompt do Codex commitados; `pnpm codex:task` numa worktree; scope guard e `pnpm check --e2e`; parecer em `.ai/reports/`; merge no `develop` local; um relato a cada entrega.

| Passo | Quem | Entrega | Contratos |
|---|---|---|---|
| C-22 | Claude | Frente 1: migração, API, testes e as fachadas do web | 0.16.0 |
| T-0033 | Codex | Telas do caixa (receita extra, pedido de estorno, retirada do suprimento, conferência), receita recebida, despesa já paga e despesas fixas | — |
| C-23 | Claude | Frente 2: estorno de transferência, cancelar preço agendado, anular contato do CRM | 0.23.0 (feita em 29/11) |
| T-0034 | Codex | O padrão "Alterar" e "Excluir" e o mapa da seção 5.2 em todas as telas (menos o fiscal) | — |
| C-24 | Claude | Frente 3: permissão, seed, API de agregação e detalhamento, desempenho | 0.18.0 |
| T-0035 | Codex | Painel gerencial no Dashboard e os blocos do dia | — |

- **Numeração:** C-21, T-0029 e T-0032 ficam livres para a sessão do M13; se o `develop` já tiver usado algum destes números quando o passo começar, sigo para o próximo livre.
- **Antes de cada merge:** trazer o `develop` mais novo para a branch, porque a sessão do M13 também integra.
- **ROADMAP:** o painel adianta parte do M12 (etapa 8, Dashboard e relatórios) a pedido do proprietário; exportação de planilhas continua no M12.
- **Homologação:** o roteiro de cada frente entra no README ("Testar o caixa e as despesas", "Testar o Alterar e o Excluir", "Testar o painel gerencial").

## 8. Riscos

| Risco | Mitigação |
|---|---|
| Receita extra usada para receber venda sem nota nem direito de dose | Categorias de venda recusadas; limite por lançamento; conferência de toda sessão com receita extra; o painel mostra receitas extras por operador |
| Despesa já paga sem o olho de outra pessoa | Conferência posterior obrigatória, alerta até conferir, auditoria; o painel separa as despesas já pagas |
| Despesa fixa gerada em dobro | Índice único por modelo e mês; o job é idempotente |
| "Excluir" entendido como apagar | A confirmação diz o efeito real; nada do livro-razão é apagado; o histórico mostra o estorno |
| Painel lento com a base real | Agregação no banco, índices por data e unidade, meta de p95 medida antes da tela |
| Conflito com a sessão do M13 | Contratos 0.16.0 em diante; sem tocar em `modules/fiscal` e `features/fiscal`; `develop` atualizado antes de cada merge |
