# T-0034 — Alterar e Excluir, parte 1

## Entrega

- `RecordActions`: menu por linha com nome acessível `Ações: …` e variante de botões para detalhe. Ações indisponíveis continuam visíveis, com `aria-disabled`, motivo textual e `aria-describedby`. Os itens indisponíveis permanecem alcançáveis pelo teclado para que a explicação seja lida; a seleção é bloqueada.
- `DeleteDialog`: efeitos inativar, estornar, cancelar e apagar; título/descrição configuráveis; motivo livre de 3 a 300 caracteres com contador ou opções fechadas; envio protegido por trava síncrona; erro com `role="alert"` e `problemMessage`, mantendo o diálogo aberto. Formulário com `method="post"`, foco preso e retorno ao gatilho. Se a linha deixar de existir, há retorno ao título da página.
- Transferências: Excluir chama `reverseTransfer`, verifica situação/autoria/permissões das duas contas, exige motivo, trata saldo insuficiente com o texto solicitado e recarrega lista e contas após sucesso ou erro. Acrescentados filtro Estornadas, selo, autor, data/hora e motivo. Criação e confirmação de depósitos conservadas.
- Preços: ações por entrada do histórico, Alterar abre inclusão com item/unidade ou rede e aviso sobre a preservação do preço anterior; Excluir cancela somente o agendado. Selo e carimbo de cancelamento, bloqueios explicados e recarga inclusive após conflito de vigência.
- CRM: Excluir anula, com opções de `CRM_CONTACT_VOID_REASONS`, regras de autoria/prazo/permissão e aviso específico de `opted_out`. Selo, motivo traduzido e carimbo de anulação. Histórico recarregado após sucesso ou erro.
- Auditoria: campos das três operações e enumerações legíveis. Nomes das ações reaproveitados de `AUDIT_ACTION_LABELS`. Motivos do CRM são traduzidos no contexto da lista, evitando colidir com `duplicate` de cadastro.
- Mocks: substituídas as três recusas provisórias pelas regras pedidas; READMEs atualizados/criado para CRM.

## Decisões técnicas

1. Primitivos de `components/ui`, fachadas e contratos apenas importados, sem alterações. Guia local `next/dist/docs/01-app/03-api-reference/01-directives/use-client.md` e seções 5.1/5.2 da arquitetura lidos antes da implementação.
2. O menu devolve o foco ao gatilho antes de executar a ação que abre o diálogo. O diálogo bloqueia fechamento durante o envio. O grupo de opções tem um `name` compartilhado, para a validação nativa exigir uma escolha do grupo.
3. A recarga do CRM preserva a página enquanto o loader é o mesmo; consulta, pessoa, sessão ou unidade diferentes descartam os dados anteriores. Isso preserva o gatilho e o foco durante uma resposta lenta.
4. Prazo de anulação e vigência usam relógio em estado, atualizado fora da renderização a cada segundo e limpo no desmonte. A API continua sendo responsável pela autorização e pela corrida entre abertura e confirmação.
5. Transferências consultam contas ativas e inativas para avaliar o alcance por unidade; o formulário de criação continua recebendo somente contas ativas.
6. `post("transfer_reversal")` desfaz os movimentos na ordem inversa: entrada no destino, saída do trânsito, diferença, entrada no trânsito e saída da origem. A guarda de duplicidade distingue o movimento original de cada estorno, pois uma mesma conta de trânsito recebe vários estornos da mesma transferência. Cada estorno mantém `reversesId`, vínculo no extrato e novo carimbo; a transação inteira volta atrás se houver saldo insuficiente.
7. Preço cancelado é idempotente, não ocupa vigência e fica fora da seleção central de preço atual, inclusive para vendas. Anulação do CRM é idempotente, não conta no último contato nem no intervalo de 30 dias, mas mantém a revogação de autorização.
8. Nenhuma informação pessoal nova em URL, storage ou console. Dados dos testes exclusivamente sintéticos. Sem rede, commits ou dependências novas.

## Testes

48 casos novos em sete arquivos, cobrindo componentes, telas com fachadas espionadas, mocks e auditoria:

