# Etapa 6 — M09 Pacotes de vacinação (Fase A, análise)

> **Situação:** análise iniciada em 22/11/2026, a pedido do proprietário ("Comece a trabalhar o módulo Pacotes e CRM").
>
> **Origem:** a Etapa 4 deixou para este módulo três regras, com o jurídico:
> - **decisão 4:** o crédito do cliente;
> - **decisão 15:** a validade das doses compradas;
> - o cancelamento de doses já pagas, pelo Código de Defesa do Consumidor (CDC).
>
> **Fase B feita em 22/11/2026** (seção 3, ADR-0016): o código começa pela C-18.
>
> **Decisões P1 a P7 aprovadas pelo proprietário em 22/11/2026**, todas como recomendadas (seção 4). P3, P4, P7 e o termo ainda passam pelo jurídico antes do uso com clientes; P10, pelo contador.

## 1. Objetivo

Vender **pacotes de vacinação**, como "1º ano do bebê", "esquema completo de HPV" ou "adolescente", com preço fechado. Cada dose do pacote vira um **direito de dose** do M05, que a sala de vacina (M08) consome dose a dose, ao longo de meses.

O sistema precisa:
- mostrar a cada momento quanto do pacote foi aplicado e quanto falta;
- avisar as doses atrasadas;
- tratar a troca, o cancelamento e a devolução com regras claras e escritas no termo que o cliente assina.

## 2. Fase A — Análise

### 2.1 O que já existe e o pacote reaproveita

| Peça | Onde | Uso no pacote |
|---|---|---|
| Venda a pessoa, com pagador, beneficiários, desconto com alçada, cortesia e número | M05 (4a) | O pacote é um **item da venda**. Ele não é uma venda à parte |
| Direitos de dose (`dose_entitlements`), um por dose, com troca de beneficiário e cancelamento | M05 | O pacote cria os direitos de todas as suas doses na confirmação |
| Pagamento à vista, PIX e cartão parcelado (recebíveis por parcela) | M05 e M06 | Paga o pacote; o parcelamento no cartão já existe |
| Cancelamento com devolução, aprovado por outra pessoa, pela forma do pagamento | M05 | Devolve as doses não aplicadas, pelo valor da regra do P4 |
| Tabela de preços da rede e da unidade, com vigência | M05 | O preço do pacote segue a mesma regra |
| Aplicação que consome o direito e baixa o estoque | M08 | Sem mudança: a dose do pacote é um direito como outro |
| Cartão de vacinas e situação vacinal (SBIm) | M08, ADR-0014 | Avisa, na venda, a dose que a pessoa já tomou; calcula as doses atrasadas do pacote |
| NFS-e no pagamento | M13 | A nota sai do pacote inteiro no pagamento (ver 2.6) |

### 2.2 Dentro do escopo (proposta)

| # | Item | Como |
|---|---|---|
| 1 | **Catálogo de pacotes** (rede) | Nome, descrição, faixa etária indicada, composição (vacina × número de doses, com a ordem e o intervalo sugerido de cada dose) e situação (ativo ou inativo). A composição de um pacote vendido nunca muda: editar cria uma **versão** nova |
| 2 | **Preço do pacote** | Da rede e da unidade, com vigência, como a tabela de vacinas. A tela mostra a economia em relação às doses avulsas |
| 3 | **Venda do pacote** | O pacote entra no rascunho como item (`itemKind = package`), com um beneficiário. Na confirmação, a venda guarda a versão do pacote e cria um direito de dose por dose |
| 4 | **Valor de cada dose** | Na confirmação, o preço do pacote é **rateado** entre as doses (pelo preço avulso de cada vacina, com o resto na última). O rateio fica gravado no direito e serve para o cancelamento, a devolução e, na Etapa 7, o repasse |
| 5 | **Acompanhamento** | Na venda e no cadastro do paciente: o pacote com as doses aplicadas, as a aplicar e as atrasadas, e a previsão de cada uma pelo intervalo do pacote e pelo calendário |
| 6 | **Troca de vacina** | Uma dose pendente troca de vacina dentro do pacote (P6), com motivo, aprovação de outra pessoa e auditoria |
| 7 | **Cancelamento e devolução** | Cancelar o pacote inteiro ou só as doses pendentes, pela regra do P4, com aprovação de outra pessoa (como na 4a) |
| 8 | **Termo do pacote** | Texto versionado com as regras (validade, troca, cancelamento e devolução). A venda guarda a versão aceita, e o recibo do pacote o traz para a assinatura (P10) |
| 9 | **Alertas e relatórios** | Doses de pacote atrasadas, pacotes parados há mais de N dias e doses vendidas e não aplicadas por unidade. Esta última é o passivo de serviço que o contador acompanha |
| 10 | **Integração com o CRM (M11)** | As doses de pacote atrasadas entram na lista de contatos da recepção como **lembrete de serviço já comprado**, que não é oferta (ver o M11) |

### 2.3 Fora do escopo (desta etapa)

- **Plano mensal por assinatura**, com cobrança recorrente no cartão: exige um serviço pago de cobrança recorrente e outro contrato com o cliente (P2).
- **Crediário próprio**, com carnê ou boleto da clínica para pessoa física: inadimplência, cobrança e registro de boleto (decisão 7 da Etapa 4).
- **Aplicação do pacote em outra unidade** e o repasse entre unidades e CNPJs: Etapa 7 (M10). Até lá, a dose é aplicada na unidade da venda, como hoje.
- **Pacote para empresa cliente:** a empresa já tem o preço por contrato (4b). Fica para quando a operação pedir.
- **Agendamento das doses:** M07. Até lá, o pacote mostra a **previsão** de cada dose, sem marcar horário.

