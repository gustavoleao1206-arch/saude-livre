# T-0008 — Catálogo, fornecedores, compras e alçadas

## 1. Resumo

Implementadas as oito páginas sobre as fachadas existentes e substituídos os três mocks iniciais por uma loja em memória por tenant. Incluídos perfil Financeiro, regras de autorização de interface e mock, controle de versão, aprovação por outra pessoa, alçadas, cálculos monetários inteiros e testes de domínio/interface/E2E.

Entrega para revisão, com pendências de integração fora do escopo: lint, typecheck e prettier passaram; Vitest teve **718 testes aprovados e 3 falhas em arquivos proibidos nesta tarefa**. E2E/axe **não executaram cenários**, pois o sandbox recusou a abertura da porta 3208. Não há declaração de aprovação visual ou de acessibilidade em navegador.

Nenhuma dependência adicionada. Nenhum acesso externo à rede, commit, alteração de branch ou mudança nas fachadas, contratos, API, componentes compartilhados ou segurança. As páginas chamam `requireSession()` e renderizam `SessionSync`; layout raiz e nonce permanecem intactos.

## 2. Arquivos criados/alterados

Criados:

- `apps/web/src/app/(app)/catalogo/page.tsx`
- `apps/web/src/app/(app)/fornecedores/page.tsx`
- `apps/web/src/app/(app)/fornecedores/[id]/page.tsx`
- `apps/web/src/app/(app)/compras/page.tsx`
- `apps/web/src/app/(app)/compras/novo/page.tsx`
- `apps/web/src/app/(app)/compras/[id]/page.tsx`
- `apps/web/src/app/(app)/compras/[id]/editar/page.tsx`
- `apps/web/src/app/(app)/compras/alcadas/page.tsx`
- `apps/web/src/features/catalog/catalog.tsx`
- `apps/web/src/features/suppliers/suppliers.tsx`
- `apps/web/src/features/purchases/shared.tsx`
- `apps/web/src/features/purchases/money.ts`
- `apps/web/src/features/purchases/list.tsx`
- `apps/web/src/features/purchases/form.tsx`
- `apps/web/src/features/purchases/detail.tsx`
- `apps/web/src/features/purchases/limits.tsx`
- `apps/web/src/mocks/supplies/store.ts`
- `apps/web/src/mocks/supplies/README.md`
- `apps/web/tests/supplies/data.test.ts`
- `apps/web/tests/supplies/money.test.ts`
- `apps/web/tests/supplies/screens.test.tsx`
- `apps/web/e2e/supplies.spec.ts`
- `.ai/handoffs/T-0008-codex.md`

Alterados:

- `apps/web/src/config/navigation.ts`
- `apps/web/src/mocks/session.ts`
- `apps/web/src/mocks/mocks.test.ts`
- `apps/web/src/mocks/supplies/catalog.ts`
- `apps/web/src/mocks/supplies/suppliers.ts`
- `apps/web/src/mocks/supplies/purchases.ts`

## 3. O que foi feito em cada item da seção 2

### 2.1 Navegação

Catálogo disponível com `stock.read`; Compras e Fornecedores disponíveis com suas permissões de leitura. Estoque voltou a `soon`, como solicitado para a T-0009. O teste permitido dos mocks foi atualizado para o novo item.

### 2.2 Catálogo

Abas Radix para Vacinas e Apresentações, busca, situação ativa por padrão, filtro por vacina e paginação por cursor. Exibição de via, sigla, contagem de apresentações ativas, fabricante, ANVISA formatada, GTIN, fatores, validade aberta e faixa com uma casa decimal. Apresentações travadas exibem selo e explicação.

Criação/edição usam os esquemas do contrato, inclusive multidose, faixa e dígito verificador de GTIN. Campos travados ficam desabilitados; nome comercial e demais campos editáveis continuam funcionando. Desativar/reativar exigem confirmação e enviam a versão lida. A gestão depende especificamente de `networkPermissions`. Nome/GTIN duplicados e vacina inativa são associados aos campos. Conflitos oferecem recarga.

### 2.3 Fornecedores

