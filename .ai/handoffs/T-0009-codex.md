# T-0009 — Estoque de vacinas, recebimento e cadeia de frio

## 1. Resumo

Concluída a continuação do frontend e mock da T-0009 sobre o WIP existente, incluindo a rota de opções do recebimento dos contratos 0.4.3. O Aplicador agora recebe notas com pedido sem consultar fornecedores ou compras, e devolve a partir do fornecedor do recebimento. As 13 páginas foram preservadas, revisadas e formatadas; completados testes de domínio/interface, E2E com axe e README.

**Validação final: lint, typecheck e prettier aprovados; 966 testes Vitest aprovados em 57 arquivos.** A suíte de estoque contém 121 casos. O Playwright reconhece **36 cenários** no novo spec. **E2E/axe não executaram cenários**, pois o sandbox recusou a abertura da porta 3209 (`listen EPERM`). A entrega depende dessa execução e da revisão visual fora do sandbox.

Sem commits, alterações de branch, dependências novas, acesso externo à rede ou mudanças em fachadas, contratos, backend, segurança, componentes compartilhados ou permissões dos papéis. Todos os arquivos da rodada estão dentro de `.ai/scope/T-0009.json`.

## 2. Arquivos

### Criados nesta rodada

- `apps/web/tests/stock/options.test.ts`: opções de recebimento, filtragem, permissões, parcial/estorno e devolução do Aplicador.
- `apps/web/tests/stock/cold-chain.test.ts`: trava, versão, janela, faixa, correção, atraso, ativação e fuso.
- `apps/web/tests/stock/screens.test.tsx`: 13 telas com/sem acesso, importação real do XML sintético, envio pelo Aplicador, mensagens por campo, devoluções, contagem cega/parcial, perda, controle duplo e excursão/correção.
- `apps/web/e2e/stock.spec.ts`: seis cenários em cada combinação dos dois temas e três larguras, incluindo os cinco fluxos obrigatórios.
- `.ai/handoffs/T-0009-codex.md`: este relatório.

### Alterados nesta rodada

- `apps/web/src/features/stock/{receipt-form,receipts,shared,overview,operations,inventories,cold-chain,lot-actions}.tsx`: integração 0.4.3, correções de interface descritas abaixo e prettier do WIP.
- `apps/web/src/mocks/supplies/{stock,stock-state,stock-receipts,cold-chain}.ts`: opções, regra da devolução, sementes, reconciliação/alerta e prettier. `stock-receipts.ts` e `cold-chain.ts` receberam somente formatação.
- `apps/web/src/mocks/supplies/README.md`: documentação do estoque, sementes, controles, testes e limites.
- `apps/web/tests/stock/{domain.test,fixtures}.ts`: fabricação nula na linha de recebimento, testes adicionais e formatação.
- As 13 páginas em `apps/web/src/app/(app)/estoque/**/page.tsx`: somente formatação do WIP. Todas mantêm `requireSession()` e `SessionSync`.

As fachadas `features/stock/{data,cold-chain-data}.ts` e `lib/nfe/read-nfe-xml.ts` foram somente lidas/importadas. Navegação global, sessão, layouts, nonce e `session-gate.ts` permaneceram intactos.

## 3. Entrega por item da seção 2 do prompt original

### 2.1 Visão geral

Mantidos resumo por vacina (físico/reservado/bloqueado/disponível, mínimo, próximo FEFO, validade e vencidas), lotes em FEFO, filtros por vacina/apresentação/prazo/zerados, selos e ações por permissão. Consolidado de rede depende de `networkPermissions`. Alertas têm texto de gravidade e links por entidade; livro-razão tem filtros e deltas com sinal, pessoa e horário no fuso ativo.

Corrigida a atualização do filtro de movimentos ao navegar para outro lote. Acrescentada reconciliação entre o total dos bloqueios e os deltas bloqueados do razão, com alerta crítico `ledger_divergence` em caso de divergência.

### 2.2 Recebimentos

