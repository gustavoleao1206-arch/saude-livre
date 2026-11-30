# T-0053 — Painel gerencial no Dashboard

Você é o especialista de frontend do SAÚDE LIVRE CRM. Leia `AGENTS.md` antes de começar.

**Regras**
- Trabalhe só nos caminhos `allowed` de `.ai/scope/T-0053.json`.
- Sem commits, sem rede e sem dependências novas.
- Tudo em português.
- Acessibilidade WCAG 2.2 AA.
- LGPD: o painel não traz pessoa; nada de dado pessoal em URL, `localStorage` ou `console`.
- A fachada (`features/dashboard/data.ts`) e os contratos são do Claude: use-os, não os altere.
- A barra de cima e os avisos (`components/shell/**`) são de outra tarefa, que roda ao mesmo tempo: não toque neles.

## Contexto

O proprietário pediu "gráficos dinâmicos com estrutura gerencial". O desenho é o de `.ai/architecture/M06-revisao-financeiro.md`, seção 6 (6.1 a 6.4); leia-a.

A API está pronta (contratos 0.29.0, `packages/contracts/src/dashboard-management.ts`; leia os comentários):
- `createDashboardManagementData(session).management(query)`: os 10 indicadores com o atual, o comparado e a variação, as séries, o a receber vencido por faixa e o estoque de hoje;
- `.breakdown(query)`: o detalhamento de um indicador por dimensão, pelas combinações de `DASHBOARD_BREAKDOWNS`.

Quem vê o painel tem a permissão `dashboard.management.read` (o Administrador, o Financeiro e o Gerente). Sem `unitId`, a API soma as unidades em que a pessoa tem a permissão.

## 1. Onde aparece

- Em `/dashboard`, quem tem `dashboard.management.read` na sessão (de rede ou na unidade ativa) vê a seção **"Painel gerencial"** (título de nível 2), acima do que a página já mostra.
- Quem não tem a permissão continua vendo a página como hoje. Os blocos do dia para quem não tem a permissão (G9) ficam para depois.

## 2. Filtros (no topo da seção, refletidos na URL sem dado pessoal)

- **"Unidade":** "Todas as minhas unidades" (sem `unitId`) e as unidades da sessão em que a pessoa tem a permissão. Para quem tem a permissão de rede, a primeira opção se chama "Rede".
- **"Período":**
  - atalhos: "Este mês", "Mês passado", "Últimos 30 dias", "Últimos 90 dias" e "Este ano";
  - "Personalizado", com os campos "De" e "Até", até 400 dias (o erro da API aparece no campo).
- **"Agrupar por":** dia, semana ou mês. O padrão segue o tamanho do período.
- **"Comparar com":** "Período anterior" ou "Mesmo período do ano anterior".

## 3. O conteúdo, em abas (`tabs` do design system)

As abas seguem a tabela de 6.3:
- **"Visão geral":**
  - cartões de indicador da receita líquida, do custo das vacinas, das despesas, do resultado e da margem;
  - o gráfico de linhas ou barras da receita, do custo, das despesas e do resultado por período.
- **"Vendas":**
  - cartões de vendas confirmadas, ticket médio, doses vendidas e doses aplicadas;
  - barras das doses vendidas × aplicadas por período;
  - rosca da receita por forma de pagamento (pelo detalhamento `net_revenue` × `payment_method`).
- **"Financeiro":**
  - despesas por categoria (barras horizontais, pelo detalhamento `expenses` × `category`);
  - o a receber vencido por faixa (`receivables.overdue`, com os rótulos de `DASHBOARD_OVERDUE_BUCKET_LABELS`) e o saldo das vendas a pessoas há mais de 30 dias.
- **"Vacinas e estoque":**
  - cartões de vacinas abaixo do mínimo, lotes vencendo em 30 e 60 dias (doses e custo) e perdas a custo;
  - custo por vacina (detalhamento `vaccine_cost` × `vaccine`), com a marca de "custo zero" (`zeroCost`) em texto.

## 4. Cartões, gráficos e o detalhamento

- **Cartão de indicador:** o valor formatado pelo `kind` (R$, número ou %) e a variação com seta **e texto**, por exemplo "↑ 12,5% sobre o período anterior". A cor não pode ser o único sinal. O comparado também aparece.
  - Nas despesas e no custo, subir é ruim; o texto diz isso sem depender da cor.
- **Gráficos:** use `components/ui/chart.tsx` (Recharts, já instalado) e `components/ds/chart-card.tsx`. Linha, barras e rosca. Todos funcionam nos temas claro e escuro e nas larguras de 375, 768 e 1440 px, sem rolagem horizontal da página.
- **Tabela equivalente:** cada gráfico tem a sua, acessível. Pode ser um "Mostrar tabela" que abre a tabela abaixo do gráfico, com `caption`.
- **Detalhamento:**
  - Os cartões dos indicadores que têm detalhamento ganham o botão **"Detalhar <rótulo do indicador>"**. Clicar numa barra ou num ponto também abre o detalhamento.
  - Ele abre num **painel lateral** (`sheet`) com o título **"Detalhamento: <rótulo>"**, a escolha da dimensão (as combinações do contrato), a tabela (rótulo, valor, participação em %) e o total.
  - O foco vai ao painel e volta ao botão ao fechar.
- **Estados:** carregando (sem salto de layout), erro com "Tentar de novo" e "sem dados no período".

## 5. O mock para a API fictícia do E2E e para os testes

Crie `mocks/dashboard-management/data.ts` com `createDashboardManagementMock(session): DashboardManagementData`. Ele deve:
- devolver dados **sintéticos e determinísticos**, válidos pelos esquemas do contrato;
- passar por `parse` dos esquemas de consulta, ou seja, recusar período acima de 400 dias e combinação de detalhamento fora da lista com `validation_failed`;
- responder `access.forbidden` sem a permissão;
- manter o detalhamento fechando com o total do indicador.

Escreva também um README curto na pasta.

## 6. Testes (Vitest, em `tests/dashboard/**`)

- **A seção:** aparece só com a permissão; sem ela, a página fica como hoje.
- **Filtros:** mudar um filtro chama a fachada com a consulta certa (espione a fachada), e a URL não traz dado pessoal.
- **Cartões:** o valor e a variação em texto, inclusive "sem comparação" quando `variation` é nulo.
- **Gráficos:** cada um tem a tabela equivalente com `caption`.
- **Detalhamento:** abre, troca de dimensão, mostra o total e devolve o foco.
- **Mock:** validações e total do detalhamento.

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"
```

O E2E é do Claude: não rode nem edite `e2e/**`. Mantenha exatos os rótulos desta tarefa:
- "Painel gerencial";
- os nomes das abas;
- "Unidade", "Período", "De", "Até", "Agrupar por", "Comparar com";
- "Detalhar …", "Detalhamento: …";
- "Mostrar tabela".

**Relatório:** escreva `.ai/handoffs/T-0053-codex.md` com o que fez, as decisões, os testes e o que ficou de fora.
