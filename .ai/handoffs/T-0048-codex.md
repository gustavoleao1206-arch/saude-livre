# T-0048 — Telas do emissor nacional da NFS-e

## Entrega

Branch: `feature/codex-T-0048-telas-emissor-nacional`. Alterações deixadas na worktree, sem commits, dependências novas ou acesso a serviços externos.

### Configuração fiscal por CNPJ

- Cartão de certificado A1 com carregamento, ausência, erro com recarga, metadados, validade, responsável pelo envio e avisos de vencimento em até 30 dias ou de certificado vencido.
- Diálogo para enviar/trocar `.pfx` ou `.p12`, limite de 64 KB antes da chamada, senha obrigatória sem aparar espaços e conversão no navegador para Base64 sem prefixo.
- Arquivo e senha restritos ao diálogo: campos e estado limpos no envio, no fechamento e nas recusas. Leitura abortada ao desmontar. Sem armazenamento persistente, URL ou console; mensagens do certificado usam apenas textos do catálogo, sem renderizar detalhes potencialmente sensíveis.
- Remoção com confirmação e mensagem sobre a interrupção da emissão. Envio, troca e remoção recarregam certificado e configuração. Um envio já iniciado também recarrega os dados se terminar após o fechamento do diálogo.
- Seção do emissor nacional com ambiente, NBS, regime especial, série e próximo número da DPS, opção de ISS, tributos aproximados, CST, classificação e indicador opcional. O indicador sugerido só é aplicado pelo botão explícito.
- Padrões para respostas sem `national`; valores vazios convertidos para os opcionais do contrato; percentuais aceitam vírgula. Erros aninhados associados aos campos e ao grupo de tributos.
- Aviso de produção, erro de certificado junto ao Ambiente com atalho para envio, e selo do ambiente no cartão.
- A permissão de rede `fiscal.settings.manage` continua protegendo toda a interface de configuração e suas consultas. Páginas com `requireSession`/`SessionSync` preservadas, sem alteração.

### Notas e cancelamento

- Selo “Produção Restrita — sem valor fiscal” no componente compartilhado das notas.
- Motivo nacional no cancelamento, com “Outros” como padrão, enviado em `reasonCode`.
- Recusa `fiscal.cancel_rejected` mantém o diálogo aberto com mensagem do catálogo e `detail` da Sefin, usando o tratamento existente de `SupplyForm`.
- Rejeições longas preservam quebras de linha e permitem quebra de sequências sem espaços.

### Mock e testes

- Certificado por CNPJ em memória, somente metadados fictícios; troca, remoção e permissões. Senha aceita: `senha-de-teste`; bytes fictícios, sem abrir um certificado real.
- Validação nacional pelo contrato; certificado ativo obrigatório, produção bloqueada, normalização dos percentuais, numeração que não retrocede na mesma série e preservação de `national` quando ausente.
- Controle de recusa Sefin: `getFiscalStore(session).cancelRejections[documentId] = "E0822: ..."`. Remover a entrada permite nova tentativa. Motivo aceito disponível em `cancelReasons[documentId]` para asserções.
- 25 novos testes: metadados, vencimento, envio/troca/remoção, senha sem trim, limite de arquivo, limpeza de credenciais, Escape e restauração de foco, envio pendente, erros de certificado, carregamento/recarga, configuração nacional, erros por caminho, bloqueios, padrões de cliente antigo, selo, cancelamento e permissões.
- Layout usa os componentes existentes, grades responsivas, `min-w-0`, quebra de texto e diálogo com rolagem. Os testes verificam rótulos, descrições de erro, foco e teclado; a inspeção visual em 768 px ficou pendente pelo bloqueio do servidor local descrito abaixo.

## Arquivos alterados

- `apps/web/src/features/fiscal/certificate.tsx` — novo cartão e diálogo do certificado.
- `apps/web/src/features/fiscal/national-settings.tsx` — novos campos e padrões nacionais.
- `apps/web/src/features/fiscal/settings.tsx` — integração por CNPJ, normalização e selos.
- `apps/web/src/features/fiscal/shared.tsx` — selo de Produção Restrita.
- `apps/web/src/features/fiscal/detail.tsx` — motivo nacional e quebras nas recusas.
- `apps/web/src/mocks/fiscal/data.ts` — certificados, configuração nacional e recusa do cancelamento.
- `apps/web/tests/fiscal/fixtures.ts` — entradas fictícias para certificado e configuração nacional.
- `apps/web/tests/fiscal/mock.test.ts` — testes das regras do mock.
- `apps/web/tests/fiscal/screens.test.tsx` — atualização do estado de certificado antes provisório.
- `apps/web/tests/fiscal/national-screens.test.tsx` — novos testes de componente com fachada substituída.
- `.ai/handoffs/T-0048-codex.md` — este relatório.

## Validação — resultados finais

### `pnpm --filter @sl/web lint`

Código de saída: **0**, sem erros ou avisos.

```text
$ eslint .
```

### `pnpm --filter @sl/web typecheck`

Código de saída: **0**.

```text
$ next typegen && tsc --noEmit
Generating route types...
✓ Types generated successfully
```

### `pnpm --filter @sl/web test`

Código de saída: **0**.

```text
$ vitest run
Test Files  121 passed (121)
     Tests  2355 passed (2355)
  Duration  20.65s
```

O runner emitiu o aviso existente sobre `vite-tsconfig-paths` e o suporte nativo do Vite, além de uma sugestão de otimização dos workers. Nenhuma configuração ou dependência foi alterada.

### `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"`

Código de saída: **0**.

```text
Checking formatting...
All matched files use Prettier code style!
```

### E2E solicitado pelo AGENTS.md

Executado `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`. Código de saída: **1**, antes de iniciar os testes:

```text
$ playwright test
[WebServer] ⨯ Failed to start server
[WebServer] Error: listen EPERM: operation not permitted 0.0.0.0:3200
Error: Process from config.webServer was not able to start. Exit code: 1
```

Nenhum E2E criado ou alterado. Não foi possível validar visualmente em navegador neste sandbox.

## Fora da entrega / solicitações ao Claude

- Executar os E2E e conferir a tela em 768 px em ambiente que permita iniciar o servidor local.
- Homologação real do emissor e liberação de produção continuam no servidor e sob responsabilidade do proprietário/Claude; não foram acessados certificado real nem serviços da Receita.
- Nenhuma dependência solicitada. Fachada `features/fiscal/data.ts`, contratos, bibliotecas, componentes UI e E2E permaneceram sem alterações.
