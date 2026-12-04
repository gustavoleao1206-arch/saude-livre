# T-0063 — Leitura de documentos

## Entrega

- Contas a pagar: botão **Ler documento** condicionado a `finance.write`, seletor compartilhado sem `capture`, validação local, estado de leitura, erros do catálogo e alternativa **Preencher à mão**. O status mensal é consultado na abertura; falhas de status não impedem o fluxo.
- O mesmo `TitleForm` recebe o rascunho, liga o fornecedor pelo CNPJ, filtra a categoria ativa de despesa, mantém uma parcela, apresenta os avisos do contrato e identifica os campos com **lido do documento**. Fornecedor desconhecido tem nome/CNPJ e link de cadastro apenas com `suppliers.manage`.
- Código de pagamento na criação e edição de contas a pagar: validação pelo contrato, preenchimento de valor/vencimento vazios, preservação dos dados digitados, código nulo ao apagar e exclusão do código no lançamento parcelado. Detalhe com linha formatada, quebra de linha e cópia dos dígitos com confirmação acessível.
- Despesas fixas: leitor compartilhado no detalhe e escolha entre atualizar o título do mês ou criar conta avulsa. A atualização busca a versão atual do título antes de abrir o formulário; apenas títulos **a conferir** enviam alteração de valor. Resposta tardia não reabre um diálogo fechado.
- Fornecedor: consulta automática uma vez por CNPJ e botão de consulta manual; cadastro existente bloqueia duplicação e oferece o detalhe. Receita preenche somente campos vazios ou sem edição; informa situação, cidade/UF e origem simulada. Erros permitem continuar preenchendo; 429 informa a espera. Respostas de outro CNPJ são ignoradas.
- `/fornecedores?novo=1&cnpj=...` abre a criação para gestores, aceita apenas CNPJ válido e remove os parâmetros ao fechar/salvar por `router.replace`, preservando os demais parâmetros.
- Configurações: limite de 0 a 10.000 leituras por IA por mês, ajuda, consumo/custo e aviso de IA desligada. Consulta de status somente com `finance.write`; quando essa permissão existe apenas em outra unidade, usa essa unidade no cabeçalho da fachada.

## Decisões

- Fachadas, contratos, mocks, componentes compartilhados e backend foram apenas consumidos. Não há nova dependência.
- Leitor de arquivo e avisos ficam em `document-reader.tsx`; a composição com `TitleForm` fica em `DocumentTitleFlow`, reutilizada por `Titles` e `RecurringDetail`.
- Nenhum lançamento é salvo pela leitura: permanece a confirmação já exigida pelo formulário existente.
- Arquivos/rascunhos permanecem em memória. Nada do documento foi adicionado a console ou storage. A única informação documental colocada em URL é o CNPJ empresarial validado, conforme a exceção da tarefa.
- Componentes usam tokens dos temas existentes, rótulos associados aos controles, ajuda/erros descritivos, regiões de status, quebra de texto e layout flexível. Não foram adicionadas animações.
- O teste antigo de CNPJ duplicado foi atualizado para esperar o bloqueio antecipado, em vez de tentar salvar e esperar a recusa da API.

## Verificações

- Leitura prévia de `AGENTS.md`, escopos, ADR-0037, fachadas/contratos e documentação local do Next.js 16 (`use client`, `useRouter`, `useSearchParams`).
- 34 casos novos em `tests/finance/document-reader.test.tsx`, `tests/supplies/supplier-cnpj.test.tsx` e `tests/admin/security-ai-limit.test.tsx`: passaram na suíte; incluem persistência conferida, permissões, arquivos inválidos, leitura assíncrona, avisos, código válido/inválido/parcelado/copiado/apagado, recorrência com/sem título e valor a conferir, consulta de CNPJ, respostas tardias, URL, limite mensal e permissões de status.
- `pnpm --filter @sl/web lint`: aprovado, sem avisos.
- `pnpm --filter @sl/web typecheck`: aprovado.
- `pnpm --filter @sl/web test`: aprovado na execução final — **168 arquivos, 3.006 testes** (26,54 s).
- `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"`: aprovado.
- `git diff --check`: aprovado.
- Conferência dos caminhos alterados contra `.ai/scope/T-0063.json`: 10 arquivos, nenhum fora do escopo.
- O Vitest emite avisos existentes de `HTMLCanvasElement.getContext` no jsdom e de `vite-tsconfig-paths`; não houve erro na execução final.
- Ocorrência intermediária: `tests/stock/record-actions.test.tsx`, caso “equipamento: inativa sem apagar leituras”, falhou em interação de ponteiro (`pointer-events: none`). O arquivo não foi alterado; os nove testes passaram isoladamente, junto dos quatro de configuração. A execução completa seguinte passou, incluindo esse caso.

