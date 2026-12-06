# T-0072 — Agendar o esquema inteiro (A2)

## O que mudou

- `features/appointments/series.tsx`: seção “Próximas doses do esquema”, com leitura da proposta, seleção inicial das doses propostas, cobertura financeira recebida da API, estados sem nascimento/sem próximas doses/sem vaga/fora do prazo, edição pelo `SlotPicker` e envio em lote.
- O lote usa `C.seriesEntries` e `useMutation`: agrupa por horário, limita a oito horários, bloqueia duplo clique e associa os erros `appointments.N.…` a todas as doses selecionadas daquele horário.
- O resultado informa quantos agendamentos foram criados, recebe foco, mostra doses e avisos, oferece links identificados por dia/hora e recarrega a proposta restante.
- `new.tsx`: carrega a seção no resultado, depois das doses e antes do link do agendamento original.
- `detail.tsx`: oferece a consulta somente com `appointments.manage` e status ativo; monta a seção após o clique e recarrega o detalhe após criar o lote. A troca de ID reinicia o estado de abertura para não consultar outra pessoa automaticamente.
- `slot-picker.tsx`: aceita `initialDate` opcional; o padrão continua sendo hoje. O segundo argumento opcional de `onChange` informa as vagas do horário escolhido, sem acrescentar campos ao corpo enviado pelos consumidores existentes. Textos dos botões podem quebrar dentro do modal em telas estreitas.
- `tests/appointments/screens.test.tsx`: 16 cenários novos, usando o mock existente e respostas tipadas para os casos de limite e pacote.

## Decisões

- Datas mínimas, intervalos, disponibilidade e cobertura vêm da API. A tela apenas formata datas e converte o instante escolhido para exibição no fuso da grade; não calcula o esquema.
- A grade para editar uma dose só é lida ao abrir o seletor. Fechar o modal sem escolher mantém a proposta; escolher um horário marca a dose e preserva o motivo de encaixe. Ao escolher um horário com vaga, um motivo anterior é removido.
- O mapeamento de erros conserva a ordem do lote efetivamente enviado, mesmo quando a edição dos horários muda a ordem cronológica em relação à lista exibida.
- 403 na leitura remove a seção. Origem encerrada mostra “Este agendamento não está mais aberto.”; outras falhas permitem recarregar.
- Permissões são conferidas antes da montagem do componente que lê a proposta. A consulta no detalhe continua sob demanda, pois é auditada.
- Datas propostas e escolhas ficam somente no estado React. Links levam apenas o ID do agendamento; não foram adicionados logs, storage, parâmetros de URL nem envios de mensagem.
- Rótulos incluem vacina, dose, dia e hora; botões de edição também distinguem itens com o mesmo nome, como doses de pacote. Estados aparecem em texto e erros são associados às caixas de seleção.
- Alterações restritas ao escopo da T-0072; sem commits, novas dependências ou alterações na fachada, mocks, contratos e E2E.

## Validação executada

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, saída 0. Reexecutado após os ajustes finais. |
| `pnpm --filter @sl/web typecheck` | Aprovado, saída 0. Reexecutado após os ajustes finais. |
| `pnpm --filter @sl/web test` | Aprovado: 180 arquivos, 3.202 testes. |
| `pnpm --filter @sl/web test tests/appointments/screens.test.tsx` | Última execução aprovada: 54 testes, incluindo os 16 novos. Reexecutado após os ajustes finais de acessibilidade. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado, todos os arquivos conferidos. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado antes dos testes: Next não conseguiu abrir `0.0.0.0:3200`, erro `listen EPERM: operation not permitted`. Saída 1. |
| `git diff --check` | Aprovado, sem erros de whitespace. |

As execuções iniciais dos novos testes revelaram fixtures incorretas (formato da exceção de grade e uma vacina sem esquema aplicável à idade); foram corrigidas nos testes. As execuções finais passaram. A suíte completa emitiu avisos de `vite-tsconfig-paths` e de canvas no JSDOM, sem reprovações.

Cobertura nova: proposta e limite da agenda, criação e recarga, foco/links, edição de dia/hora, desmarcação, erro atômico no horário, ausência de nascimento, 403, leitura sob demanda, falta de permissão, cancelamento, origem encerrada entre leituras, recuperação de erro, duplo clique, encaixe obrigatório com motivo, agrupamento de vacinas, erros após reordenação, limite de oito horários e apresentação da cobertura de pacote.

## Para o Claude

- Executar os E2E fora deste sandbox e acrescentar a cobertura E2E da A2 nos arquivos sob sua responsabilidade.
- Fazer a revisão visual em 375 px e desktop, incluindo o modal, textos longos, navegação por teclado, contraste e ausência de rolagem lateral. A estrutura recebeu contenção de largura e quebra de texto, mas não houve validação visual em navegador porque o servidor não iniciou.
- O mock existente declara em `seriesPlanOf` que não calcula a base `package`. A apresentação dessa resposta foi testada com fixture validada por `AppointmentSeriesPlanSchema`; validar também o fluxo integrado de pacotes com a API real ou ampliar o mock, se necessário. Nenhum mock foi alterado.

## Solicitações ao Claude

Nenhuma dependência ou mudança de contrato necessária para esta entrega. Permanecem as validações e a limitação do mock descritas acima.
