# Etapa 6 — M09 Pacotes de vacinação (Fase A, análise)

> **Situação:** análise iniciada em 22/11/2026, a pedido do proprietário ("Comece a trabalhar o módulo Pacotes e CRM").
>
> **Origem:** a Etapa 4 deixou para este módulo três regras, com o jurídico:
> - **decisão 4:** o crédito do cliente;
> - **decisão 15:** a validade das doses compradas;
> - o cancelamento de doses já pagas, pelo Código de Defesa do Consumidor (CDC).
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

## 3. Fase B — Arquitetura (esboço; fecha depois das decisões)

- **Tabelas novas** (todas com `tenant_id`, RLS e FORCE):
  - `vaccine_packages` (o pacote);
  - `vaccine_package_versions` (composição congelada, só INSERT);
  - `vaccine_package_items` (vacina, doses, ordem, intervalo sugerido);
  - `vaccine_package_prices` (rede ou unidade, vigência, só INSERT, como `sale_prices`);
  - `package_terms` (texto versionado do termo).
- **Tabelas que mudam:**
  - `sale_items` ganha `item_kind = 'package'` e `package_version_id`;
  - `dose_entitlements` ganha `package_sale_item_id`, `allocated_amount` (rateio) e `list_price` (preço avulso na venda, para o P4).
- **Guardas no banco:**
  - o rateio fecha com o total do item;
  - a versão do pacote não muda depois de vendida;
  - a troca de vacina só em dose pendente.
- **Devolução:** calculada numa função pura, nos contratos (como `placeOnVaccinationCard`), testada com tabela de casos. A API e a tela usam a mesma função.
- **Permissões:** `packages.read` e `packages.manage`, pelo seed, nas redes existentes.
- **ADR-0016 (proposto):** pacote como item da venda, rateio gravado por dose e devolução por função pura.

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

1. Decisões P1 a P7 e P9 (proprietário), com P3, P4, P7 e o termo validados pelo jurídico.
2. Fase B completa e ADR-0016; contratos 0.12.0.
3. Banco e API (Claude): catálogo, preços, venda, rateio, regra de pagamento na aplicação, troca, cancelamento, alertas e testes de isolamento.
4. Telas (Codex): catálogo, venda do pacote, acompanhamento na venda e no paciente, troca e cancelamento.
5. E2E de ponta a ponta e roteiro "Testar a Etapa 6 sozinho".
6. Homologação.
