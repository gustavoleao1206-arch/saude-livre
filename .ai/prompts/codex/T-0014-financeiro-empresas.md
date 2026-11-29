# T-0014 — Telas da Etapa 4b: empresas e contratos, venda à empresa e financeiro

## 0. Leitura obrigatória antes de começar

1. `AGENTS.md` (raiz) e `apps/web/AGENTS.md`.
2. `.ai/scope/T-0014.json`: o **escopo desta tarefa**.
3. `.ai/architecture/M05-M06-vendas-financeiro.md` (aprovada em 14/11/2026):
   - 2.3: permissões e papéis (`companies.read`, `companies.manage`, `finance.read`, `finance.write`, `finance.approve`);
   - 2.4.9 a 2.4.14 e 2.4.16: as regras desta tarefa;
   - 3.5: menus;
   - 4.1 e 4.4: rotas;
   - 5: decisões 8, 9, 10, 12, 15 e 28;
   - ADR-0011: livro-razão financeiro.
4. `.ai/architecture/C-14-execucao.md`: **as decisões de implementação das partes 1 a 5 e da decisão 28**. Elas valem para o mock tanto quanto o documento de arquitetura. Em caso de dúvida, este arquivo e a API prevalecem.
5. `.ai/contracts/CHANGELOG.md`: seções 0.6.0.
6. Contratos em `packages/contracts/src`, versão 0.6.0 (só leitura):
   - `companies.ts`;
   - `sales.ts`: `customerKind`, `contractId`, `company`, `billing`, `invoice`;
   - `finance.ts`: origens e situações dos títulos;
   - `finance-titles.ts`, `finance-settlements.ts` e `finance-reports.ts`;
   - `stock.ts` (`installments` do recebimento) e `nfe.ts` (`NfeDraft.installments`);
   - `money.ts`, `problems.ts` (códigos `company.*`, `contract.*` e `finance.*`) e `permissions.ts`.
7. **API de referência** (só leitura; o mock segue as mesmas regras):
   - `apps/api/src/modules/companies/client-companies.service.ts` e `company-contracts.service.ts`;
   - `apps/api/src/modules/sales/sales.service.ts`, `sale-invoice.ts`, `sale-views.ts` e `sale-adjustments.service.ts`;
   - `apps/api/src/modules/finance/finance-titles.service.ts`, `finance-settlements.service.ts`, `finance-reports.service.ts`, `receipt-payables.ts` e `finance-ledger.ts`;
   - os testes `apps/api/test/commerce/companies.e2e.test.ts`, `company-sales.e2e.test.ts`, `finance-titles.e2e.test.ts` e `settlements.e2e.test.ts`.
8. **Do Claude (só importar):**
   - `src/features/companies/data.ts` (nova);
   - `src/features/finance/data.ts`, ampliada com títulos, baixas, transferências, extrato, fluxo de caixa e alertas;
   - `src/features/sales/data.ts`;
   - as fachadas de pacientes, catálogo e fornecedores, para escolher beneficiário, vacina e fornecedor.
9. **Padrões já integrados (reaproveite, não duplique):**
   - `src/features/{sales,cash,finance}/**` e `src/mocks/commerce/**` da 4a:
     - `store.ts` com `post` (único escritor do razão), `atomic`, `authorize`, `unit`, `version`, `page`;
     - `tests/commerce/fixtures.ts`, que confere o razão;
   - `features/purchases/money.ts` para dinheiro;
   - o cartão de aprovação da 4a: quem aprova vê **tudo** o que aprova.

**Ajustes mínimos do Claude**, só para compilar. Substitua todos pela implementação de verdade:
- `src/mocks/commerce/companies.ts` é um ponto de partida que responde `internal_error`;
- `src/mocks/commerce/finance.ts` ganhou 18 operações `notImplemented` no fim do objeto;
- `src/test/setup.ts` troca a fachada de empresas pelo mock;
- `e2e/support/fake-commerce-api.ts` já tem as rotas da 4b (empresas, títulos, baixas, transferências, extrato, fluxo e alertas). Se faltar alguma, registre a solicitação no relatório.

## 1. Identificação

