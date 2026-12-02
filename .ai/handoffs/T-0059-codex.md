# T-0059 — Administração SaaS (M15)

## O que mudou

- Login usa `loginWithChoice` e `selectLoginTenant`; lista de botões na ordem da API, sem escolha inicial, aviso dos 2 minutos, retorno às credenciais ao receber `auth.login_choice_expired`, senha limpa e navegação pelo status. Problemas são anunciados com `role="alert"`.
- A página de login busca `publicBrand()` no servidor e passa a marca e `demonstration` para a tela. A tela mostra imagem da mesma origem com nome ao lado, ou somente nome; demonstração depende exclusivamente do valor da API. Há uma pendência no cabeçalho externo do layout, descrita abaixo.
- Barra lateral usa `session.brand`, com nome acessível, nome sem logotipo e fallback para a marca antiga. Selo e rodapé de demonstração usam `session.demonstration !== false`.
- Cartão de vacinas e recibos usam a marca da sessão; recibos também aguardam a imagem antes de imprimir e anunciam falha na preparação. Imagens da rede usam `<img>`, sem SVG ou origem externa.
- `/configuracoes/marca`: permissão, carregamento/erro/repetição, nome validado pelo contrato (vazio envia `null`), prévia, validação do arquivo pela fachada antes do envio, troca, remoção pelo SHA-256 exibido, tamanho/dimensões e domínios somente leitura. A atualização revalida a sessão no servidor.
- `/configuracoes/exportacao`: explicação dos seis passos, confirmação do pedido sensível, estados do contrato, autor/data/prazo, metadados, downloads, SHA-256 copiável e hash recebido ao lado. O hash permanece após atualizar a lista. Download usa `downloadExport` e `saveTenantExport`; confirmação depende de download anterior; limite bloqueia novos downloads; confirmação e cancelamento usam diálogos existentes com gerenciamento de foco. Divergência de hashes é anunciada e impede confirmar.
- As duas páginas novas validam a sessão com `requireSession()` e renderizam `SessionSync`; links ficam nas configurações, conforme a permissão. Conteúdo é remontado quando rede, usuário ou unidade mudam.
- Listas de usuários/unidades consultam `limits()`, mostram proximidade/bloqueio e omitem uso sem limite. Criação/reativação preservam título e detalhe dos problemas de limite.
- Auditoria tem rótulos dos campos de marca/exportação e tradução dos estados anteriores de exportação.
- Mock de autenticação expõe as duas funções novas. Testes antigos de login/shell foram ajustados para as novas fachadas e a demonstração vinda da API.

## Arquivos

Novos:

- `apps/web/src/app/(app)/configuracoes/marca/page.tsx`
- `apps/web/src/app/(app)/configuracoes/exportacao/page.tsx`
- `apps/web/src/components/shell/network-brand.tsx`
- `apps/web/src/features/admin/brand/page.tsx`
- `apps/web/src/features/admin/brand/shared.tsx`
- `apps/web/src/features/admin/tenant-export/page.tsx`
- `apps/web/src/features/admin/limits/notice.tsx`
- `apps/web/tests/m15/screens.test.tsx`
- `apps/web/tests/m15/print-brand.test.tsx`

Alterados:

- `apps/web/src/app/(app)/configuracoes/page.tsx`
- `apps/web/src/app/(auth)/login/page.tsx`
- `apps/web/src/components/shell/app-shell.tsx`
- `apps/web/src/components/shell/app-shell.test.tsx`
- `apps/web/src/components/shell/brand-logo.tsx`
- `apps/web/src/features/admin/audit-changes.ts`
- `apps/web/src/features/admin/organization.tsx`
- `apps/web/src/features/admin/users.tsx`
- `apps/web/src/features/applications/vaccination-card.tsx`
- `apps/web/src/features/applications/print.css`
- `apps/web/src/features/auth/components/login-screen.tsx`
- `apps/web/src/features/auth/components/form-parts.tsx`
- `apps/web/src/features/auth/components/screens.test.tsx`
- `apps/web/src/features/sales/receipt.tsx`
- `apps/web/src/mocks/auth/data.ts`
- `.ai/handoffs/T-0059-codex.md`

