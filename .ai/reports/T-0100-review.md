# T-0100 — Parecer de revisão

**Tarefa:** Vendas e Caixa (PDV), vender, receber e encaminhar no mesmo atendimento (ADR-0063, contratos 0.83.0, sem mudança)
**Branch:** `feature/claude-pdv-unificado` · **Data:** 22/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** aprovada para integração na `develop`, **desligada por padrão**. O proprietário autorizou em 22/12/2026 juntar, publicar e ligar primeiro na Serraria.

## 1. O que muda

**Recepção.** Uma tela só: monta a venda, recebe (em uma ou mais formas), abre o caixa por cima da venda, usa a dose do pacote sem cobrar outra
vez e encaminha cada pessoa à sala. **Financeiro.** "Gestão de caixas" abre a mesma conferência de sessões, sangrias, suprimentos, estornos e
diferenças. O valor esperado continua escondido de quem opera. Preços, alçadas, pacotes, baixa do estoque, NFS-e, RNDS e livros não mudam.

## 2. Matriz de preservação

Papéis: **R** Recepção, **C** Caixa, **G** Gerente, **F** Financeiro, **A** Administrador. Todos só na própria unidade, menos F e A (rede). As
permissões são as que já existiam. "Operação" é a rota da API reutilizada, sem mudança. **Situação** é a do recurso no sistema antes desta tarefa.

| Função | Papéis | Acesso antigo | Acesso novo | Operação reutilizada | Prova | Situação |
|---|---|---|---|---|---|---|
| Fila, quatro indicadores, busca, "/", filtros | R C G A | `/vendas` | igual | `POST /sales-desk/query` | `pdv.spec`, `vendas-balcao.spec`, T01 na API | existente |
| Nova venda e rascunho | R C G A | `/vendas/nova`, `/vendas/:id/editar` | igual, dentro do PDV | `POST /sales`, `PATCH /sales/:id` | `quick-sale*.test`, `pdv-screens.test` | existente |
| Confirmar a venda | R C G A | página de detalhes | a mesma área, já no recebimento | `POST /sales/:id/confirm` | `pdv-real.spec` | existente |
| Receber, em partes | R C G A com caixa aberto | janela na página de detalhes | dentro do resumo | `POST /sales/:id/payments` | T03, T04 e T07 na API; `pdv.spec` | existente |
| Resposta perdida de pagamento | R C G A | erro comum, chave nova no reenvio | "Pagamento em conferência", mesma chave | `IdempotencyService` | T07: API, navegador e API real | parcial → completo |
| Abrir caixa | R C G A | `/caixa` | painel em qualquer aba, e `/caixa` | `POST /cash/sessions` | `pdv.test`, `pdv-real.spec` | existente |
| Sangria, suprimento, contagem cega, comprovantes | R C G A | `/caixa` (`/vendas/caixa` leva a ela) | "Meu caixa", mesmo endereço | `/cash/sessions/…` | T04 na API; `screens.test` | existente |
| Conferência de sessões, sangrias a receber, suprimentos a entregar, diferenças | G F A | `/vendas/aprovacoes` | igual e **Gestão de caixas** (`/financeiro/caixas`) | as mesmas | `pdv-screens.test` | existente, com porta nova |
| Cadastro de caixa | F A | `/financeiro/contas` | igual, com volta ao atendimento | `POST /finance/accounts` | `pdv.spec` | existente |
| Pedidos, descontos, cancelamentos, devoluções | G A | `/vendas/aprovacoes` | igual | `/sale-requests/…` | T08 na API | existente |
| Correção, troca, recibo, termo do pacote, nota | conforme a permissão | `/vendas/:id` | igual ("Detalhes, correção e cancelamento") | as mesmas | `pdv-real.spec`, testes de tela anteriores | existente |
| Receber de outra unidade do CNPJ | R C G A | `/vendas/outra-unidade` | igual; mostra origem, destino e hora do saldo | consulta auditada e `/payments` | T06: API e `pdv-screens.test` | existente |
| Relatórios de venda e de caixa | R C G A | `/vendas/relatorios` | igual | as mesmas | T11 na API | existente |
| Preços, Serviços e Alçadas | consulta: todos de vendas; gestão: A | `/vendas/precos` | igual, tela nova ou anterior | as mesmas | `precos.spec` | existente |
| Usar dose de pacote | R G A (C só consulta) | atalho para a agenda | entra no atendimento, sem cobrança | `POST /appointments/fit-in` | T02 e T09 na API; `pdv-screens.test` | parcial → completo |
| Encaminhar à sala | R G A | Agendamentos, pessoa por pessoa | botão no atendimento | `/appointments/:id/check-in` e `/fit-in` | T09 na API; `pdv-real.spec` | parcial → completo |
| Venda para empresa | conforme a permissão | `/vendas/nova`, Empresas e convênios | igual | as mesmas | `quick-sale-screens.test` | existente |
| Visão clássica | todos | botão no balcão | igual | nenhuma (só a tela) | `pdv.spec`, `pdv-real.spec` | existente |
| Histórico de vendas | R C G A | filtros de período da fila e Relatórios | igual | `POST /sales-desk/query` | `vendas-balcao.spec` | existente |
| Orçamento | — | rascunho da venda | igual | `POST /sales` | — | ausente como recurso próprio; não foi criado |
| Pix automático e maquininha integrada | — | registro à mão | igual | — | — | ausente; não foi criado |

