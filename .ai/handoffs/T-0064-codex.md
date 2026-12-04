# T-0064 — Adicionar dose pelo espaço vazio do cartão

## O que mudou

- `vaccination-card.tsx`: cada espaço vazio das duas páginas oferece “Adicionar” quando recebe `onAdd`. O nome acessível inclui a linha e o título do espaço, quando houver. Espaços ocupados não recebem botão.
- `history.tsx`: passa `onAdd` somente com `applications.write` na unidade; abre o formulário com o espaço escolhido e `patient.birthDate`. Ao fechar ou salvar, descarta o espaço escolhido. O botão geral continua abrindo o formulário sem espaço.
- `external-doses.tsx`: aceita `slot` opcional e nascimento. Com espaço, usa o título “Adicionar dose ao cartão”, descreve linha/espaço e limita as opções às vacinas ativas da linha. Uma opção é selecionada automaticamente; várias ficam disponíveis para seleção e busca; nenhuma ativa sugere “Vacina fora do catálogo”, nome e linha preenchidos. Dose vem de `C.vaccinationCardSlotDose`; data recebe foco e fica vazia, exceto “Ao nascer” com nascimento disponível. Local/origem mantêm os padrões editáveis.
- `print.css`: oculta `.vaccine-card-add` em `@media print`. `PrintVaccinationCard` continua sem receber `onAdd`; as cinco linhas dos espaços vazios permanecem.
- `vaccination-card-add.test.tsx`: nove testes cobrem as duas páginas, espaços ocupados, permissão, fluxo completo, filtro/busca/troca de vacina, ausência de vacina ativa, nascimento presente/ausente, edição dos padrões, retorno de foco, abertura geral e impressão. O fluxo completo também verifica ausência de escrita em storage, console e URL.

## Decisões

- Mantido o fluxo `api.recordExternalDose` → fechar formulário e recarregar histórico. O encaixe continua exclusivamente em `C.placeOnVaccinationCard`, inclusive para espaços livres ordenados por data.
- No fluxo por espaço, a seleção e o envio aguardam o catálogo carregar com sucesso: falha de leitura não é tratada como catálogo vazio. O preenchimento automático acontece uma única vez, preservando edições posteriores.
- Sem `slot`, preservados catálogo, defaults e comportamento anteriores.
- Botão compacto dentro do espaço, com quebra de texto e largura limitada; aproveita a grade existente de uma coluna até 480 px. A revisão visual real a 375 px permanece pendente.
- Nenhuma alteração de fachada, mocks, contratos, RNDS/DataSUS, dependências ou backend. Sem commits e sem acesso à rede externa.
- Lidos `AGENTS.md`, `apps/web/AGENTS.md`, as políticas de escopo e o guia local do Next.js `01-app/03-api-reference/01-directives/use-client.md`.

## Validação executada

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, saída 0. |
| `pnpm --filter @sl/web typecheck` | Aprovado, saída 0; geração de tipos e TypeScript. |
| `pnpm --filter @sl/web test` | Rodada final aprovada: 169 arquivos, 3.019 testes; inclui os três arquivos de regressão solicitados. |
| `pnpm --filter @sl/web exec vitest run tests/applications/vaccination-card-add.test.tsx` | Aprovado: 9 testes. |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado, saída 0. |
| `pnpm exec prettier --check apps/web/tests/applications/vaccination-card-add.test.tsx` | Aprovado após o último ajuste do teste. |
| `git diff --check` | Aprovado. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado: servidor não iniciou, `listen EPERM: operation not permitted 0.0.0.0:3200`. Nenhum E2E executado. |

As rodadas iniciais identificaram somente ajustes nos testes novos: a opção `exact` não pertence a `ByRoleOptions` e o rótulo completo da linha é “Influenza (gripe)”. Corrigidos antes da rodada final. A tentativa inicial de seleção de arquivos com `test -- ...` rodou a suíte inteira; o comando `exec vitest run ...` foi usado para a execução isolada posterior.

Vitest emitiu os avisos existentes de `vite-tsconfig-paths` e de canvas não implementado no jsdom, sem falhas na rodada final.

## Solicitações ao Claude

- Executar E2E em ambiente que permita abrir a porta 3200.
- Revisar visualmente cartão e diálogo a 375 px, navegação por teclado e impressão A4 paisagem (sem “Adicionar”, preservando Lab., Lote, Dose, Data e Ass.).
- Revisar as alterações na worktree e realizar o commit pelo fluxo habitual. Nenhuma dependência nova necessária.
