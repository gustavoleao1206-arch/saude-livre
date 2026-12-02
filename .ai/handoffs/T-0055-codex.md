# T-0055 — Exportar para o contador

## Entrega

Implementado na branch `feature/codex-T-0055-exportar-para-o-contador`, sem commits. Início em 02/12/2026 às 14h21 (UTC−3), depois do horário mínimo de 12h54.

- Botão ao lado de Atualizar, somente com `session.networkPermissions.includes("fiscal.export")`.
- Diálogo reutiliza o Modal existente (Radix), com foco preso, Esc e retorno ao acionador. Carrega opções ao abrir, oferece nova tentativa em falhas e informa ausência de CNPJs.
- Razão social e CNPJ com `formatCnpj`; inativos ao fim e identificados. CNPJ único selecionado automaticamente; trocar CNPJ restaura seu mês sugerido. Campo month com min/max das opções, competência por extenso e aviso de mês corrente.
- Conteúdo descrito por `FISCAL_EXPORT_CONTENTS` e cuidado de envio reproduzido em texto.
- Download pela fachada, mantendo Blob e nome da API em `saveFiscalFile`; sem abrir ou renderizar conteúdo. Trava síncrona contra pedidos simultâneos, botão ocupado e campos desabilitados, status de sucesso e alertas de recusa. Limite horário arredondado para cima em minutos; pacote grande mostra catálogo e detalhe; erro de mês associado ao campo.
- Fechar durante geração permite voltar ao diálogo sem outro pedido; resultado aparece na lista se ele estiver fechado. Perder acesso ou desmontar a tela descarta a resposta pendente.
- Layout com quebra das ações no cabeçalho, campos de largura fluida, quebra de textos e rolagem vertical do diálogo existente. Indicador de geração respeita movimento reduzido.
- Mock exige permissão de rede em ambas as operações, valida opções e consulta pelos esquemas, usa mês atual por fuso e anterior sugerido, recusa mês futuro e retorna arquivo fictício. `getFiscalStore(session).accountingExportRejections[legalEntityId]` aceita `{ code: "fiscal.export_limit_reached", retryAfterSeconds }` ou `{ code: "fiscal.export_too_large", detail }`; remover a entrada libera nova tentativa.

## Arquivos alterados

- `apps/web/src/features/fiscal/list.tsx`
- `apps/web/src/features/fiscal/accounting-export.tsx` (novo)
- `apps/web/src/mocks/fiscal/data.ts`
- `apps/web/tests/fiscal/accounting-export.test.tsx` (novo)
- `apps/web/tests/fiscal/accounting-export-mock.test.ts` (novo)
- `.ai/handoffs/T-0055-codex.md` (este relatório)

## Validação

23 testes novos de componente e mock, incluídos na suíte completa: permissão local/rede, opções, inativos, troca de CNPJ, limites e avisos, conteúdo descritivo, nome do arquivo, concorrência, erros e recuperação, carregamento/vazio, foco/Tab/Esc, fechamento durante geração, perda de permissão, virada de mês/ano e recusas do mock.

Os quatro comandos abaixo foram executados novamente após o último ajuste, todos com código de saída 0. Saídas completas:

### `pnpm --filter @sl/web lint`

```text
$ eslint .
```

### `pnpm --filter @sl/web typecheck`

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
```

### `pnpm --filter @sl/web test`

```text
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-livre-worktrees/codex-T-0055/apps/web

Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package

 Test Files  153 passed (153)
      Tests  2770 passed (2770)
   Start at  14:25:47
   Duration  24.35s (tests 50%, import 20%, environment 20%, setup 6%, transform 4%)

    Isolate  153 workers spawned · ~463ms startup each (spawn + environment, per file)
             at least ~4.99s faster with isolate: false — reuses workers across files instead of one per file
```

### `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"`

```text
Checking formatting...
All matched files use Prettier code style!
```

Os avisos de `vite-tsconfig-paths` e de Canvas no ambiente de testes não causaram falhas. A suíte final passou com **153 arquivos e 2.770 testes**. `git diff --check` também passou.

### Scope guard

`node scripts/scope-guard.mjs --base HEAD` passou (código 0):

```text
scope-guard: usando escopo específico de T-0055 (.ai/scope/T-0055.json).
scope-guard: 6 arquivo(s) verificados na branch feature/codex-T-0055-exportar-para-o-contador — todos no escopo de T-0055.
```

A execução padrão, `node scripts/scope-guard.mjs`, foi reprovada (código 1) com 60 caminhos fora do escopo ao comparar com `develop`. São diferenças já commitadas na base: `git rev-list --count develop..HEAD` retorna 8, e o HEAD inicial/final é `a49666b` (T-0053). Incluem entregas T-0053/T-0057/T-0059, E2E e outros arquivos que esta tarefa não alterou. A worktree estava limpa no início; `git status --short` final contém somente os seis arquivos listados acima. O resultado com `--base HEAD` verifica precisamente a entrega local, incluindo os novos arquivos.

## Fora da entrega / limitações

- Não foram criados nem executados E2E, conforme a atribuição deles ao Claude no prompt da T-0055. A verificação visual em navegador a 768 px não foi executada; os testes de componente não medem layout real. O CSS utiliza o diálogo responsivo existente e controles fluidos.
- O Blob do mock contém texto fictício com MIME `application/zip`, como solicitado; não implementa montagem real de ZIP. O pacote real e sua auditoria continuam a cargo da API existente.
- Sem rede, dependências novas, alterações na fachada/contratos/backend ou arquivos fora do escopo. Nenhuma dúvida funcional ou solicitação de dependência.

## Solicitações ao Claude

Revisar a entrega e executar a validação visual/E2E sob sua responsabilidade, incluindo viewport de 768 px. Considerar a base efetiva da branch no scope guard: a comparação padrão com o develop local inclui oito commits anteriores à T-0055. Sem solicitação de mudança de escopo para os seis arquivos desta entrega.