Endereços antigos: `/vendas`, `/vendas/nova`, `/vendas/:id`, `/vendas/:id/editar`, `/vendas/caixa`, `/vendas/aprovacoes`, `/vendas/relatorios`,
`/vendas/precos`, `/vendas/outra-unidade`, `/caixa` e `/financeiro/contas` abrem a mesma função. Com o PDV desligado, `/financeiro/caixas` leva a
`/vendas/aprovacoes`. Nenhum redirecionamento grava.

## 3. Resultado de T01 a T12

"API" é `apps/api/test/commerce/pdv.e2e.test.ts` com o PostgreSQL de teste. "Navegador" é o Playwright com a API fictícia (`e2e/pdv.spec.ts`), no
Chrome e no Firefox. "API real" é o navegador com a API e o banco locais (`e2e/pdv-real.spec.ts`). "Componentes" é o Vitest
(`tests/commerce/pdv.test.tsx` e `pdv-screens.test.tsx`). Tudo com dados sintéticos.

| Teste | Resultado | O que foi provado | O que ficou de fora |
|---|---|---|---|
| T01 continuidade | ✅ passou | API: rascunho, venda parcial, sessão aberta e dose agendada criados antes; a leitura do PDV não muda nada, e só os R$ 200 que faltam são cobráveis | Com os dados reais das clínicas |
| T02 atendimento familiar | ✅ passou | API, componentes e API real: um pagador, duas pessoas, dose do pacote sem cobrança e vacina avulsa cobrada; duas chegadas, cada dose reservada uma vez | — |
| T03 pagamento misto com interrupção | ✅ passou | API: R$ 100 no Pix e a falha no cartão; retoma só R$ 200, sem repetir o Pix nem mexer na gaveta | Pix e maquininha de verdade: o sistema não tem integração, o registro é manual |
| T04 dinheiro | ✅ passou | API: fundo 100, venda de 80 paga com 100, suprimento 30, sangria 50: esperado R$ 160,00, e o operador não vê o valor em resposta nenhuma | — |
| T05 condições do caixa e permissões | ✅ passou | Componentes: um aviso por situação (sem cadastro, fechado, ocupado, outro dia, em revisão, falha de consulta) e por papel; API: sessão fechada em outra aba é recusada; navegador: cadastro com volta ao atendimento | — |
| T06 duas unidades | ✅ passou | API (`other-unit.e2e.test.ts`): receber só no mesmo CNPJ, na sessão de quem recebe, com auditoria; outro CNPJ não acha a venda. Componentes: origem, destino e saldo à vista; resposta perdida recuperada | Se as duas clínicas reais podem receber uma da outra: depende do cadastro real dos CNPJs |
| T07 concorrência e resposta incerta | ✅ passou | API: a mesma chave devolve o pagamento gravado, chave com outro valor é recusada, parcela concorrente é recusada. Navegador, componentes e API real: a resposta se perde, a tela consulta e não cobra outra vez | Aviso automático do banco: não existe no sistema |
| T08 preço, contrato e aprovação | ✅ passou | API: o preço muda antes da confirmação (a venda acompanha) e depois (não muda); a aprovação vale só para o que foi visto | Preço à vista e parcelado diferentes: o sistema tem um preço por item (ADR-0062, seção 3) |
| T09 agendamento, estoque e cancelamento | ✅ passou | API: a chegada reserva; cancelar solta só a reserva da venda; nenhuma baixa antes da aplicação | — |
| T10 integrações independentes | ✅ passou, com simulador | API: a nota recusada não mexe no pagamento, e a venda segue para a sala | NFS-e e RNDS reais: não foram chamadas |
| T11 relatórios e datas | ✅ passou | API: vendido pela confirmação, recebido pelo ingresso, cancelado à parte, no fuso da unidade | — |
| T12 uso real e reversão | ✅ passou | Navegador em 1280 × 800, 1366 × 768, 768 × 1024 e 390 × 844, sem rolagem lateral, claro e escuro, teclado, axe (WCAG 2.2 AA) em 1280 e 390; reversão na seção 6 | Uso por uma recepcionista de verdade |

