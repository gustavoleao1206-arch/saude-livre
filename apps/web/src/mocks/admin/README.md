# Mock administrativo — M01 / T-0003

> **Desde a C-04b**, o app chama a API real: `createAdminData(session)` em `src/features/admin/data.ts` usa o cliente do navegador (`browserApi`) nas rotas de administração. Este mock vale **só para testes**: `@/mocks/admin/data` tem os mesmos nomes e assinaturas e é usado pelos testes de componente (diretamente ou por `vi.mock("@/features/admin/data", ...)`) e, por trás do HTTP, pela API fictícia dos E2E com mocks (`e2e/support/fake-admin-api.ts`, uma massa por sessão). Nunca é importado pelo app.

Os componentes não usam `fetch`: tudo passa pela fachada. Cada função do mock é assíncrona, tipada com `@sl/contracts` 0.2.1, valida requests e respostas e responde depois de 250 ms (`latencyMs`; a API fictícia usa 0). Falhas de entrada e regras de negócio usam `ProblemError(problemFromCode(...))`; erros Zod são convertidos em `validation_failed` com caminhos dos campos.

## Armazenamento e massa

`store.ts` mantém somente memória do módulo. `createAdminStore()` devolve uma massa nova (a API fictícia guarda uma por sessão); sem a opção `store`, o mock usa a massa compartilhada `adminStore`, que `resetAdminStore` recomeça para isolar os testes de componente. Não há storage, cookies nem persistência.

- 2 CNPJs fictícios, um numérico e um alfanumérico, gerados por busca dos DVs e validados com `isValidCnpj`.
- 5 unidades: Maceió, Arapiraca, Recife, João Pessoa e Natal; ids coerentes com `SessionContext`.
- 25 usuários fictícios, com domínios `example.test`, sem dados de pacientes.
- 7 papéis de sistema: Administrador da rede, Gerente de unidade, Financeiro, Recepção, Caixa, Aplicador e Auditor. Financeiro é semeado no escopo de unidade; uma variante de rede pode ser criada com permissões financeiras. **Na API real é o contrário** (M01, seção 5.1): o Financeiro do sistema é papel de **rede**, e o financeiro de uma unidade é um papel personalizado de unidade.
- 60 eventos iniciais, ordenados por data decrescente. Novas alterações acrescentam eventos sem senha, e-mail completo ou informação clínica. O IP é parcial.
- `requiresMfa`, `mfaRequired` e quantidade de membros são derivados dos papéis/vínculos; quantidade de unidades é recalculada na listagem de CNPJs.

## Mapa da fachada

| Rotas | Funções |
| --- | --- |
| GET/POST `/legal-entities`; GET/PATCH `/:id`; POST `/:id/deactivate`, `/:id/reactivate` | `listLegalEntities`, `createLegalEntity`, `getLegalEntity`, `updateLegalEntity`, `setLegalEntityStatus` |
| GET/POST `/units`; GET/PATCH `/:id`; POST `/:id/deactivate`, `/:id/reactivate` | `listUnits`, `createUnit`, `getUnit`, `updateUnit`, `setUnitStatus` |
| GET/POST `/users`; GET/PATCH `/:id` | `listUsers`, `createUser`, `getUser`, `updateUser` |
| POST `/users/:id/reset-password`, `/reset-mfa`, `/deactivate`, `/reactivate` | `resetPassword`, `resetMfa`, `setUserStatus` |
| GET/PUT `/users/:id/memberships` | `getMemberships`, `replaceMemberships` |
| GET/POST `/roles`; GET/PATCH/DELETE `/:id` | `listRoles`, `createRole`, `getRole`, `updateRole`, `deleteRole` |
| GET `/permissions` | `listPermissions` |
| GET `/lookups/assignable-roles`, `/lookups/assignable-roles/by-unit` (lote, 0.2.1), `/lookups/users` | `assignableRoles`, `assignableRolesByUnit`, `userOptions` |
| GET `/audit-events` | `listAuditEvents` |
| GET/PATCH `/settings/security` | `getSecuritySettings`, `updateSecuritySettings` |

`set*Status` representa as duas rotas de ação; CNPJ/unidade usam `active`/`inactive`, usuário usa `active`/`disabled`. A fachada retorna cópias: consumidores não podem modificar o armazenamento pela resposta.

## Regras aplicadas

### Organização

- Normalização e DV de CNPJ pelos contratos; duplicidade → `organization.cnpj_duplicate`.
- Código da unidade normalizado em maiúsculas; duplicidade → `organization.unit_code_duplicate`.
- Criar, editar ou reativar unidade sob CNPJ inativo → `organization.legal_entity_inactive`.
- CNPJ e pessoa jurídica da unidade não fazem parte dos esquemas de edição e não são alteráveis.
- Desativação de CNPJ não desativa unidades em cascata: não há regra de cascata no contrato aprovado.