### 2.4 Quem faz o quê (proposta)

| Permissão | Escopo | O que faz |
|---|---|---|
| `packages.read` *(nova)* | unidade | Ver o catálogo de pacotes e os preços (para vender) |
| `packages.manage` *(nova, sensível)* | rede | Criar e editar pacotes e versões, e os preços da rede |
| `sales.write` *(existe)* | unidade | Vender o pacote e trocar o beneficiário |
| `sales.approve` *(existe)* | unidade | Aprovar a troca de vacina e o cancelamento com devolução |
| `sales.prices.manage` *(existe)* | unidade | O preço do pacote na unidade |

- **Seed:** a Recepção e o Gerente recebem `packages.read`; o Administrador recebe `packages.manage`.
- **Regra 0.3.3:** gerir exige a leitura.

### 2.5 Regras de negócio (a confirmar com o jurídico)

1. **Composição fixa.** O pacote vendido guarda a versão. Mudar o pacote no catálogo não muda as vendas feitas.
2. **Uma pessoa por pacote.** O beneficiário é obrigatório e é o mesmo para todas as doses. A troca de beneficiário, que já existe, vale para o pacote inteiro e só sem dose aplicada.
3. **Faixa etária:** fora da faixa indicada, a venda mostra um aviso e pede confirmação. A aplicação (M08) já avisa idade e intervalo de cada dose.
4. **Dose já tomada:** se o cartão mostra que a pessoa já tomou uma vacina do pacote, a venda avisa. A recepção escolhe entre o pacote (e depois troca ou cancela aquela dose) e as doses avulsas.
5. **Ordem das doses:** a aplicação consome a próxima dose pendente da mesma vacina no pacote, pela ordem.
6. **Pagamento:** pela regra do P2. Hoje o M08 não exige a venda paga para aplicar. No pacote, a recomendação é exigir o pacote pago antes da 1ª dose (P2).
7. **Cancelamento parcial:** só as doses **pendentes**. A aplicada nunca é cancelada; o estorno da aplicação (M08) a devolve para pendente.
8. **Valor devolvido:** pela regra do P4, **nunca acima do que foi pago**, e calculado pelo sistema a partir do rateio gravado na venda.
9. **Validade:** pela regra do P3. A recomendação é sem expiração automática, e o estado "expirada" continua sem uso.
10. **Unificação de cadastros:** marcar como duplicado quem tem dose de pacote pendente já exige `sales.approve` (S19). As leituras juntam as duas pessoas.

### 2.6 Dinheiro, nota fiscal e contabilidade (a confirmar com o contador)

- **Receita antecipada:** o pacote pago e não aplicado é um adiantamento de cliente, um passivo de serviço a prestar.
  - O livro-razão financeiro registra o recebimento como hoje.
  - O relatório "doses vendidas e não aplicadas", com o valor do rateio, dá ao contador o saldo a reconhecer.
- **NFS-e:** pela decisão do M13, a nota sai no **pagamento**, com o valor do pacote inteiro.
  - **A perguntar ao contador:** o cancelamento parcial meses depois, quando a nota já não pode ser cancelada no prazo do município. Pode ser por nota de crédito, por abatimento ou por emitir a nota por dose aplicada no pacote.
  - Isso **não bloqueia** o M09, que já guarda o rateio por dose. Se o contador preferir a nota por dose aplicada, a fila do M13 passa a ler a aplicação.
- **Cartão parcelado:** o parcelamento é do adquirente. A clínica recebe as parcelas mesmo se o cliente cancelar; a devolução no cartão já existe (estorno com débito do adquirente).

### 2.7 Base legal (a validar com o jurídico)

- **CDC, art. 6º, III, e art. 54, § 4º:** informação clara e cláusula limitativa em destaque no contrato de adesão. O termo do pacote precisa dizer validade, troca, cancelamento e devolução, e a recepção entrega uma via.
- **CDC, art. 51, IV:** é nula a cláusula que deixe o consumidor em desvantagem exagerada. Perder o valor pago por dose não aplicada tende a ser abusivo, e daí a recomendação do P3.
- **CDC, art. 49 (arrependimento em 7 dias):** vale para a venda fora do estabelecimento, como telefone, WhatsApp ou site. No balcão, não é obrigatório.
  - **Recomendação:** dar os 7 dias de qualquer forma, com devolução integral se nenhuma dose foi aplicada.
- **Desconto condicionado ao pacote completo:** cobrar as doses aplicadas pelo preço avulso no cancelamento é prática comum. Fica válido se estiver no termo e o total nunca passar do valor pago. É a recomendação do P4, a confirmar.
- **Publicidade:** o anúncio do pacote com preço segue as mesmas regras do M11 (RDC 96/2008 e CDC). Os textos de venda passam pelo jurídico.

### 2.8 Integrações

- **M05:**
  - novo tipo de item, `package`;
  - o rateio na confirmação;
  - a regra de devolução do P4 no cancelamento;
  - o recibo do pacote, com o termo.
