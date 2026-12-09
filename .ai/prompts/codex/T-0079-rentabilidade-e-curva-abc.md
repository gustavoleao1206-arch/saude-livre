# T-0079 — Rentabilidade do estoque: custos, margens por CNPJ, simulador de preço e curva ABC

Você é o Codex, especialista em frontend do SAÚDE LIVRE CRM.
- Leia `AGENTS.md` antes de começar.
- Trabalhe só na worktree desta tarefa, sem commits, sem rede e sem dependências novas.
- O escopo está em `.ai/scope/T-0079.json`. **Outra tarefa do Codex (T-0078: compras, cotações, mínimos e
  transferências) corre ao mesmo tempo**: não toque em `features/purchases/**`, `features/stock/operations.tsx`,
  `features/stock/replenishment/**` nem `features/stock/transfers/**`.
- **Contratos 0.53.0.** Leia `packages/contracts/src/stock-intelligence.ts` (importe de `@sl/contracts`; não edite) e o
  teste ao lado (`stock-intelligence.test.ts`), que mostra as contas com números.
- Leia a seção "Decisão (etapa 3…)" de `.ai/decisions/ADR-0045-central-inteligente-do-estoque.md`: as regras e as
  fórmulas estão lá.

## O pedido

O proprietário aprovou a etapa 3 do estoque em 09/12/2026: inteligência comercial e financeira. Esta tarefa cobre a
parte **financeira**: custo médio, último custo, capital empatado, valor de venda do estoque, margem bruta, markup,
margem de contribuição, os tributos e custos variáveis de cada CNPJ, o simulador de preço e a curva ABC.

O pedido proíbe, entre outras coisas:
- **alterar preço de venda automaticamente** sem aprovação do gestor (o simulador só simula; o preço muda na tela de
  preços, por quem pode);
- **sugerir aplicar vacina só para evitar perda financeira** (nenhum texto ou ação nesse sentido);
- **indicador fictício** e precisão artificial (estimativas marcadas como estimativas; o que veio nulo fica vazio com o
  motivo);
- botão que não faz nada.

**Tudo que a tela mostra vem da API**, menos o simulador, que é a função pura `C.simulatePrice` do contrato (a mesma da
API).

## O que já está pronto (do Claude)

### A fachada `useStock().stock` (`features/stock/data.ts`)

- **`marginSettings()`** → `C.StockMarginSettingsList` (`stock.costs.read` ou `sales.prices.manage`): por CNPJ
  (`legalEntityId`, `legalEntityName`, `cnpj`), `settings` (tributos %, comissões %, outros custos variáveis %, meta e
  mínima de margem de contribuição, observações, versão e quem alterou; **nulo enquanto ninguém cadastrou**) e `fiscal`
  (referência da configuração fiscal, só leitura; hoje vem nula). `canManage` = pode gravar (`sales.prices.manage` de
  rede).
- **`updateMarginSettings(legalEntityId, input: C.StockMarginSettingsUpdateRequest)`** → `C.StockMarginSettings`
  (`sales.prices.manage` de rede). Sem `version` = primeiro cadastro; com ela, a alteração. Erros:
  `resource.version_conflict` (409), `validation_failed` (`taxPct` quando a soma chega a 100 %; `minimumMarginPct` acima
  da meta), `resource.not_found`, `access.forbidden`.
