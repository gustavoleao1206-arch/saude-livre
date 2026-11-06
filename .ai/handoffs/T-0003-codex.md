# T-0003 — Telas de administração (M01)

## 1. Resumo do que foi entregue

Implementadas as seis telas administrativas no App Shell, com contratos 0.2.0, formulários React Hook Form + zodResolver, estados de carregamento/vazio/erro, verificações de permissão para UX e uma fachada assíncrona substituível pela API. Inclui CRUD administrativo, ações confirmadas, edição de vínculos, matriz de permissões, auditoria com filtros/cursor e configurações de segurança.

Mock em memória: 2 CNPJs (um alfanumérico com DV validado), 5 unidades no Nordeste, 25 usuários fictícios, 7 papéis de sistema e 60 eventos iniciais. Latência de 250 ms, paginação por cursor, contenção por unidade/permissões e erros do catálogo. As senhas provisórias só são retornadas na criação/reset, valem 72 h e são eliminadas do estado após a confirmação de entrega.

Sem commits, dependências novas, alterações no backend, contratos, integração ou design system. Alterações deixadas na worktree `feature/codex-T-0003-administracao`.

**Entrega funcional com pendências de validação:** typecheck bloqueado por dois erros no arquivo protegido `src/lib/api/problem.ts`; Playwright/axe bloqueado pelo sandbox ao abrir a porta 3201. Não foi possível certificar os critérios visuais, ausência de overflow e zero violações axe.

## 2. Arquivos criados/alterados — lista completa

Criados:

- `apps/web/src/app/(app)/auditoria/page.tsx`
- `apps/web/src/app/(app)/papeis/page.tsx`
- `apps/web/src/app/(app)/usuarios/[id]/page.tsx`
- `apps/web/src/features/admin/audit.tsx`
- `apps/web/src/features/admin/components/memberships.tsx`
- `apps/web/src/features/admin/components/permission-matrix.tsx`
- `apps/web/src/features/admin/components/shared.tsx`
- `apps/web/src/features/admin/components/temporary-password.tsx`
- `apps/web/src/features/admin/data.ts`
- `apps/web/src/features/admin/organization.tsx`
- `apps/web/src/features/admin/roles.tsx`
- `apps/web/src/features/admin/settings.tsx`
- `apps/web/src/features/admin/users.tsx`
- `apps/web/src/mocks/admin/README.md`
- `apps/web/src/mocks/admin/store.ts`
- `apps/web/tests/admin/data.test.ts`
- `apps/web/tests/admin/screens.test.tsx`
- `apps/web/e2e/admin.spec.ts`
- `.ai/handoffs/T-0003-codex.md`

Alterados:

- `apps/web/src/app/(app)/configuracoes/page.tsx`
- `apps/web/src/app/(app)/unidades/page.tsx`
- `apps/web/src/app/(app)/usuarios/page.tsx`
- `apps/web/src/config/navigation.ts`
- `apps/web/src/mocks/mocks.test.ts`
- `apps/web/src/mocks/session.ts`

## 3. Telas e componentes

| Tela/componente | Entrega |
| --- | --- |
| `/unidades` | Abas de unidades/CNPJs, busca/situação/CNPJ, paginação por cursor, Sheets, confirmação de desativação/reativação, CNPJ alfanumérico, UF/fuso dos contratos, CNES opcional, identificadores fiscais imutáveis. |
| `/usuarios` | Filtros de situação/unidade/papel/texto, vínculos e selos de segurança, criação em Sheet e entrega única de credencial. |
| `/usuarios/[id]` | Dados e aviso de encerramento de sessões ao trocar e-mail, substituição de vínculos, reset de senha/MFA e desativação/reativação confirmados. Rota usa `await params`, conforme documentação local do Next.js 16. |
| `/papeis` | Lista com escopo, MFA, membros/sistema; criação/edição; matriz por módulo; permissões de rede desabilitadas no escopo unidade; nome do sistema não editável e exclusão indisponível quando proibida. |
| `/auditoria` | Filtros completos, busca de autor via lookup, limite de período pelo contrato, cursor, detalhe em Sheet com alterações mascaradas/IP parcial/requestId. |
| `/configuracoes` | Inatividade, duração máxima e prazo de reautenticação MFA, com validação cruzada. |
| `MembershipEditor` | Papéis atribuíveis por unidade/rede; rede sem campo de unidade; unidades da sessão; remoção/adição; duplicidade pelo contrato; erros de linha associados aos campos. |
| `TemporaryPasswordDialog` | Senha legível, copiar com fallback, validade, aviso de entrega pessoal, checkbox obrigatório, fechamento protegido e retorno de foco. |
| `PermissionMatrix` | Módulos em português, MFA identificado, `networkOnly` bloqueado e explicado; troca de escopo remove permissões incompatíveis. |
| `ContractForm` / `ConfirmAction` | Contratos reais, erros em campos por `problemFieldErrors`, mensagens anunciadas, estado de envio e confirmação de operações. |
| Navegação/perfis | Papéis e Auditoria com permissões próprias; Unidades/Usuários/Configurações disponíveis; `gerente` e `auditor` via `?profile=` somente fora de produção; gerente limitado a Ponta Verde. |