**Interações, antes e depois.** O mesmo atendimento nas duas telas: caixa fechado, venda nova de uma vacina para uma criança, a mãe paga em
dinheiro, a criança vai à sala. Medido por um roteiro automático com a API fictícia.

| | Balcão anterior | PDV |
|---|---|---|
| Cliques | 19 | 14 |
| Campos preenchidos ou escolhidos | 7 | 6 |
| Telas percorridas | 6 | 3 |
| Procurar a mesma pessoa de novo | 1 vez | nenhuma |

Com a API fictícia, a chegada é recusada no fim das duas medições (a agenda fictícia tem outra lista de pessoas); a contagem é a mesma. Com a API
real, as pessoas chegam a "Na sala" (`pdv-real.spec.ts`).

## 4. Verificações executadas

Tudo em 22/12/2026, na worktree, com dados sintéticos. `pnpm check` foi executado por partes, ao mesmo tempo, em vez de numa sequência só.

| Verificação | Comando | Resultado |
|---|---|---|
| Formatação, lint e tipos (contratos, API e web) | `pnpm format:check`, `pnpm lint`, `pnpm typecheck` | sem erro |
| Web, suíte inteira | `pnpm --filter @sl/web test` | 261 arquivos, 4.422 testes, todos passaram |
| API: vendas, caixa, pacotes, aplicações, agenda e fiscal | `vitest run test/commerce test/packages test/applications test/appointments test/fiscal` | 55 arquivos, 372 testes, todos passaram |
| API: o arquivo novo do PDV | `test/commerce/pdv.e2e.test.ts` | 10 de 10 (dentro dos 372) |
| **Compilação de produção** do web | `pnpm --filter @sl/web build` | concluída, com `/financeiro/caixas` entre as rotas |
| PDV no navegador, API fictícia, Chrome e Firefox | `pdv.spec.ts` sobre a compilação de produção | 22 de 22 |
| PDV com as telas antigas de estoque e de preços | o mesmo, com `STOCK_REDESIGN_UNITS` e `PRICES_REDESIGN_UNITS` vazias | 11 de 11 |
| **PDV desligado:** balcão, nova venda, pacotes, estoque e preços | a lista do job "Vendas e caixa" da CI, sobre a compilação de produção | 70 de 70 |
| **PDV e balcão desligados:** todo o resto do sistema | a lista do job "E2E" da CI, sobre a compilação de produção, em três partes | 516 passaram e 3 falharam pelo ambiente (nota 1). Repetidos, os arquivos dos 3 passaram: 15 de 15 |
| PDV com a API e o PostgreSQL de verdade | `scripts/e2e-fullstack.sh --project=fullstack-pdv` | 20 de 20, com o preparo do administrador |
| Balcão e pacotes anteriores com a API e o PostgreSQL de verdade | `--project=fullstack-desk --project=fullstack-packages`, PDV desligado | 21 de 21 |
| Contrato OpenAPI em dia | `pnpm contracts:openapi` | sem diferença |
| Segredos | gancho do commit e `gitleaks git` nos commits da branch | nenhum achado |
| Vulnerabilidades de produção | `pnpm audit --prod --audit-level high` | nenhuma alta ou crítica nova; nenhuma dependência mudou |

Nota 1. `commerce.spec.ts` (dois tamanhos no tema escuro) estourou o limite de 8 segundos com a máquina muito carregada por rodadas simultâneas, e
`consumables.spec.ts` perdeu a pasta de resultados, apagada por outra rodada desta sessão. Os testes do balcão, pulados nesta lista porque a variável
dele está vazia, são os 70 da linha de cima.

A suíte inteira da API não foi executada aqui: nenhum arquivo dela mudou, só entrou um teste. A CI do GitHub não roda no envio desta branch (só em pull request ou na `develop`): ela executa tudo na integração.

`quick-sale.spec.ts:9` (contraste durante o salvamento, a 390 e 1440 px) falhou na linha de base, antes de qualquer mudança, no servidor de
desenvolvimento. Sobre a compilação de produção, com o código final, passou nas duas larguras.

## 5. Revisão independente

O diff foi relido por um segundo agente, só de leitura, sem acesso às conclusões de quem construiu. Cada achado foi conferido no código antes de
corrigir. Todos os achados abaixo foram corrigidos nesta branch.