- **`profitability({ unitId?, periodDays? })`** → `C.StockProfitability` (`stock.costs.read`; sem `unitId` = todas as
  unidades em que a pessoa vê custos, `consolidated: true`). Traz:
  - `settings` (os parâmetros dos CNPJs das unidades) e `cardFeeRules` (as taxas de cartão vigentes, para o simulador);
  - `summary` (o realizado do período, `C.StockRealized`): doses (avulsas e de pacote), receita, CMV, taxa real do
    cartão, **tributos, comissões e outros como estimativas** pelas alíquotas cadastradas (nulos sem cadastro), lucro
    bruto, contribuição e as margens;
  - `rows` por vacina: fabricantes, preço vigente (no consolidado, `price` é o menor e `priceMax` o maior), custo médio
    do estoque usável e último custo por dose, doses usáveis, capital empatado, valor de venda do estoque, margem bruta,
    markup, margem de contribuição (no preço vigente, PIX ou dinheiro), a margem com o último custo, `targetPrice`
    (preço que atinge a meta — **sugestão**), `realized` (o realizado da vacina), `status`
    (`C.STOCK_MARGIN_STATUS_LABELS`) e `alerts` (`C.STOCK_MARGIN_ALERT_LABELS`);
  - os recortes `byUnit`, `byPaymentMethod` (com `method`; `unpaid` = sem pagamento registrado), `byChannel` (avulsa ×
    pacote; pode vir vazio), `byMonth` e `byManufacturer`;
  - `notes`: os motivos das contas vazias (mostre todos).
- **`abc({ unitId?, periodDays?, criterion? })`** → `C.StockAbc` (`stock.read`; os critérios em dinheiro,
  `C.ABC_MONEY_CRITERIA`, pedem `stock.costs.read` em todas as unidades da consulta — 403 sem). Traz `money`, `total`,
  `classes` (quantas vacinas e quanto do total em A, B e C) e `rows` (posição, vacina, valor, participação, acumulado e
  classe). Os limites estão em `C.STOCK_PLANNING_RULES` (`abcLimitA` 80 %, `abcLimitB` 95 %).

### Funções e rótulos prontos

- **`C.simulatePrice(input)`** (`C.PriceSimulationInput` → `C.PriceSimulation`): preço mínimo (margem zero), preço
  recomendado por forma de pagamento (`C.PRICE_FORMS`, `C.PRICE_FORM_LABELS`), a margem no preço atual por forma, o
  maior desconto que mantém a margem mínima e o preço e a margem com o desconto simulado; `impossible` quando a soma
  dos percentuais chega a 100 %.
- `C.ABC_CRITERIA`, `C.ABC_CRITERION_LABELS`, `C.ABC_MONEY_CRITERIA`, `C.STOCK_CENTER_PERIODS` (30, 90, 180, 365),
  `C.STOCK_MARGIN_STATUS_LABELS`, `C.STOCK_MARGIN_ALERT_LABELS`, `C.CARD_MODE_LABELS`, `C.PAYMENT_METHOD_LABELS`,
  `C.StockMarginSettingsUpdateRequestSchema` (valide o formulário com ele).

### A API fictícia (testes de tela)

O `src/test/setup.ts` já troca a fachada pelo mock (`src/mocks/supplies/stock-intelligence.ts`; o `README.md` da pasta
explica). Na massa sintética: preços de vacina na API fictícia do comércio (100,00 na rede; 90,00 numa unidade), vendas
confirmadas, nenhum CNPJ com parâmetros cadastrados (a contribuição vem vazia, com a nota, até o teste cadastrar), e o
admin com `sales.prices.manage` de rede; o perfil "gerente" vê custos e não gerencia preços; o "aplicador" não vê
custos. `tests/stock/intelligence-mock.test.ts` mostra os casos.

## O que fazer

### 1. Navegação (`features/stock/shared.tsx`)

Um grupo novo "Resultados" na navegação do estoque com:
- "Rentabilidade" (`/estoque/rentabilidade`, com `stock.costs.read`);
- "Curva ABC" (`/estoque/curva-abc`, com `stock.read`);
- "Margens e tributos" (`/estoque/margens`, com `stock.costs.read` ou `sales.prices.manage` de rede).

Mantenha o comportamento do celular (a aba atual à vista) e atualize `tests/stock/screens.test.tsx` se ele listar os
links.

### 2. Rentabilidade (`/estoque/rentabilidade`; componentes em `features/stock/profitability/`)

- **Filtros:** unidade (a ativa, uma das que a pessoa vê, ou "Todas as unidades") e período (30, 90, 180 ou 365 dias);
  mostre o período efetivo e as unidades.
