# Mock administrativo — M01 / T-0003

A interface usa exclusivamente `createAdminData(session)` em `src/features/admin/data.ts`. Substitua essa fachada pela API real na integração; os componentes não usam `fetch`. Cada função é assíncrona, tipada com `@sl/contracts` 0.2.0, valida requests e respostas e responde depois de 250 ms. Falhas de entrada e regras de negócio usam `ProblemError(problemFromCode(...))`; erros Zod são convertidos em `validation_failed` com caminhos dos campos.

## Armazenamento e massa

`store.ts` mantém somente memória do módulo, compartilhada durante a navegação cliente. Recarregar a página restaura a massa; não há storage, cookies, rede nem persistência. `resetAdminStore` existe para isolamento dos testes.

- 2 CNPJs fictícios, um numérico e um alfanumérico, gerados por busca dos DVs e validados com `isValidCnpj`.
- 5 unidades: Maceió, Arapiraca, Recife, João Pessoa e Natal; ids coerentes com `SessionContext`.
- 25 usuários fictícios, com domínios `example.test`, sem dados de pacientes.
- 7 papéis de sistema: Administrador da rede, Gerente de unidade, Financeiro, Recepção, Caixa, Aplicador e Auditor. Financeiro é semeado no escopo de unidade; uma variante de rede pode ser criada com permissões financeiras.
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
| GET `/lookups/assignable-roles`, `/lookups/users` | `assignableRoles`, `userOptions` |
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
- `assignableRoles` sem unidade retorna papéis de rede; com unidade retorna apenas papéis de unidade concedíveis naquele local. O editor combina esses resultados e usa somente unidades da sessão. O gerente demonstrativo tem apenas Ponta Verde.
- Último administrador ativo com `admin.users.manage` e `admin.roles.manage` de rede não pode ser desativado, perder administração nem ter MFA redefinido → `access.last_admin`. Edição de permissões de papel também protege contra remover o último administrador.
- Senha provisória aleatória é devolvida somente por `createUser`/`resetPassword`, com validade de 72 h. Não é armazenada, auditada, colocada em URL ou registrada em console. O componente mantém a resposta temporariamente e a elimina ao concluir; não existe função para recuperá-la.
- O mock não implementa autenticação, sessões ou dispositivos reais. Revogação é a consequência informada na UX, a ser executada pelo backend na integração; não se simula segurança real no navegador.

### Papéis

- `networkOnly` em escopo de unidade → `access.network_only_permission`, inclusive PATCH.
- Papel personalizado em uso (incluindo usuários desativados) → `role.in_use` ao excluir.
- Renomear/excluir papel de sistema, ou alterar sua descrição → `role.system_immutable`; somente permissões são editáveis.
- Nome duplicado sem diferenciar caixa → `role.name_duplicate`.
- Novas permissões precisam estar contidas nas do operador; MFA é recalculado pelo catálogo.

### Filtros, cursores e segurança

- Listas filtram antes de paginar. Cursores codificam o id do último registro em base64 sem padding; a próxima página começa depois dele, não num offset fixo. Cursor inexistente no conjunto filtrado → `validation_failed`. A UI reinicia o cursor quando muda filtros.
- Usuários: situação, texto, unidade e papel. Auditoria: ação, resultado, autor, unidade, entidade/id e intervalo inclusivo. Eventos seguem ordem cronológica decrescente.
- Auditoria valida `from <= to` e máximo de 366 dias pelo contrato. Quando apenas `from` é informado, usa o instante atual como `to` antes de validar. Os campos de data da UI usam o fuso local e são serializados em ISO.
- Configurações parciais são mescladas e revalidadas por `SecuritySettingsSchema` antes de gravar; inatividade nunca excede a duração máxima.

A autorização real, isolamento de tenant, revogação, rate limit e auditoria confiável continuam sendo responsabilidade exclusiva do backend. O mock serve a desenvolvimento e teste de interface.