- **M08:** a fila da sala de vacina mostra "dose 2 de 3 do pacote 1º ano". A regra do P2 entra na aplicação.
- **M11:** doses de pacote atrasadas na lista da recepção (lembrete de serviço já comprado).
- **M12:** pacotes vendidos, doses a aplicar e o passivo por unidade.
- **M13:** a nota do pacote (2.6).
- **Marco ★:** importar do SuaERPWeb os pacotes vendidos com doses a aplicar, com a origem `legacy`.

## 3. Fase B — Arquitetura (22/11/2026, depois das decisões P1–P7; ADR-0016)

### 3.1 Modelo de dados (todas as tabelas com `tenant_id`, RLS e FORCE)

| Tabela | Conteúdo | Regras |
|---|---|---|
| `vaccine_packages` *(nova)* | Nome (e a chave normalizada, única), descrição, faixa etária indicada (meses, de e até, opcionais), situação (ativo ou inativo), versão atual e a trava otimista | Inativo não é vendido; não se exclui |
| `vaccine_package_versions` *(nova)* | Uma linha por versão da composição, com quem criou e quando | **Só inclusão.** Editar a composição cria a versão seguinte |
| `vaccine_package_items` *(nova)* | Versão, posição, vacina, número de doses (1 a 10) e o intervalo sugerido entre as doses (dias, opcional) | **Só inclusão**, junto com a versão. A vacina precisa estar ativa e ter linha do cartão |
| `package_terms` *(nova)* | O termo do pacote (P9): versão, texto, rascunho ou publicado, quem publicou | Como os termos do M02: publicado é imutável; vender exige um publicado |
| `sale_prices` *(muda)* | Ganha `package_id` e o tipo `package` | O preço do pacote segue a regra das vacinas: da rede e da unidade, com vigência, nunca retroativo |
| `sale_items` *(muda)* | Ganha o tipo `package`, `package_id`, `package_version_id` e `package_term_id` (a versão do termo aceita) | No pacote: beneficiário obrigatório, quantidade 1 e sem `intent` (as doses nascem "agendar") |
| `dose_entitlements` *(muda)* | Ganha `list_price` (preço avulso da vacina na unidade, na confirmação), `allocated_amount` (a parte do total do item) e `package_item_position` (a posição da vacina na composição) | Preenchidos na confirmação dos itens de **pacote** (C-19a: as doses avulsas continuam com a regra do N12). O banco confere que os rateios de um item somam o total dele. No pacote, o número da dose é por vacina |
| `sale_requests` *(muda)* | Novo tipo `package_swap` (troca de vacina de uma dose pendente, P6) | Aprovado por outra pessoa, como os outros pedidos |

### 3.2 Venda (M05)

1. **Rascunho:** o item `{ itemKind: 'package', itemId: <pacote>, beneficiaryPersonId, quantity: 1 }`.
   - O preço vem da tabela, como nas vacinas.
   - O desconto do item e o da venda seguem a alçada (decisão 2 da Etapa 4).
   - **Avisos, sem bloquear:**
     - beneficiário fora da faixa etária indicada;
     - beneficiário que já tomou uma vacina do pacote (pelo cartão, ADR-0014).
2. **Confirmação**, na mesma transação de hoje, mais:
   - a versão atual do pacote e a versão publicada do termo ficam no item;
   - **preço avulso de cada vacina na unidade:** sem preço avulso de alguma, a venda recusa (`package.vaccine_without_price`), porque a regra de devolução (P4) depende dele;
   - **um direito de dose por dose,** pela ordem da composição, com `doseIndex` por vacina, `intent = scheduled`, `list_price` e `allocated_amount`;
   - **rateio:** o total do item (já com os descontos) é dividido pelas doses na proporção do preço avulso, em centavos, pelo maior resto. A soma fecha com o total do item, e o banco confere.
3. **Recibo:** o recibo do pacote traz a composição, o total, a economia sobre o avulso e o termo aceito, com o espaço da assinatura (P9). Imprime uma via para o cliente.

### 3.3 Aplicação (M08)

- **P2:** a dose de pacote só é aplicada com a venda paga (`paid` ou `partially_refunded`). Senão, `application.package_not_paid` (422).
- **Ordem:** a fila e as opções da aplicação mostram "dose 2 de 3 — Pacote 1º ano". A aplicação consome o direito pendente de menor posição da mesma vacina no pacote.
- **Estorno da aplicação:** devolve o direito a pendente, como hoje.

### 3.4 Troca de vacina (P6) e cancelamento (P4 e P7)

**Troca pela mesma linha do cartão (`package_swap`):**
- `sales.write` pede, com o motivo; outra pessoa com `sales.approve` aprova. É o mesmo fluxo de controle duplo dos outros pedidos.
- **Regras:**
  - a dose está pendente;
  - a vacina nova está ativa e tem a mesma linha do cartão;
  - o preço avulso e o rateio da dose **não mudam** (sem diferença de preço).
- **Vacina de outra linha:** cancela-se a dose (regra abaixo) e vende-se a outra vacina avulsa.

**Cancelamento com devolução** (pedido `cancellation`, que já existe):
- No item de pacote, o pedido diz **quais** doses pendentes saem (`entitlementIds`), em vez da quantidade.
- **O valor a devolver vem da função pura `packageRefund()`** (contratos 0.14.0), a mesma na API e na tela:

```
pago no item (T)                 = total do item
cobrado pelo avulso (C)          = soma do list_price das doses aplicadas e das que continuam pendentes
devolução acumulada permitida    = máx(0, T − C)
devolução agora                  = máx(0, devolução acumulada permitida − já devolvido no item)
```