- **Tarefa:** T-0014
- **Worktree:** `../saude-livre-worktrees/codex-T-0014` (já criada, com as dependências instaladas)
- **Branch:** `feature/codex-T-0014-financeiro-empresas` (base: `develop`)
- **Responsável:** Codex (frontend). **Revisor:** Claude Code.
- **Não faça commits.**

## 2. Telas

**Regras gerais:**
- **Interface:** tudo em pt-BR, responsivo (375, 768 e 1440 px) e acessível (axe sem violações, nos temas claro e escuro), com os componentes do design system. Gráficos com `components/ds/chart-card.tsx` e `components/ui/chart.tsx` (Recharts, já instalado), sempre com a tabela equivalente, que é a fonte acessível.
- **Dinheiro:**
  - sempre pelas funções de `features/purchases/money.ts` e dos contratos, nunca `number` para somar centavos;
  - valores com sinal (débito do adquirente, ajuste, extrato) com o sinal explícito e o texto, não só a cor.
- **Datas:**
  - com hora, no fuso da unidade ativa;
  - vencimentos como data simples;
  - "vencido" pelo dia da unidade.
- **Confirmação:** toda ação que mexe em dinheiro ou em título pede confirmação e mostra o resultado.
- **Erros:** os códigos `company.*`, `contract.*` e `finance.*` no campo certo, com o `detail`. Em `resource.version_conflict`, recarregue e explique.
- **Controle duplo:** quem lançou, conferiu ou registrou não vê o botão de decidir. A API recusa com `finance.self_approval`; trate a recusa mesmo assim.
- **LGPD:**
  - **Financeiro:**
    - nunca mostra vacinas: o título traz o número da venda, a contraparte, a descrição gerada pelo servidor e os valores;
    - o PIX a confirmar mostra o E2E, o valor e a data, sem o nome.
  - **Empresa:** o contato (pessoa natural) só aparece no detalhe e só para quem gere (`contactHidden` → explique por quê).
  - **URL:** pessoa e contraparte nunca na URL legível. Os filtros por id ficam no estado. O texto da busca de empresa (CNPJ ou razão social) pode ir na URL, como nos fornecedores.
  - **Chave PIX da devolução:** só mascarada. Para vê-la:
    - "Mostrar chave" chama `revealPaymentKey` e avisa que a leitura fica registrada;
    - mostra a chave e o titular, para conferir antes de pagar;
    - some ao fechar;
    - nunca vai para estado global, storage, URL nem log.

### 2.1 Empresas e contratos (`/empresas`, `companies.read`; gerir com `companies.manage` de rede)

- **Lista:**
  - colunas: CNPJ formatado, razão social, nome fantasia e situação;
  - busca `q` (CNPJ ou nome) e filtro de situação;
  - cursor ("Carregar mais").
- **Cadastro e edição:**
  - campos: CNPJ (numérico ou alfanumérico; não muda depois de criado), razão social, nome fantasia, inscrições, e-mail de cobrança, endereço (opcional; substitui o inteiro) e contato (nome, e-mail e telefone);
  - `company.cnpj_duplicate` aparece no campo do CNPJ;
  - desativar e reativar, com versão.
- **Detalhe:** os dados (o contato conforme a regra de LGPD) e os contratos da empresa, só das unidades visíveis.
- **Contratos** (`/empresas/contratos`):
  - lista com número, empresa, unidade, vigência, situação, "vigente hoje" (`inForce`) e vendas (`salesCount`);
  - filtros: empresa (por id), unidade e situação.
- **Contrato:**
  - **rascunho:**
    - termos: unidade, início, fim (opcional), prazo em dias (0 a 180), parcelas (1 a 12), multa (%), juros de mora (% ao mês) e observações;
    - preços por item (vacina do catálogo ou serviço; um preço por item, maior que zero);
  - **edição:** só no rascunho, e `prices` substitui a lista;
  - **ativar:** recusas `contract.prices_required` e `company.inactive`;
  - **encerrar:** com motivo; explique que as doses vendidas continuam valendo (decisão 15);
  - **cancelar:** com motivo e só sem venda (`contract.has_sales`);
  - `contract.invalid_transition` explicado;
  - **detalhe:** carimbos de criação, ativação, encerramento e cancelamento.

### 2.2 Venda à empresa (em `/vendas`)