- **Resumo do período** (do `summary`): receita, CMV, taxa do cartão, tributos (estimativa), comissões (estimativa),
  outros custos (estimativa), lucro bruto, margem de contribuição e as margens. As estimativas com o selo "Estimativa"
  e a explicação ("pelas alíquotas cadastradas do CNPJ"); o que veio nulo fica "—" com o motivo das `notes`.
- **Tabela por vacina:** vacina e fabricantes; preço (faixa no consolidado); custo médio e último custo por dose; doses
  usáveis; capital empatado; valor de venda do estoque; margem bruta; markup; margem de contribuição; a margem com o
  último custo; o preço da meta (rotulado "Preço para a meta (sugestão)"); a situação; os alertas (selos com texto).
  Ordenação por coluna e um resumo expandível por linha com o realizado da vacina (doses, receita, CMV, taxa,
  estimativas, contribuição).
- **Recortes:** abas ou seções para unidade, forma de pagamento, avulsa × pacote, mês e fabricante, com a receita, a
  taxa do cartão, a contribuição e as margens. O mês também num gráfico (Recharts e `ChartCard`, como na central do
  estoque), com a tabela equivalente. Recorte vazio: "Sem dados neste recorte".
- **Notas:** todas as `notes`, num bloco "Sobre estas contas".
- **Preço:** a tela **não muda preço**. Quando a pessoa tem `sales.prices.manage` de rede, um link "Alterar na tabela
  de preços" para `/vendas/precos`; sem a permissão, nada.

### 3. Simulador de preço (na rentabilidade: um painel ou diálogo "Simular preço" por vacina)