- **Consequências da fórmula:**
  - sem nenhuma dose aplicada e cancelando todas, devolve tudo (P4), a qualquer tempo, o que cobre o arrependimento de 7 dias (P7);
  - cancelar só uma parte "quebra" o pacote: as doses que ficam passam a valer pelo avulso;
  - nunca devolve mais do que foi pago e nunca cobra a diferença do cliente.
- **A devolução sai pela forma do pagamento** (decisão 4 da Etapa 4; P5, sem crédito do cliente).

### 3.5 Validade e alertas (P3)

- **Sem expiração:** o estado `expired` continua sem uso. A dose fica até ser aplicada, trocada ou cancelada.
- **Alertas da unidade** (`/sales/alerts`, que já existe):
  - dose de pacote com a previsão vencida há mais de 30 dias;
  - pacote parado: dose pendente e nenhuma aplicação há mais de 90 dias.
- **Previsão de cada dose:**
  - a 1ª dose de cada vacina vale a partir da venda;
  - as seguintes, a partir da dose anterior do mesmo item mais o intervalo sugerido;
  - o cartão (situação vacinal) continua sendo a referência clínica.
- **CRM (M11):** as doses de pacote entram na lista "Doses compradas" quando o calendário já as libera, como os outros direitos.

### 3.6 Rotas novas (resumo)

| Rota | Permissão |
|---|---|
| `GET /vaccine-packages` (busca, situação, cursor), `GET /vaccine-packages/:id` (com a versão atual e as anteriores) | `packages.read` |
| `POST /vaccine-packages`, `PATCH /vaccine-packages/:id` (nome, descrição, faixa), `POST /vaccine-packages/:id/deactivate` e `/reactivate` (situação, como os serviços vendáveis), `POST /vaccine-packages/:id/versions` (composição nova) | `packages.manage` (rede) |
| `GET /package-terms`, `POST /package-terms` (rascunho), `POST /package-terms/:id/publish` | leitura: `packages.read`; escrita: `packages.manage` |
| `POST /sale-prices` com `itemKind: package` (já existe) | `sales.prices.manage` |
| `POST /sales/:id/package-swap` (rota própria desde a C-19b; cria o pedido `package_swap`) | `sales.write`; aprovação com `sales.approve` |

- **Problemas novos:**
  - `package.inactive`;
  - `package.vaccine_without_price`;
  - `package.term_missing`;
  - `package.swap_other_line`;
  - `application.package_not_paid`.
- **Auditoria:** `package.created`, `package.updated`, `package.version_created`, `package_term.published` e os pedidos de troca, nos eventos de pedido que já existem.

### 3.7 Permissões

- `packages.read` (já existia): Recepção, Caixa, Gerente e Administrador.
- `packages.manage` (nova): só de rede, sensível; o Administrador.
- **Regra 0.3.3:** gerir exige a leitura.

### 3.8 Testes obrigatórios

- **Função pura `packageRefund()`,** por tabela de casos:
  - nada aplicado;
  - parte aplicada;
  - cancelamento em duas vezes;
  - avulso acima do pago;
  - descontos.
- **Rateio:** fecha no centavo, com descontos e preço avulso desigual.
- **Venda:**
  - pacote inativo;
  - vacina sem preço;
  - sem termo publicado;
  - a versão e o termo gravados no item;
  - os direitos com `list_price` e `allocated_amount`.
- **Aplicação:** recusada sem a venda paga; aceita depois de paga; a ordem das doses.
- **Troca:**
  - pela mesma linha;
  - outra linha recusada;
  - quem pede não aprova.
- **Cancelamento:**
  - total sem dose aplicada (devolução integral);
  - parcial com uma aplicada (pelo avulso);
  - a devolução pela forma do pagamento.
- **Banco:**
  - a versão e os itens só de inclusão;
  - o rateio que não fecha é recusado.
- **Isolamento:** a matriz com as rotas novas e as tabelas novas na matriz de RLS.

### 3.9 Telas (Codex, T-0027)

- **Catálogo de pacotes:**
  - lista e detalhe com as versões;
  - criação e edição da composição;
  - o termo do pacote (rascunho e publicação).
- **Preços:** o pacote na tabela de preços, que já existe.
- **Venda:**
  - escolher o pacote, com a composição, a economia sobre o avulso e os avisos de faixa etária e de dose já tomada;
  - o recibo do pacote com o termo.
- **Acompanhamento:** na venda e no cadastro do paciente, as doses aplicadas, a aplicar e atrasadas, com a previsão.
- **Pedidos:**
  - a troca de vacina;
  - o cancelamento com a escolha das doses e a devolução calculada pela mesma função.

### 3.10 Plano de execução

