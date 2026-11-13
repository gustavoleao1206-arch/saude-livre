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

## Rodada 2

### 1. Resumo

Aplicadas as correções da revisão e do prompt T-0008-r2. Estoque voltou a `available`; mocks usam os contratos 0.4.2; regras de compras, formulários e acessibilidade de foco foram corrigidos. **Lint, typecheck e prettier passaram. Vitest: 803 aprovados e 1 falha conhecida em `session-gate.test.ts`, fora do escopo.** Os **159 testes de suprimentos** passaram dentro dessa execução. E2E/axe continuam sem execução de cenários: abertura da porta 3208 recusada pelo sandbox.

Lidos o parecer, o changelog 0.4.2, as regras/serviços reais de compras, catálogo e fornecedores, os dois arquivos de escopo e o guia local `next/dist/docs/01-app/03-api-reference/01-directives/use-client.md`. Nenhum commit, acesso externo à rede, dependência ou alteração em fachadas, API, contratos, segurança ou componentes compartilhados.

### 2. Arquivos criados/alterados nesta rodada

Criado:

- `apps/web/tests/supplies/round2-screens.test.tsx`.

Alterados:

- `apps/web/src/config/navigation.ts` e `apps/web/e2e/supplies.spec.ts`.
- `apps/web/src/features/catalog/catalog.tsx` e `apps/web/src/features/suppliers/suppliers.tsx`.
- `apps/web/src/features/purchases/{shared.tsx,money.ts,list.tsx,detail.tsx,form.tsx,limits.tsx}`.
- `apps/web/src/mocks/supplies/{store.ts,catalog.ts,suppliers.ts,purchases.ts,README.md}`.
- `apps/web/tests/supplies/{data.test.ts,money.test.ts,screens.test.tsx}`.
- Este relatório.

### 3. O que foi feito em cada item

#### 3.1 Falhas dos E2E e navegação

Estoque disponível novamente. Os dois testes de `app-shell.test.tsx` passaram sem editar o arquivo. Todos os `getByLabel` do spec de suprimentos usam correspondência exata; `test.use({ reducedMotion: "reduce" })` vale para o arquivo inteiro. O helper axe tira o mouse dos elementos e aguarda todas as animações deixarem o estado `running` antes da análise. Nenhuma regra axe foi removida ou afrouxada.

#### 3.2 Paridade do mock com C-09

- Aprovação revalida fornecedor inativo/licença vencida ou ausente, como a submissão. O detalhe consulta a fachada de fornecedores quando a sessão tem `suppliers.read` e mostra o selo de licença.
- Fracionamento somente em `submitted`, para sessão com aprovação e alçada com valor, quando o próprio pedido cabe nela. Soma apenas `submitted`, `approved`, `sent`, `partially_received`, `received` e `closed`, do mesmo fornecedor/unidade, criados desde o limite de 30 dias. Testes cobrem cada situação, limite temporal inclusivo, fornecedor, unidade, igualdade/excesso da alçada, sem limite, sem alçada e sem permissão. O teste antigo agora soma um aprovado, não um rascunho. A tela usa exclusivamente `splitOrderWarning` e repete o aviso na confirmação de aprovar.
- Rejeição depende de permissão e ausência de autoria, sem exigir alçada. Testado Gerente rejeitando R$ 25 mil com alçada de R$ 20 mil, também na tela, e rejeição sem alçada configurada no mock.
- Edição de rascunho só revalida fornecedor quando muda. O atual inativo permanece selecionável com `(desativado)`; licença bloqueante tem selo. O nome existente já ocupa a opção durante a carga. Alterações somente de observação não reenviam itens inalterados, permitindo editar sem revalidar apresentações que foram desativadas.
- `approvalBlockedBy` nulo fora de `submitted`. `editorIds` exclui criador, inclui quem editou e o submetedor na rejeição; submeter não o altera. Autoria anterior continua impedindo aprovação após nova submissão. Nome de fornecedor acompanha `tradeName ?? corporateName` em detalhe/lista, inclusive após alteração do cadastro.
- Erros de unidade sem escrita, fornecedor ausente e apresentação ausente usam `validation_failed` nos campos pedidos; apresentação/vacina inativa usam `catalog.product_inactive` no item. Pedido de outra unidade sem leitura usa `resource.not_found`. Submissão não revalida apresentações.
- PATCH com valores inalterados recusa com `validation_failed`, caminho vazio e `Nenhuma alteração para salvar`, sem incrementar versão. As telas de pedido, vacina, apresentação e fornecedor barram a edição inalterada antes de chamar a fachada. Situação já vigente e primeiro uso de apresentação não incrementam versão. Alçadas são ordenadas pelo nome nos dois retornos.
- Busca textual sem caixa/acento; nome/unicidade da vacina usam `normalizeCatalogName`, preservando dígitos. GTIN/ANVISA são pesquisados separadamente pelos dígitos, com mínimo de quatro como na API; CNPJ usa fragmento normalizado válido, inclusive alfanumérico. Termos que normalizam para vazio não devolvem todos os registros. Testados HPV4/HPV9, documentos mascarados e termos vazios depois da normalização.
- Lista de fornecedores serializa `SupplierListItemSchema`: não devolve nenhum dos três campos de contato. O detalhe continua devolvendo-os.

