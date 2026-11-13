# T-0008 — Catálogo de vacinas, fornecedores, pedidos de compra e alçadas

## 0. Leitura obrigatória antes de começar

1. `AGENTS.md` (raiz) e `apps/web/AGENTS.md`.
2. `.ai/scope/T-0008.json` — **escopo desta tarefa**. O Claude escreve a API de compras ao mesmo tempo (`apps/api`, C-09).
3. `.ai/architecture/M03-M04-suprimentos-estoque.md`:
   - seções 2.1 a 2.4, sobretudo 2.3 (permissões), 2.4.2 (catálogo), 2.4.3 (fornecedor) e 2.4.4 (pedido);
   - seção 4.1 e 4.2 (rotas) e seção 5 (decisões do proprietário: 4, 5, 8 e 12 importam aqui).
4. Contratos (`packages/contracts/src`, versão 0.4.0; só ler):
   - `catalog.ts`, `suppliers.ts`, `purchases.ts`, `money.ts`, `br.ts` (CNPJ alfanumérico, telefone), `common.ts`;
   - `problems.ts` (códigos `catalog.*`, `supplier.*`, `purchase.*`, `resource.version_conflict`);
   - `.ai/contracts/CHANGELOG.md` (0.4.0).
5. Fachadas (do Claude, **só importar**): `src/features/catalog/data.ts`, `src/features/suppliers/data.ts` e `src/features/purchases/data.ts`. Hoje elas delegam aos mocks de `src/mocks/supplies/` (pontos de partida que respondem `internal_error`); a C-11 troca pela API real sem mudar as interfaces.
6. Modelos já aprovados no projeto, para seguir o mesmo padrão de tela, formulário, erro e teste:
   - `src/features/patients/**` e `src/mocks/patients/**` (M02: lista com busca, formulário com `version`, diálogos de confirmação, erros por campo);
   - `src/features/admin/**` (M01: listas com cursor, matriz de permissões, selos com texto);
   - `src/components/ds/**` e `src/components/ui/**` (só usar).

## 1. Identificação

- Tarefa: **T-0008**
- Worktree: `../saude-livre-worktrees/codex-T-0008` (já criada, dependências instaladas)
- Branch: `feature/codex-T-0008-suprimentos-compras` (base: `develop`)
- Responsável: Codex (frontend) · Revisor: Claude Code
- **Não faça commits.**

## 2. Telas

Tudo em pt-BR, responsivo (celular, tablet e computador), acessível (axe sem violações nos temas claro e escuro), com os componentes do design system. Toda ação que altera dados mostra o resultado e trata os erros do catálogo de problemas no campo certo.

### 2.1 Navegação

Grupo "Suprimentos" de `src/config/navigation.ts`:
- **Catálogo de vacinas** (novo item): `/catalogo`, `stock.read`.
- **Compras**: `/compras`, `purchases.read` → `available`.
- **Fornecedores**: `/fornecedores`, `suppliers.read` → `available`.
- "Estoque de vacinas" continua `soon` (T-0009).

### 2.2 Catálogo (`/catalogo`)

- **Duas abas:** Vacinas e Apresentações.
- **Listas:**
  - busca (vacina: nome ou sigla; apresentação: nome comercial, fabricante, GTIN ou registro ANVISA);
  - filtro de situação (ativas por padrão);
  - apresentações também por vacina;
  - "Carregar mais" pelo `nextCursor`.
- **Vacina:** nome, sigla, via (`VACCINE_ROUTE_LABELS`), quantidade de apresentações ativas, situação.
- **Apresentação:**
  - vacina, fabricante, nome comercial, registro ANVISA (13 dígitos, mostrado com máscara `1.2345.6789.012-3`) e GTIN;
  - doses por frasco, frascos por embalagem, validade depois de aberto (horas), faixa de conservação (°C com 1 casa);
  - **selo "Em uso"** quando `locked`, com o texto "Fatores e faixa travados: cadastre uma apresentação nova para mudar".
- **Formulários** (criar e editar) em diálogo ou página, com as regras do contrato no cliente:
  - multidose (doses por frasco > 1) exige a validade depois de aberto;
  - máxima > mínima;
  - GTIN com dígito verificador (`isValidGtin`);
  - na edição de apresentação travada, os campos travados aparecem desabilitados com a explicação; a API recusaria com `catalog.locked_after_use`.
- **Desativar e reativar** com confirmação. Vacina desativada não recebe apresentação nova (`catalog.product_inactive` no campo `vaccineId`).
- **Permissões:**
  - ler: `stock.read`;
  - criar, editar, desativar e reativar: só com `stock.catalog.manage` **em `session.networkPermissions`** (permissão só de rede, sensível). Sem ela, os botões não aparecem.

### 2.3 Fornecedores (`/fornecedores`)

- **Lista:**
  - busca por razão social, nome fantasia ou CNPJ;
  - filtros de situação e de licença (`SUPPLIER_LICENSE_STATUS_LABELS`);
  - cursor.
