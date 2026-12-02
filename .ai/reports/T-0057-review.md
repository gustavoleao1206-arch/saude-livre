# T-0057 — Revisão do Claude (rodada 1, 02/12/2026)

**Parecer:** aprovada, com dois ajustes do Claude, pedidos no relatório do Codex, e o E2E de ponta a ponta.

- **Base:** a T-0059 revisada (`f593436`), porque o `features/admin/audit-changes.ts` era das duas.
- **Escopo:** `scope-guard --base feature/claude-T-0059-integracao` com os 13 arquivos, todos no escopo.
  - Nos arquivos que já existiam, o mínimo: o item "Importar planilhas" no menu de Administração, os rótulos da
    auditoria da importação (sem trocar os da exportação da rede) e a visibilidade do item nos perfis do mock.
  - O resto são arquivos novos: `/importar-planilhas`, `features/admin/imports/**` e os testes em
    `tests/admin/imports/**`.
- **Segurança e LGPD:**
  - a página só abre com `admin.data.import` de rede (`networkPermissions`), e a API confere de novo;
  - a tela não lê o conteúdo da planilha: o arquivo vai inteiro para a fachada;
  - a tabela das linhas com problema mostra só o número da linha e o motivo, nunca nome, CPF, telefone ou e-mail, e
    o CSV sai pela fachada;
  - "Cadastrar" usa uma `Idempotency-Key` por abertura do diálogo, a mesma numa nova tentativa;
  - uma importação aberta por vez na rede: o outro cartão fica travado, com a explicação.
- **Pedidos do Codex:**
  1. `importar-planilhas` em `SESSION_ROUTE_SEGMENTS` (`lib/security/session-gate.ts`): feito;
  2. o atalho novo no teste do Dashboard (`features/dashboard/dashboard.test.tsx`): feito;
  3. filtrar `admin.data.import` pelas `networkPermissions` no menu: **não é preciso**. A API já tira as permissões
     `networkOnly` dos vínculos de unidade (`core/access/effective-permissions.ts`), então `permissions` só tem a
     importação quando ela vem de um vínculo de rede, como nos outros itens de rede do menu (Auditoria, Papéis).
- **Web:** lint, `typecheck`, `prettier --check` e testes verdes na branch com a T-0059 e a T-0057: 149 arquivos e 2.729 testes (contratos 281, API 1.426).
- **E2E com dados simulados:** 278 de 278 (build de produção, porta 3191 e API fictícia 4191). O teste da T-0044 (sem o aviso de demonstração no build de produção) passou a ler o aviso da API: a API fictícia responde `demonstration: false` no build de produção.
- **E2E de ponta a ponta** (`e2e/imports-real.spec.ts`, projeto `fullstack-imports`, no `sl_integ_test`, web 3191 e
  API 3391): 1 de 1, depois do fluxo-real (10 de 10).
  - cobre o item do menu e a página;
  - a planilha de pacientes recusada fora da rede real (`data_import.real_data_not_ready`, ADR-0033), sem perder a
    tela;
  - a de fornecedores por CSV do Excel (Windows-1252, `;`): a conferência, a prévia com a linha recusada (sem o
    conteúdo da planilha), a trava do outro cartão, o cadastro, o resultado e o fornecedor novo conferido pela API;
  - roda o axe e a conferência de rolagem horizontal em três situações, em 375, 768 e 1440 px, claro e escuro.
- **Fica para depois:** a carga de pacientes de ponta a ponta, que só a rede real aceita (coberta nos testes da API,
  `test/admin/data-imports.e2e.test.ts`, com o relatório sintético do SuaERPWeb).