#### 3.3 Tela

Formatador monetário valida o texto decimal e trata o sinal separadamente, sem converter dinheiro em `Number`, sem arredondar entradas inválidas e sem truncar casas. Testes cobrem zero, negativos inclusive menor que um real, `0.005` inválido, texto inválido e valores máximos. Arredondamento por linha continua em `lineTotalCents`; ajuda e erros explicam `1.234,50`.

`createdAt` da lista e linha do tempo usam explicitamente o fuso da unidade ativa. Datas sem hora, como previsão/validade, mantêm a data civil. Teste atravessa meia-noite em `America/Manaus`.

Recargas preservam dados e indicam carregamento. Ao fechar diálogo o foco volta ao acionador; quando a atualização remove esse botão/linha, vai à mensagem `role="status"` focável, com título como alternativa. Testes verificam edição de fornecedor com recarga pendente, aprovação que remove a ação e desativação que remove a linha do catálogo.

Período invertido mostra erro sem chamar a fachada de compras. O formulário carrega o catálogo paginado uma vez, compartilha-o entre itens e filtra localmente após debounce de 300 ms; digitar ou adicionar itens não faz novas cargas. Apresentações atuais fora da lista ativa são recuperadas individualmente. Teste força três páginas e confere ausência de chamadas adicionais durante busca/inclusão de item.

Edição de fornecedor inicia CNPJ e telefone mascarados e mantém máscara na digitação. Desativar/reativar têm nome acessível com o registro. A fila só aparece com `purchases.approve`; cancelamento aparece como `Cancelar pedido`.

#### 3.4 Testes acrescentados

Os quatro arquivos de suprimentos totalizam **159 testes** (83 a mais que na rodada 1). Além das regras acima, há testes para remapeamento de `limits.1.roleId` depois de omitir uma linha sem alçada, conflitos de versão em vacina/apresentação/fornecedor sem sobrescrever alterações concorrentes, `purchase.invalid_transition` com recarga do estado atual, campos de fornecedor/item bloqueados e busca HPV4/HPV9 na tela.

### 4. Resultado de cada comando

| Comando | Resultado final |
| --- | --- |
| `pnpm --filter @sl/web lint` | **Aprovado**, saída 0. |
| `pnpm --filter @sl/web typecheck` | **Aprovado**, saída 0 (`next typegen` e `tsc --noEmit`). |
| `pnpm --filter @sl/web test` | **803 aprovados, 1 falha**, saída 1; 50 arquivos aprovados, 1 falhou. Única falha: `src/lib/security/session-gate.test.ts > rotas que exigem sessão (13) > cobre todas as pastas do grupo (app)`. Ausentes `catalogo`, `compras`, `fornecedores` no registro de segurança do Claude. Os 159 testes de suprimentos e os testes do shell passaram. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"` | **Aprovado**, saída 0: `All matched files use Prettier code style!`. |
| `WEB_PORT=3208 pnpm --filter @sl/web test:e2e` | **Bloqueado**, saída 1 antes dos cenários: `listen EPERM: operation not permitted 0.0.0.0:3208`; servidor do Playwright não iniciou. Axe não executado. |

`git diff --check` passou. Conferência dos arquivos alterados/novos contra `.ai/scope/T-0008.json` e `.ai/scope/codex.json`: todos dentro do escopo; nenhuma fachada alterada. Logs: `/tmp/T-0008-r2-{lint,typecheck,test,prettier,e2e}.log`. A execução direcionada intermediária está em `/tmp/T-0008-r2-targeted.log` (155 testes antes dos quatro últimos; a execução completa final inclui os 159).

### 5. Desvios, pendências e solicitações ao Claude

