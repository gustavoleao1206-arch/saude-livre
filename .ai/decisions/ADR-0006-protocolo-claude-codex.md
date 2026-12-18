# ADR-0006 — Protocolo de integração Claude ↔ Codex

- **Status:** **substituído pelo ADR-0051 em 18/12/2026** (aceito em 06/11/2026; piloto na T-0001). O texto abaixo é só registro: não vale como instrução.
- **Contexto:** Codex Desktop 26.1021 com CLI embutida `codex-cli 0.164.0-alpha` (`/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`). Não há modo servidor MCP nesta versão. Automação da interface do app é frágil e foi vetada pelo proprietário.
- **Decisão:**
  - Canal oficial: `codex exec` disparado por `scripts/codex-task.sh`, com sandbox `workspace-write` (escrita só na worktree, sem rede), modelo `gpt-6-astra`, esforço `high`, log JSONL em `.ai/logs/` e última mensagem salva em arquivo.
  - Cada tarefa tem prompt **commitado** (auditoria), ficha em `.ai/tasks/` e worktree própria em `../saude-livre-worktrees/codex-T-NNNN` (branch `feature/codex-T-NNNN-*`), com dependências instaladas offline a partir do store local do pnpm.
  - O Codex **não commita** (o sandbox não alcança o `.git` principal, o que é desejável); o Claude revisa, roda o scope guard e as verificações e commita com a marcação "[T-NNNN, implementado pelo Codex, revisado pelo Claude]".
  - Escopo de arquivos definido em `.ai/scope/codex.json` e imposto pelo scope guard (local, hooks e CI).
  - Canal alternativo: o proprietário cola o prompt no Codex Desktop (modo visual), na mesma worktree.
- **Riscos:** CLI alpha pode mudar flags (o script confere a versão); E2E pode não rodar dentro do sandbox (o Claude executa na revisão).
