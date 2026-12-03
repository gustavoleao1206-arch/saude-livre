# T-0061 — Revisão do Claude (rodada 1, 02/12/2026)

**Parecer:** aprovada, sobre o backend do ADR-0035 (contratos 0.36.0) e com o E2E de ponta a ponta.

- **Base:** `feature/claude-redefinicao-senha-email`: a tabela `password_reset_tokens` (RLS, só o HMAC do token), as
  rotas `POST /auth/password/forgot` e `/reset`, o envio por `MAIL_PROVIDER` (`disabled`, `simulated` fora de
  produção, `smtp` com TLS obrigatório em produção), as fachadas e as rotas públicas no web. Revisada pelo Claude
  (migração, serviço, controller, envio, variáveis, redação dos logs e formulários de credencial).
- **Escopo:** `scope-guard --base HEAD` com os 7 arquivos, todos no escopo.
  - Novos: `/esqueci-a-senha`, `/redefinir-senha`, `forgot-password-screen.tsx`, `reset-password-screen.tsx` e os
    testes.
  - No login, o mínimo: "Esqueci a senha" vira link quando `passwordResetByEmail`; sem isso, o diálogo de antes.
- **Segurança:**
  - o pedido mostra sempre a mesma mensagem, exista ou não a conta; o 503 mostra a orientação de procurar o
    administrador, sem o formulário;
  - o token é lido do fragmento uma vez, a barra é limpa na hora (`history.replaceState`) e ele fica só num `ref`,
    apagado no sucesso e no link inválido; nada em URL, armazenamento do navegador ou `console`;
  - os campos de senha ficam vazios depois de qualquer erro; o sucesso volta ao login, sem abrir sessão.
- **Web:** `pnpm check --e2e` verde no `sl_integ_test`: contratos 289, web 2.915 (161 arquivos) e API 1.463 (30 ignorados).
- **E2E com dados simulados:** 278 passaram.
- **E2E de ponta a ponta** (`e2e/password-reset-real.spec.ts`, projeto `fullstack-password-reset`, no
  `sl_integ_test`, web 3191 e API 3391, com o e-mail simulado do `scripts/e2e-fullstack.sh`): a fila até o `fullstack-password-reset`, 30 de 30.
  - uma Recepção criada pelo administrador troca a senha provisória; "Esqueci a senha" leva ao pedido; um e-mail sem
    conta recebe a mesma mensagem e nenhum e-mail;
  - o link do e-mail (origem da configuração, token no fragmento, que sai da barra) cria a senha nova; chega o aviso
    "senha alterada", sem link; o mesmo link não vale de novo; a senha antiga é recusada e a nova entra;
  - axe e a conferência de rolagem horizontal em 375, 768 e 1440 px, claro e escuro.
- **Ajustes do Claude na integração:**
  - a tela "Marca da rede" (T-0059) remontava o editor a cada leitura e apagava o nome digitado durante a recarga
    (achado pelo `saas-real`): a chave passou a ser a rede;
  - os testes das telas esperam o foco depois das trocas de estado (um falhou sob carga);
  - o roteiro de ponta a ponta sobe a API com `exec env` e o e-mail simulado; o spec sai da página antes de reabrir o
    link (só o fragmento não recarrega a tela).
- **Fica para depois:**
  - em produção, só funciona com o SMTP definido pelo dono (o remetente é decisão do proprietário);
  - a tabela entra na eliminação da rede quando o ADR-0034 for juntado;
  - com `CI=1` (API em produção) o e-mail simulado é recusado e o spec pula: o E2E de ponta a ponta roda no
    desenvolvimento.
