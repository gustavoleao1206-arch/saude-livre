# T-0061 — Redefinição de senha por e-mail

## O que foi feito

- Criadas as páginas `/esqueci-a-senha` e `/redefinir-senha`, com metadados em português e telas em `features/auth/components`.
- O login oferece o link “Esqueci a senha” quando `brand.passwordResetByEmail` está ativo. Com valor falso ou ausente, preserva o diálogo com `PASSWORD_HELP_MESSAGE`.
- O pedido valida o e-mail pelo contrato, chama `requestPasswordReset` e mostra a mesma confirmação após qualquer resposta de sucesso. No 503, substitui o formulário pela ajuda do administrador; no 429, apresenta a espera e bloqueia o envio.
- A redefinição lê o fragmento uma vez, limpa a barra com `history.replaceState(null, "", window.location.pathname)` e mantém o token somente em uma referência da tela. Link ausente, vazio, duplicado ou fora do limite do contrato não abre o formulário.
- O formulário reutiliza os campos, a política de senha e o feedback existentes. Valida a confirmação e limpa as duas senhas após erros locais ou da fachada. Trata link inválido, senha comum, reutilização, validação e limite de tentativas. No sucesso, descarta o token e oferece “Ir para o login”, sem abrir sessão ou navegar automaticamente.
- Acrescentados testes em `password-reset-screens.test.tsx` com fachadas substituídas por `vi.mock`.

## Decisões

- Usados os guias locais do Next.js 16 sobre páginas/layouts e `use client`, além do ADR-0035 e dos contratos em leitura.
- A confirmação do pedido usa exatamente a redação da tarefa e `PASSWORD_RESET_TOKEN_MINUTES`. A fachada continua validando a resposta da API; seu campo `message` não determina a redação da tela.
- O fragmento é removido em `useLayoutEffect`, antes de exibir o formulário. Uma referência de inicialização evita perder o token na repetição dos efeitos do React Strict Mode. O token não integra os campos do formulário, HTML, parâmetros de navegação ou armazenamento do navegador.
- A senha usa o esquema derivado de `ResetPasswordRequestSchema`, sem o campo de token, mais a confirmação local. O token é validado separadamente pela definição do mesmo contrato.
- Formulários declaram `method="post"` e usam `useHydrated` para habilitar os botões. O estado de envio e a espera usam os componentes compartilhados.
- `StepHeading` recebe foco nas transições de tela e após erros da redefinição. Mensagens de estado e de API usam regiões `aria-live`; os erros de campo preservam `role="alert"`, rótulos associados e descrições acessíveis.
- O layout de autenticação existente fornece largura fluida, limite de largura e espaçamento responsivo. As telas usam os tokens semânticos do design system, com suporte aos temas claro/escuro e ao tratamento global de movimento reduzido.

## Verificações executadas

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, saída 0 |
| `pnpm --filter @sl/web typecheck` | Aprovado, saída 0 |
| `pnpm --filter @sl/web test` | Aprovado na versão final: 161 arquivos e 2.915 testes, saída 0 |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado, saída 0 |
| `git diff --check` | Aprovado |

Também passaram os 40 testes selecionados de autenticação na execução inicial. A cobertura nova verifica o link/diálogo do login; a confirmação idêntica para dois e-mails fictícios; 503, 429 e validação; fragmento, limpeza da barra, Strict Mode e ausência de gravações em `localStorage`/`sessionStorage`; links incompletos; descarte ao desmontar; confirmação divergente; senha curta; sucesso; erros de link, senha comum e reutilização; campos vazios, foco, rótulos e navegação por teclado.

O lint inicial apontou a passagem de uma referência a um callback durante a renderização. O callback passou a ser criado no evento de envio, mantendo o token em memória; o lint final aprovou sem desabilitar regras.

O Vitest emitiu avisos sobre `vite-tsconfig-paths` e a ausência de implementação de `HTMLCanvasElement.getContext` no ambiente de testes, sem falhas.

Os caminhos alterados foram conferidos contra `allowed` e `forbidden` das políticas `.ai/scope/codex.json` e `.ai/scope/T-0061.json`.

## O que ficou de fora

- E2E não executado nem editado, conforme a atribuição explícita ao Claude na T-0061.
- Não foi feita inspeção visual em navegador nas larguras de 375, 768 e 1440 px ou auditoria visual de contraste nos dois temas. A implementação reutiliza o layout e os tokens existentes; os testes de acessibilidade executados cobrem comportamento no DOM.
- Fachadas, contratos, backend, autenticação, configurações, dependências e layout compartilhado não foram alterados.
- Sem acesso à rede ou commits. Alterações deixadas na worktree para revisão.

## Solicitações ao Claude

- Concluir o E2E atribuído à revisão e conferir visualmente as duas telas nos três tamanhos e nos dois temas.
- Nenhuma dependência ou mudança de contrato necessária.