- **Nova venda:**
  - escolha "Pessoa" ou "Empresa" (`SALE_CUSTOMER_KIND_LABELS`);
  - "Empresa" só aparece com `companies.read` na unidade ativa;
  - na empresa, escolha um contrato ativo e vigente da unidade ativa;
  - **itens:** só os do contrato, com o preço do contrato, mostrado e não editável (`contract.item_not_covered`);
  - **beneficiário:** opcional (decisão 9);
  - **desconto:** com a alçada, como na 4a;
  - o tipo e o contrato não mudam no rascunho. Para trocar, crie outra venda (explique);
  - **erros:** `contract.inactive` e `company.inactive` explicados.
- **Detalhe:**
  - empresa e contrato no lugar do pagador;
  - sem "Receber" (`billing: 'invoice'`);
  - a **fatura** (`invoice`): parcela, vencimento, valor, baixado e situação;
  - sem troca de itens (explique: cancelamento e venda nova).
- **Cancelamento:**
  - **total, sem nada baixado:** `cancel`;
  - **parcial ou com baixa:** pedido sem plano de devolução. Explique que a fatura é reduzida a partir da última parcela e que o já pago que passar do novo total vira crédito a pagar à empresa;
  - **aprovação:** o cartão mostra a fatura atual e a nova.
- **Lista:**
  - a empresa (razão social) no lugar do pagador;
  - filtro por empresa (por id);
  - o alerta "sem pagamento há mais de 24 h" só para a venda de balcão.

### 2.3 A receber e a pagar (`/financeiro/receber` e `/financeiro/pagar`, `finance.read`)

- **Lista** por vencimento (os sem vencimento por último):
  - **filtros:** situação, "só em aberto", vencidos, origem, unidade, período de vencimento e contraparte por id (empresa, fornecedor ou adquirente), no estado;
  - **colunas:** vencimento, descrição, contraparte, origem, valor, baixado, saldo, situação e marcas (`FINANCE_TITLE_FLAG_LABELS`);
  - cursor.
- **Detalhe:**
  - carimbos: lançado, conferido, aprovado e cancelado;
  - a regra do adquirente copiada, no título de cartão;
  - as baixas com o estorno;
  - o número da venda, quando houver;
  - no título de devolução, o nome do pagador e a chave mascarada;
  - as marcas explicadas, como "soma das duplicatas diferente do total" e "nota com recusa na porta".
- **Lançamento manual** (`finance.write`):
  - **direção e categoria:** a receber com categoria de receita, a pagar com categoria de despesa;
  - **contraparte:** fornecedor do M03, empresa ou texto;
  - **demais campos:** unidade, documento, descrição, vencimento, valor e conta prevista;
  - **parcelas** (1 a 60): prévia com os centavos que sobram na primeira e os vencimentos de mês em mês. No mês mais curto, o último dia, como `addMonthsClamped` da API.
- **Editar:**
  - só o manual, a nota de vacina e o do sistema anterior, sem baixa;
  - o valor só muda "a conferir".
- **Conferir** (`review`):
  - "a conferir" passa a "em aberto", ou direto a "aprovado" quando a aprovação foi dispensada (marca `approval_waived`, decisão 12);
  - `finance.category_required` aparece no campo da categoria.
- **Aprovar** (`finance.approve`):
  - só a pagar manual, de nota ou do sistema anterior;
  - outra pessoa, que não lançou nem conferiu;
  - o cartão mostra tudo: contraparte, documento, valor, vencimento, categoria, unidade, quem lançou e quem conferiu, e as marcas.
- **Cancelar:** manual e sistema anterior, sem baixa, por outra pessoa com `finance.approve`, com motivo.
- **"Não recebido"** (decisão 28):
  - só no título `counter_pix` ou `counter_transfer` em aberto;
  - `finance.approve` de rede e outra pessoa, que não recebeu o pagamento;
  - motivo obrigatório;
  - o diálogo explica as consequências: o título é cancelado; o pagamento é anulado e a venda volta a ter saldo em aberto; a devolução pendente sobre ele é cancelada.
- **Chave PIX da devolução:** `finance.write`, com a regra de LGPD acima.

### 2.4 Baixas

- **Seleção** na lista: marque os títulos e use "Baixar".
  - **Simples:** um título.
  - **Agrupada:** só títulos da mesma direção e da mesma empresa, fornecedor ou adquirente. A interface explica por que não agrupa os outros.