- **Selo da licença**, sempre com texto e não só cor: válida, vence em até 30 dias, vencida, sem validade. Vencida e sem validade têm destaque de alerta e o texto "Pedido novo recusado; o recebimento entra em quarentena" (decisão 5).
- **Detalhe** (`/fornecedores/[id]`):
  - CNPJ formatado (`formatCnpj`, inclusive alfanumérico), razão social, nome fantasia;
  - AFE, licença (número e validade);
  - contato comercial (nome, e-mail, telefone com `formatPhone`).
- **Contato** é dado pessoal (LGPD): só aparece no detalhe e no formulário. Nunca em URL, título da página, console, storage ou mensagem de erro.
- **Formulários:**
  - criar: CNPJ com máscara, aceitando letras minúsculas;
  - editar: o CNPJ não muda e aparece só para leitura;
  - mesmos campos do contrato;
  - `supplier.cnpj_duplicate` no campo `cnpj`.
- **Desativar e reativar** com confirmação.
- **Permissões:**
  - ler: `suppliers.read`;
  - gerir: `suppliers.manage` em `session.networkPermissions`.

### 2.4 Pedidos de compra (`/compras`)

- **Lista:**
  - número, unidade, fornecedor, situação (`PURCHASE_ORDER_STATUS_LABELS`, selo com texto), total, previsão, data de criação;
  - filtros de situação, fornecedor, unidade (só as da sessão) e período (de/até);
  - cursor.
- **Fila "Aguardando minha aprovação"** (aba ou filtro destacado, `awaitingMyApproval: 'true'`), com o contador da página.
- **Novo pedido** (`/compras/novo`, com `purchases.write`):
  - **Unidade:** só as da sessão. O CNPJ comprador é o da unidade (`legalEntityCnpj` da sessão), mostrado só para leitura.
  - **Fornecedor:**
    - só os ativos;
    - com licença vencida ou sem validade, a tela avisa e não deixa enviar;
    - a API recusa com `supplier.license_expired`, que deve aparecer no campo `supplierId`.
  - **Itens:**
    - apresentação ativa (busca pela fachada do catálogo), embalagens e preço por embalagem;
    - doses por embalagem = `dosesPerVial × vialsPerPack`, mostradas;
    - total da linha;
    - a mesma apresentação não se repete;
    - de 1 a 50 itens.
  - Observações e previsão de entrega.
  - **Total do pedido** calculado com `lineTotalCents` e `centsToMoney` (nada de `number` para dinheiro).
- **Editar rascunho** (`/compras/[id]/editar`): só no rascunho, com `version`; os itens substituem a lista inteira.
- **Detalhe** (`/compras/[id]`):
  - **Cabeçalho:** número, situação, unidade, CNPJ comprador, fornecedor e total.
  - **Itens:** pedido e recebido (`receivedDoses`).
  - **Linha do tempo:** criado, submetido, aprovado, última rejeição com o motivo, enviado, cancelado e encerrado (com os motivos).
  - **Ações** conforme `allowedActions`, cada uma com confirmação; rejeitar, cancelar e encerrar pedem motivo (3 a 500 caracteres).
  - **Aprovar** aparece para quem tem `purchases.approve`. Quando `approvalBlockedBy` não é nulo, o botão fica desabilitado com a explicação:
    - `author`: "Você criou, editou ou submeteu este pedido: outra pessoa aprova";
    - `over_limit`: "O total passa da sua alçada de aprovação";
    - `no_limit_configured`: "Seu papel não tem alçada configurada. Peça ao administrador";
    - `no_permission`: sem botão.
  - **Aviso de pedido fracionado:** `splitOrderWarning` mostra a mensagem "A soma dos pedidos deste fornecedor nesta unidade nos últimos 30 dias passa da alçada de quem aprova. Confira se o pedido não foi dividido".
- **Erros a tratar com mensagem clara:**
  - `purchase.invalid_transition` (recarregar);
  - `purchase.self_approval`, `purchase.over_limit`, `purchase.no_limit_configured`;
  - `resource.version_conflict` (recarregar e refazer);
  - `catalog.product_inactive` no item;
  - `supplier.inactive`.

### 2.5 Alçadas de aprovação (`/compras/alcadas`)

- Só com `admin.settings.manage` em `session.networkPermissions`. Link a partir da lista de pedidos para quem tem a permissão.
- **Tabela:** os papéis que vêm de `approvalLimits()`, com nome e escopo (rede ou unidade) e três estados:
  - **"Sem alçada (não aprova)":** `configured: false`;
  - **"Sem limite":** `maxTotal: null`;
  - **valor máximo** em reais.
- **Salvar** envia a tabela inteira (`updateApprovalLimits`): papéis em "Sem alçada" ficam fora da lista.
- **Texto de ajuda:** "Todo pedido é aprovado por outra pessoa. Com vários vínculos, vale o maior limite" (decisão 4).

### 2.6 Dinheiro e números

- **Valores chegam e saem como texto decimal com ponto** (`"1234.50"`, preço com até 4 casas).
- **Exibição** em pt-BR ("R$ 1.234,50"), formatada a partir do texto, sem `parseFloat`.
- **Campos de valor:**
  - aceitam a digitação brasileira ("1.234,50" ou "1234,5") e convertem para o texto do contrato antes de enviar;
  - o formatador e o conversor ficam em `src/features/purchases/` (o Codex escreve, com testes).
