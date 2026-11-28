# T-0043 — Relatórios e Demanda para compras como abas da tela Pacotes

## Contexto

O proprietário mandou, em 28/11/2026, um print dos dois itens que estavam no menu lateral, "Pacotes · Relatórios" e "Pacotes · Demanda para compras", com a frase: **"estes dois botoes tem que está dentro da aba PACOTES"**.

Isso corrige a T-0041, que tinha levado os relatórios dos pacotes para Gestão › Relatórios. O menu lateral da T-0041 continua certo: os dois itens já saíram e "Pacotes" aparece para quem abre qualquer aba. O que muda é a tela Pacotes e o catálogo de relatórios.

**Sem mudança na API, nos contratos ou nas permissões.**

Escopo: `.ai/scope/T-0043.json`. Sem commits, sem rede e sem dependências novas.

## 1. As abas da tela Pacotes (`features/packages/shared.tsx`, `PackagesPage`)

**As quatro abas, nesta ordem, cada uma com a sua permissão** (as permissões da unidade ativa, `session.permissions`):

| Aba | Endereço | Aparece com |
|---|---|---|
| Catálogo | `/pacotes` | `packages.read` |
| Termo do pacote | `/pacotes/termo` | `packages.read` |
| **Relatórios** | `/pacotes/relatorios` | `sales.read` ou `reports.read` |
| Demanda para compras | `/pacotes/demanda` | `stock.read`, `sales.read` ou `reports.read` |

- Mantenha o padrão da T-0041: `nav aria-label="Pacotes"` com links e `aria-current="page"` na aba ativa (sem `role="tablist"`), alvos de 44 px e foco visível.
- **Sem `packages.read`:** quem entra em `/pacotes` vai para a primeira aba que pode abrir (`router.replace`): Relatórios, senão Demanda. Quem não abre nenhuma continua vendo o aviso de acesso.
- **Tire o atalho** "Relatórios dos pacotes em Gestão › Relatórios". A aba Relatórios ocupa o lugar dele.

## 2. A aba Relatórios (`/pacotes/relatorios`)

- **A página deixa de redirecionar.** Ela abre a aba Relatórios na moldura de Pacotes, como a Demanda já faz (`pacotes/demanda/page.tsx`: `requireSession`, `SessionSync` e o componente).
- **O conteúdo é o relatório que existia antes da T-0041**, por `api.report` (`GET /package-reports/summary`), que continua na fachada `features/packages/data.ts`.
  - O código antigo está no Git: `git show a4025b4:apps/web/src/features/packages/reports.tsx` (o `ReportContent` e o modo relatório de `PackageReportsPage`). Os testes antigos: `git show a4025b4:apps/web/tests/packages/complete.test.tsx`.
  - **Filtros:** período (padrão, o mês corrente), unidade, pacote e vacina. As unidades da lista são a ativa e, com `sales.read` ou `reports.read` de rede, as outras.
  - **Resultado:** os indicadores, "Relatório por pacote" e "Relatório por vacina", o link "Ver na lista de contatos do CRM" e "Nenhum resultado para os filtros." quando vazio.
- Não duplique a moldura nem o título: a aba usa `PackagesPage`, como a Demanda.

## 3. Exportar nas duas abas

As telas genéricas `/relatorios/pacotes` e `/relatorios/demanda-para-compras` deixam de existir (item 4). Para não perder o CSV e a impressão aprovados no M12, as abas Relatórios e Demanda ganham a exportação.

- **Só para quem tem `reports.export`**, na unidade ativa ou na rede. Sem ela, nada aparece.
- **De onde vêm as unidades:** carregue o catálogo do M12 (`createReportsData(session).catalog()`, de `features/reports/data.ts`; importe, não edite). O item do código (`packages` ou `package-demand`) traz:
  - `unitIds`: as unidades que a pessoa lê;
  - `exportUnitIds`: as unidades que ela exporta.
- **Os botões:** os mesmos textos da tela do M12 (`features/reports/report.tsx`):
  - "Baixar CSV (Excel)": `api.exportCsv(code, query)` e `saveReportCsv`;
  - "Imprimir ou salvar em PDF": um link para `/relatorios/{slug}/imprimir?{reportQueryParams(code, query)}`, numa aba nova, com "(nova aba)" para leitor de tela. A página de impressão continua existindo.
- **Use os filtros aplicados na tela** (os da última consulta, não os ainda não aplicados):

| Aba | `code` | Consulta do M12 |
|---|---|---|
| Relatórios | `packages` | `unitIds` = a unidade do filtro; `from`, `to`, `packageId` e `vaccineId`; `groupBy` = um campo "Agrupar o arquivo por", com Pacote (padrão) e Vacina |
| Demanda | `package-demand` | `unitIds` = a unidade do filtro ou, em "Todas as minhas", as `unitIds` do item do catálogo; `from`, `to` e `vaccineId`; `groupBy` = `vaccine` |

- **Quando não pode exportar alguma unidade escolhida** (nem todas estão em `exportUnitIds`): os botões ficam desabilitados, com "Você não tem permissão para exportar em todas as unidades escolhidas." ligado por `aria-describedby`, como no M12.
- **Durante a geração:** "Gerando CSV…", sem clique duplo. Depois, o aviso "Arquivo gerado. A exportação fica registrada na auditoria."
- **Erros:** `reportErrorMessage` (`features/reports/shared.tsx`), inclusive o limite por hora.
- **Se o catálogo falhar:** esconda a exportação. A aba continua funcionando.
- Um componente só para as duas abas, em `features/packages/`.

## 4. O catálogo de Gestão › Relatórios

- **Em `features/reports/catalog.tsx`**, os cartões de `packages` e `package-demand` continuam no catálogo, mas como **atalhos** para as abas: `/pacotes/relatorios` e `/pacotes/demanda`. Embaixo da descrição, o texto "Abre na tela Pacotes".
- **Em `app/(app)/relatorios/[codigo]/page.tsx`**, os endereços antigos redirecionam para as abas:
  - `/relatorios/pacotes` vai para `/pacotes/relatorios`;
  - `/relatorios/demanda-para-compras` vai para `/pacotes/demanda`.
- O `await requireSession()` continua antes de tudo, por causa de `src/lib/security/protected-pages.test.ts`.
- **Não mexa** em `relatorios/[codigo]/imprimir/**`.

## 5. Testes

**Atualize `tests/packages/**` e `tests/reports/**`:**
- as quatro abas por permissão, com `aria-current`;
- a Recepção (sem `reports.read`) vendo a aba Relatórios;
- `/pacotes` sem `packages.read`: vai para Relatórios ou para a Demanda, conforme a permissão;
- a aba Relatórios: os filtros, as duas tabelas e o vazio;
- a exportação:
  - escondida sem `reports.export`;
  - desabilitada com o motivo;
  - o CSV com a consulta certa nas duas abas (inclusive "Agrupar o arquivo por" e "Todas as minhas");
  - o link de impressão;
  - o erro do limite;
- `/pacotes/relatorios` sem redirecionamento;
- `/relatorios/pacotes` e `/relatorios/demanda-para-compras` redirecionando;
- os dois cartões do catálogo levando às abas;
- axe sem violações nas abas Relatórios e Demanda.

Troque os testes de `tests/packages/redirect.test.ts`, que conferiam o redirecionamento ao contrário.

Os E2E (`e2e/**`) são do Claude.

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
```

**Relatório:** `.ai/handoffs/T-0043-codex.md`, com:
- os arquivos;
- as decisões de interface;
- "Solicitações ao Claude", se houver.