- Começa preenchido com a vacina escolhida:
  - custo por dose: o custo médio, com a opção do último custo (ou digitado);
  - tributos, comissões, outros custos, meta e mínima: do CNPJ da unidade (com a unidade ativa ou escolhida; no
    consolidado, a pessoa escolhe o CNPJ) ou digitados — **a tela diz de onde veio cada número** ("do cadastro do
    CNPJ" × "digitado");
  - taxa do cartão por forma: das `cardFeeRules` (débito: `debit`; crédito à vista: `credit` de 1 parcela; parcelado:
    a pessoa escolhe a adquirente e o número de parcelas entre as faixas); sem regra, a forma fica sem preço, com o
    motivo;
  - preço atual (o vigente) e o desconto a simular (%).
- Mostra: preço mínimo (margem zero), preço recomendado por forma, a margem no preço atual por forma, o maior desconto
  que mantém a margem mínima e o preço e a margem com o desconto; `impossible` com a mensagem ("Tributos, taxas,
  comissões e margem somam 100 % ou mais: não há preço que cubra").
- Recalcula enquanto digita (com `C.simulatePrice`), valida os campos e **não grava nada**: diga "Simulação: não altera
  o preço" e ofereça o mesmo link da tabela de preços (só com a permissão).

### 4. Margens e tributos (`/estoque/margens`)

- Um cartão por CNPJ: nome, CNPJ formatado, os parâmetros (ou "Não cadastrado: a margem de contribuição fica vazia até
  cadastrar"), a referência fiscal quando vier (só leitura, com a nota "referência; não entra sozinha na conta") e quem
  alterou por último.
- Com `canManage`: "Cadastrar" ou "Alterar" abre o formulário (tributos sobre a venda %, comissões %, outros custos
  variáveis %, meta de margem de contribuição %, margem mínima %, observações), validado com o esquema do contrato;
  manda a `version` na alteração; no 409 de versão, recarrega e avisa. Diga: "Estes percentuais valem para as contas de
  rentabilidade e o simulador; não mudam preço nenhum."
- Sem `canManage`: só leitura.

### 5. Curva ABC (`/estoque/curva-abc`)

- **Filtros:** unidade (ou todas), período e critério (`C.ABC_CRITERION_LABELS`). Os critérios em dinheiro só aparecem
  para quem tem `stock.costs.read` na unidade ativa; se mesmo assim vier o 403 (no consolidado, falta permissão numa
  unidade), mostre "Seu perfil não vê valores em todas as unidades: escolha um critério em doses ou uma unidade".
- **Resumo das classes:** quantas vacinas e quanto do total em A, B e C, com a regra ("A: até 80 % do acumulado; B: até
  95 %; C: o resto").
- **Tabela:** posição, vacina, valor (dinheiro quando `money`; doses nos outros), participação, acumulado e a classe
  (selo com texto).
- **Gráfico de Pareto** (barras da participação e a linha do acumulado; Recharts), com a tabela como alternativa para
  leitor de tela.
- Sem dados: "Sem movimento neste período".
- **Nenhum texto que sugira aplicar vacina para evitar perda.** A curva só ordena; as decisões de compra ficam nas telas
  de compras.

## Estados, permissões e formatação

- **Carregando:** esqueleto. **Erro:** `ErrorState` com "Tentar de novo". **Sem permissão:** a mensagem da página.
- **Formatos:** números pt-BR, dinheiro com `formatMoney`, custo por dose com 4 casas como nas telas de compras,
  percentuais com 1 casa ("38,4 %"), datas dd/mm/aaaa. Margem negativa aparece com o sinal e o selo de alerta.
- **Dados pessoais:** nada em URL, `console` ou storage (esta parte não mostra paciente).
- **Sem precisão artificial:** não arredonde para mais casas do que a API manda; o que veio nulo fica "—" com o motivo.

## Acessibilidade e responsividade

- Teclado em tudo. Selos com texto. Diálogos com foco preso e Esc. Gráficos com a tabela equivalente.
- **375, 768 e 1440 px sem rolagem lateral da página.** A tabela da rentabilidade rola no próprio contêiner (com
  `tabIndex=0` e rótulo) ou vira cartões no celular; o simulador fica numa coluna só no celular.
- Claro e escuro.

## Arquivos

- **Permitidos:** os de `.ai/scope/T-0079.json` (`allowed`).
- **Proibidos:** as fachadas (`features/*/data.ts`), compras, `operations.tsx`, `replenishment/**` e `transfers/**`
  (T-0078), `lot-actions.tsx`, vendas, agenda, os mocks, `src/lib`, `src/test`, `components/ui`, `public`, `e2e`,
  `tests/api`, os testes de mock e `packages`.
- Se precisar de algo da API ou do mock, escreva em "Pedidos ao Claude" no handoff e siga com o que existe.

## Testes

Escreva testes de tela (com o mock da fachada) em `tests/stock/profitability-*.test.tsx`, cobrindo pelo menos:
- **a navegação:** os três links com e sem as permissões;
- **a rentabilidade:** o resumo com as estimativas marcadas e as notas; a tabela com os alertas; a faixa de preço no
  consolidado; os recortes (e o vazio); o link da tabela de preços só com `sales.prices.manage`; o perfil sem custos;
- **o simulador:** os números iguais aos de `C.simulatePrice` para a mesma entrada; a origem dos percentuais; a forma
  sem taxa de cartão; o `impossible`; o desconto; e que **nenhuma** chamada de escrita acontece;
- **as margens:** cadastrar, alterar com a versão, o 409, a mínima acima da meta e a leitura sem `canManage`;
- **a curva ABC:** os critérios por permissão, o resumo das classes, a tabela, o 403 no consolidado e o vazio.

Os testes ponta a ponta (`e2e/**`) são do Claude.

## Verificação (rode e cole a saída no handoff)

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check apps/web
```

## Entrega

Escreva `.ai/handoffs/T-0079-codex.md` com:
- o que mudou, por arquivo (e os arquivos novos);
- de onde vem cada número da rentabilidade e do simulador (API ou `C.simulatePrice`);
- a saída da verificação;
- "Pedidos ao Claude" e dúvidas, se houver.