| Passo | Quem | O quê |
|---|---|---|
| C-18 | Claude | ✅ 27/11/2026: contratos 0.14.0, migração `20261127100000_m09_pacotes_catalogo`, permissão `packages.manage`, catálogo, versões e termo do pacote, `packageAllocationCents()` e `packageRefundCents()`, testes |
| C-19a | Claude | ✅ 27/11/2026 (contratos 0.14.1, migração `20261127200000_m09_venda_do_pacote`): preço do pacote, item `package` na venda a pessoa (versão e termo gravados no rascunho), direitos de dose com o preço avulso e o rateio (o banco confere a soma), regra de pagamento na aplicação (P2) |
| C-19b | Claude | ✅ 27/11/2026 (contratos 0.14.2, migração `20261127300000_m09_troca_e_cancelamento`): troca de vacina por `POST /sales/:id/package-swap` (pedido `package_swap`), cancelamento das doses escolhidas com `packageRefundCents()`, avisos do rascunho, previsão das doses (`packageDueDates`) e os alertas `package_dose_overdue` e `package_stalled` |
| T-0027 | Codex | Telas (3.9), sobre as fachadas |
| C-20 | Claude | E2E de ponta a ponta e o roteiro "Testar a Etapa 6 sozinho" |

O uso com clientes reais espera:
- o jurídico aprovar o termo (`.ai/legal/termo-pacote-vacinas-minuta.md`) e as regras P3, P4 e P7;
- o contador responder a P10.

## 4. Decisões do proprietário (com o jurídico e o contador)

| # | Decisão | Recomendação do Claude |
|---|---|---|
| P1 | **Pacote fixo ou montado no balcão?** | **Fixo**, montado pela rede no catálogo, com preço da rede e da unidade. Um "pacote montado" no balcão é uma venda comum com desconto, dentro da alçada |
| P2 | **Como se paga?** | **Pago na venda**: à vista, PIX ou cartão parcelado no adquirente. A 1ª dose só com o pacote pago. Sem crediário próprio e sem plano mensal nesta etapa |
| P3 | **Validade das doses compradas** (decisão 15) | **Sem expiração automática.** A dose fica até ser aplicada, trocada ou cancelada com devolução. O sistema avisa a dose atrasada e o pacote parado |
| P4 | **Quanto se devolve no cancelamento** com doses já aplicadas | **As aplicadas pelo preço avulso da data da venda, sem multa, nunca acima do valor pago.** Sem nenhuma dose aplicada, devolução integral. Fica escrito no termo |
| P5 | **Crédito do cliente** (decisão 4) | **Agora não.** A devolução segue pela forma do pagamento, como já funciona. O crédito entra se a operação pedir, preso ao CNPJ que recebeu |
| P6 | **Troca de vacina dentro do pacote** (falta no mercado, troca de marca, dose já tomada em outro lugar) | **Pela mesma linha do cartão** (mesmo grupo, como gripe tri por quadri), sem diferença de preço e com a aprovação de outra pessoa. Outra vacina vira troca de item com diferença, como na 4a |
| P7 | **Arrependimento em 7 dias** | **Dar em qualquer venda de pacote**, com devolução integral se nenhuma dose foi aplicada |
| P8 | **Quais pacotes a rede vende hoje** (nomes, composição, preços) | O proprietário manda a lista atual do SuaERPWeb, e o Claude monta o catálogo de teste com dados fictícios no mesmo formato |
| P9 | **Termo do pacote** | **O Claude faz a minuta e o jurídico aprova**, como no C4 do M11. A venda guarda a versão aceita |
| P10 | **Nota fiscal do pacote** | Com o contador (2.6). Não bloqueia o início |

**Respostas do proprietário em 22/11/2026:**

| # | Decisão |
|---|---|
| P1 | **Fixo no catálogo**, com preço da rede e da unidade; no balcão, só o desconto da alçada |
| P2 | **Pago na venda** (à vista, PIX ou cartão parcelado); a 1ª dose só com o pacote pago |
| P3 | **As doses não vencem**: ficam até serem aplicadas, trocadas ou canceladas com devolução |
| P4 | **As aplicadas pelo preço avulso** da data da venda, sem multa, nunca acima do valor pago; sem dose aplicada, devolução integral |
| P5 | **Sem crédito do cliente agora**: a devolução segue pela forma do pagamento |
| P6 | **Troca pela mesma linha do cartão, sem diferença**, com a aprovação de outra pessoa; outra vacina vira troca de item com diferença |
| P7 | **7 dias de arrependimento em qualquer venda de pacote**, com devolução integral se nenhuma dose foi aplicada (veio junto com o P4) |
| P8 | Pendente: a lista de pacotes atual do SuaERPWeb |
| P9 | Como no C4 do M11: o Claude faz a minuta e o jurídico aprova |
| P10 | Pendente, com o contador; não bloqueia |

## 5. Ordem sugerida

1. ~~Decisões P1 a P7 e P9 (proprietário)~~ aprovadas em 22/11/2026; P3, P4, P7 e o termo seguem para o jurídico.
2. ~~Fase B completa e ADR-0016~~ feitas em 22/11/2026 (seção 3); contratos 0.14.0 na C-18 (a 0.13.0 foi do M07a, em 23/11/2026).
3. Banco e API (Claude): catálogo, preços, venda, rateio, regra de pagamento na aplicação, troca, cancelamento, alertas e testes de isolamento.
4. Telas (Codex): catálogo, venda do pacote, acompanhamento na venda e no paciente, troca e cancelamento.
5. E2E de ponta a ponta e roteiro "Testar a Etapa 6 sozinho".
6. Homologação.

## 6. Pedido de 28/11/2026: o módulo completo (análise do que já existe)

O Luis pediu, em 28/11, o módulo de pacotes inteiro, integrado aos pacientes, à agenda, ao prontuário, ao estoque por lote, às vendas, ao financeiro e às unidades: 6 blocos e 10 testes de aceite. O pedido chegou pela sessão do financeiro e está em `side-session-notes/…/pedido-pacotes-2026-11-28.md`. Ele pede para examinar o código antes de mudar.

