# T-0077 — Escolher a vacina ao agendar

## Entrega

A seção compartilhada de Novo agendamento e + Encaixe permite selecionar todas as vacinas ativas retornadas por `api.vaccineOptions`, inclusive sem preço na unidade. Sem commits, dependências novas ou acesso à rede externa. Contrato 0.52.0, fachada, mocks e E2E preservados.

## Alterações por arquivo

- `apps/web/src/features/appointments/dose-picker.tsx`: substitui `sales.currentPrices` por `api.vaccineOptions({ unitId })` com `useLoad`; retorna `vaccines`; adiciona busca normalizada, contagem anunciada, prioridade e selos das sugestões do cartão, estados de catálogo vazio/busca vazia/erro e lista com rolagem. `SelectedDose.kind` diferencia compra de venda futura; vacina sem preço recebe identificação textual, aviso e ícone decorativo. Mantém doses compradas, bloqueio de pacote vencido/dose já escolhida, limite de dez, remoção, erros e detalhe do cartão. Os corpos enviados continuam `{ entitlementId }` ou `{ vaccineId }`.
- `apps/web/src/features/appointments/new.tsx`: tipa a seleção como `SelectedDose[]` e marca a dose comprada recebida pelo link como `kind: "purchased"`.
- `apps/web/src/features/appointments/shared.tsx`: acrescenta `retryLabel` opcional a `Loading`, preservando “Recarregar” por padrão e usando “Tentar novamente” no catálogo. Define `type="button"` para que a recarga não envie o formulário, inclusive no encaixe.
- `apps/web/tests/appointments/screens.test.tsx`: remove `currentPrices` do mock de vendas; usa os preços reais do mock de agenda; ajusta verificações das sugestões para a dose selecionada, pois os selos também aparecem no catálogo. Acrescenta 12 casos cobrindo catálogo/preços, busca e contagem, ausência de preços/doses compradas, payload, ordenação e selos due/upcoming, catálogo vazio/inativo, erro/recarga/carregamento, teclado, limite/remoção e encaixe sem preço.
- `.ai/handoffs/T-0077-codex.md`: este relatório.

`agenda/fit-in-dialog.tsx` já usa o tipo e o seletor compartilhados; não precisou de alteração. Seu fluxo foi coberto pelo teste que efetivamente envia a vacina sem preço e confirma a entrada na fila.

## Decisões de interface e acessibilidade

- Título “2. Qual vacina?”, blocos “Doses já compradas” e “Vacinas do catálogo”.
- Busca com rótulo visível, `type="search"`, identificador via `useId`, estado local e `C.normalizeCatalogName` nos dois lados. Nada é persistido em URL/storage.
- Contagem com `aria-live="polite"` e `aria-atomic`; mensagens diferentes para catálogo vazio e busca sem resultado.
- Ordenação estável: sugeridas primeiro, preservando a ordem da API dentro de cada grupo. O selo fica fora do botão, mantendo o nome acessível `Adicionar {nome} · {preço ou ausência} · A vender`.
- Lista com altura máxima de 20rem, rolagem interna, nome acessível, `tabIndex={0}` e foco visível; busca/contagem permanecem fora da área rolável. Teste verifica navegação por Tab e adição por Enter.
- Botões permitem quebra de linha e possuem altura mínima de 40px; seletor permite quebra de nomes longos e encolhimento. Essas proteções ficam no próprio seletor, também aplicáveis ao portal do encaixe.
- Ausência de preço não bloqueia agendamento: texto “A vender · sem preço na unidade” e aviso solicitado, acompanhado de `TriangleAlert` com `aria-hidden="true"`. Nenhum preço é calculado ou inventado.
- A inspeção visual real a 375px não foi concluída: o sandbox impediu iniciar o servidor. Não considero a ausência de rolagem lateral visualmente validada.

## Verificações executadas

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web exec vitest run tests/appointments/screens.test.tsx` | Aprovado: 1 arquivo, 86 testes. |
| `pnpm --filter @sl/web lint` | Aprovado, saída 0. |
| `pnpm --filter @sl/web typecheck` | Aprovado: geração de tipos Next e TypeScript, saída 0. |
| `pnpm --filter @sl/web test` | Aprovado: 190 arquivos, 3.309 testes. |
| `pnpm exec prettier --check "apps/web/src/features/appointments/**" "apps/web/tests/appointments/**"` | Aprovado, todos os arquivos conformes. |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado antes dos testes: `listen EPERM: operation not permitted 0.0.0.0:3200`; saída 1. |
| `git diff --check` | Aprovado, sem erros de whitespace. |

Prettier foi aplicado somente aos quatro arquivos de código/teste alterados. A suíte completa emitiu avisos de `HTMLCanvasElement.getContext()` sem pacote canvas e de resolução de caminhos do Vite; nenhum teste falhou e nenhuma dependência/configuração foi alterada.

## Solicitações ao Claude

- Executar E2E em ambiente que permita abrir a porta 3200.
- Atualizar `apps/web/e2e/appointments-real.spec.ts:387`: ainda espera o título “2. Doses”; agora o título solicitado é “2. Qual vacina?”. Arquivo não editado por estar fora do escopo.
- Fazer a revisão visual em Novo agendamento e + Encaixe, no desktop e a 375px, incluindo nomes longos, catálogo com dezenas de vacinas, busca/contagem visíveis durante rolagem, foco por teclado e ausência de rolagem lateral.
- Nenhuma lacuna encontrada na fachada, no mock ou no contrato; nenhuma dependência solicitada.
