# Protocolo de coordenação entre agentes (`.ai/`)

Não existe comunicação automática entre o Claude Code Desktop e o Codex Desktop. A coordenação é feita por **arquivos versionados + Git + a CLI oficial do Codex** (`codex exec`), de forma auditável (ADR-0006).

| Pasta | Conteúdo | Quem escreve |
|---|---|---|
| `architecture/` | Notas de domínio e diagramas | Claude |
| `decisions/` | ADRs (`ADR-NNNN-*.md`) | Claude |
| `contracts/` | Changelog dos contratos de API | Claude |
| `prompts/codex/` | Prompts autossuficientes `T-NNNN-*.md` (commitados antes da execução) | Claude |
| `tasks/{pending,in-progress,review,completed}/` | Ficha de cada tarefa; a pasta indica o estado; `in-progress/` funciona como trava de arquivos | Claude |
| `handoffs/` | Relatório de entrega `T-NNNN-codex.md` | Codex (na sua worktree) |
| `reports/` | Revisões técnicas `T-NNNN-review.md`, diagnósticos, auditorias | Claude |
| `scope/codex.json` | Política de arquivos permitidos/proibidos para o Codex (usada pelo scope guard) | Claude |
| `logs/` | Log bruto (JSONL) das execuções do Codex — **fora do Git** | script |

Fluxo completo: `CLAUDE.md` §3. Modelos: `tasks/_TEMPLATE.md`, `prompts/codex/_TEMPLATE.md`, `handoffs/_TEMPLATE.md`.
