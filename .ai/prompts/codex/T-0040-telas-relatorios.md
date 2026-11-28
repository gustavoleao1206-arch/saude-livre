# T-0040 — Telas do M12 Relatórios (1ª entrega)

## Contexto

O proprietário pediu, em 28/11/2026, o módulo de relatórios. A gestão quer **relatórios em tabela, filtráveis e exportáveis** sobre o que acontece em cada unidade e na rede, sem nome nem CPF de paciente. A API está pronta. Esta tarefa faz as telas.

**Decisões do proprietário (28/11/2026):**
- **RL1, a ordem:** primeiro os oito **operacionais**: doses aplicadas, movimento do estoque, validade, perdas, agenda, sessões de caixa, pacotes e demanda para as compras. Os gerenciais e os regulatórios entram depois **no mesmo catálogo**, sem tela nova. Por isso a tela é **uma só, guiada pelo catálogo e pelas colunas que a API devolve**.
- **RL2, os formatos:** um **CSV que abre no Excel** e a **impressão** (o "Salvar como PDF" é o do navegador). Sem biblioteca nova.
- **RL3, quem exporta:** a permissão `reports.export`, que exige MFA: Administrador, Financeiro e Gerente (nas unidades dele). O Auditor só vê. Cada exportação ou impressão fica na Auditoria e conta no limite de 30 por hora por pessoa.
- **RL4, nomes:** nenhum relatório traz nome, CPF ou contato de paciente. O nome do funcionário (aplicador, operador) aparece onde é a própria medida.

A API, os contratos e as decisões estão em `.ai/architecture/M12-relatorios.md` (seções 5, 10 e 16) e em `.ai/contracts/CHANGELOG.md` (0.20.0 e 0.20.1). **O painel gerencial do Dashboard e os gráficos são de outra sessão** (`features/dashboard/**`, fora do escopo). Aqui não há gráfico.

**Fachada `features/reports/data.ts`** (do Claude; importe, não edite). `createReportsData(session)` devolve `ReportsData`:

| Operação | Rota | Permissão |
|---|---|---|
| `catalog()` | `GET /reports/catalog` | `reports.read`. Por relatório: `unitIds` (onde a pessoa vê) e `exportUnitIds` (onde exporta; vazia se não exporta) |
| `table(code, query)` | `GET /reports/:code` | `reports.read` em todas as unidades pedidas → `ReportTable` |
| `print(code, query)` | `GET /reports/:code/print` | `reports.export`. **Auditada e limitada**: chame só na página de impressão |
| `exportCsv(code, query)` | `GET /reports/:code/export` | `reports.export`. **Auditada e limitada**. Devolve `{ fileName, blob }` |

Também exporta:
- `saveReportCsv(file)`, que baixa o arquivo no navegador com o nome da API;
- `reportQueryParams(code, query)`, que confere as regras do relatório e devolve a consulta como vai na URL.

A **consulta** (`ReportQuery`) é a mesma nas três rotas:
- `unitIds`: texto com os ids separados por vírgula. Sem o campo, a API usa todas as unidades em que a pessoa vê relatórios;
- `from` e `to`: `aaaa-mm-dd`, até `REPORT_MAX_DAYS` (366) dias;
- `groupBy`, `compare` (`none`, `previous_period`, `previous_year`), `vaccineId`, `packageId` e `lossReason`.

A fachada confere as regras do relatório **antes da rede** e devolve `validation_failed` com os erros por campo.

**Contratos** (de `@sl/contracts`, somente leitura; `packages/contracts/src/reports.ts`):
- **catálogo:** `REPORT_CODES`, `REPORT_CATALOG[code]` e `reportCodeBySlug(slug)`. Cada entrada traz `slug`, `category`, `title`, `description`, `period` (`range` ou `none`), `units` (`multi` ou `single`), `groups` (o primeiro é o padrão), `filters` e `compare`;
- **rótulos:** `REPORT_CATEGORY_LABELS`, `REPORT_GROUP_LABELS`, `REPORT_COMPARE_LABELS`, `REPORT_TIME_GROUPS` (dia, semana, mês: **não aceitam comparação**), `STOCK_LOSS_REASONS` e `STOCK_LOSS_REASON_LABELS`;
- **colunas:** `reportColumns(code, groupBy, compare)`. São as mesmas da resposta e servem para o mock e para a tabela vazia;
- **formatos:** `reportDateLabel` (`dd/mm/aaaa`), `reportMonthLabel` (`mm/aaaa`), `reportDateTimeLabel(iso, timeZone)`, `reportComparedPeriod(from, to, compare)` (o período comparado, para mostrar) e `reportPeriodDays`;
- **o envelope `ReportTable`:**
  - `columns`: `{ key, label, type }`, com o tipo `text`, `integer`, `signed_integer`, `money`, `signed_money` (texto `"1234.56"`), `percent` (número com 1 casa), `date`, `month` ou `datetime`;
  - `rows`: `{ key, values }`, com valores que podem ser **nulos**;
  - `totals` (ou nulo), `notes`, `truncated`, `query` (com `comparedFrom` e `comparedTo`) e `units`;
