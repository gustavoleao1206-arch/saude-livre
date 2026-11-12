# T-0007 — Revisão do Claude (rodada 1)

Data: 12/11/2026 · Branch: `feature/codex-T-0007-ajustes-revisao-m02` · Entrega: `.ai/handoffs/T-0007-codex.md`

**Parecer: aprovada no conteúdo, com uma rodada curta (r2).** Os itens F1, F6–F10, F12, S6 e S8 de tela estão feitos e testados.

**Verificações do Claude na worktree:**
- scope guard: 23 arquivos;
- lint, tipos e testes: 613;
- E2E: 133, com axe.

**Pedidos do Codex, todos procedentes:** a sessão não trazia dois dados de que a tela precisava. O Claude os acrescentou na sessão (contratos 0.3.4):
- se a permissão `patients.write` vem de vínculo de rede (`networkPermissions`), para o botão "Reativar";
- o CNPJ de cada unidade (`legalEntityCnpj`), para preferir o termo que nomeia a unidade.

O teste intermitente `tests/admin/forbidden.test.tsx` foi corrigido pelo Claude: agora ele também substitui a fachada de pacientes.

**Rodada 2:** trocar os sinais aproximados pelos dois campos novos (prompt `T-0007-r2`).

## Rodada 2 — aprovada (12/11/2026)

**Verificações do Claude na worktree:**
- scope guard: 24 arquivos;
- lint, tipos e Prettier;
- testes: 626;
- E2E: 133, com axe.

"Reativar" de óbito ou duplicado usa `session.networkPermissions`. O termo sugerido é o que nomeia o `legalEntityCnpj` da unidade ativa, inclusive nos consentimentos iniciais. Integrada em `develop`.