- **Temperaturas:** número com 1 casa decimal.

## 3. Mock (`src/mocks/supplies/**`)

Substitua os pontos de partida por uma API fictícia **em memória**, com as **mesmas regras** da API (o Claude escreve a API real em paralelo, com os mesmos contratos). A C-11 compara as duas.

- **Uma loja por sessão** (tenant da sessão), com sementes **sintéticas**:
  - 4 vacinas (uma inativa);
  - 6 apresentações: uma multidose, uma `locked` e uma inativa;
  - 4 fornecedores, um em cada situação de licença (calculada com `supplierLicenseStatus` e "hoje" no fuso da unidade ativa);
  - alçadas: Gerente R$ 20.000,00; Financeiro e Administrador sem limite;
  - pedidos em várias situações, incluindo um submetido por outra pessoa para a fila de aprovação e um recebido em parte.
- **Regras:**
  - `version` (conflito);
  - unicidade de nome (sem acento e sem caixa, `normalizePersonName`), GTIN e CNPJ;
  - transições pela `PURCHASE_ORDER_TRANSITIONS`;
  - aprovação proibida a quem criou, editou ou submeteu;
  - alçada pelo papel do usuário da sessão (o maior limite);
  - `allowedActions` e `approvalBlockedBy` calculados para o usuário da sessão;
  - `splitOrderWarning`;
  - fornecedor inativo ou com licença bloqueando recusa pedido novo;
  - apresentação inativa recusa item;
  - total calculado com `lineTotalCents`.
  - **Erros:** os mesmos códigos e campos da API (`ProblemError` com `problemFromCode` e `errors`).
- **Perfis:** acrescente em `src/mocks/session.ts` um perfil **"financeiro"** (papel de rede com as permissões do Financeiro da tabela 2.3). Ajuste os perfis existentes às permissões de suprimentos da mesma tabela:
  - **Administrador:** tudo;
  - **Gerente:** estoque e compras da unidade, sem catálogo, recolhimento nem gestão de fornecedores;
  - **Aplicador:** o dia a dia do estoque.
  - `networkPermissions` só para os perfis de rede.
- **Controles para os testes:** latência como `patientMockControls` e um `reset`.
- **README:** atualize ou crie o README dos mocks com as sementes e as regras.

## 4. Testes

Rode os comandos de sempre e cole o resumo no relatório:

```bash
pnpm --filter @sl/web lint
pnpm --filter @sl/web typecheck
pnpm --filter @sl/web test
pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"
WEB_PORT=3208 pnpm --filter @sl/web test:e2e   # se o sandbox bloquear, registre
```

- **Vitest** (`tests/supplies/**`), no mínimo:
  - cada tela com permissão e sem permissão (botões ausentes);
  - formulários com as validações do contrato e os erros da API no campo certo;
  - apresentação travada;
  - selo da licença;
  - fila de aprovação e os quatro `approvalBlockedBy`;
  - cada transição com confirmação e motivo;
  - conflito de versão;
  - formatação e conversão de dinheiro (sem ponto flutuante: "0.10" + "0.20" = "0.30");
  - alçadas (três estados);
  - regras do mock.
- **Playwright** (`e2e/supplies*.spec.ts`), com axe nos temas claro e escuro:
  - criar vacina e apresentação;
  - criar fornecedor;
  - criar pedido;
  - submeter com um perfil e aprovar com outro;
  - rejeitar com motivo;
  - ver o pedido na fila;
  - editar alçadas.

## 5. Arquivos

**Permitidos:** exatamente os de `.ai/scope/T-0008.json`.

**Proibidos:** todo o resto. Em especial:
- as fachadas (`features/{catalog,suppliers,purchases}/data.ts`);
- `features/admin`, `features/auth` e `features/patients`;
- `components/ui` e `components/ds`;
- `e2e/support/**` e `e2e/*-real.spec.ts`;
- `packages/**` e `apps/api/**`.

Se precisar de algo fora do escopo (um componente do design system, um campo novo no contrato), **não faça**: registre como solicitação no relatório.

Sem dependências novas, sem rede e sem commits.

## 6. Relatório — `.ai/handoffs/T-0008-codex.md`

1. Resumo
2. Arquivos criados/alterados
3. O que foi feito em cada item da seção 2
4. Resultado de cada comando da seção 4
5. Desvios, pendências e solicitações ao Claude
6. Riscos percebidos

## 7. Critérios de aceite

- As telas da seção 2 funcionam sobre o mock, com as regras da seção 3.
- Permissões respeitadas na interface (e explicadas quando bloqueiam).
- Nenhum dado pessoal do contato do fornecedor fora do detalhe e do formulário.
- Dinheiro sem ponto flutuante.
- Lint, tipos, testes e prettier verdes; E2E com axe sem violações (ou o bloqueio do sandbox registrado).
- Nenhum arquivo fora do escopo.
