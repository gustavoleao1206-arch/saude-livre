# T-0062 — Revisão do Claude (rodada 1, 03/12/2026)

**Parecer:** aprovada, sobre o backend do ADR-0036 (contratos 0.38.0) e com o E2E com dados simulados e o de ponta a ponta.

- **Base:** `feature/claude-lista-pacientes-tela`, com a rota `GET /patients` (permissão `patients.list`, limite de
  buscas, auditoria `patient.listed` sem nomes), a fachada `list()`, os mocks e a API fictícia do E2E. Revisada pelo
  Claude.
- **Escopo:** `scope-guard --base feature/claude-lista-pacientes-tela` com os 5 arquivos, todos no escopo.
  - Novos: `full-list.tsx` e `tests/patients/full-list.test.tsx` (32 cenários).
  - Em `search.tsx`, o mínimo: com `patients.list`, as abas "Todos os pacientes" (padrão) e "Buscar"; sem ela, a tela
    de antes. O `screens.test.tsx` só abre a aba Buscar no mock da navegação.
- **Segurança e LGPD:**
  - a URL guarda só `aba`, `pagina`, `tamanho`, `unidade` (o id), `inicial` (a letra) e `situacao`; cada valor passa
    pelo esquema do contrato, a unidade precisa estar na sessão e qualquer outra chave sai na hora (`router.replace`).
    Um `nome` ou `cpf` colado na barra é descartado. O E2E confere que nenhum nome da lista aparece em URL nenhuma;
  - só o último pedido fica em memória (nada no armazenamento do navegador). Trocar de aba, o StrictMode e as
    renderizações não gastam busca a mais do limite; a aba Buscar aberta não pede a lista;
  - o CPF aparece só como a dica mascarada da API; o nome leva ao cadastro, que continua exigindo `patients.read`;
  - a unidade de outra rede volta como "Unidade não encontrada" no campo, igual a uma inexistente (C-10).
- **Acessibilidade:** abas com `role=tab`, títulos e campos com rótulo, a inicial num grupo com `aria-pressed`, o
  total num título que recebe o foco ao trocar de página, `aria-busy` e "Carregando pacientes…" no carregamento,
  tabela com cabeçalhos a partir de 768 px e cartões abaixo, sem animação com movimento reduzido.
- **Verificação:** `pnpm check --e2e` no `sl_integ_test`: contratos 292, web 2.967 (164 arquivos), API 1.520 (30
  ignorados); o E2E com dados simulados achou os 6 do `packages-complete` (ver os ajustes) e, depois deles, passou com
  281 de 281. Com o ajuste, os testes de pacientes do web passam com 198.
- **E2E (Claude):**
  - `e2e/patients.spec.ts`, "lista completa (ADR-0036)": com dados simulados, a aba aberta, o total, 25 por página, a
    página 2, a inicial A só com nomes em A, as chaves da URL e nenhum nome em URL; a Recepção continua só com a busca;
  - `e2e/patients-real.spec.ts`, no `sl_lista_test`: o administrador abre a lista no total da rede (200, com o CSRF,
    50 por página), vê o total e o primeiro nome e filtra pela inicial. Os testes que já existiam passam a abrir a aba
    Buscar (`?aba=buscar`). A fila até o `fullstack-patients`
    passou com 29 de 29.
- **Ajustes do Claude na integração:**
  - com a aba Buscar aberta, a lista escondida (montada para não pedir de novo ao voltar) mostrava "Carregando
    pacientes…" e `aria-busy` sem pedir nada; o `packages-complete`, que espera o "Carregando" sumir, travava. O
    carregamento agora só vale com a aba ativa (`full-list.tsx`), e o teste da URL confere que nada fica na página;
  - os E2E que abrem `/pacientes` como administrador para buscar passam a abrir `?aba=buscar`
    (`packages-complete.spec.ts` e `patients-real.spec.ts`) ou a clicar na aba (`patients.spec.ts`);
  - o `sl_integ_test` tem a tabela `document_ai_reads` de outra branch em andamento, e a limpeza do E2E de ponta a
    ponta desta branch não a conhece. Este E2E rodou num banco de teste próprio, `sl_lista_test`, criado com os mesmos
    papéis do `sl_test`.
- **Observações (não impedem):**
  - "com estes filtros" aparece também quando só o tamanho da página muda, embora o total seja o mesmo;
  - a página `/pacientes` e o menu ainda exigem `patients.read`. Um papel que receba só `patients.list` não vê a
    lista; hoje só o Administrador a tem, e ele também lê. Fica para quando um papel assim for pedido.
