# T-0060 — Revisão do Claude (rodada 1, 02/12/2026)

**Parecer:** aprovada, com o E2E de ponta a ponta da Recepção de duas unidades.

- **Base:** `feature/claude-permissoes-por-unidade`, com os contratos 0.35.0 (`SessionUnit.permissions`) e o
  `GET /me` e o `PUT /me/active-unit` preenchendo as permissões de cada unidade.
- **Escopo:** `scope-guard --base HEAD` com os 10 arquivos, todos no escopo.
  - Novo: `lib/session/unit-permissions.ts`, com `unitPermissions` e `unitsWithPermission`, usado pelos dois
    seletores.
  - `managementUnits` e `calendarUnits` passaram a usar a função comum; saiu o aviso "selecione-a no seletor de
    unidade do sistema".
- **Segurança:**
  - as seções continuam só com a permissão na unidade ativa ou de rede, porque a API confere a unidade ativa
    (`X-Unit-Id`) antes da unidade pedida; a `profile-calendars.tsx` passou a usar essa regra em vez do tamanho da
    lista;
  - sem `unit.permissions`, a regra antiga (nenhuma permissão deduzida para outra unidade), e uma lista vazia vale
    como lista;
  - a API continua conferindo cada unidade pedida (`requireUnit` no link do calendário e `unitsWith` no painel).
- **Web:** `pnpm check --e2e` verde no `sl_integ_test`: contratos 282, web 2.874 (160 arquivos) e API 1.426 (30 ignorados).
- **E2E com dados simulados:** 278 passaram.
- **E2E de ponta a ponta** (`e2e/calendar-real.spec.ts`, teste novo, projeto `fullstack-calendar`, no `sl_integ_test`,
  web 3191 e API 3391): a fila até o `fullstack-calendar`, 27 de 27, com o teste novo.
  - uma Recepção de MCZ e REC, Caixa na SSA, sem MFA: o seletor mostra só MCZ e REC, sem o aviso antigo;
  - ela gera o link da outra unidade, o `.ics` responde, a unidade ativa não muda e a lista mostra o link da outra
    unidade; depois de revogar, o `.ics` para de responder;
  - axe e a conferência de rolagem horizontal em 375, 768 e 1440 px, claro e escuro.
- **Fica para depois:** o painel gerencial do Gerente de duas unidades de ponta a ponta (o Gerente exige MFA); os
  testes da tela e o da troca de unidade na API cobrem a regra.