Lista com fornecedor, período, sem pedido e selos. XML opcional lido pelo leitor existente, com campos editáveis, avisos e erro acessível no campo. O arquivo não é armazenado nem enviado; apenas os dados tipados do formulário seguem à fachada.

O formulário agora consulta **somente `stock.receiptOptions`** para identificar emitente e itens de compra, tanto depois da importação quanto na digitação do CNPJ. A consulta de apresentações usa a fachada do catálogo. O formulário não instancia nem chama as fachadas de fornecedores/compras. Removido o bloqueio artificial do Aplicador.

Fornecedor inexistente e inativo recebem as mensagens exatas da rodada 2. Licença vencida/sem validade informa quarentena. Itens da compra são filtrados pela apresentação, exibem doses pendentes e alimentam a comparação de preço por dose com `packPrice`/`dosesPerPack`. Troca de apresentação, fornecedor ou bonificação limpa vínculos incompatíveis. Coerência da chave usa CNPJ normalizado.

Preservados conversão comercial, custos inteiros, vários lotes, fabricação, validade mês/ano, confirmação de validade curta, recusas, temperatura, equipamento e justificativa sem pedido. Testes confirmam erros `stock.*` em chave, CNPJs, total, conversão, validade e confirmação curta.

Detalhe mostra pessoa, itens, lotes, doses bloqueadas, recusas e variação; estorno explica reversibilidade e produz pedido. Devolução no detalhe usa `receipt.supplier` e lotes do recebimento, sem consulta de fornecedores. Usuários com `suppliers.read` também têm devolução avulsa pela lista de fornecedores, **sem `suppliers.get`**. Sem essa permissão, o mock exige `receiptId`. Bloqueios de origem são filtrados pelo lote escolhido; vazio é normalizado para disponível.

### 2.3 Aprovações

Fila com tipos, situação e “Aguardando minha decisão”; mostra unidade, linhas, motivo, solicitante e data. Aprovar/rejeitar seguem `canDecide`, com confirmação; rejeição exige motivo. Autoaprovação e falta de ajuste têm explicação.

A fila inicia com “minha decisão” para quem ajusta; Aplicador vê os pedidos e a explicação do controle duplo. Links diretos com fragmento abrem a fila sem esse filtro, permitindo localizar um pedido próprio. Resultados são anunciados e participam do mecanismo de recuperação de foco compartilhado.

### 2.4 Perdas e bloqueios

Perda por lote com doses, motivo, descrição e confirmação. Resultado imediato ou `pending_approval` explica a retenção e oferece link. Lista de bloqueios mostra origem, doses, motivo e pessoa/data; liberar/descartar dependem de `canRelease`; vencidos oferecem descarte e não liberação. Bloqueio manual e excursão seguem permissões distintas.

Mock preserva limite acumulado por lote/unidade/dia civil, incluindo devoluções e estornos. Razão e bloqueios são conferidos pelos testes de domínio depois de cada caso, além de verificações intermediárias nos fluxos com várias operações.

### 2.5 Recolhimentos

Lista, registro por vacina/fabricante e lote, aviso de alcance em todas as unidades/entradas futuras, encerramento com motivo e gestão somente de rede. Corrigida a semente: o lote em recolhimento agora tem todas as 100 doses bloqueadas, sem disponível residual. Recolhimento real do mock também alcança entradas futuras e mantém vencidos retidos ao encerrar.

### 2.6 Inventários

Lista/abertura, um em andamento por unidade, contagem cega, salvamento parcial com versão e lotes encontrados. A tela aberta não renderiza esperado/diferença nem se uma resposta simulada trouxer esses valores. O mock captura físico no instante de cada contagem e conserva todos os contadores no impedimento de aprovação.

Corrigida a retomada dos lotes encontrados após salvar parcial. Cancelamento de inventário submetido agora segue `canApprove`, evitando oferecer ação a quem contou. Aprovação gera diferenças históricas, sem aplicar movimentos posteriores duas vezes.

### 2.7 Saldo inicial

