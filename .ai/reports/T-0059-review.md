# T-0059 (antes T-M15) — Revisão do Claude (rodada 1, 02/12/2026)

**Parecer:** aprovada, com um ajuste do Claude (o cabeçalho das telas de acesso) e o E2E de ponta a ponta.

- **Número:** a T-M15 recebeu o número T-0059, porque o `codex-task.sh` e o `scope-guard` só aceitam `T-NNNN`.
- **Escopo:** `scope-guard --branch feature/codex-T-0059-administracao-saas` com os 25 arquivos, todos no escopo.
  - Nos arquivos que já existiam, o mínimo: o login, a barra lateral, os impressos, as listas de usuários e de
    unidades (o aviso dos limites) e os rótulos da auditoria.
  - O resto são arquivos novos: `/configuracoes/marca`, `/configuracoes/exportacao`, `features/admin/brand/**`,
    `tenant-export/**`, `limits/**`, `components/shell/network-brand.tsx` e os testes em `tests/m15/**`.
- **Segurança e LGPD:**
  - o logotipo só aceita endereço da própria origem (`brandImageSource` recusa `//externo` e `https://…`), sempre
    `<img>`, nunca SVG embutido;
  - a escolha da rede mostra só as redes em que a senha conferiu, sem nenhuma marcada, e a senha sai do formulário;
  - a exportação avisa dos dados pessoais e de saúde antes do pedido, e "Confirmar recebimento" só depois de baixar e
    com o SHA-256 recebido igual ao da lista;
  - o selo de demonstração passa a vir da API (`session.demonstration`, `publicBrand().demonstration`), e não mais do
    `NODE_ENV`. Na rede real (`DATA_ENVIRONMENT=real`), ele some;
  - nenhum dado de paciente nas telas novas.
- **Ajuste do Claude (pedido 1 do relatório do Codex):**
  - no endereço de uma rede, o cabeçalho das telas de acesso (`app/(auth)/layout.tsx`) mostrava a marca do produto ao
    lado da marca da rede. Agora mostra só a marca da rede, em todas as telas de acesso, e a tela de login não a
    repete;
  - `publicBrand()` ganhou `cache()`, para o layout e a página lerem a marca com uma chamada só.
- **Web:** lint, `typecheck`, `prettier --check` e testes verdes na branch com a T-0059 e a T-0057: 149 arquivos e 2.729 testes (contratos 281, API 1.426).
- **E2E com dados simulados:** 278 de 278 (build de produção, porta 3191 e API fictícia 4191). O teste da T-0044 (sem o aviso de demonstração no build de produção) passou a ler o aviso da API: a API fictícia responde `demonstration: false` no build de produção.
- **E2E de ponta a ponta** (`e2e/saas-real.spec.ts`, projeto `fullstack-saas`, no `sl_integ_test`, web 3191 e API
  3391): 3 de 3, depois do fluxo-real (10 de 10). Ele achou o foco perdido depois de cancelar a exportação: o botão de origem some com a lista nova e "Atualizar lista" fica desabilitado enquanto ela carrega. O Claude corrigiu: o foco espera a lista terminar de carregar.
  - cobre o nome de exibição e o logotipo (um PNG de verdade, conferido pela API) na barra lateral, a validação do
    nome, a remoção, a exportação (o pedido com o aviso, a recusa do segundo pedido e o cancelamento, com o foco de
    volta) e nenhum aviso de limite sem limite;
  - roda o axe e a conferência de rolagem horizontal nas telas novas, em 375, 768 e 1440 px, claro e escuro.
- **Fica para depois:**
  - a escolha da rede no E2E de ponta a ponta, que precisa de uma pessoa em duas redes (os testes de componente e os
    da API cobrem);
  - a exportação pronta, baixada e confirmada no E2E de ponta a ponta, que depende da geração pela equipe da
    plataforma (coberta nos testes da API e de componente);
  - a impressão real do cartão e do recibo com o logotipo da rede, para conferir na homologação.
- **Aviso ao proprietário:** sem logotipo cadastrado, o cartão de vacinas e os recibos mostram o nome da rede no
  lugar do logotipo da Saúde Livre. O logotipo entra em Configurações > Marca da rede.
