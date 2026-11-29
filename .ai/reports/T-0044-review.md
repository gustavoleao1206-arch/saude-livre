# T-0044 — Revisão (Claude)

- **Tarefa:** o aviso de demonstração só fora de produção e o teste instável do estoque. Pedido do proprietário de 29/11/2026: resolver as pendências.
- **Branch:** `feature/codex-T-0044-aviso-demonstracao`, a partir da `feature/claude-m12-relatorios` (`b5aeac2`), que tinha avançado até o `develop` 29a8957.
- **Parecer:** **aprovada na rodada 1.** Codex `beea989`; o E2E do Claude em `9e50e18`; a correção da agenda fictícia em `d3a8f48`; merge `4ab96ba`.

## Revisado

| Item | Resultado |
|---|---|
| Escopo | 6 arquivos, todos em `.ai/scope/T-0044.json` |
| Sinal | `process.env.NODE_ENV !== "production"`, lido na renderização. É o sinal que o web já usa na biblioteca de componentes e nos perfis do mock. Nenhuma variável nova e nenhuma leitura da sessão. O build inteiro tem o mesmo valor, então não há diferença de hidratação |
| Login | "Ambiente de demonstração · dados fictícios" só fora de produção |
| Área logada | <ul><li>O rodapé da barra lateral (o ícone e "Ambiente de demonstração") não é renderizado em produção, então não fica borda vazia.</li><li>O rodapé da página fica só com "SAÚDE LIVRE CRM".</li></ul> |
| Teste do estoque | `await waitFor(() => expect(scroll).toHaveBeenCalled())`. A tela não mudou. Nenhuma outra conferência de rolagem do arquivo tinha a mesma corrida |
| API, contratos e permissões | Sem mudança |

**Sinal de "rede de demonstração":** não existe. A sessão e o banco não marcam o tenant como demonstração. Por isso, o aviso segue só o ambiente:
- aparece em desenvolvimento, inclusive no sistema local que roda contra o `sl_real`;
- some em produção.

Marcar a rede pediria um campo novo no tenant e na sessão.

## Ajustes do Claude
- `e2e/auth.spec.ts` (`9e50e18`): no build de produção (`CI=1`), nem o login nem a área logada mostram o aviso, e o rodapé fica só com "SAÚDE LIVRE CRM". O caso é pulado no `next dev`.
- `e2e/support/fake-appointments-api.ts` (`d3a8f48`), fora da tarefa: um defeito anterior, do horário.
  - A API fictícia semeava o agendamento de hoje no primeiro horário livre do dia.
  - Depois das 23h, não sobrava horário com a antecedência mínima. O mundo nascia sem o agendamento, e os 8 E2E da agenda falhavam.
  - Isso foi confirmado na base sem a T-0044, às 23:27.
  - Agora, sem horário livre, a semeadura usa o relógio do mundo no começo do dia e devolve o relógio real depois. Durante o dia, nada muda.

## Testes (executados pelo Claude)
- **Web**, na worktree do Codex: lint e tipos limpos; **2.276 de 2.276**.
- **E2E com mocks no build de produção** (`CI=1`), às 23:2x: **261 passaram e 8 falharam**, todos da agenda, pelo defeito do horário acima. O caso novo do `auth.spec.ts` passou.
- **E2E da agenda depois da correção**, às 23:28, no horário que antes falhava: **10 de 10**.