Linhas de apresentação, lote, validade, fabricação, doses, custo por dose opcional e motivo. Confirmação e resultado como pedido; lote/saldo só são criados na aprovação por outra pessoa. Custo usa conversor brasileiro existente.

### 2.8 Mínimos

Tabela de todas as vacinas, com mínimo ou vazio. Quem tem `stock.settings.manage` salva a tabela inteira; demais usuários de estoque consultam. Comparação é disponível < mínimo.

### 2.9 Cadeia de frio

Equipamentos, última leitura, atraso, faixa, edição e ativação. Faixa travada é desabilitada com explicação. Histórico filtra fora da faixa, mantém original riscada e links de correção. Registro/correção exigem permissão e confirmação; horário convertido pelo fuso da unidade; temperaturas exibidas com uma casa decimal em pt-BR.

Excursão oferece seleção de lotes e bloqueio com qualidade. A fachada é por lote; o resultado informa eventual sucesso parcial e recarrega os saldos. Testes cobrem fluxo de tela completo, trava, janela de 24 h, atraso de 12 h, limites mínimo/atual/máximo, correção e permissões.

### 2.10 Navegação e apresentação

“Estoque de vacinas” já estava `available` e foi preservado. Subnavegação com nove destinos; leitura com `stock.read` e saldo inicial somente com `stock.receive`. Novo recebimento também exige `stock.receive`.

Mantidos componentes do design system, pt-BR, BRL sem ponto flutuante, datas civis, fuso ativo, estados de consulta, mensagens acessíveis, foco e confirmações em ações de estoque. Os testes de navegador incluem as três larguras e os dois temas, mas **não se declara aprovação visual/axe sem execução**.

## 4. Resultado dos comandos

| Comando solicitado | Resultado final |
| --- | --- |
| `pnpm --filter @sl/web lint` | **Aprovado**, saída 0, `$ eslint .`, sem avisos. |
| `pnpm --filter @sl/web typecheck` | **Aprovado**, saída 0. `next typegen && tsc --noEmit`; tipos de rotas gerados. |
| `pnpm --filter @sl/web test` | **Aprovado**, saída 0: `Test Files 57 passed (57)`; `Tests 966 passed (966)`; 16,94 s na execução final. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"` | **Aprovado**, saída 0: `All matched files use Prettier code style!`. |
| `WEB_PORT=3209 pnpm --filter @sl/web test:e2e` | **Bloqueado**, saída 1 antes dos cenários: `listen EPERM: operation not permitted 0.0.0.0:3209`; `Process from config.webServer was not able to start`. |

Verificações adicionais:

- `pnpm exec playwright test e2e/stock.spec.ts --list`, em `apps/web`: saída 0, **36 testes em um arquivo**. Isso valida o carregamento do spec, não a execução dos cenários.
- `git diff --check`: aprovado.
- Comparação dos arquivos alterados e não rastreados com `.ai/scope/T-0009.json`: nenhuma violação; nenhuma fachada proibida alterada.
- A primeira execução dirigida teve um seletor ambíguo e revelou falha na inicialização histórica com fornecedor desativado. Ambos corrigidos. Houve também um `exact` indevido em consulta de Testing Library e um import não usado, corrigidos antes dos resultados finais acima.

Logs: `/tmp/T-0009-lint.log`, `/tmp/T-0009-typecheck.log`, `/tmp/T-0009-test.log`, `/tmp/T-0009-prettier.log`, `/tmp/T-0009-e2e.log`, `/tmp/T-0009-e2e-list.log`. Arquivos temporários ficaram apenas no `/tmp` permitido.

## 5. Desvios e solicitações ao Claude