## Fora desta entrega / revisão do Claude

- E2E não executado nem editado, conforme a instrução específica da T-0063 de reservá-lo ao Claude.
- Não houve inspeção visual em navegador nas larguras 375/768/1440 ou auditoria automatizada de contraste. A revisão visual dos temas e a validação E2E ficam para o Claude; os testes executados usam jsdom.
- Não foram alterados backend, contratos, fachadas, mocks, dependências ou arquivos fora do escopo. Sem commit, push ou acesso externo à rede.

## Solicitações ao Claude

- Executar o E2E e a revisão visual prevista na tarefa; acompanhar a instabilidade de ponteiro do teste de estoque se reaparecer.

## Rodada 2

### Correções

- **Cadastrar este fornecedor** agora é um botão, disponível para fornecedor lido sem cadastro, CNPJ válido e `suppliers.manage` na rede. Abre `SupplierForm` no mesmo diálogo **Conferir lançamento**, com `initialCnpj` e consulta automática já existente.
- Os valores do título ficam em memória ao alternar os formulários. Salvar ou **Voltar ao lançamento** preserva descrição, valor, vencimento, código, categoria e os demais campos digitados. O foco acompanha a troca de formulário.
- `SupplierForm.onSaved(saved?: C.Supplier)` devolve o resultado de `suppliers.create`; os consumidores sem argumento continuam compatíveis.
- Após o cadastro, a contraparte muda para fornecedor, o novo cadastro entra imediatamente nas opções locais e fica selecionado. O rascunho usado pelo formulário recebe `supplierId`, perde `supplier_not_registered` e deixa de mostrar o bloco de fornecedor desconhecido. A confirmação **Fornecedor cadastrado.** usa `role="status"`.
- Ao salvar o título lido, contas a pagar recarrega a lista e suas opções. A próxima leitura reconhece o fornecedor criado.
- Removida a abertura do cadastro por parâmetros de URL, incluindo `useSyncExternalStore`, `router.replace`, `dismissedSearch` e `linkedCreate`. `initialCnpj` continua disponível no formulário. Esta rodada substitui as decisões da entrega original sobre o link com CNPJ: o fluxo não escreve dados documentais em URL nem storage.

### Testes e verificações

- Testes dos dois arquivos afetados: **34 aprovados**. Cobrem leitura → edição dos campos → Receita simulada → cadastro → retorno ao mesmo diálogo → salvamento com `counterparty.kind = "supplier"` e nova leitura reconhecendo o fornecedor; cancelamento preservando campos e foco; ausência de CNPJ em `href`; restrição por permissão e CNPJ válido; parâmetros antigos ignorados; retorno do fornecedor persistido por `onSaved`.
- `pnpm --filter @sl/web lint`: aprovado.
- `pnpm --filter @sl/web typecheck`: aprovado.
- `pnpm --filter @sl/web test`: aprovado — **168 arquivos, 3.010 testes**, 24,70 s.
- `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"`: aprovado.
- `git diff --check`: aprovado. Cinco arquivos alterados, todos permitidos por `.ai/scope/T-0063.json`.
- Busca nos fontes não encontrou links que carreguem CNPJ; a rota estática `/financeiro/acerto-entre-cnpjs` contém apenas o nome da área.
- `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`: tentado, mas o sandbox impediu iniciar o servidor (`listen EPERM: operation not permitted 0.0.0.0:3200`). Nenhum teste E2E executou; os arquivos E2E não foram alterados.
- Permanecem os avisos do ambiente de testes sobre `HTMLCanvasElement.getContext` e `vite-tsconfig-paths`; a suíte passou sem falhas.

### Solicitações ao Claude

- Executar o E2E em ambiente com permissão para abrir a porta local e realizar a revisão visual. Não houve alteração de fachadas, mocks, contratos, dependências ou arquivos fora do escopo; sem commits e sem acesso externo à rede.