1. Integrar o registro das três rotas em `session-gate.ts`. A falha prevista permaneceu intacta; nenhum contorno ou alteração nesse arquivo/teste.
2. Rodar novamente E2E, axe e revisão visual fora do sandbox. As correções do spec estão prontas, mas não foi observada execução de navegador nesta rodada.
3. **Conferir `editorIds` na rejeição da API:** `purchases.service.ts`, no `case 'reject'`, acrescenta `current.submittedBy` sem excluir `current.createdBy`. Isso permite incluir o criador quando ele mesmo submeteu, enquanto a seção 2.5 desta rodada exige que o criador nunca apareça. O mock segue a instrução explícita da rodada 2 e tem teste para esse caso. API não alterada por estar fora do escopo.
4. Permanece com o Claude a inclusão do perfil Financeiro no suporte E2E, conforme integração já prevista na rodada 1. Nenhuma dependência nova necessária.

### 6. Riscos percebidos

A validação global depende da integração do registro de segurança; E2E e axe ainda dependem de execução fora do sandbox. Os testes de foco usam DOM simulado, portanto não substituem revisão de teclado/leitor de tela no navegador.

Permanecem as limitações documentadas do mock em memória e dos vínculos sintéticos: o contrato de sessão não contém todos os vínculos reais por unidade. A API continua responsável por autorizações efetivas. O caso específico de `editorIds` acima deve ser conciliado pelo Claude para fechar a paridade de respostas.

## Rodada 3

### 1. Resumo

Aplicados os sete itens da revisão. Total excedente não derruba o formulário; consultas novas não exibem dados/cursor da anterior; compras consultam fornecedores somente pela listagem sem contato; mock corrige autorização de criação e busca textual; foco é restaurado após o commit dos dados; regiões de resultado começam vazias no DOM; nomes e aviso de fornecedor inativo foram alinhados.

**Lint, typecheck e prettier aprovados. Vitest: 815 aprovados e 1 falha conhecida em `session-gate.test.ts`, fora do escopo. Os 171 testes de suprimentos passaram.** E2E/axe desta rodada não executaram cenários: sandbox recusou a porta 3200 com `EPERM`. O resultado verde externo da rodada anterior, informado pelo Claude, não substitui a execução desta revisão.

Lidos os dois arquivos de escopo, `apps/web/AGENTS.md`, o guia local Next.js `use-client.md` e, para conferir a busca, os serviços locais de catálogo/fornecedores (somente leitura). Sem commits, troca de branch, dependências novas, acesso externo à rede ou alterações em fachadas, API, contratos e segurança.

### 2. Arquivos criados/alterados nesta rodada

Criado:

- `apps/web/tests/supplies/round3-screens.test.tsx` (11 casos).

Alterados:

- `apps/web/src/features/purchases/{shared.tsx,form.tsx,detail.tsx,list.tsx}`.
- `apps/web/src/features/catalog/catalog.tsx` e `apps/web/src/features/suppliers/suppliers.tsx`.
- `apps/web/src/mocks/supplies/{store.ts,catalog.ts,purchases.ts,README.md}`.
- `apps/web/tests/supplies/{data.test.ts,screens.test.tsx,round2-screens.test.tsx}`.
- `apps/web/e2e/supplies.spec.ts` (opção do fornecedor pelo nome fantasia).
- Este relatório.

### 3. O que foi feito em cada item

