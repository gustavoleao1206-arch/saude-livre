# T-0065 — Conferência do estoque físico

## O que mudou

- Inventários: botão **Conferir o dia** para `stock.count`, abertura na unidade ativa e navegação direta à contagem. O conflito `stock.inventory_open` anuncia que há um inventário em andamento e abre o registro ativo, inclusive quando já foi enviado.
- Lista: tipo e situação pelos rótulos do contrato, data `day` em dd/mm/aaaa, filtro por `scope` e situação **Conferido sem diferença** em tom de sucesso.
- Contagem diária: grupo **Lotes do dia** com os selos **Movimentou hoje** / **Frasco aberto**; **Outros lotes (opcional)** recolhido inicialmente, com botão e `aria-expanded`. Lotes obrigatórios com saldo zerado continuam disponíveis para contagem. Inventário completo mantém seu formulário e submissão para aprovação.
- Envio diário: `stock.daily_check_incomplete` mostra o `detail` junto à lista, fecha o diálogo e foca o primeiro lote pendente na ordem visual. Recarrega a conferência e os lotes, contemplando movimentos ocorridos depois da abertura. Mensagens distintas para `closed` e `submitted`, sem revelar a quantidade da diferença a quem contou.
- Aprovação: coluna **Aplicações no dia** somente junto ao esperado revelado; diferenças negativas mostram a orientação e os links para pessoas vacinadas com o lote e fila de aplicação. Nenhum nome de paciente foi incluído.
- Cancelamento de inventário enviado: ação retirada da lista e do detalhe quando `canApprove` é falso, com a explicação solicitada. O inventário aberto mantém a regra anterior.
- Estoque: seção **Frascos abertos**, com apresentação, lote, doses usadas/restantes, vencimento no fuso da unidade e responsável pela abertura. Inclui carregamento, erro com nova tentativa, paginação e vazio específico.
- Perda do frasco vencido: ação explícita para `stock.loss`, preenchida com lote, doses restantes, `opened_vial_expired` e `openVialId`. Recarrega frascos, saldos e avisos; mantém o resultado e o link para aprovação quando a perda vira pedido.
- Avisos: `alertHref` atende `stock_inventory`, `unit` e `stock_open_vial`, também na central de avisos. O aviso de frasco vencido aponta para `/estoque#frascos-abertos`.
- Rotinas: nove rotinas pelo catálogo; cada rotina com `days` tem estado, identificador, validação, erro e foco independentes. Limites, padrão e textos de faixa vêm do catálogo. Inventário atrasado usa o rótulo pedido.
- Aplicação: opção do lote e selo textual mostram **Frasco aberto · restam N doses até HH:mm**, preservando a ordem fornecida pela API e a exigência de motivo para outro lote.

## Decisões

- Componentes novos `daily-check.tsx` e `open-vials.tsx` separam as duas composições. O formulário de perda foi extraído dentro de `lot-actions.tsx` para reutilização pelos lotes e pelos frascos; nenhuma perda automática foi introduzida.
- A contagem continua cega: os saldos consultados servem para selecionar lotes, sem renderizar quantidades esperadas no formulário. O esperado e as pistas da falta só aparecem conforme a revelação da API.
- Após recarga, uma resposta de inventário com a mesma versão substitui os dados anteriores: `dayLots` pode mudar sem alterar a versão. A identidade dos lotes também integra a chave do formulário para manter a associação entre lote e campo.
- Horários usam `Intl` e o fuso da unidade; selos têm texto, grupos têm títulos, novos cartões permitem quebra de texto e usam largura flexível. Nenhuma animação foi acrescentada. A geometria em 375 px ainda depende da revisão em navegador.
- Fachadas, mocks, contratos, componentes primitivos, E2E e dependências foram apenas consumidos. Sem commits, push ou acesso externo à rede.

## Testes e comandos

- Leitura prévia de `AGENTS.md`, `apps/web/AGENTS.md`, escopos, ADR-0038, changelog 0.40.0 e documentação local do Next.js 16 (`use client` e `useRouter`).
- `tests/stock/daily-check.test.tsx`: 12 casos, incluindo abertura, conflito aberto/enviado, grupos/selos, foco do erro, fechamento, diferença, contagem cega, permissões, lista/filtro, saldo zerado e novo lote obrigatório antes do envio.
- `tests/stock/open-vials.test.tsx`: 5 casos para conteúdo, vencimento, formulário/payload da perda, atualização dos avisos, permissões e vazio.
- Cobertura ampliada em `tests/stock/transfer-alerts.test.tsx`, `tests/notifications/screens.test.tsx` e `tests/applications/screens.test.tsx` para destinos dos avisos, rotinas/prazos e escolha de lote com frasco aberto.
- Rodadas focadas foram usadas durante a implementação; falhas de consultas/expectativas dos testes novos foram corrigidas e todos os casos passaram na execução completa final.
- `pnpm --filter @sl/web lint`: **aprovado**, sem avisos.
- `pnpm --filter @sl/web typecheck`: **aprovado**.
- `pnpm --filter @sl/web test`: **aprovado — 172 arquivos, 3.053 testes**, 28,40 s. Permanecem avisos existentes sobre `vite-tsconfig-paths` e `HTMLCanvasElement.getContext` no jsdom, sem falha da suíte.
- `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"`: **aprovado**.
- `git diff --check`: **aprovado**.
- `node scripts/scope-guard.mjs --base HEAD`: **aprovado — 14 arquivos**, todos no escopo da T-0065, incluindo este relatório.
- `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`: **bloqueado pelo sandbox**, com `listen EPERM: operation not permitted 0.0.0.0:3200`. O servidor não iniciou; nenhum teste E2E executou. Não foram alterados arquivos E2E.

## Solicitações ao Claude

- Executar E2E em ambiente com permissão para abrir a porta local, incluindo o percurso contador → aprovação e o descarte do frasco vencido.
- Revisar visualmente em 375 px e desktop, nos temas claro/escuro: grupos da contagem, tabela revelada, selos, seção de frascos, formulário de perda, foco e ausência de rolagem lateral da página. A verificação geométrica/contraste em navegador não foi concluída neste sandbox.
- Nenhuma mudança de fachada, mock, contrato ou dependência foi necessária.