- Teclado, setas, Enter/Esc, foco de retorno, contenção de foco e motivo associado nas duas variantes de ações.
- Os quatro efeitos, limite/contador de motivo, escolha obrigatória de opção, ausência de texto livre, duplo envio e erro sem fechamento.
- Transferências: três combinações permitidas, estornada, autor, confirmador, falta de permissão, três erros da API, selo, carimbo e recarga.
- Preços: agendado, vigente, cancelado, falta de gestão de rede, inclusão via Alterar e corrida de vigência.
- CRM: autor no prazo, opções do contrato, opted_out, fora do prazo, outro autor, falta de permissão, já anulado e erro com recarga.
- Razão: depósito em trânsito e confirmado com chegada menor, igual e maior; ordem inversa dos estornos, saldos finais restaurados, insuficiência com rollback, autor/confirmador, repetição e permissão nas duas contas.
- Mocks de preço/CRM: idempotência, vigência liberada, preço cancelado fora do vigente, limite exato de 24 horas, permissão do gerente, retorno à lista e revogação preservada.

Validações finais executadas e aprovadas:

- `pnpm --filter @sl/web lint`: aprovado, sem erros ou avisos do ESLint.
- `pnpm --filter @sl/web typecheck`: aprovado, geração de tipos e TypeScript sem erros.
- `pnpm --filter @sl/web test`: **120 arquivos, 2.327 testes aprovados**, incluindo 48 casos novos. Aviso informativo preexistente do Vite sobre resolução nativa de caminhos; nenhuma configuração alterada.
- `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"`: todos os arquivos conferidos estão formatados.
- `git diff --check`: aprovado.
- Conferência dos arquivos modificados e novos contra `allowed`/`forbidden` de `.ai/scope/T-0034.json`: aprovada, incluindo este relatório (21 arquivos).

E2E não executado nem editado, conforme instrução específica da tarefa. Não foi feita inspeção visual em navegador; acessibilidade funcional verificada com Testing Library/Radix e estilos existentes.

## Fora do escopo e solicitações ao Claude

- As demais telas do mapa permanecem para as próximas partes. Backend, contratos, fachadas, primitivos, configurações e E2E não foram alterados.
- **Pendência identificada por leitura de código:** `apps/web/src/mocks/commerce/reports.ts` exclui `transfer_in`/`transfer_out` do fluxo realizado, mas não exclui seus movimentos `reversal` em banco/cofre. Assim, depois deste novo estorno, o fluxo do mock pode contar a volta entre contas como entrada/saída. A API já exclui `reversal` vinculado a transferência em `apps/api/src/modules/finance/finance-reports.service.ts`. Solicitação: ajustar o filtro do relatório do mock e acrescentar regressão em uma tarefa com esse arquivo autorizado. `reports.ts` não está em `allowed` de `.ai/scope/T-0034.json`; não foi editado nem contornado por alteração no razão. O extrato e os saldos da entrega seguem os movimentos corretamente.
- Nenhuma solicitação de dependência.

## Rodada 2

- `RecordActions` usa `DropdownMenu modal={false}`, preservando a lógica de retorno ao gatilho e execução da ação após fechar o menu. A regressão abre o menu junto de uma navegação com link e botão e verifica que nenhum controle externo tem ancestral (ou o próprio elemento) com `aria-hidden="true"`.
- Mantidos os testes de setas, Enter, Esc e retorno do foco. O teste integrado com `DeleteDialog` agora também confirma que o foco entra no diálogo imediatamente após selecionar Excluir, antes de navegar com Tab.
- `reverseTransfer` começa com `await authorize(s, "finance.approve")`. A ausência de permissão retorna `access.forbidden` (403) antes da validação do motivo, sem alterar o razão. As restrições por conta continuam iguais: conta fora do alcance retorna `resource.not_found`.
- Acrescentado teste do mock com permissão removida da unidade e da rede, cobrindo motivo válido e inválido e preservação integral do estado. Atualizada a expectativa anterior de ausência de permissão para 403.

Validação:

- Antes das correções de produção, os testes reproduziram a ocultação de controles focáveis e a resposta 404 indevida. Depois das correções, os três arquivos diretamente envolvidos passaram: **21 testes**.
- `pnpm --filter @sl/web lint`: aprovado.
- `pnpm --filter @sl/web typecheck`: aprovado.
- `pnpm --filter @sl/web test`: **120 arquivos e 2.329 testes aprovados**. Permanece o aviso informativo preexistente do Vite sobre `vite-tsconfig-paths`.
- `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"`: aprovado após formatar o novo teste de componente.
- `git diff --check`: aprovado. Os seis arquivos alterados nesta rodada estão dentro das políticas de escopo.

E2E não executado nem editado, conforme solicitado. A matriz axe no build de produção fica para a revisão do Claude; nesta rodada a regressão foi verificada em teste de componente. Sem rede, commits, novas dependências ou dados pessoais reais. Nenhuma nova solicitação ao Claude; permanece a pendência de relatório do mock registrada na rodada 1.