### Usuários, contenção e lookups

- E-mail normalizado e único → `identity.email_duplicate`.
- Operador precisa da permissão da sessão e da permissão efetiva correspondente. Permissões `networkOnly` contam apenas em vínculos de rede.
- Gerente lê usuários com vínculo em uma unidade gerenciada. Outros ids retornam `resource.not_found`.
- Escrita verifica todas as unidades e permissões efetivas do alvo: excesso de privilégio, vínculo em outra unidade ou vínculo de rede para operador sem gestão de rede → `access.cannot_manage_target`.
- Ninguém altera dados, senha, MFA ou situação da própria conta (`access.cannot_manage_target`); vínculos próprios → `access.cannot_edit_own_memberships`.
- Concessão exige subconjunto das permissões do operador em cada unidade ou na rede → `access.cannot_grant_permission`. Escopo incoerente → `validation_failed` em `memberships.N.unitId`. Unidade inativa → `access.unit_not_allowed`. Vínculos repetidos são rejeitados pelo contrato.
- `assignableRoles` sem unidade retorna papéis de rede; com unidade retorna apenas papéis de unidade concedíveis naquele local. `assignableRolesByUnit([null, ...unidades])` aplica a mesma regra a várias entradas numa chamada (`null` = rede; resposta na ordem pedida, entradas validadas pelo contrato). As telas usam só o lote — **uma** chamada de papéis por carregamento (a lista de usuários, o editor de criação e o detalhe) — e só unidades da sessão. O gerente demonstrativo tem apenas Ponta Verde.
- Último administrador ativo com `admin.users.manage` e `admin.roles.manage` de rede não pode ser desativado, perder administração nem ter MFA redefinido → `access.last_admin`. Edição de permissões de papel também protege contra remover o último administrador.
- Senha provisória aleatória é devolvida somente por `createUser`/`resetPassword`, com validade de 72 h. Não é armazenada, auditada, colocada em URL ou registrada em console. O componente mantém a resposta temporariamente e a elimina ao concluir; não existe função para recuperá-la.
- O mock não implementa autenticação, sessões ou dispositivos reais. Revogação é a consequência informada na UX, a ser executada pelo backend na integração; não se simula segurança real no navegador.

### Papéis

- `networkOnly` em escopo de unidade → `access.network_only_permission`, inclusive PATCH.
- Papel personalizado em uso (incluindo usuários desativados) → `role.in_use` ao excluir.
- Renomear/excluir papel de sistema, ou alterar sua descrição → `role.system_immutable`; somente permissões são editáveis.
- Nome duplicado sem diferenciar caixa → `role.name_duplicate`.
- Novas permissões precisam estar contidas nas do operador; MFA é recalculado pelo catálogo.
- **Diferenças para a API real** (revisão final do M01, rodada 2), que o mock não reproduz: a API também recusa **retirar** permissões de um papel que tenha alguma que o operador não tem na rede (403 `access.cannot_grant_permission`) e recusa a mudança que tiraria de todos os administradores ativos uma permissão que algum deles tinha (409 `access.last_admin`). Nas duas, e na inclusão recusada, a resposta traz `errors: [{ path: "permissions", … }]` e `detail`; o editor mostra a mensagem do campo junto da matriz de permissões e o `detail` como mensagem geral (teste em `tests/admin/roles-lookups.test.tsx`, com as respostas da API).

### Filtros, cursores e segurança

- Listas filtram antes de paginar. **O cursor é opaco:** a interface só o repassa (`nextCursor` → `cursor`) e nunca o monta nem o interpreta. Na API real ele guarda a posição `(nome, id)` do último item — não só o id —, cifrada e presa à lista, à rede e ao usuário (até 2048 caracteres base64url): renomear ou tirar do alcance o último item entre as páginas não faz a lista saltar nem repetir registros; cursor de outra lista, rede ou pessoa → `validation_failed` em `cursor`. Na auditoria, a posição é `(occurredAt, id)`. O mock simplifica: codifica só o id do último registro em base64 sem padding (cursor de um registro fora do conjunto filtrado → `validation_failed`), o que basta para os testes de interface. A UI reinicia o cursor quando muda filtros.
- Usuários: situação, texto, unidade e papel. Auditoria: ação, resultado, autor, unidade, entidade/id e intervalo inclusivo. Eventos seguem ordem cronológica decrescente.
- Auditoria valida `from <= to` e máximo de 366 dias pelo contrato. Quando apenas `from` é informado, usa o instante atual como `to` antes de validar. Os campos de data da UI usam o fuso local e são serializados em ISO.
- Configurações parciais são mescladas e revalidadas por `SecuritySettingsSchema` antes de gravar; inatividade nunca excede a duração máxima.

A autorização real, isolamento de tenant, revogação, rate limit e auditoria confiável continuam sendo responsabilidade exclusiva do backend. O mock serve a desenvolvimento e teste de interface.