1. **Executar E2E/axe fora do sandbox**, com `WEB_PORT=3209 pnpm --filter @sl/web test:e2e`, e fazer revisão visual das telas/formulários. A tentativa local foi impedida pelo sistema antes de qualquer cenário. Não foi solicitada permissão para contornar o sandbox.
2. **C-11: conferir paridade das fachadas com a API real**, especialmente opções de recebimento para Aplicador, caminhos dos erros, respostas de controle duplo, projeção do recebido e contagem cega. As fachadas e os contratos ficaram intactos; a implementação desta entrega continua em memória conforme o prompt.
3. **Saldos históricos dos pedidos da T-0008:** opções usam a projeção `receivedDoses` compartilhada, que já contém os valores históricos semeados naquela tarefa; novos recebimentos e seus estornos atualizam essa mesma projeção atomicamente. Não reconstruí o histórico anterior de compras nem alterei suas sementes.

Não houve necessidade de dependência nova ou de autorização para editar arquivo fora do escopo. O segmento `estoque` e suas subrotas já estão protegidos; os testes globais correspondentes passaram.

## 6. Riscos e limites

- **Navegador ainda não validado:** axe, contraste efetivo, foco real e responsividade precisam da execução dos 36 cenários fora do sandbox. Não considerar o frontend homologado visualmente apenas pelo Vitest.
- O mock é memória de um contexto JavaScript por tenant. Reload completo, outra aba ou processo restauram sementes; troca por navegação RSC preserva a loja. Isso está documentado e é usado nos testes de troca de perfil.
- Autorizações de interface são UX. O mock simula recusas e atomicidade local; backend real é responsável por segurança, concorrência entre processos, idempotência e persistência.
- Excursão em vários lotes usa várias chamadas porque a fachada não oferece operação em lote. Uma falha pode deixar sucessos anteriores; a tela informa quantos e recarrega os saldos.
- O prazo de atraso de temperatura continua em 12 h, provisório previsto no prompt; horários definitivos dependem da decisão técnica.

## Rodada 2 (continuação)

Ponto de partida confirmado pelos comandos pedidos:

```text
c36eadd merge: develop na T-0009 (C-10 e a rota de opções do recebimento, contratos 0.4.3)
5e4b744 feat(api): C-10 (parte 2) — inventário cego, mínimos, cadeia de frio, alertas e isolamento das rotas de estoque
7a09489 wip(web): T-0009 parcial do Codex (execução interrompida às 10:39 pelo fechamento do app)
a953970 feat(api): C-10 (parte 1) — recebimento, razão, pedidos com controle duplo, perdas, bloqueios e recolhimentos
```

`git diff --stat 720dfad..HEAD -- apps/web`: **29 arquivos, 1.062 inserções e 81 remoções** já salvos antes desta rodada. Foram encontrados livro-razão, 13 páginas/componentes e 48 testes iniciais; não havia relatório, E2E, cobertura de telas/cadeia de frio ou opções do recebimento completas.

A continuação preservou essa base, implementou `receiptOptions` e o fluxo do Aplicador, corrigiu sementes e detalhes de UI, completou as suítes/README e aplicou prettier aos arquivos longos do WIP. Por isso boa parte do diff dos componentes/mocks existentes é formatação, não reimplementação. A linha de lote apontada no prompt agora inclui `manufacturedOn: null`.

**Entrega deixada na worktree, sem commit**, para revisão do Claude. Todos os comandos solicitados foram tentados e seus resultados reais estão registrados acima; a única verificação executável pendente é o E2E/axe fora do sandbox.

## Rodada 3 — E2E do Claude e revisão independente

As decisões desta seção substituem as descrições anteriores que divergiam da API, especialmente cancelamento de inventário, submissão parcial e alertas. Trabalho restrito ao escopo T-0009, sem commits, mudanças de branch, rede externa ou dependências. Fachadas, contratos, API e segurança não foram editados. Guia local do Next.js 16 sobre Client Components consultado antes das alterações.

### Entrega por item (1 a 18)

