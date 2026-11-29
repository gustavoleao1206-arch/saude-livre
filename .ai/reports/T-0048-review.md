# T-0048 — Parecer do Claude (rodada 1)

**Decisão: aprovada**, 29/11/2026.

## O que foi conferido
- **Escopo:** `node scripts/scope-guard.mjs --base 183f1ae` (a base da tarefa, `feature/claude-nfse-b` com o C-21c ainda
  fora do develop): 11 arquivos, todos no escopo da T-0048.
- **Segurança do certificado (`features/fiscal/certificate.tsx`):** o arquivo e a senha ficam só no estado do diálogo;
  são apagados antes do envio, ao fechar, ao desmontar e na recusa; a leitura do arquivo é abortada ao fechar; nada em
  `localStorage`, `sessionStorage`, URL ou `console`; as mensagens de erro vêm do catálogo, sem eco do conteúdo; senha
  com `type="password"` e `autoComplete="new-password"`, sem aparar; limite de 64 KB antes do envio.
- **Emissor nacional (`national-settings.tsx`, `settings.tsx`):** os campos do contrato, erros por caminho
  `national.…`, padrões para a resposta sem `national`, aviso da produção e o atalho para o certificado.
- **Notas:** selo da Produção Restrita, motivo nacional no cancelamento e a recusa da Sefin com o `detail`.
- **Permissões:** a configuração e o certificado seguem `fiscal.settings.manage` de rede.

## Comandos executados pelo Claude (worktree `codex-T-0048`)
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`: verdes.
- `pnpm --filter @sl/web test`: 2.355 de 2.355.
- E2E no build de produção (`CI=1 WEB_PORT=3248 pnpm test:e2e`, API fictícia na 4248): 276 de 276.
  - Uma primeira rodada com o `next dev` sob carga alta da máquina (média 52) teve 9 falhas de espera em telas que a
    tarefa não toca (comércio, financeiro, pacotes, pacientes, suprimentos); no build de produção, todas passaram.
- Os testes da API e dos contratos rodaram na base (C-21c), sem mudança na web que os afete.

## Pendências (não bloqueiam)
- E2E específico das telas novas: os testes de componente cobrem o certificado, o emissor nacional e o cancelamento.
- Inspeção visual em 768 px: o Codex não conseguiu subir o servidor no sandbox; a largura é coberta pelo E2E das telas
  fiscais existentes e pela revisão do layout (`min-w-0`, grades responsivas, diálogo com rolagem).