- **para o mock:** `ReportTableSchema`, `ReportCatalogSchema`, `reportToCsv(table, { timeZone, generatedBy })` e `reportFileName(table)`.

**Problemas** (mostre a mensagem do catálogo; os de campo vão para o campo):

| Problema | Quando |
|---|---|
| `validation_failed` (`from`, `to`, `unitIds`, `groupBy`, `compare` ou um filtro) | período fora de ordem ou acima de 366 dias; período no relatório sem período; mais de uma unidade no relatório de uma unidade; agrupamento, filtro ou comparação que o relatório não aceita |
| `access.unit_not_allowed` | unidade fora do alcance da pessoa |
| `access.forbidden` | sem a permissão (ex.: o Auditor ao exportar) |
| `report.export_limit_reached` | passou de 30 exportações ou impressões na hora. O problema traz `retryAfterSeconds`: diga quando dá para tentar de novo |

**Regras gerais:**
- escopo `.ai/scope/T-0040.json`;
- sem commits, sem rede e sem dependências novas;
- textos em português claro, dinheiro `R$ 1.234,56`, números com separador de milhar, percentual `12,5%`, datas `dd/mm/aaaa`;
- acessibilidade WCAG 2.2 AA como nas telas anteriores:
  - teclado e foco visível;
  - contraste;
  - `aria-live` no carregamento e nos avisos;
  - tabelas com `caption` e `th scope`, e números alinhados à direita;
  - **alvos de toque de pelo menos 24 px**: a CI roda o axe `target-size` a 375 px no build de produção;
- **sem rolagem horizontal da página** em 375, 768 e 1440 px, nos temas claro e escuro. Tabela larga rola **dentro** de uma região própria (`role="region"`, `aria-label`, `tabIndex={0}`);
- toda `page.tsx` nova do grupo `(app)` segue `apps/web/AGENTS.md` (`requireSession` e `SessionSync`);
- esconder um botão é só UX: a autorização real é da API;
- **LGPD:** nada de dado pessoal nas telas novas. Os filtros vão na URL e só levam datas, ids de unidade, vacina e pacote, o agrupamento e a comparação.

**Relatório:** `.ai/handoffs/T-0040-codex.md`.

## 1. Menu e catálogo (`/relatorios`)

- Em `config/navigation.ts`, o item **"Relatórios"** (`/relatorios`, `reports.read`) passa de `soon` para `available`. Os itens "Pacotes · Relatórios" e "Pacotes · Demanda" continuam como estão.
- **A página `/relatorios`:**
  - os relatórios do `catalog()`, agrupados por categoria (`REPORT_CATEGORY_LABELS`). Hoje só existem os operacionais; a tela já funciona para as três categorias;
  - um cartão por relatório: o título, a descrição e um link para `/relatorios/[slug]`;
  - um selo discreto "Exporta CSV e impressão" quando `exportUnitIds` não está vazia;
  - os estados de carregamento, vazio ("Nenhum relatório disponível para o seu acesso") e erro.

## 2. O relatório (`/relatorios/[codigo]`, com `codigo` = `slug`)

- **O código:** `reportCodeBySlug(params.codigo)`. Sem código, a tela de não encontrado.
- **Os filtros**, a partir de `REPORT_CATALOG[code]`, dentro de um formulário:
  - **período** (só se `period === 'range'`): de e até. O padrão são os **últimos 30 dias até hoje**, no dia da unidade ativa. Ajuda: "Até 366 dias, no fuso de cada unidade.";
  - **unidades**: as do `catalog()` (`unitIds`), com o nome de `session.units`. O padrão é a unidade ativa;
    - várias unidades: uma lista de marcar, com "Todas as minhas unidades";
    - no relatório de uma unidade (`units === 'single'`): uma escolha só;
  - **agrupamento**: `groups`, com `REPORT_GROUP_LABELS`;
  - **comparação** (só se `compare`): sem comparação, o período anterior ou o mesmo período do ano anterior;
    - com agrupamento de tempo, ela fica **desabilitada**, com o motivo em texto: "A comparação vale para os agrupamentos que não são de tempo.";
    - com comparação, mostre o período comparado (`reportComparedPeriod`);
  - **filtros próprios** (só os de `filters`):
    - vacina: a lista ativa do catálogo de vacinas, pela fachada que já existe, `features/catalog/data.ts`;
    - pacote: pela fachada `features/packages/data.ts`;
    - motivo da perda: `STOCK_LOSS_REASON_LABELS`.
