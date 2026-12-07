# T-0073 — O cadastro autoriza a comunicação

## Referências e escopo

Implementação conforme ADR-0043, contrato local `@sl/contracts` 0.48.0 e `.ai/scope/T-0073.json`.
Lidos os `AGENTS.md` da raiz e de `apps/web`, além do guia local do Next.js sobre `use client`.
Sem commits, dependências novas ou acesso à rede externa. Fachadas, mocks, contratos, contexto do CRM e histórico do CRM não foram alterados.

## O que mudou, por arquivo

- `apps/web/src/features/patients/detail.tsx`: retirados o import e a seção `PatientConsents`; atualizados os textos de unificação e reativação de duplicado conforme o pedido.
- `apps/web/src/features/admin/settings.tsx`: removidos o import e o componente `ConsentTerms`; descrição alterada para “Segurança e limites de uso para toda a rede.”; restante da página preservado.
- `apps/web/src/features/crm/contact-list.tsx`: `OffersNotice` agora contém apenas o texto fixo solicitado, com `aria-label="Aviso das oportunidades"`. Removidos a consulta de termos, estados de carregamento/erro, link de Configurações e imports sem uso.
- `apps/web/src/features/crm/register-contact.tsx`: atualizadas a confirmação e a mensagem de sucesso de “não quer mais receber”, preservando o início “Autorização retirada: …” e os demais textos.
- `apps/web/tests/patients/screens.test.tsx`: cobertura da ficha sem “Consentimentos” ou “Autorizar —” e dos textos de unificação e reativação.
- `apps/web/tests/admin/settings.test.tsx`: removidos os testes de termos e seu preparo exclusivo; preservados os testes de segurança e limites; acrescentada a ausência de “Termos de consentimento” e a nova descrição.
- `apps/web/tests/crm/screens.test.tsx`: cobertura do aviso fixo para administrador e recepção, com e sem termo publicado, sem link e sem consulta de termos; navegação por teclado preservada; confirmação e sucesso de retirada verificados nas duas listas.

## Arquivos apagados

- `apps/web/src/features/patients/consents.tsx`
- `apps/web/src/features/patients/consent-fields.tsx`
- `apps/web/src/features/admin/settings/terms.tsx`
- `apps/web/tests/patients/consents.test.tsx`

Antes da exclusão, a busca de referências confirmou que os usos restantes estavam apenas nos componentes e no teste também removidos. Os testes dos mocks e fachadas foram preservados.

## Verificação

As saídas abaixo foram capturadas das execuções nesta worktree.

### `pnpm --filter @sl/web lint`

Aprovado; código de saída 0.

```text
$ eslint .
```

### `pnpm --filter @sl/web typecheck`

Aprovado; código de saída 0.

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
```

### `pnpm --filter @sl/web test`

Aprovado; código de saída 0. 179 arquivos e 3.172 testes passaram.

```text
$ vitest run
The plugin "vite-tsconfig-paths" is detected. Vite now supports tsconfig paths resolution natively via the resolve.tsconfigPaths option. You can remove the plugin and set resolve.tsconfigPaths: true in your Vite config instead.

 RUN  v5.0.5 /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-livre-worktrees/codex-T-0073/apps/web

Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package
Not implemented: HTMLCanvasElement's getContext() method: without installing the canvas npm package

 Test Files  179 passed (179)
      Tests  3172 passed (3172)
   Start at  21:26:12
   Duration  34.58s (tests 49%, import 19%, environment 18%, transform 9%, setup 6%)

    Isolate  179 workers spawned · ~495ms startup each (spawn + environment, per file)
             at least ~6.32s faster with isolate: false — reuses workers across files instead of one per file
```

### `pnpm exec prettier --check apps/web`

Aprovado; código de saída 0.

```text
Checking formatting...
All matched files use Prettier code style!
```

### `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`

Bloqueado pelo sandbox; código de saída 1. O servidor não iniciou e nenhum cenário E2E foi executado.

```text
$ playwright test
[WebServer] (node:89785) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] (node:89818) Warning: The 'NO_COLOR' env is ignored due to the 'FORCE_COLOR' env being set.
[WebServer] (Use `node --trace-warnings ...` to show where the warning was created)
[WebServer] ⨯ Failed to start server
[WebServer] Error: listen EPERM: operation not permitted 0.0.0.0:3200
[WebServer]     at new Promise (<anonymous>) {
[WebServer]   code: 'EPERM',
[WebServer]   errno: -1,
[WebServer]   syscall: 'listen',
[WebServer]   address: '0.0.0.0',
[WebServer]   port: 3200
[WebServer] }
Error: Process from config.webServer was not able to start. Exit code: 1

[ELIFECYCLE] Command failed with exit code 1.
Error: ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL

  × "pnpm recursive run" failed in /Users/luisamorim/CLAUDE/SAUDE LIVRE/saude-
  │ livre-worktrees/codex-T-0073/apps/web
```

### Conferência final de escopo e diff

O scope guard foi executado com os arquivos modificados e não rastreados, usando a política de `feature/codex-T-0073`; código de saída 0.

```text
Escopo validado: 12 arquivos.
```

`git diff --check`: código de saída 0, sem saída.

## Acessibilidade e responsividade

Preservados os componentes, tokens de tema, classes responsivas e controles existentes. O aviso fixo usa um `aside` com nome acessível, sem região viva de carregamento desnecessária. Os testes verificam a navegação das abas por teclado e a confirmação antes da retirada.

A inspeção visual em 375, 768 e 1440 px, nos temas claro e escuro, não foi executada: o servidor local foi bloqueado com `listen EPERM` na porta 3200. Não se declara aprovação visual ou E2E.

## Dúvidas e solicitações ao Claude

Sem dúvidas funcionais e sem solicitação de dependências. Resta executar o E2E e a conferência visual em ambiente que permita iniciar o servidor local.