| Achado | Gravidade | Destino e prova |
|---|---|---|
| A1. Dose avulsa em aberto, ou de outra unidade, aparecia como "já paga" | alta | Só `paid === true` conta como paga. Com saldo, leva à venda; de outra unidade, "pagamento a conferir". `pdv.test` e `pdv-screens.test` |
| A2. Outra unidade: "Atualizar saldo" durante a conferência escondia o pagamento já gravado e abria caminho para receber duas vezes | alta | O valor pago fica congelado por tentativa, e a busca e o saldo travam até o fim da conferência. `pdv-screens.test` e `other-unit.test` |
| M1. "Usar sem cobrar" com o rascunho já salvo deixava a tela sem saída e a cobrança antiga na fila | média | "Excluir o rascunho e continuar" e, depois, encaminhar. `pdv-screens.test` |
| M2. Horário cancelado em outra tela aparecia como "Chegada registrada" | média | Sucesso só com chegada feita ou já existente; senão, a tela diz o motivo e relê. `pdv.test` |
| M3. Nova busca em outra unidade desmontava a conferência | média | Mesma trava do A2 |
| M4. Uma falha ao consultar o caixa apagava o recebimento digitado | média | O formulário fica, com o aviso; só uma resposta do caixa o fecha. `pdv.test` |
| M5. "Usar sem cobrar" tirava a linha inteira por uma dose, e a mesma dose era oferecida duas vezes | média | Sai uma dose por vez, sem repetir a já escolhida, com aviso no limite. Item de pacote novo não oferece a troca. `pdv-screens.test` |
| B1. O menu não acompanhava a "Visão clássica" | baixa | O menu e a busca geral voltam com ela. `pdv.test` |
| B2 e B3. Dose com horário em outro dia, ou fora do horário de hoje, sem explicação | baixa | Aviso na linha da dose. `pdv.test` |
| B4. As doses escolhidas se perdiam ao voltar de "Cadastrar caixa" | baixa | Vão e voltam no endereço, só por identificador. `pdv.test` |
| B5. O cabeçalho do caixa demorava a mudar depois de certas recusas | baixa | As três recusas de sessão releem na hora. `pdv.test` |
| B6. A conferência não recebia o foco, e a recusa não era anunciada | baixa | Foco no aviso e `role="alert"`. `pdv.test` |
| B7. O saldo não era relido ao voltar à aba | baixa | Relido, menos com um pagamento em conferência. `pdv-screens.test` |
| Perfil com `finance.write` sem `finance.read` caía em "sem acesso" na Gestão de caixas | baixa | Entra com a permissão que tem |

Na mesma leitura, quem construiu achou e corrigiu um caso parecido com o A2 na venda da própria unidade: uma releitura no meio da conferência fazia o
pagamento recém-gravado parecer antigo (`pdv.test`).

Conferido e certo: repetição com a mesma chave e o mesmo corpo; clique duplo barrado; versão, saldo, Pix e NSU conferidos no servidor sob trava;
`voltar=` por lista fechada; `?usar=` só com identificadores e relido na API; falha do caixa nunca vira "sem caixa".

**Segurança e LGPD.** Nenhum dado pessoal em URL, log ou armazenamento do navegador: o endereço leva só identificadores opacos, e o pagamento em
conferência fica na memória da tela. A autorização continua na API; nenhuma permissão mudou. O HawkScan não foi executado: não há chave configurada.

## 6. Contagens, saldos e ensaio de reversão

O ensaio usou a API, o PostgreSQL e o web de produção na máquina local, com dados sintéticos (`sl_pdv_dev`). Em cada passo, todas as tabelas do banco
(192) foram contadas e comparadas pelo conteúdo, linha a linha (md5).

1. **PDV ligado.** Uma venda de R$ 300,00 confirmada, com R$ 100,00 recebidos em dinheiro pela tela do PDV (troco de R$ 20,00), e outra só confirmada.
   Depois, 15 endereços de venda, caixa, financeiro, sala e agenda foram abertos sem gravar.
2. **PDV desligado** (variável vazia, web reiniciado). Os mesmos 15 endereços. A venda parcial mostrou R$ 100,00 recebidos e R$ 200,00 em aberto, com o
   recibo feito no PDV. O saldo foi recebido **pela tela anterior**, na mesma sessão de caixa.
3. **PDV religado.** Os mesmos 15 endereços. A venda está quitada, com os dois recebimentos (R$ 100,00 e R$ 200,00) e nada a cobrar.

