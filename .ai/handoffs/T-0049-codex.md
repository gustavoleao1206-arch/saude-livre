# T-0049 — Alterar e Excluir, parte 2: financeiro

## Entrega

- A pagar e A receber: menu por linha e botões no cabeçalho do detalhe, com o mesmo formulário de alteração e confirmação de cancelamento com motivo. As ações indisponíveis continuam visíveis com explicação. Títulos de outra origem orientam a alteração na origem; título com baixa orienta o estorno e oferece link para o lote. Valor continua somente leitura fora de “a conferir”. Abatimento, conferência, aprovação, baixa, encargos e chave PIX mantêm seus controles e rótulos.
- Despesas fixas: ações compartilhadas entre lista e detalhe. Alterar conserva o aviso de retorno à aprovação. Excluir rascunho usa o efeito `delete` e chama `cancelRecurringPayable`, a transição disponível; o texto esclarece o cancelamento. Modelo a aprovar usa `cancel`; ativo usa `cancel` com `endRecurringPayable` e o texto sobre parar a geração a partir do próximo mês, preservando os títulos gerados. Todos exigem o motivo do contrato. Encerrados/cancelados exibem o bloqueio.
- Baixas: Excluir por linha tanto no lote quanto no histórico do título, com efeito `reverse`, motivo obrigatório, mensagem de retorno do título ao aberto e chamada de `reverseSettlement`. Preservados os carimbos e explicados os bloqueios de autoria, permissão, estorno anterior, devolução paga e saldo abatido, conforme os dados e regras de cada tela.
- Contas: ações compartilhadas entre lista e extrato. Alterar reaproveita nome/dados bancários; tipo/CNPJ/unidade continuam fixos no formulário existente. Excluir confirma a inativação e explica a preservação do histórico, a reativação e a restrição de saldo/sessão em uso. Contas de trânsito e falta de gestão têm motivos explícitos. Reativar permanece ação própria.
- Categorias: Alterar/Excluir no menu; categoria do sistema com a mensagem solicitada em ambos. Inativação com histórico/reativação explícitos.
- Adquirentes: Alterar/Excluir no menu e inativação confirmada. Cada regra de taxa tem Alterar, que abre a inclusão de nova regra, preservando o aviso do histórico. “Nova regra de taxa de …” e Reativar continuam disponíveis como antes.
- Configurações: Alterar no cabeçalho abre o formulário existente; falta de gestão de rede aparece como motivo. Sem Excluir.
- Saldo inicial: Excluir rejeita o pedido pendente com motivo, sem lançar saldo. Autoria, falta de permissão e pedido já decidido têm explicação. Aprovar conserva seus rótulos e confirmação.
- Mock do fluxo realizado: exclui saldo inicial, transferências e seus estornos; no trânsito, conta somente a diferença de chegada e seu estorno. O vínculo do estorno de sangria também é reconhecido pelo movimento original, pois seu `refId` é o pedido. README do mock atualizado.

## Decisões

1. Lidos `AGENTS.md`, `apps/web/AGENTS.md`, políticas de escopo, seções 5.1/5.2 da arquitetura, relatório T-0034 e guia local do Next.js sobre `use client` antes da implementação. Fachadas, contratos e API foram apenas consultados.
2. `RecordActions` recebeu apenas um callback opcional de abertura. A lista de títulos carrega o detalhe ao abrir seu menu, para obter autoria e vínculos das baixas ausentes no contrato da lista. Não há consulta do detalhe para cada linha ao carregar a página. Erro de leitura bloqueia as ações com explicação e permite nova tentativa ao reabrir; mudança de versão descarta o detalhe anterior.
3. Os componentes compartilhados mantêm menu por linha, botões no detalhe, motivos associados por `aria-describedby`, itens indisponíveis alcançáveis por teclado e confirmações com foco/erro/motivo do design system. Não foram criados estilos ou dependências.
4. Mantidos os títulos manuais e legados nas regras de alteração/cancelamento existentes; notas, vendas e demais origens apresentam o bloqueio de alteração na origem solicitado. O servidor continua responsável pela autorização e por conflitos de concorrência.
5. “Apagar” o rascunho de despesa fixa significa chamar a transição de cancelamento oferecida pela fachada, sem exclusão física. A confirmação exige motivo e informa que o rascunho será cancelado e não gerará títulos.
6. Os testes anteriores foram adaptados somente nos controles afetados: Alterar, Excluir, motivo da exclusão e entrada no formulário das configurações. Rótulos de aprovar, conferir, enviar para aprovação, criar rascunho, despesa já paga e receita recebida foram preservados.
7. Sem rede, commits, dependências novas ou dados pessoais reais. Nenhuma informação pessoal acrescentada em URL, armazenamento local ou console.

## Testes

- 49 casos novos em `finance-record-actions.test.tsx`, com fachadas espionadas: menus, botões no detalhe, bloqueios de situação/origem/autoria/permissão, textos dos efeitos, motivo obrigatório, argumentos/versionamento, edição, criação de taxa, carregamento sob demanda, repetição após erro de leitura e erro de operação mantido no diálogo.
- Quatro regressões do fluxo em `record-deletion.test.ts`: transferência e estorno sem impacto; depósito com diferença para menos/mais e devolução da diferença; estorno de sangria ligado ao pedido. O último teste reproduziu uma entrada indevida de R$ 10 antes da correção do vínculo pelo movimento original; depois passou.
- Rodada direcionada: 151 testes aprovados nos seis arquivos inicialmente envolvidos; após ampliar a cobertura, 63 testes aprovados nos dois arquivos das regressões novas.
Validação final executada e aprovada:

- `pnpm --filter @sl/web lint`: aprovado, sem erros ou avisos.
- `pnpm --filter @sl/web typecheck`: aprovado, geração de tipos e TypeScript sem erros.
- `pnpm --filter @sl/web test`: **129 arquivos e 2.501 testes aprovados**. Permanece o aviso informativo preexistente do Vite sobre resolução nativa de caminhos; nenhuma configuração alterada.
- `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"`: aprovado.
- `git diff --check`: aprovado.
- Conferência de todos os arquivos modificados/novos contra `allowed` e `forbidden` de T-0049 e da política geral: aprovada, incluindo este relatório (19 arquivos).

## Fora do escopo e solicitações ao Claude

- E2E não executado nem editado, conforme a tarefa. Os seletores antigos de “Estornar linha” em `commerce-4b.spec.ts` e `finance-real.spec.ts` precisam acompanhar a migração intencional para Ações → Excluir, com `Motivo` e `Confirmar exclusão`. Os rótulos das ações que não são Alterar/Excluir foram mantidos.
- Não houve inspeção visual em navegador nem nova auditoria visual de contraste/responsividade. A cobertura funcional usa Testing Library/Radix e os componentes/estilos existentes, incluindo os testes compartilhados de acessibilidade e foco.
- Sem alterações em backend, contratos, fachadas, primitivos de UI, configurações, caixa, vendas, fiscal ou pacotes. Nenhuma solicitação de dependência.