- **Formulário:**
  - **conta:** banco ou cofre do mesmo CNPJ (o cofre só para títulos da unidade dele);
  - **data e referência;**
  - **por linha:**
    - principal: até o saldo e preenchido com ele; no cartão, o líquido;
    - juros, multa, desconto e retenções;
    - na fatura vencida, multa e juros sugeridos pelo contrato (N24), editáveis;
  - **total:** a soma das linhas (`settlementLineCents`).
- **Baixa do adquirente:**
  - os débitos dele em aberto entram negativos (só o principal);
  - a **linha de ajuste** é a diferença entre o valor depositado e a soma dos líquidos. Tem categoria pelo sinal (despesa se negativa) e exige nota acima de R$ 1,00.
- **Erros:** `finance.settlement_exceeds_open`, `finance.entity_mismatch`, `finance.title_not_approved` (a pagar sem aprovação), `finance.insufficient_balance` (cofre) e `finance.account_inactive`.
- **Resultado:** o lote com as linhas e o atalho para o extrato da conta.
- **Estorno:**
  - por linha, com `finance.approve`, por outra pessoa que não registrou a baixa;
  - motivo obrigatório;
  - a devolução paga não se estorna (explique a recusa).

### 2.5 Contas, extratos, transferências e depósitos

- **Extrato** (`statement`), a partir da tela de contas:
  - movimentos: data, tipo, descrição, unidade e valor com sinal;
  - filtro de período e cursor;
  - saldo nulo vira "—", com a explicação de que o saldo total desta conta é da rede (S11).
- **Transferências** (`/financeiro/transferencias`):
  - **lista:** tipo e situação;
  - **nova transferência:** banco ↔ cofre do mesmo CNPJ, em contas diferentes;
  - **depósito:** do cofre para o banco, pela conta de trânsito. Sai do cofre na hora e fica "em trânsito";
  - **confirmar depósito:** o valor recebido; se for diferente do enviado, a nota é obrigatória.
  - O caixa só se movimenta pela sessão; não ofereça o caixa aqui.

### 2.6 Fluxo de caixa e alertas (`/financeiro`, `finance.read`)

- **Fluxo de caixa:**
  - **alcance:** por unidade ou consolidado; o consolidado só com `finance.read` de rede;
  - **filtros:** período (até 400 dias) e agrupamento (dia, semana ou mês);
  - **gráfico e tabela:** realizado (entradas e saídas), previsto (entradas e saídas) e líquido;
  - **à parte:** os totais, os vencidos antes do período, o dinheiro em trânsito e o saldo das vendas a pessoas em aberto, só somado. O atalho para as vendas só aparece com `sales.read`.
- **Alertas** (`alerts`):
  - os nove tipos de `FINANCE_ALERT_KINDS`, com rótulos pt-BR;
  - o atalho para o título ou a transferência (`refId`);
  - a divergência do razão só aparece para a rede.

### 2.7 Recebimento do M04 (duplicatas)

- `features/stock/receipt-form.tsx` passa adiante as duplicatas lidas do XML (`draft.installments`: número, vencimento e valor) no campo `installments` do pedido, **sem campo novo na tela**.
- Sem `cobr/dup`, a lista vai vazia.
- A resposta do recebimento não traz títulos nem valores financeiros (S20); não mostre nada financeiro ali.
- Teste em `tests/stock/receipt-installments.test.tsx`.

### 2.8 Navegação

- **Grupo "Comercial":** "Vendas e caixa" e, novo, "Empresas e contratos" (`/empresas`, `companies.read`, ícone `Building2`). Subnavegação: Empresas · Contratos.
- **Grupo "Gestão", item "Financeiro":**
  - subnavegação: Fluxo de caixa · A receber · A pagar · Contas e extratos · Transferências · Configurações;
  - Configurações abre as telas da 4a: Contas, Saldo inicial, Unidade, Adquirentes e Categorias;
  - os avisos de "em construção" da 4b saem.

## 3. Mock (`src/mocks/commerce/*`)

Estenda a API fictícia **em memória** da 4a. Ela precisa ser **igual à API** nas regras da seção 2.4 do documento e de `C-14-execucao.md`, com a mesma loja e o mesmo razão.