| Momento | Tabelas com diferença | Totais de negócio |
|---|---|---|
| Abrir tudo no PDV | nenhuma de 192 | iguais |
| Desligar | nenhuma de 192 | iguais |
| Abrir tudo na tela anterior | 2, só do login (`sessions` e `trusted_devices`, data do último uso) | iguais |
| Receber R$ 200,00 na tela anterior | 6, as do próprio recebimento | só os da linha abaixo |
| Religar | nenhuma de 192 | iguais |
| Abrir tudo no PDV de novo | nenhuma de 192 | iguais |

| Total | Antes de desligar | Depois de religar | Diferença |
|---|---|---|---|
| Vendas confirmadas | 2, R$ 600,00 | 2, R$ 600,00 | nenhuma |
| Recebimentos em dinheiro | 1, R$ 100,00 | 2, R$ 300,00 | o recebimento de R$ 200,00 do passo 2 |
| Saldo da gaveta no Financeiro | R$ 100,00 | R$ 300,00 | o mesmo |
| Sessões de caixa | 1 aberta | 1 aberta | nenhuma |
| Estoque, reservas, aplicações, notas e RNDS | 0 | 0 | nenhuma |

Doses, reservas e chegadas não entraram no ensaio, porque a venda era de um serviço. Elas são conferidas por T02 e T09 na API e por `pdv-real.spec.ts`, que
também abre a venda na "Visão clássica" depois de quitar. Com os dados reais das clínicas, a comparação não foi feita: a entrega não tem migração nem copia dado.

## 7. Arquivos e migrações

- **Migrações:** nenhuma. **Contratos e rotas da API:** nenhuma mudança. **Permissões:** nenhuma mudança. **Dependências:** nenhuma nova.
- **Novos:** `apps/web/src/features/sales/pdv/` (contexto, painel do caixa, recebimento, conferência, doses e encaminhamento), `features/sales/till.tsx`
  (a consulta única do caixa), `features/cash/opening.tsx` (o formulário de abertura, usado também em `/caixa`), `features/cash/management.tsx` e
  `app/(app)/financeiro/caixas/page.tsx`.
- **Alterados:** balcão, editor, página da venda, outra unidade, sessão de caixa, contas do Financeiro, menu e busca geral, sempre atrás de `pdv`.
- **Testes:** `apps/api/test/commerce/pdv.e2e.test.ts`, `apps/web/tests/commerce/pdv.test.tsx` e `pdv-screens.test.tsx`, `apps/web/e2e/pdv.spec.ts` e
  `pdv-real.spec.ts`.
- **Configuração:** `SALES_PDV_UNITS` em `infra/production/supervise.sh`, `infra/production/README.md` e `.env.example`; dois passos no job do balcão da CI.
- Nenhum arquivo sensível do web (`proxy.ts`, `app/api/**`, `lib/security/**`, `lib/api/**`, `lib/session/server.ts`, `next.config.ts`,
  `package.json`, `tsconfig.json`) foi alterado.

## 8. O que não foi validado

- Dados, preços, permissões e caixas **reais** da Serraria e da Ponta Verde. Nada foi aberto nem gravado em produção.
- **Pix, cartão e transferência** com banco ou maquininha: não há integração. O teste cobre a perda da resposta do próprio sistema.
- **NFS-e e RNDS reais**: só simulador. A nota de teste da Serraria foi recusada com E0037, que depende da prefeitura.
- O uso por uma recepcionista. O roteiro em `docs/vendas-caixa/PDV.md` pede o primeiro atendimento acompanhado.

## 9. Pendências fora desta tarefa

Vistas no caminho e **não** corrigidas aqui, por não fazerem parte do pedido:

1. `quick-sale.spec.ts:9`: o contraste durante o salvamento depende do momento da medição. Falhou na linha de base, no servidor de
   desenvolvimento, e passou sobre a compilação de produção.
2. Troca de unidade: `PUT /me/active-unit` troca o token da sessão, e uma consulta em voo com o token antigo pode levar ao login. É o motivo das
   falhas intermitentes de `fluxo-real.spec.ts`, anteriores a esta tarefa.
3. O papel Caixa não lê NFS-e nem RNDS: o atendimento mostra "Restrito" nos dois. É a permissão atual.
4. A API não informa ao balcão se o pacote comprado em outra unidade está pago (ADR-0063, pergunta 4).

**Decisões do proprietário** (ADR-0063, seção 3), todas com a opção conservadora já adotada: qual unidade liga primeiro; pessoa sem horário entra
como demanda espontânea; se o papel Caixa deve registrar a chegada; se o balcão deve ver o pagamento do pacote de outra unidade.
