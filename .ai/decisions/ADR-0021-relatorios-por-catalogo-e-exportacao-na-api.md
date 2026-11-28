# ADR-0021 — Relatórios por catálogo, agregação no banco e exportação na API

- **Status:** aceito (28/11/2026)
- **Contexto do pedido:**
  - o proprietário pediu "Em paralelo construa o módulo de relatórios" (28/11);
  - ele aprovou as decisões RL1 a RL4 como recomendadas: operacionais primeiro; CSV e PDF pela impressão; `reports.export` com MFA; nenhum relatório com nome de paciente.
- **Documento:** `.ai/architecture/M12-relatorios.md`, seções 10 e 16.
- **Contratos:** 0.20.0 (`reports.ts`).

## Contexto

- Os relatórios de hoje (vendas, pacotes, demanda, fluxo de caixa, sessão de caixa) têm cada um uma rota, um formato de resposta e uma tela.
- Nenhum exporta.
- O M12 acrescenta cerca de 20 relatórios em três entregas.
- Ao mesmo tempo, o painel gerencial (C-24, sessão do financeiro) calcula indicadores parecidos: vendas por forma, perdas, validade, inadimplência.
- Sem uma regra comum, cada relatório novo pediria contrato, rota, tela e exportação próprios, e o painel e o relatório poderiam mostrar números diferentes para a mesma pergunta.

## Decisão

### 1. Um catálogo e um envelope de tabela

- **O catálogo:** `REPORT_CATALOG`, nos contratos, descreve cada relatório:
  - código, categoria e título;
  - se tem período e se aceita uma ou várias unidades;
  - os agrupamentos, os filtros e a comparação que aceita.
- **As colunas:** a função `reportColumns(code, groupBy, compare)` dá as colunas de cada combinação.
- **O envelope:** todos os relatórios respondem o mesmo `ReportTable`:
  - colunas com tipo;
  - linhas `{ key, values }`, totais, notas e a consulta resolvida.
- **A validação:** o esquema confere cada linha contra as colunas.
- **A tela:** é uma só (`/relatorios/[codigo]`), guiada pelo envelope. Um relatório novo não pede tela nova.

### 2. Três rotas genéricas

- `GET /reports/catalog`;
- `GET /reports/:code`;
- `GET /reports/:code/export?format=csv|print`.

Cada relatório é uma definição na API com a sua consulta. Os relatórios que já existem entram como adaptadores dos serviços de hoje, sem SQL repetido. As rotas antigas continuam.

### 3. Agregação no banco, consultas compartilhadas com o painel

- **No banco:** as somas e contagens saem do PostgreSQL (`GROUP BY`), numa transação somente leitura com `statement_timeout` local. Os nomes entram só no fim.
- **Uma função por pergunta:** as consultas que o painel também usa ficam em `modules/reports/queries`, como funções puras. O painel e o relatório chamam a mesma.
- **Sem tabela derivada:** se a medição não fechar a meta, o plano B é um retrato diário preenchido pelo job noturno.

### 4. Exportação na API, auditada

- **O CSV é montado na API** com a mesma consulta da tela:
  - BOM UTF-8, `;`, vírgula decimal;
  - proteção contra fórmula;
  - nada gravado em disco;
  - `Cache-Control: no-store`.
- **O PDF** é a impressão do navegador sobre o envelope pedido com `format=print`. Sem biblioteca nova.
- **A permissão:** toda exportação exige `reports.export` (sensível, MFA) em todas as unidades pedidas.
- **A auditoria:** cada exportação grava `report.exported` com os filtros e o número de linhas, nunca o conteúdo.
- **O limite:** 30 exportações por hora por pessoa.

### 5. Só agregados

- Nenhum relatório do catálogo traz nome, CPF, nascimento ou contato de paciente ou responsável (RL4).
- O nome do funcionário aparece onde é a própria medida (aplicador, operador).
- As listas nominais continuam nas telas dos módulos, com a permissão de cada uma, e não se exportam.

## Consequências

- **Positivas:**
  - relatório novo = uma definição na API e uma entrada no catálogo;
  - a exportação e a impressão vêm de graça;
  - painel e relatório com o mesmo número;
  - a superfície de dados pessoais não cresce.
- **Negativas:**
  - o envelope genérico tipa as células pelo tipo da coluna, e não por um esquema próprio de cada relatório. A conferência linha × colunas no esquema e os testes por relatório compensam;
  - a variação da comparação fica fora dos agrupamentos de tempo.
- **A rever:**
  - o `.xlsx`, se o CSV não bastar (escritor próprio, sem biblioteca);
  - o retrato diário, se o volume real passar da meta.