### Livro-razão

- Toda baixa, estorno, transferência, depósito e confirmação é movimento, só por `post`, com o sinal de `FINANCE_MOVEMENT_SIGNS`.
- O saldo é a soma dos movimentos. Caixa, cofre e trânsito nunca ficam negativos.
- O depósito e a sangria passam pela conta de trânsito do CNPJ.

### Regras

1. **Empresas e contratos** (parte 1):
   - CNPJ único na rede (normalizado, inclusive alfanumérico);
   - lista mínima; o contato só para `companies.manage`, com `contactHidden`;
   - número do contrato por rede;
   - transições: rascunho → ativo → encerrado; rascunho ou ativo → cancelado, só sem venda (contam `awaiting_approval`, `confirmed` e `cancelled`);
   - preços só no rascunho;
   - ativar exige preço e a empresa ativa;
   - `inForce` pelo dia da unidade;
   - visibilidade dos contratos pela unidade com `companies.read`.
2. **Venda à empresa** (parte 2):
   - `customerKind` e `contractId` como no contrato da API;
   - o contrato é da unidade da venda, ativo, vigente e com a empresa ativa;
   - o preço vem do contrato;
   - beneficiário opcional; o direito de dose fica com o beneficiário ou com a empresa;
   - **fatura na confirmação:** títulos `sale_invoice` nas parcelas do contrato, com os centavos que sobram na primeira; vencimento no dia da confirmação mais o prazo, e de mês em mês; cortesia não gera título;
   - **cancelamento:** reduz a partir da última parcela. O título que muda é cancelado e substituído; o já baixado que passar do novo total vira `sale_credit` a pagar, criado antes de o total cair;
   - **pagamento:** o "pago" da venda vem das baixas da fatura.
3. **Títulos** (parte 3):
   - lista, filtros e ordem como na API;
   - lançamento manual com parcelas e edição, como na seção 2.3;
   - conferência uma vez, e aprovação uma vez, só a pagar, por outra pessoa;
   - cancelamento pela regra da seção 2.3;
   - chave PIX com o titular.
4. **Baixas, transferências e extrato** (parte 4):
   - **lote:** um movimento, na unidade da conta (caixa ou cofre) ou na dos títulos quando é uma só;
   - **valor baixado e situação** derivados das linhas;
   - **estorno:** sem baixa, o título volta a "aprovado" (aprovado ou com aprovação dispensada) ou a "em aberto";
   - **devolução:** a baixa inteira do título de devolução conclui a devolução e apaga a chave;
   - **extrato:** pela regra de S11.
5. **Fluxo de caixa e alertas** (parte 5):
   - **realizado:** sem as transferências entre contas e sem o trânsito;
   - **previsto:** os títulos em aberto (o cartão pelo líquido);
   - **à parte:** vencidos, trânsito e vendas a pessoas só somadas;
   - **alertas:** os nove, com os prazos de `finance-reports.ts` (2, 3 e 30 dias).
6. **"Não recebido"** (decisão 28), numa operação atômica:
   - o título é cancelado com a marca `not_received`;
   - a devolução pendente sobre o pagamento é cancelada, com a chave apagada;
   - o pagamento é anulado como correção, e a venda volta a ter saldo.

### Sementes sintéticas

- **Empresas:** duas, uma inativa.
- **Contratos:** em rascunho, ativo (com preços de vacinas e de um serviço) e encerrado.
- **Venda à empresa** confirmada, com fatura de 3 parcelas: uma vencida e uma baixada.
- **A receber:**
  - recebíveis de cartão das vendas da 4a;
  - um PIX a confirmar com mais de 3 dias;
  - um débito do adquirente em aberto há mais de 30 dias.
- **A pagar:**
  - uma nota de vacina "a conferir" com a marca `duplicates_mismatch`;
  - uma nota com aprovação dispensada;
  - uma conta manual esperando aprovação;
  - uma aprovada em aberto;
  - um título de devolução com a chave mascarada.
- **Contas:** um depósito em trânsito há mais de 2 dias.
- **Fornecedores:** pode **importar** (sem editar) a loja de suprimentos para os nomes, como a 4a fez com as vacinas. Ela não cria títulos: as notas de vacina vêm da semente.