Lista com busca por razão social/nome fantasia/CNPJ, filtros de situação/licença e cursor. Quatro selos textuais de licença e aviso de quarentena para vencida/sem validade. Detalhe com CNPJ inclusive alfanumérico, AFE, licença e contato formatado.

O contato não é renderizado na lista nem incluído em URL, título de página, console ou storage. Formulário com normalização de CNPJ minúsculo, leitura apenas na edição, validação de telefone/e-mail e duplicidade no campo CNPJ. Desativação/reativação confirmadas. Gestão somente com `suppliers.manage` de rede.

### 2.4 Pedidos de compra

Lista com número, unidade, fornecedor, situação, total, previsão e criação; filtros por situação, fornecedor, unidades da sessão e período; cursor e fila `awaitingMyApproval: 'true'`, com contagem dos registros carregados.

Novo pedido e edição de rascunho com CNPJ comprador de leitura, fornecedor ativo, licença bloqueante impedindo envio, busca de apresentações pela fachada, 1–50 itens sem repetição, doses por embalagem, preços brasileiros com até quatro casas, total por linha, observações e previsão. Edição envia `version` e substitui a lista inteira. Situação diferente de rascunho mostra impedimento e link ao detalhe.

Detalhe com cabeçalho, itens pedidos/recebidos, linha do tempo, motivos e alerta de fracionamento. Ações vêm de `allowedActions`, ainda filtradas pela permissão da sessão. Todas exigem confirmação; rejeitar/cancelar/encerrar validam motivo de 3–500 caracteres. Aprovação bloqueada mostra o botão desabilitado e a explicação correspondente; `no_permission` oculta o botão. Os erros de fornecedor/item aparecem nos campos e conflitos/transições inválidas oferecem recarga.

### 2.5 Alçadas

Acesso de rede com `admin.settings.manage`; link condicional na lista. Tabela mostra papel, escopo e os três estados, com conversão de valor brasileiro. Salva a tabela inteira, omitindo os papéis sem alçada; erros indexados da API são remapeados para a linha do formulário. Texto de ajuda conforme a decisão 4.

### 2.6 Dinheiro e números

Conversor e formatador em `features/purchases/money.ts`, com testes. Valores de contrato são textos decimais; formatação usa inteiros `BigInt`/`Intl.NumberFormat`, e totais usam `lineTotalCents`/`centsToMoney`. Não há `parseFloat`, conversão de dinheiro para `Number` ou soma em ponto flutuante. Testes cobrem `0.10 + 0.20 = 0.30`, quatro casas, arredondamento por linha, agrupamento brasileiro e valor máximo. Quantidades/temperaturas continuam números conforme o contrato.

### Mock e testes

Loja por tenant com quatro vacinas, seis apresentações, quatro fornecedores e oito pedidos (um por situação). Licenças são recalculadas pelo relógio e fuso da unidade ativa. Há reset, latência configurável, relógio de teste e vínculos sintéticos explícitos.

Aplicados versões, normalização/unicidade, limites de itens, fatores travados após uso, validação de fornecedor/apresentação, transições do contrato, motivos, impedimento de autoaprovação por criação/edição/submissão, maior alçada entre vínculos e aviso de fracionamento. Respostas são cópias validadas; falhas de mutação não gravam parcialmente. Os IDs de todos os submetedores são preservados entre rejeições e novas submissões.

Os três arquivos `tests/supplies` contêm **76 testes**. Incluem permissão/ausência de ações, formulários, erros por campo, apresentação travada, licenças, fila, quatro bloqueios de aprovação, seis transições, motivos, versão, alçadas, isolamento, cursor, totais e alterações concorrentes do fornecedor/apresentação.

O spec E2E contém cenários de layout/axe em 375, 768 e 1440 px nos dois temas, criação de vacina/apresentação/fornecedor/pedido, submissão por Gerente e aprovação por Administrador, fila, rejeição com motivo, alçadas e ausência de contato em storage. Esses cenários estão escritos, mas não puderam ser executados neste sandbox.

## 4. Resultado de cada comando da seção 4