Reutilizados sem edição: DataTable (com Pagination/EmptyState), FormField, StatusBadge, PageHeader, ErrorState, primitivos de Sheet/Dialog/Button/Input/Tabs/Badge e App Shell. StatusBadge tem vocabulário fechado; selos administrativos adicionais usam o primitivo Badge existente.

## 4. Decisões de UX e justificativas

- Cadastro/edição em Sheet preserva contexto das listas; detalhe de usuário tem seções separadas para dados, vínculos e segurança.
- Cursor reiniciado ao mudar filtros; botões externos percorrem páginas da camada de dados. A busca interna do DataTable filtra apenas a página carregada; os filtros rotulados acima consultam todo o conjunto.
- Papéis de rede exibem “Todas as unidades”. Opções vêm de lookups, evitando exigir permissões administrativas adicionais para preencher selects.
- Senha exige “Anotei a senha” antes de concluir. Escape só fecha após confirmação; clique externo é bloqueado. A resposta não é mantida no registro do usuário nem em caches persistentes. Copiar é uma ação explícita e falha de clipboard permite seleção manual.
- Alterações de estado, exclusão e resets têm confirmação. Erros permanecem no formulário/diálogo para correção sem perder o contexto.
- Datas/horários exibidos por `Intl` em pt-BR; filtros de data usam o fuso local e enviam ISO. CNPJ aceita letras minúsculas e máscara, normalizado pelo contrato.
- Tokens existentes permitem temas claro/escuro; tabelas têm região com overflow próprio, formulários empilham em telas estreitas e Sheets são roláveis. Isso ainda requer verificação visual em navegador.
- Financeiro semeado como papel de unidade; o mesmo conjunto financeiro pode formar um papel personalizado de rede, conforme a arquitetura.

## 5. Resultados dos comandos obrigatórios

Resultados finais em 06/11/2026:

| Comando | Resultado | Nº de testes |
| --- | --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, sem erros ou avisos. | — |
| `pnpm --filter @sl/web typecheck` | Reprovado: somente TS2353 em `src/lib/api/problem.ts:39` e TS2339 em `src/lib/api/problem.ts:54`, arquivo do Claude, não alterado. Geração de tipos Next concluída. | — |
| `pnpm --filter @sl/web test` | Aprovado: 13 arquivos de testes, incluindo 38 testes administrativos novos. | 127 aprovados |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/e2e/**/*.ts" "apps/web/tests/**/*.ts"` | Aprovado: todos os arquivos correspondentes formatados. O arquivo adicional `tests/admin/screens.test.tsx` também foi formatado explicitamente. | — |
| `WEB_PORT=3201 pnpm --filter @sl/web test:e2e` | Bloqueado antes de executar testes: `listen EPERM: operation not permitted 0.0.0.0:3201`. Nenhuma tentativa de elevar permissões. | 0 executados |

Verificações complementares:

- `pnpm --filter @sl/web exec playwright test admin.spec.ts --list`: 41 testes coletados, sem executá-los. São 36 combinações (6 telas × 3 larguras × 2 temas) com axe/overflow e 5 cenários de fluxos/perfis.
- `node scripts/scope-guard.mjs`: aprovado, 25 arquivos verificados no escopo T-0003.
- `git diff --check`: sem problemas de whitespace.
- Busca nos componentes/mocks: nenhum `fetch`, console ou uso de localStorage/sessionStorage.