### 6.1 O que já existe (M05, M07a, M08, C-18, C-19 e T-0027)

| Pedido | Situação hoje |
|---|---|
| Criar, editar e inativar o modelo; vacinas e doses | ✅ Catálogo da rede com versões (C-18) |
| Composição, preço e termo gravados na venda; mudanças só para as vendas novas | ✅ Versão e termo no item; preço avulso e rateio em cada dose (C-19a) |
| Quem recebe ≠ quem paga; um responsável paga os pacotes de dois filhos, cada um com o seu saldo | ✅ Pagador na venda, beneficiário por item, direitos de dose por pessoa |
| Unidade, data, atendente, desconto e forma de pagamento | ✅ Venda do M05. Parcelado só no cartão (P2) |
| Saldo de doses por vacina; a aplicação consome a dose e movimenta o lote | ✅ M08 (ADR-0013) |
| Vender e aplicar na mesma visita | ✅ Depois do pagamento (P2) |
| Agendar várias doses na mesma visita, aplicar só algumas; a falta e a remarcação mantêm a dose | ✅ M07a |
| Reserva de estoque separada da baixa | ✅ M07a (ADR-0018) |
| Uma confirmação, três efeitos (prontuário, consumo e baixa), protegida de clique duplo e de duas telas | ✅ M08: transação, trava da dose e `Idempotency-Key` |
| Itens disponíveis na sala de vacinação; validade, saldo e unidade do lote | ✅ M08 |
| Cancelar os itens disponíveis com motivo e devolução; o aplicado fica | ✅ C-19b (P4) |
| Corrigir com permissão e auditoria | ✅ Estorno da aplicação por outra pessoa (M08) |
| Doses do pacote no paciente, com a previsão | ✅ Parcial (T-0027): faltam o resumo do topo e os dados da aplicação |
| Pacientes com retorno previsto e sem agendamento | ✅ Parcial: CRM "Doses compradas" e as pendências do M07a |
| Histórico vacinal único | ✅ Cartão de vacinas (ADR-0014); falta mostrar a origem (avulsa ou pacote) |

### 6.2 O que falta (sem decisão do proprietário)

- **Modelo:**
  - duplicar;
  - o resumo comercial: soma do avulso, preço do pacote e desconto em reais e em %.
- **"Meus pacotes" na ficha:**
  - o topo: pacote, compra, doses contratadas, aplicadas e disponíveis, próximo retorno, pago e saldo;
  - uma linha por dose, com a data agendada e, depois da aplicação, a data, a unidade, o lote e o profissional;
  - as ações (agendar, reagendar, registrar a aplicação e o extrato).
- **"Coberto pelo pacote"** no fechamento do atendimento e na venda na chegada.
- **Descarte (teste 10):** o estorno da aplicação hoje devolve a dose ao lote. Falta a opção "produto descartado", que estorna e registra a perda física.
- **Busca por lote:** localizar os pacientes atendidos com um lote (leitura de dado de saúde: permissão e auditoria).
- **Relatórios:**
  - pacotes vendidos, recebido e a receber, doses aplicadas e pendentes, pessoas a chamar;
  - para as compras: doses a entregar por vacina, agendadas no período e estoque por unidade.
- **Origem e comprovante:** a origem no histórico vacinal; o comprovante da aplicação com o próximo retorno.
- **Testes:** os 10 testes de aceite automatizados, com o resultado registrado.

### 6.3 O que depende de decisão do proprietário (Q1 a Q4, 28/11)

| # | Tema | Hoje | Por que pede decisão |
|---|---|---|---|
| Q1 | Uso entre unidades | Só na unidade da venda (decisão 5 do M05/M06, adiada para a Etapa 7) | Entre CNPJs diferentes, uma unidade gasta o estoque da venda da outra: falta o acerto entre eles (M10) |
| Q2 | Prazo de utilização | Sem prazo (P3) | Prazo com perda do valor pago é cláusula de risco (CDC art. 51, IV) |
| Q3 | Parcelas com vencimento na venda a pessoa | Parcelado só no cartão (P2) | Crediário próprio é cobrança da clínica, e a regra "1ª dose só pago" muda |
| Q4 | Envio oficial à RNDS | Não existe | Depende de credenciamento e certificado externos |

**Respostas do proprietário em 28/11/2026, todas como recomendadas:**

| # | Decisão |
|---|---|
| Q1 | **Uso entre unidades do mesmo CNPJ:** o pacote marca as unidades autorizadas. O saldo é da pessoa, a venda fica com a unidade de origem e o lote baixa na unidade que aplicou. Entre CNPJs diferentes, só depois do acerto da Etapa 7 (M10) |
| Q2 | **Prazo configurável, sem perda:** cada pacote pode ter um prazo de uso (vazio = sem prazo, como no P3). Vencido o prazo, a dose não é mais aplicada e o valor dela volta pela regra de cancelamento (P4), sem multa nem perda. O jurídico confere |
| Q3 | **Parcelado só no cartão** (P2 mantido): o financeiro mostra as parcelas a receber da adquirente. A 1ª dose sai com o pacote pago no cartão |
| Q4 | **RNDS com envio simulado:** cada aplicação ganha a situação do envio, o identificador, o erro e o reprocessar, com um transmissor simulado (como a NFS-e). O envio real entra depois do credenciamento e do certificado |