| Comando | Resultado final |
| --- | --- |
| `pnpm --filter @sl/web lint` | **Aprovado**, saída 0. |
| `pnpm --filter @sl/web typecheck` | **Aprovado**, saída 0; geração de tipos de rotas e `tsc --noEmit`. |
| `pnpm --filter @sl/web test` | **Não aprovado globalmente**, saída 1: 48 arquivos passaram, 2 falharam; **718 testes passaram, 3 falharam**, 721 ao todo. Todas as falhas estão detalhadas abaixo, fora do escopo. Os testes novos de suprimentos passaram. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"` | **Aprovado**, saída 0: `All matched files use Prettier code style!`. |
| `WEB_PORT=3208 pnpm --filter @sl/web test:e2e` | **Bloqueado pelo sandbox**, saída 1 antes dos cenários: `listen EPERM: operation not permitted 0.0.0.0:3208`; `Process from config.webServer was not able to start`. Axe não executado. |

Verificações adicionais: `git diff --check` passou; confronto de todos os arquivos alterados/novos com `.ai/scope/T-0008.json` não encontrou arquivo fora de escopo. Nenhum teste foi afrouxado para esconder as três falhas.

Logs locais desta execução: `/tmp/T-0008-lint.log`, `/tmp/T-0008-typecheck.log`, `/tmp/T-0008-test.log`, `/tmp/T-0008-prettier.log`, `/tmp/T-0008-e2e.log`.

## 5. Desvios, pendências e solicitações ao Claude

1. **Atualizar o registro de rotas protegidas**, em `apps/web/src/lib/security/session-gate.ts`: acrescentar `catalogo`, `compras`, `fornecedores` a `SESSION_ROUTE_SEGMENTS`. O teste `src/lib/security/session-gate.test.ts > cobre todas as pastas do grupo (app)` falha porque compara a lista com as pastas novas. Não alterado: segurança e caminho explicitamente proibidos. As oito páginas já validam sua própria sessão com `requireSession()`.
2. **Atualizar as expectativas do menu**, em `apps/web/src/components/shell/app-shell.test.tsx`: os casos `menu renderizado respeita admin` e `... aplicador` ainda exigem um link “Estoque de vacinas”. A seção 2.1 desta tarefa exige `soon`, que o shell exibe como botão indisponível. O novo Catálogo está disponível para esses perfis. Não alterado: arquivo fora de `.ai/scope/T-0008.json`.
3. **Acrescentar Financeiro à API fictícia E2E**, em `apps/web/e2e/support/fake-api.ts`, cuja constante `PROFILES` ainda só tem os cinco perfis anteriores. `getMockSession('financeiro')` e seus testes estão implementados. Os E2E desta entrega usam Gerente/Administrador para a troca de aprovador. Não alterado: `e2e/support/**` explicitamente proibido.
4. **Executar E2E/axe e revisão visual fora deste sandbox** na porta 3208. Não houve observação em navegador nem confirmação de ausência de violações de axe; o bloqueio ocorreu na inicialização do servidor.
5. **Vínculos no mock:** o contrato da sessão não traz IDs de papéis/vínculos. A loja usa uma associação explícita dos três IDs sintéticos (Administrador/Gerente/Financeiro) e `suppliesMockControls.memberships` para testes de múltiplos vínculos. Não infere alçada pelo texto de `roleLabel`. A C-11 deve conferir a paridade com a API, que terá os vínculos reais.

## 6. Riscos percebidos

- O aceite global de testes depende das duas atualizações de código/teste fora do escopo (três falhas). E2E e axe ainda precisam rodar; não considerar esta entrega homologada visualmente.
- A loja é memória de um contexto JavaScript: reload completo, outra aba ou processo restauram as sementes. Troca de perfil por navegação RSC compartilha a mesma loja por tenant. Isso é intencional e está descrito no README; a integração real remove essa limitação.
- Autorizações do frontend são UX. O mock simula recusas para os testes, mas a API real deve aplicar suas próprias verificações de leitura, escrita, rede/unidade, versões e aprovação.
- A associação de papéis do mock é sintética e separada dos mocks M01, que são proibidos nesta tarefa. A C-11 deve comparar os retornos e regras com a API de compras, inclusive alçadas, alerta agregado e erros por campo.
