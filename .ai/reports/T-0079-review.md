# T-0079 — Revisão do Claude

## Rodada 1 (09/12/2026)

**Parecer:** aprovada, com três ajustes feitos pelo Claude na revisão. Não houve pedido de correção ao Codex.

A base é a `feature/claude-estoque-inteligente`. Ela já trazia:
- a API da etapa 3 (ADR-0045, contratos 0.53.0), no f6fcbc16;
- as fachadas `stock.profitability`, `marginSettings`, `updateMarginSettings` e `abc`, com os mocks;
- a função pura `C.simulatePrice`.

### O pedido

Etapa 3 do pedido do proprietário para o estoque (§29 a §34): a rentabilidade por vacina, as margens e os tributos
por CNPJ, o simulador de preço e a curva ABC. Nada disso altera preço ou estoque.

### Escopo

`node scripts/scope-guard.mjs --base feature/claude-estoque-inteligente`: os 12 arquivos estão no escopo de
`.ai/scope/T-0079.json`.

- **Rotas novas:** `estoque/rentabilidade`, `estoque/margens` e `estoque/curva-abc`, no molde das outras
  (`requireSession` mais `SessionSync`).
- **Componentes novos** em `features/stock/profitability/`:
  - `common.tsx`: os filtros, os valores (o "—" com o motivo para leitor de tela), o realizado e as notas;
  - `dashboard.tsx`: a tela de rentabilidade;
  - `simulator.tsx`: o simulador de preço;
  - `settings.tsx`: as margens e os tributos;
  - `abc.tsx`: a curva ABC;
  - `charts.tsx`: o gráfico por mês e o Pareto.
- **Navegação:** `features/stock/shared.tsx` ganhou o grupo "Resultados", antes de "Configurações".
- **Testes:** `tests/stock/profitability-screens.test.tsx`, com 24 casos.

### O que foi conferido no diff

**Nada grava preço**
- A única escrita das telas é `stock.updateMarginSettings`, na tela de margens.
- A mensagem depois de salvar é "Parâmetros salvos. Nenhum preço foi alterado."
- O simulador só calcula (`C.simulatePrice`) e diz "Simulação: não altera o preço".
- O link "Alterar na tabela de preços" leva a `/vendas/precos` e só aparece para quem tem `sales.prices.manage` na
  rede.

**Permissões**
- Rentabilidade: `stock.costs.read`.
- Margens: `stock.costs.read` ou `sales.prices.manage` de rede. O botão de alterar segue o `canManage` da API.
- Curva ABC: `stock.read`. Os critérios em dinheiro só aparecem com `stock.costs.read`.
- O 403 da curva ABC consolidada explica o que fazer: escolher um critério em doses ou uma unidade.

**Números**
- As estimativas (tributos, comissões e outros custos) levam o selo "Estimativa" e a origem ("Pelas alíquotas
  cadastradas do CNPJ.").
- Valor ausente aparece como "—", com o motivo para leitor de tela. Nada é tratado como zero.
- O simulador mostra a origem de cada percentual: do cadastro do CNPJ, digitado ou não cadastrado.
- Sem CNPJ e sem valores digitados, o simulador não calcula.

**§34**
- Nenhum texto sugere aplicar vacina para evitar perda. A busca por "perda" e "aplicar" nas telas não acha nada.

**Outros**
- Nada em `localStorage`, `sessionStorage` ou `console`. Nenhum dado de paciente.

### Ajustes do Claude na revisão

1. **Crédito parcelado no simulador.**
   - **O problema:** o Codex buscava as faixas de parcelas nas regras `credit`. No contrato (`C.CARD_MODES`), o
     `credit` é sempre 1 parcela. O parcelado tem dois modos:
     - `installment_merchant`: pela clínica, com faixas de 2 a 12 parcelas;
     - `installment_issuer`: pelo emissor, com uma taxa só.
   - **O efeito:** com as regras reais (o mock tem `installment_merchant` de 2 a 12), o simulador sempre mostraria
     "sem regra" para o crédito parcelado.
   - **A correção:** um seletor "Crédito parcelado" com os modos cadastrados. As parcelas só aparecem no parcelado
     pela clínica.
   - **O teste:** o teste do Codex inventava regras `credit` de 2 a 4 parcelas, que o contrato recusa. Ele foi
     reescrito com os dois modos.
2. **Plural na curva ABC:** "1 vacina" e "1 dose".
3. **Achados do E2E** (commit de correção na `feature/claude-estoque-inteligente`, depois do merge):
   - **`definition-list` (axe):** a nota "Pelas alíquotas cadastradas do CNPJ." era um `<p>` dentro do grupo do
     `<dl>`. Agora é um `<dd>`.
   - **Rolagem horizontal da página:** o contêiner da tabela por vacina não era `relative`. Os textos `sr-only`
     (posição absoluta) dos botões escapavam dele e alargavam a página para 2.641 px em 1.440 px. O contêiner agora
     é `relative`.

### Verificação

- **Testes do Codex**, no handoff: lint, typecheck, 192 arquivos e 3.360 testes do web, e o Prettier passaram. O
  E2E não rodou no sandbox (EPERM na porta 3200).
- **Depois dos ajustes:**
  - `tests/stock/profitability-screens.test.tsx`: 24 testes passaram;
  - eslint, `prettier --check` e `tsc --noEmit` sem erro.
- **E2E (API fictícia):** o teste "resultados: margens do CNPJ, rentabilidade, simulador de preço e curva ABC
  (ADR-0045, etapa 3)", em `e2e/stock.spec.ts`. Ele roda nas três larguras e nos dois temas, com o axe e sem rolagem
  horizontal. Também confere que o aplicador não vê a rentabilidade, as margens nem os critérios em dinheiro. O
  resultado está no relatório da etapa 3.
- **Segredos:** o `gitleaks` do pre-commit passou no 76abe6c8.

### Observações (sem bloqueio)

- **Consulta extra para a lista de unidades:** como na central do estoque, a opção "Todas as unidades" lê uma
  consulta consolidada só para pegar as unidades. É um candidato a endpoint leve na etapa 5.
- **Faixa de preço no consolidado:** com "Todas as unidades", o preço aparece como "menor a maior". O simulador usa
  o menor e diz isso na origem do campo.