### 6.4 Plano de execução (números C-25 e T-0036 em diante; contratos 0.19.x)

| Passo | Quem | O quê |
|---|---|---|
| C-25 | Claude | **Condições do modelo:** prazo de uso e unidades autorizadas gravados na versão, para valerem as condições da data da venda. Também: duplicar o modelo, o resumo comercial e o prazo de cada dose na confirmação. **Regras:** a dose vencida não é aplicada nem agendada; outra unidade do mesmo CNPJ, se autorizada, aplica e agenda. **Alertas:** pacote vencido com dose a devolver. **Feita em 28/11** (contratos 0.19.0; ver 6.5) |
| C-26 | Claude | **Ficha e aplicação:** a leitura "Meus pacotes" (resumo, linhas das doses com o agendamento e a aplicação: data, unidade, lote e profissional). Também: o estorno com "produto descartado" (estorno + perda), os pacientes por lote (auditado) e a origem da aplicação no histórico. **Feita em 28/11** (contratos 0.19.1; ver 6.6) |
| C-27 | Claude | **Relatórios e envio:** os relatórios (vendidos, recebido e a receber, doses aplicadas e pendentes, pessoas a chamar) e a demanda para as compras (doses a entregar por vacina, agendadas e estoque por unidade). Também o envio oficial simulado (situação, identificador, erro e reprocessar, sem duplicar). **Feita em 28/11** (C-27a 0.19.2 e C-27b 0.19.3; ver 6.7 e 6.8) |
| T-0036 | Codex | Telas: modelo (condições, duplicar, resumo), "Meus pacotes" e o extrato, "Coberto pelo pacote", estorno com descarte, pacientes por lote, relatórios e a situação do envio. **Aprovada em 28/11** (`.ai/reports/T-0036-review.md`) |
| C-28 | Claude | Os 10 testes de aceite automatizados, com o resultado registrado, e o roteiro de acesso. **Feita em 28/11**: 10 de 10 (`.ai/reports/M09-aceite-2026-11-28.md`; ver 6.9) |

### 6.5 C-25: como ficou

- **Condições na versão:** `usage_months` e `unit_ids` em `vaccine_package_versions`. Uma versão nova nasce quando muda a composição ou as condições; a venda grava a versão, então as condições valem as da data da venda (teste 7 do pedido).
- **Prazo de cada dose:** `dose_entitlements.usable_until` = a data da confirmação (fuso da unidade da venda) mais os meses (`packageUsableUntil`). O dia gravado é o último de uso. Mudar o prazo do modelo depois não altera a venda feita.
- **Dose vencida (Q2):** não é aplicada (`package.expired`); não é agendada nem remarcada para depois do prazo. O status continua "a aplicar": o valor volta pelo cancelamento do P4, sem perda. O alerta `package_expired` substitui o de dose atrasada; o CRM tira a dose vencida das "doses compradas".
- **Entre unidades (Q1):** a dose de pacote vale na unidade da venda e nas autorizadas pela versão vendida, se forem do mesmo CNPJ da venda (SSA e FOR, de outro CNPJ, ficam de fora até a Etapa 7). A conferência fica em `doseUseAt()` (aplicação e agendamento) e na guarda do banco da dose do agendamento (migração `20261128200100`). A aplicação já gravava a unidade e o lote de quem aplica; a venda continua da unidade de origem.
- **Mesmo saldo:** `GET /dose-entitlements?unitId&personId` traz também as doses de pacote da pessoa que valem na unidade.
- **Modelo:** `POST /vaccine-packages/:id/duplicate` e `GET /vaccine-packages/:id/pricing?unitId` (resumo comercial pela versão atual).

### 6.6 C-26: como ficou

- **"Meus pacotes"** (`GET /patients/:id/packages?unitId=`): para quem vende ou aplica na unidade, com leitura auditada (só contagens).
  - Mostra os pacotes vendidos na unidade e os que valem nela (Q1).
  - **Topo:** contratadas, aplicadas, disponíveis (a aplicar, inclusive as agendadas) e canceladas; próximo retorno (o agendamento mais próximo; sem ele, a menor previsão); prazo de uso.
  - **Valores:** pago e a receber, como a parte do item no pago líquido e no saldo da venda, pelo rateio dos totais dos itens. As parcelas do cartão são recebíveis da credenciadora e ficam no financeiro.
  - **Linhas:** uma por dose, com o agendamento em aberto e, depois da aplicação, data, unidade, lote e profissional.
  - A Recepção vê a unidade, o lote e o profissional da dose aplicada mesmo sem `applications.read`, como o pedido descreve; o histórico clínico completo continua em `applications.read`.
- **Estorno com o produto descartado** (teste 10):
  - `lossReason` no estorno: a dose volta a "a aplicar" para a pessoa, e no lote ficam a devolução (+1) e a perda (−1), na mesma transação.
  - A aplicação aponta a perda (`reversal_loss_movement_id`), conferida pela guarda do banco: uma dose, do mesmo lote e unidade, registrada por quem estorna.
  - O estorno continua exigindo outra pessoa e `applications.reverse`. A perda não entra no limite diário de perdas da unidade, que vale para a perda lançada no estoque.
- **Pessoas por lote** (`GET /applications/by-lot?lotId=`): nas unidades em que quem lê tem `applications.read`, com as estornadas e a origem; leitura auditada.
- **Origem:** `VaccineApplication.origin` diz se a dose veio de pacote (com o nome) ou de venda avulsa, no histórico e no comprovante da aplicação.