1. **Tabelas roláveis:** `Table` exige `caption`; todas as chamadas fornecem um nome. Contêiner com `role="region"`, `aria-label`, `tabIndex={0}` e foco visível; tabela com caption `sr-only`. Teste confere todas as tabelas da visão geral. Axe continua no E2E, sem exclusões ou relaxamento.
2. **Salvar/submeter inventário:** aplica imediatamente o registro retornado por salvar, submeter, aprovar e cancelar; conserva a maior versão entre retorno e recarga. Ações e formulário ficam desabilitados durante salvamento/recarga, e o diálogo recebe a versão atual. Regressão controla separadamente a conclusão do salvamento e da recarga, confirma os botões desabilitados e submete em seguida com a versão nova. O fluxo E2E mantém essa sequência.
3. **Reimportação do XML:** limpa `supplierId` na importação somente se o CNPJ normalizado mudou. Teste importa duas vezes o mesmo XML e envia o recebimento com o fornecedor preservado.
4. **Consulta de opções:** usa `isValidCnpj` do contrato, comprimento 14 e o debounce existente de 300 ms. Valores incompletos/inválidos não chamam a fachada; teste verifica ausência de consulta/alerta e uma consulta após digitação válida.
5. **Inventário de outra unidade:** carrega saldos por `r.unitId`, oculta escrita/decisão fora da ativa e mostra “Para contar ou decidir, troque para a unidade <nome>”. Contagens já registradas permanecem legíveis. Teste verifica unidade das chamadas e ausência das ações.
6. **Cancelamento e contagem parcial:** tela/mock aceitam `stock.count` ou `stock.adjust` para cancelar aberto/submetido, inclusive quem contou. Mock aceita submissão parcial e ajusta somente contados; `uncountedLots` fica zero fora de aberto. Diálogo informa “N lotes sem contagem não serão ajustados”. Testes cobrem cancelamento pelo Aplicador, submissão parcial e preservação do saldo não contado.
7. **Alertas:** pedido de estoque exige ajuste na unidade e exclui solicitante; compra exige aprovação e exclui criador, editores e submetente. Recebimento sem pedido limitado a sete dias e variação de preço a trinta dias. Testes verificam permissões/autoria e limites inclusivos de tempo, inclusive um milissegundo após cada limite.
8. **Fabricante em recolhimento:** comparação sem diferenciar caixa em `recallFor` e `createRecall`. Teste cobre fabricante em minúsculas, entrada futura e encerramento.
9. **Grupo da excursão:** seleção em fieldset/legend; validação aponta `selected`, erro ligado ao grupo por `aria-describedby` e foco no grupo. Teste confirma mensagem, foco e ausência de erro no campo de motivo.
10. **Resultado dos bloqueios:** `LotActions` envia resultado para o `Result` da página de bloqueios, com link de aprovação quando aplicável. Foco ocorre após a restauração do diálogo. Testes cobrem liberação total, parcial (cartão permanece) e descarte; o E2E também exige foco após a liberação.
11. **Unidade UN:** não converte automaticamente para embalagem; campo fica vazio e mostra “A nota usa 'UN': escolha se é frasco, embalagem ou dose”. Mantidos mapeamentos explícitos de caixa/embalagem, frasco e dose. Teste verifica aviso e seleção vazia.
12. **Fragmento de aprovações:** hash lido em efeito após montagem; desliga “minha decisão”, permite todas as situações e rola até o pedido quando carregado, buscando páginas seguintes se necessário. Não consulta `window` no estado inicial. Teste abre pedido próprio pelo hash e confirma filtro/rolagem; hidratação real permanece dependente do navegador fora do sandbox.
13. **Lote recolhido:** liberação responde `stock.lot_recalled` pelo mecanismo existente de erros dos contratos. Tela esconde “Liberar”, explica retenção e conserva descarte. Rejeição de perda cria novo bloqueio do recolhimento; ajuste positivo de inventário mantém essa retenção; encerramento libera os novos bloqueios. Recolhimento bloqueia somente doses livres e preserva reservas. Duplicidade ativa por número responde `validation_failed` em `lotNumber` com a mensagem solicitada. Testes verificam origens manual/excursão/recolhimento, descarte, reservas, retenção e encerramento, reconciliando bloqueios e razão.
14. **Validade canônica:** projeções de recebimentos, movimentos, bloqueios, linhas de pedidos e contagens resolvem o lote por `db.lots`. Correção aprovada é observada em todas essas consultas, inclusive no histórico; teste cobre cada uma.
15. **Erros por unidade:** perda, bloqueio, devolução, saldo inicial, abertura de inventário e opções exigem permissão na ativa (`access.forbidden`). Com permissão na ativa e sem permissão na unidade do corpo/filtro, retornam `validation_failed` em `unitId`. Consultas de estoque também validam filtros de unidade. Matriz de regressão cobre as seis operações e `networkPermissions` sem a permissão ativa.
16. **Nomes acessíveis:** itens e recusas em fieldset/legend; contagem inclui lote, vacina e apresentação; botões de perda incluem lote; aprovar/rejeitar incluem pedido e unidade; links de inventário incluem unidade e identificador, preservando o texto visível no nome acessível. Seletores E2E atualizados para esses nomes.
17. **Falhas de cargas:** Movimentos exibe erro/repetição da carga de lotes e mantém opção “Lote não encontrado” para id ausente. Recebimentos/devolução exibem falha de fornecedores e não montam formulário vazio como se a carga tivesse sucedido. Testes simulam ambas as falhas.
18. **Testes que comprovam comportamento:** ausência de acesso exige `expect(factory).not.toHaveBeenCalled()` nas 13 telas. O teste de faixa travada foi renomeado para o que realmente verifica; o fluxo de correção confere temperaturas original/corrigida, estilo histórico e links recíprocos. Contagem cega verifica texto, `title`, `aria-*`, `data-*`, atributo `value` e valor dos inputs. Acrescentados bloqueio por excursão negado ao Aplicador e matriz de permissões na unidade não ativa.