1. **Total máximo:** validação por `MoneyValueSchema` antes de chamar `formatMoney`, exibição de `—`, mensagem exata “Total acima do máximo aceito (R$ 999.999.999.999,99): reduza as quantidades ou os preços” e envio desabilitado. A validação de submissão também mantém a barreira. Teste cobre 100.000 embalagens × `100.000.000,00`, tentativa de envio sem chamar `create` e recuperação após reduzir a quantidade.
2. **Identidade das consultas:** `useLoad`/`useCursor` comparam a identidade do loader memoizado, cujas dependências incluem filtros/id. Mudança de consulta oculta imediatamente dados anteriores e cursor, mostra carregamento e, se falhar, fica vazia com erro. Recarga da mesma consulta preserva dados, inclusive na falha. Testes verificam lista paginada com troca de filtro, troca de id no detalhe e formulário, além da preservação em recarga nos dois hooks.
3. **Fornecedores sem contato em compras:** detalhe usa `suppliers.list({ q: cnpj, limit: 5 })` e seleciona pelo `id`. O formulário usa essa mesma consulta quando precisa recuperar o fornecedor atual fora da lista ativa. Não há chamada `suppliers.get` em `features/purchases`. Espiões verificam formulário com fornecedor inativo, detalhe e lista de compras.
4. **Autorização do mock:** `create` exige `purchases.write` da sessão na unidade ativa antes de validar o corpo, retornando `access.forbidden` se ausente. Mantém `validation_failed` em `unitId` quando há escrita ativa, mas falta na unidade solicitada. Testes cobrem ambos os casos, inclusive sessão com permissão de rede e sem escrita ativa.
5. **Busca do mock:** nome comercial, fabricante, razão social e nome fantasia ignoram caixa e preservam acentos. Nome de vacina mantém `normalizeCatalogName`; sigla usa comparação sem distinção de caixa, conforme o serviço local. Testes distinguem `LABORATORIO`/`LABORATÓRIO`, `SINTETICA`/`SINTÉTICA`, nome fantasia e sigla acentuados, preservando busca normalizada de vacina e HPV4/HPV9.
6. **Foco e anúncio:** captura do elemento antes da atualização e restauração em `useEffect` dependente do estado atualizado; removido o `requestAnimationFrame`. Se o acionador desaparecer ou ficar desabilitado, o foco vai ao resultado preenchido ou ao título. Origem `body` ao fechar diálogo também usa esse destino, sem tentar focar o corpo da página. Regiões de resultado em catálogo, fornecedores, compras e formulário permanecem montadas vazias antes de receber o texto. Testes anteriores de ação/linha removida continuam passando; novos casos verificam a mesma região antes/depois do texto, clique sem foco no botão e fechamento com fallback no título. Carregamento inicial não rouba foco para o título.
7. **Cosméticos:** campo e filtro usam `tradeName ?? corporateName`; fornecedor inativo mostra “Fornecedor desativado: reative-o ou escolha outro”. Preservada a possibilidade de editar apenas observações do rascunho com fornecedor atual inativo, conforme decisão da rodada 2. Expectativas dos testes e seletor E2E atualizados para o nome fantasia. O teste de troca de filtro aguarda a nova carga, pois os dados anteriores agora somem imediatamente.

### 4. Resultado de cada comando

| Comando | Resultado final |
| --- | --- |
| `pnpm --filter @sl/web lint` | **Aprovado**, saída 0. |
| `pnpm --filter @sl/web typecheck` | **Aprovado**, saída 0 (`next typegen` e `tsc --noEmit`). |
| `pnpm --filter @sl/web test` | **815 aprovados, 1 falha**, saída 1; 51 arquivos aprovados e 1 falhou. Única falha: `src/lib/security/session-gate.test.ts > rotas que exigem sessão > cobre todas as pastas do grupo (app)`. Os 171 testes de suprimentos passaram. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"` | **Aprovado**, saída 0. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | **Bloqueado**, saída 1 antes dos cenários: `listen EPERM: operation not permitted 0.0.0.0:3200`. Porta conforme o `AGENTS.md` fornecido nesta sessão. Axe não executado. |

Execução direcionada: `pnpm --filter @sl/web exec vitest run tests/supplies` passou com **171 testes**; a execução completa final também inclui a última verificação acrescentada de sigla acentuada. `git diff --check` passou e todos os arquivos modificados/novos estão permitidos por ambas as políticas de escopo. Nenhum arquivo proibido alterado.

Logs finais: `/tmp/T-0008-r3-{lint,typecheck,test,prettier,e2e}.log`. Execução direcionada: `/tmp/T-0008-r3-supplies.log`. As execuções intermediárias identificaram expectativas antigas de razão social, um teste que não aguardava a nova carga e um tipo de teste incorreto; foram corrigidos antes da validação final.

### 5. Desvios, pendências e solicitações ao Claude

1. Permanece a integração de `catalogo`, `compras` e `fornecedores` no registro de rotas em `session-gate.ts`, conforme já previsto. Arquivo e teste de segurança não alterados.
2. Executar E2E/axe desta revisão fora do sandbox. Nenhuma dependência ou autorização adicional necessária para as correções entregues.

### 6. Riscos percebidos

Os testes de foco verificam o DOM simulado; o comportamento com leitor de tela e Safari/Firefox no Mac ainda depende de validação no navegador. Não foi observada execução E2E/axe nesta rodada. Permanecem as limitações do mock em memória e dos vínculos sintéticos documentadas anteriormente; a API mantém a responsabilidade pela autorização real.