## Comandos e resultados

- `pnpm --filter @sl/web lint`: aprovado, sem diagnósticos.
- `pnpm --filter @sl/web typecheck`: aprovado (`next typegen` e `tsc --noEmit`). Um erro de assinatura no teste novo foi corrigido antes da execução final.
- `pnpm --filter @sl/web test`: aprovado na execução final, **2.688 testes em 147 arquivos**, incluindo 35 testes novos do M15.
- `pnpm --filter @sl/web exec vitest run tests/patients/consents.test.tsx tests/m15`: aprovado, 65 testes em 3 arquivos, incluindo os 35 testes do M15.
- `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"`: aprovado, todos os arquivos seguem a formatação.
- `WEB_PORT=3200 pnpm --filter @sl/web test:e2e`: bloqueado antes de executar os testes; Next não conseguiu escutar `0.0.0.0:3200`, com `listen EPERM: operation not permitted`. Nenhum E2E alterado.
- `git diff --check`: aprovado.
- `node scripts/scope-guard.mjs`: aprovado: 25 arquivos nos caminhos da T-0059.

A suíte completa teve uma falha transitória no teste existente `tests/patients/consents.test.tsx`, “salva revogação parcial e total com o conjunto completo e recarrega histórico”: o clique em SMS encontrou `pointer-events: none`. A repetição direcionada passou sem editar esse arquivo. Os avisos já existentes sobre `HTMLCanvasElement.getContext` no jsdom e `vite-tsconfig-paths` não foram tratados nesta tarefa.

Os testes novos cobrem escolha/expiração, rede suspensa/conta desativada, marca/demonstração, permissões, validação/troca/remoção do logotipo, domínios, todos os estados de exportação, pedido/erro de pedido aberto, download/erro/limite, confirmação/cancelamento, hashes, avisos de limites, rótulos de auditoria e marca nos impressos. Axe estrutural roda na configuração da marca, exportação e escolha da rede com os temas claro/escuro. O teste axe em jsdom desativa somente a regra de contraste, pois não há renderização de layout; os testes de contraste dos tokens existentes integram a suíte completa.

## O que ficou de fora

- **Cabeçalho fixo externo do login:** `apps/web/src/app/(auth)/layout.tsx` renderiza a marca do produto antes dos filhos e não está permitido em `.ai/scope/T-0059.json`. Ele foi preservado. Assim, em endereço de rede, a marca da rede aparece dentro da tela e a marca do produto ainda aparece no cabeçalho externo. Foi solicitada autorização específica durante o trabalho, sem resposta até a preparação deste relatório. Não houve CSS para esconder elementos do layout nem alteração fora do escopo.
- Verificação visual real em 375, 768 e 1440 px, claro/escuro, e impressão real: não declaradas aprovadas, pois o servidor dos E2E foi bloqueado pelo sandbox. Foram usados os tokens/componentes existentes, quebra de nomes/hashes/domínios e controles que permitem quebra de linha.
- Backend, contratos, fachadas, configurações, dependências e E2E permanecem sem alterações. Nenhum commit, push ou operação de branch executado.

## Solicitações ao Claude

1. Autorizar no escopo ou implementar a substituição da marca fixa em `apps/web/src/app/(auth)/layout.tsx`, para evitar a marca do produto junto à marca do endereço. A restrição vem de `.ai/scope/T-0059.json` e da regra do `AGENTS.md`: somente caminhos permitidos. A página já entrega `publicBrand()` à tela; a solução deve manter uma única marca principal sem carregar marca privada antes do login.
2. Executar os E2E e a revisão visual nos três tamanhos, em ambos os temas, em ambiente que permita abrir a porta 3200; conferir cartão/recibo em impressão.
3. Se a falha de consentimentos voltar a ocorrer, investigar o foco/`pointer-events` na transição do menu para o diálogo. O teste e o módulo estão fora desta tarefa e não foram alterados.

Não há solicitação de dependência nova.