### Validação final

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Saída **0**: `$ eslint .`, sem erros ou avisos. |
| `pnpm --filter @sl/web typecheck` | Saída **0**: `next typegen && tsc --noEmit`; `✓ Types generated successfully`. |
| `pnpm --filter @sl/web test` | Saída **0**: `Test Files 58 passed (58)`; `Tests 1004 passed (1004)`; **17,28 s**. Estoque: **159 casos**, 38 adicionais à rodada 2. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.{ts,tsx}"` | Saída **0**: `All matched files use Prettier code style!`. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Saída **1**, **bloqueado antes dos cenários**: `listen EPERM: operation not permitted 0.0.0.0:3200`; `Process from config.webServer was not able to start`. |
| `pnpm exec playwright test e2e/stock.spec.ts --list` (em `apps/web`) | Saída **0**: `Total: 36 tests in 1 file`. Valida descoberta, não execução. |

Na primeira execução dirigida, sete falhas eram expectativas anteriores de permissão/submissão parcial e seletores sem os novos nomes acessíveis; foram atualizadas. O teste adicional de liberação parcial detectou restauração de foco pelo diálogo depois do resultado; a ordem foi corrigida e os três casos de foco passaram. Um ajuste da rolagem por hash foi corrigido para satisfazer o lint sem suprimir regra. A execução final acima contém todas as correções.

Logs em `/tmp/T-0009-r3-{lint,typecheck,test,prettier,e2e,e2e-list}.log`. O aviso preexistente do Vitest sobre `vite-tsconfig-paths` foi preservado, sem alterar configuração ou dependência.

`node scripts/scope-guard.mjs --base HEAD`: saída **0**, **17 arquivos verificados**, todos no escopo T-0009. A base HEAD verifica as alterações locais desta rodada, sem atribuir ao Codex o commit da API já incorporado pelo Claude. `git diff --check`: saída **0**. Log: `/tmp/T-0009-r3-scope.log`.

### Solicitações ao Claude

- Executar novamente E2E/axe fora do sandbox, incluindo as seis combinações de tema/largura de `stock.spec.ts`. Os 170/183 informados são da rodada anterior; **esta rodada não declara E2E aprovado**.
- Revisar e commitar as alterações deixadas na worktree. Nenhum arquivo fora do escopo foi necessário.