Vitest cobre massa validada, latência, cópias sem referência mutável, cursores/filtros, todas as regras solicitadas, contenção, concessão, lookups, credenciais sem persistência, settings mesclados e proteção do último administrador. Testes de tela exercitam cadastro real de CNPJ/unidade/usuário/papel, duplicidades, próprios vínculos, gerente, limite de auditoria, matriz, senha de criação/reset, ausência de acesso nas seis telas e ajustes cruzados. Erros de papéis que a UI impede preventivamente também são exercitados pelo componente de confirmação conectado ao mock.

## 6. Desvios do escopo e motivo

Nenhum arquivo editado fora do escopo T-0003. Não foram alterados componentes compartilhados, arquivos da T-0002, contratos, `package.json`, configurações ou arquivos de integração. Não houve commits nem acesso a serviços externos.

As pendências de typecheck/E2E impedem declarar todos os critérios de aceite verdes; estão explicitadas abaixo em vez de alterar arquivos protegidos ou afrouxar testes.

## 7. Pendências e limitações

1. Corrigir os dois erros existentes em `lib/api/problem.ts` e executar typecheck novamente.
2. Executar Playwright/axe em ambiente que permita a porta 3201. Inspeção visual real, foco em navegador, contrastes calculados e ausência de overflow nas três larguras ainda não foram certificados.
3. O mock é volátil: recarregar a página restaura a massa. Compartilha estado apenas durante navegação cliente. Não é uma API nem implementa sessões, MFA ou dispositivos confiáveis reais; as revogações informadas pela UX devem ser implementadas na integração.
4. Unidades do editor vêm da sessão, conforme pedido. Uma unidade recém-criada só será atribuível quando o contexto real de sessão for atualizado pelo backend; a sessão demonstrativa conserva suas cinco unidades iniciais.
5. DataTable possui busca/paginação internas, enquanto a fachada usa cursor. As páginas retornam até 10 itens, exibidos numa única página local, e a navegação entre lotes usa “Carregar próxima página”. O contador interno não representa o total remoto.

## 8. Solicitações ao Claude

Bloqueante para typecheck, no arquivo protegido `apps/web/src/lib/api/problem.ts`:

- Linha 39: `toProblemError` passa `{ status }` a `problemFromCode`, mas `extra` exclui `status` por `Omit`. Ajustar o contrato do helper ou a montagem do retorno.
- Linha 54: `problemCodeInfo(...).field` acessa propriedade inexistente em parte da união literal. Fazer narrowing (`"field" in info`) ou ajustar a tipagem pública na origem.

Integração: substituir a fachada `createAdminData(session)` pelos clientes aprovados, mantendo os esquemas e as respostas únicas de senha; revogar sessões/dispositivos de verdade nas operações previstas.

Melhorias opcionais no design system, sem impedir o uso atual:

- DataTable: modo de paginação externa/cursor, opção de desativar busca local e placeholder contextual (o texto atual menciona vacina mesmo em administração).
- FormField: aceitar o terceiro parâmetro genérico do RHF (`TTransformedValues`) para esquemas com defaults/transforms. O adaptador local preserva tipos de entrada/saída no submit e ajusta somente a tipagem do controle de campo.
- StatusBadge: permitir os rótulos administrativos além dos estados clínicos existentes.

Nenhuma dependência solicitada.

## 9. Riscos percebidos

- **Segurança:** permissões do navegador são apenas UX. A API precisa repetir todas as verificações de rede/unidade, contenção, último administrador e idempotência. O mock não fornece isolamento real ou revogação.
- **LGPD/credenciais:** somente dados fictícios. Não há pacientes/CPF ou segredos de autenticação reais. A senha provisória existe temporariamente na memória/DOM e, se solicitado, no clipboard; não pode ir para logs, telemetria ou caches na integração. Eventos auditados não contêm credenciais.
- **Acessibilidade:** sem evidência executada de axe/contraste/overflow em navegador por bloqueio do sandbox. Os testes de componente cobrem rótulos, erros, bloqueios, diálogo de senha e operações de teclado básicas; não substituem a validação visual e de leitor de tela.