- **"Gerar relatório"** chama `table(code, query)` e grava a consulta na URL (`?from=&to=&unitIds=&groupBy=&compare=…`). Abrir a URL refaz o relatório: dá para guardar e compartilhar.
- **A tabela** (um componente só, guiado por `columns`):
  - formato por tipo:
    - `money` e `signed_money`: R$;
    - `percent`: `12,5%`;
    - `integer` e `signed_integer`: com milhar;
    - `date`, `month` e `datetime`: como acima;
  - `null` aparece como "—", com um texto para leitor de tela ("sem valor");
  - **variação** (as colunas `…Variation`): seta e sinal **em texto**, não só cor ("▲ 12,5%", "▼ 3,0%");
  - a linha de **totais** no rodapé (`tfoot`), com "Total" na primeira coluna;
  - `caption`: o título, as unidades e o período;
  - vazio: "Nenhum dado no período e nos filtros escolhidos.".
- **Abaixo da tabela:**
  - as **notas** (`notes`), em lista;
  - o aviso de corte (`truncated`): "Mostrando as primeiras 20.000 linhas. Restrinja o período ou as unidades.".
- **Exportar** (só quando **todas** as unidades escolhidas estão em `exportUnitIds`; senão, o botão fica desabilitado com o motivo):
  - **"Baixar CSV (Excel)"**: `exportCsv(code, query)` e depois `saveReportCsv`. Ao terminar, o aviso "Arquivo gerado. A exportação fica registrada na auditoria.";
  - **"Imprimir ou salvar em PDF"**: abre `/relatorios/[slug]/imprimir?…`, com a mesma consulta;
  - `report.export_limit_reached`: "Você chegou ao limite de exportações desta hora. Tente de novo às 15:40." (o horário vem de `retryAfterSeconds`).
- **Texto fixo de privacidade**, discreto: "Relatórios só com totais: sem nome nem CPF de pacientes."

## 3. A impressão (`/relatorios/[codigo]/imprimir`)

- Lê a consulta da URL, chama `print(code, query)` **uma vez** e, com a tabela pronta, chama `window.print()`. Deixe também um botão "Imprimir" e um "Voltar ao relatório".
- **A página impressa:**
  - o título;
  - as unidades, o período, o agrupamento e a comparação;
  - a tabela com os totais;
  - as notas;
  - o rodapé "Gerado por {nome da sessão} em {data e hora} · uso interno".
- **Na impressão**, a moldura do sistema (menu lateral, barra do topo, busca, avisos) some: use `print:hidden` no shell e regras `@media print` em `globals.css`.
  - A tabela aparece inteira: sem a rolagem e com o cabeçalho repetido nas páginas (`thead { display: table-header-group }`).
  - Letra preta em fundo branco, também no tema escuro.

## 4. O mock e os testes

- **`src/mocks/reports/data.ts`:** `createReportsMock(session): ReportsData`.
  - A massa é **sintética e determinística** por relatório e agrupamento, montada com `reportColumns` e conferida por `ReportTableSchema.parse`. Sem nome de paciente: vacinas, unidades, lotes, motivos e os nomes **fictícios** de funcionários das sessões de teste.
  - Ele imita a API:
    - as regras da consulta, por `reportQueryParams`;
    - o acesso: `reports.read` e `reports.export` de cada perfil em `mocks/session.ts`, com `access.unit_not_allowed` e `access.forbidden`;
    - a comparação: as colunas `…Previous` e `…Variation`;
    - pelo menos um relatório com `notes` e um vazio;
    - o **limite de 30** impressões e exportações por sessão do mock, com `report.export_limit_reached` (429) e `retryAfterSeconds`;
    - o CSV, por `reportToCsv` e `reportFileName`.
  - Inclua uma forma de os testes zerarem o estado (como os mocks que já existem).
- **`mocks/session.ts`:** acrescente `reports.export` aos perfis que o recebem pelo papel: administrador, gerente e financeiro. Nunca à recepção, ao caixa, ao aplicador nem ao auditor.
- **`tests/reports/**`** (com `vi.mock("@/features/reports/data", …)` no próprio arquivo, como `tests/packages/complete.test.tsx`):
  - o catálogo por categoria;
  - os filtros de cada relatório: período, unidades, agrupamento, comparação desabilitada com agrupamento de tempo, filtros próprios e o relatório sem período (validade);
  - a URL com a consulta;
  - a tabela com cada tipo de coluna, o nulo, a variação em texto, os totais, as notas e o corte;
  - o CSV (o `saveReportCsv` chamado com o nome do arquivo);
  - o botão desabilitado sem `exportUnitIds`;
  - o limite com o horário;
  - os erros de campo;
  - a página de impressão (`print` uma vez e `window.print` chamado);
  - axe sem violações nas três telas.

**Não faça:**
- os E2E (`e2e/**`): são do Claude. Ele liga o mock na API fictícia dos E2E e escreve o E2E com mocks e o de ponta a ponta. Para isso, `createReportsMock` precisa funcionar fora do React, como os outros mocks;
- gráficos;
- mexer no Dashboard.

## 5. Antes de entregar

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
```

No relatório, liste:
- os arquivos criados e alterados;
- as decisões de interface;
- o que ficou de fora;
- "Solicitações ao Claude", se precisar de algo da fachada ou dos contratos.