### 6.7 C-27a: relatórios e demanda

- **Resumo da unidade** (`GET /package-reports/summary`): o período é o dia da unidade. "Vendidos" são as vendas confirmadas no período; "aplicadas" são as aplicações do período na unidade, sem as estornadas. Pendentes, agendadas e vencidas são o retrato de hoje das doses vendidas na unidade. Os valores usam o mesmo rateio da aba "Meus pacotes".
- **Pessoas a chamar:** só a contagem (pessoas e doses). A lista com nomes é a "doses compradas" do CRM, com o consentimento conferido (C12). Assim o relatório não vira uma lista de contato sem controle.
- **Demanda para as compras** (`GET /package-reports/demand`): por vacina, nas unidades de quem lê:
  - a entregar: doses vendidas a aplicar, de pacote e avulsas, sem as de pacote vencidas;
  - agendadas: doses em aberto de agendamentos ativos no período, inclusive as "a vender na chegada";
  - estoque disponível por unidade: em mãos, menos reservado e bloqueado, nos lotes não vencidos;
  - o que falta para o agendado: agendadas menos o disponível e o já reservado.

### 6.8 C-27b: envio oficial à RNDS (simulado)

- **Fila `rnds_outbox`** (ADR-0013, seção 5): lê as aplicações e os estornos sem mudar a tabela da aplicação.
  - Cada aplicação nasce com o seu envio `register`, na mesma transação. O reprocessamento reusa a linha, então não há envio nem aplicação em duplicidade.
  - O estorno de uma aplicação já enviada (ou em envio) cria o `cancel`, que só sai depois do registro confirmado. Estornada antes do envio, a linha vira `skipped` e nada sai.
- **Situações:** a guarda do banco confere as mudanças (aguardando → enviando → confirmado ou erro; erro → aguardando, ao reprocessar). `confirmed` só existe com o identificador e o ambiente.
- **Na tela:** "Envio confirmado" só com a confirmação de um ambiente real (`officialRecordLabel`). O simulado aparece como "Envio simulado (sem valor oficial)".
- **Transmissor** (`RNDS_PROVIDER`): `simulated` fora de produção (recusado em produção); `disabled` em produção, quando a fila guarda os envios sem processar.
  - O simulado confirma com `SIM-RNDS-…`.
  - Para testar o erro, ele recusa a 1ª tentativa de um lote que começa com `RNDSFALHA`.
- **Fila:** a cada 30 s, como a de notas fiscais. Um erro passageiro tenta de novo em 1, 5, 15 e 60 minutos; um erro definitivo espera o reprocessar.
- **Falta para o envio real:** o credenciamento do estabelecimento na RNDS (CNES), o certificado digital e o transmissor FHIR do Registro de Imunobiológico Administrado. Também os dados que o registro exige e o cadastro ainda não pede (ver o M02: CNS, raça/cor, município de residência, se a RNDS os exigir). Nada disso entra no repositório.

### 6.9 Onde acessar e o que depende de configuração externa

**Onde acessar (no sistema, depois da integração no `develop`):**
- **Modelos:** menu **Pacotes** → `/pacotes` (lista, novo, detalhe com as versões, as condições, duplicar e o resumo comercial); termo em `/pacotes/termo`; relatórios em `/pacotes/relatorios` e demanda para as compras em `/pacotes/demanda`.
- **Venda:** `/vendas/nova` → item "Pacote de vacinação"; o termo para assinatura sai do detalhe da venda.
- **Ficha da pessoa:** `/pacientes/[id]` → aba **Meus pacotes** (o resumo e uma linha por dose, as ações e o extrato).
- **Agenda e sala de vacina:** `/agendamentos` e `/aplicacoes`, com o selo "Coberto pelo pacote"; estorno com o produto descartado e a situação do envio oficial na aplicação.
- **Estoque:** nas ações do lote, "Pessoas vacinadas com este lote".
- **API:** as rotas em `packages/contracts/openapi/openapi.json` (0.19.0 a 0.19.3; ver 6.5 a 6.8).

**O que depende de configuração externa (nada disso vai para o repositório):**
- **RNDS (envio oficial):** está pronto com o transmissor simulado e desligado em produção (`RNDS_PROVIDER`). O envio real pede:
  - o credenciamento do estabelecimento na RNDS, com o CNES das unidades;
  - o certificado digital;
  - o transmissor FHIR do Registro de Imunobiológico Administrado;
  - os dados que o registro exigir e o cadastro ainda não pede (CNS e outros, ver o M02).
- **Lembretes do retorno (WhatsApp):** simulados fora de produção e desligados em produção até a contratação do WhatsApp oficial (ADR-0019).
- **Parcelas do cartão:** os recebíveis nascem com a regra de taxa da credenciadora, que é cadastrada no financeiro. A baixa é manual, pelo extrato: não há integração automática com a credenciadora.
- **Nota fiscal da venda do pacote:** pelo M13 (NFS-e nacional, com o certificado A1), em andamento em outra frente.
- **Fora da integração técnica:**
  - o jurídico aprova o texto do termo do pacote (e o do histórico vacinal) antes do uso com clientes;
  - a lista de pacotes do sistema anterior (P8) e o contador (P10) seguem pendentes;
  - o uso entre CNPJs espera a Etapa 7.