### Perfis e controles

- **Perfis:** pela tabela 2.3, em `src/mocks/session.ts`:
  - Financeiro: `companies.read` e `companies.manage`, mais o financeiro inteiro;
  - Gerente: `companies.read` na unidade;
  - Auditor: leitura;
  - Administrador: tudo.
- **Controles de teste:** latência, reset e relógio, como na 4a.
- **README** dos mocks atualizado.

## 4. Testes

Rode e cole o resumo no relatório:

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"
WEB_PORT=3214 pnpm --filter @sl/web test:e2e   # se o sandbox bloquear, registre; o Claude roda fora
```

- **Vitest** (`tests/commerce/**`):
  - cada regra da seção 3 no mock;
  - depois de cada operação, `fixtures.ts` confere: saldo = soma dos movimentos; baixado = soma das linhas não estornadas; totais da venda à empresa = baixas da fatura;
  - **centavos:** parcelas da fatura e do lançamento manual, linhas da baixa, ajuste do adquirente e valor do depósito fecham;
  - cada tela com e sem permissão;
  - controle duplo: quem lançou, conferiu ou registrou não vê o botão de decidir;
  - o cartão de aprovação mostra todos os dados;
  - **LGPD:** nenhuma vacina nas telas do financeiro, contato da empresa escondido, chave PIX fora do DOM depois de esconder (inclusive em atributos) e vendas a pessoas só somadas no fluxo;
  - os erros `company.*`, `contract.*` e `finance.*` no campo certo, com o `detail`.
- **Vitest** (`tests/stock/receipt-installments.test.tsx`): o pedido do recebimento leva as duplicatas do XML e, sem `cobr/dup`, a lista vazia.
- **Playwright** (`e2e/commerce-4b.spec.ts`):
  - axe nos temas claro e escuro, em 375, 768 e 1440 px, com o helper de `toPass` e espera das animações, como em `e2e/supplies.spec.ts`;
  - cenários:
    - cadastrar empresa e contrato, ativar, vender à empresa e ver a fatura;
    - baixa agrupada da fatura num banco e estorno por outro perfil;
    - lançar conta a pagar manual, aprovar com outro perfil e baixar do banco;
    - baixa agrupada do adquirente com ajuste;
    - depósito do cofre e confirmação no extrato;
    - "não recebido" num PIX a confirmar, com o saldo da venda de volta;
    - fluxo de caixa e alertas.

## 5. Arquivos

**Permitidos:** exatamente os de `.ai/scope/T-0014.json`.

**Proibidos:** todo o resto, em especial:
- as fachadas `features/*/data.ts`;
- `src/lib/**` e `src/test/**`;
- `components/ui` e `components/ds`;
- `e2e/support/**` e `e2e/*-real.spec.ts`;
- `tests/api/**`, `mocks/supplies/**`, `packages/**` e `apps/api/**`.

Se precisar de algo fora do escopo, registre como solicitação no relatório. Sem dependências novas, sem rede e sem commits.

## 6. Relatório (`.ai/handoffs/T-0014-codex.md`)

No formato da T-0012:
- resumo;
- arquivos;
- o que foi feito em cada item da seção 2;
- o resultado de cada comando, com a saída;
- desvios e solicitações ao Claude;
- riscos.

## 7. Critérios de aceite

- As telas da seção 2 funcionam sobre o mock, com as regras da seção 3.
- No mock, o saldo é sempre a soma do razão; o baixado bate com as linhas; os totais da venda à empresa batem com a fatura.
- Controle duplo, e quem aprova vê tudo o que aprova.
- Permissões respeitadas e explicadas: empresas, financeiro de unidade e de rede (S11).
- Dinheiro sem ponto flutuante, e os centavos fecham.
- LGPD:
  - nenhuma vacina no financeiro;
  - contato da empresa só para quem gere;
  - pessoa e contraparte nunca na URL;
  - chave PIX só mascarada, revelada sob demanda e auditada;
  - vendas a pessoas só somadas.
- As duplicatas do XML chegam ao pedido do recebimento.
- Lint, tipos, testes e prettier verdes; E2E com axe escrito (o Claude roda fora do sandbox).
- Nenhum arquivo fora do escopo.
