# T-0006 — Revisão do Claude (rodada 1)

Data: 12/11/2026 · Branch: `feature/codex-T-0006-consentimentos` · Entrega: `.ai/handoffs/T-0006-codex.md`

**Parecer: correções necessárias (rodada 2).** O escopo está coberto: quadro, registro, histórico, consentimentos iniciais e Configurações (MFA para todos, limites, termos), com bons testes. Mas a tela de registro permitia gravar uma autorização que ninguém deu, o que é bloqueante pela LGPD. A API tinha a mesma brecha e já foi corrigida (contratos 0.3.2).

## Verificações (executadas pelo Claude na worktree)

| Verificação | Resultado |
|---|---|
| Scope guard (`.ai/scope/T-0006.json`) | ✅ 19 arquivos, todos no escopo |
| Lint, tipos e Prettier | ✅ |
| `pnpm --filter @sl/web test` | ✅ 44 arquivos, 557 testes |
| `WEB_PORT=3206 pnpm --filter @sl/web test:e2e` | ✅ 130 passaram (inclui axe nas telas novas, claro e escuro) |
| Revisão independente (só leitura) | 2 achados altos, 3 médios e vários baixos, conferidos pelo Claude (abaixo) |

## Correções obrigatórias

1. **Revogação parcial virava autorização em nome de outra pessoa (bloqueante).**
   - **Problema:** o diálogo pré-marca todos os canais `authorized`, inclusive os bloqueados por `giver_no_longer_valid`, e pré-seleciona "O próprio titular".
   - **Efeito:** num jovem que fez 18 anos, desmarcar só o SMS regravava WhatsApp e e-mail como autorizados por ele. Num menor sem responsável legal efetivo, "Solicitante da revogação" (`self`) fazia os canais restantes valerem aos 18.
   - **Regra da API (0.3.2):** a revogação parcial repete quem autorizou e o termo do último registro; em nome de outra pessoa, é uma autorização nova, com todas as regras.
   - **Correção:** separar as duas ações na tela (prompt r2).
2. **Termo de outra versão na revogação parcial:** hoje a tela sugere sempre o termo mais recente. A revogação parcial usa o termo do último registro.
3. **Nada pré-preenchido que vire prova:**
   - "Quem autorizou" só pré-selecionado com exatamente 1 responsável legal efetivo;
   - "Forma" começa vazia e é obrigatória escolher.
4. **Mock igual à API:**
   - ordem do `blockedBy` (`inactive` primeiro);
   - `controllersOutdated` recalculado ao publicar de novo;
   - CNPJs ordenados por razão social e CNPJ;
   - a regra 0.3.2 dos três tipos de registro.
5. **Baixos:**
   - erro ao carregar os termos não bloqueia "revogar tudo";
   - responsável já cadastrado aparece pelo nome em "Quem autorizou";
   - select vazio escondido para menor sem responsável legal;
   - confirmação também para DESLIGAR o "MFA para todos", com aviso de que o próprio administrador sem MFA será levado ao cadastro;
   - publicar bloqueado sem nenhum CNPJ controlador;
   - acessibilidade: contador ligado ao campo, regiões `role="status"` sempre montadas, "Quem solicitou" no histórico de revogações.

## Rodada 2 — aprovada (12/11/2026)

| Verificação | Resultado |
|---|---|
| Scope guard | ✅ 20 arquivos, todos no escopo |
| Lint, tipos e Prettier | ✅ |
| `pnpm --filter @sl/web test` | ✅ 44 arquivos, 572 testes |
| `WEB_PORT=3206 pnpm --filter @sl/web test:e2e` | ✅ 130 passaram (axe nos consentimentos e nas configurações, claro e escuro) |

Itens conferidos no diff:
- **Duas ações:**
  - "Autorizar" começa sem canais marcados e só pré-seleciona o autor quando há uma única opção válida;
  - "Retirar canais" envia o autor e o termo do último registro, como na regra 0.3.2 da API.
- **Prova:** a forma começa vazia e o autor nunca é escolhido sem confirmação.
- **Mock** igual à API: três tipos de registro, ordem do `blockedBy`, `controllersOutdated` recalculado e CNPJs ordenados.
- **"MFA para todos":** confirmação para ligar e para desligar.
- **Publicação:** bloqueada sem CNPJ controlador.
- **Acessibilidade:** os itens do parecer.

Integrada em `develop` (merge 5e17699). O E2E contra a API real (`e2e/patients-real.spec.ts`) cobre a autorização pela mãe e a revogação parcial com a mesma autora e o mesmo termo.
