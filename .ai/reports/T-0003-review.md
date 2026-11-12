# T-0003 — Revisão técnica do Claude

- **Data:** 06/11/2026 · execução única `codex exec` (worktree `codex-T-0003`)
- **Parecer:** ✅ **APROVADO** para integração em `develop`, com melhorias do design system encaminhadas para a **T-0004**

| Verificação | Resultado |
|---|---|
| Scope guard (`.ai/scope/T-0003.json`) | ✅ 25 arquivos, todos no escopo |
| Lint / tipos | ✅ (mesmo erro do utilitário do Claude já corrigido em `c09ed3f`) |
| Vitest (T-0001 + T-0002 + T-0003 juntas) | ✅ 161/161 (17 arquivos) |
| Prettier | ✅ |
| E2E modo desenvolvimento (executado pelo Claude) | ✅ 81/81 |
| E2E modo produção (`CI=1`) | ✅ 78 aprovados + 2 pulados com motivo + 1 instável (ver abaixo) |
| Navegador | ✅ cadastro de usuário → diálogo da senha provisória exibido uma vez, com validade de 72 h, copiar e confirmação obrigatória "Anotei a senha" |
| Segurança | ✅ sem storage, console ou fetch direto; a senha provisória não vai para URL, rota nem armazenamento; mocks só via `data.ts` |

## Ajuste de integração feito pelo Claude
- Os testes do "Meu perfil" (T-0002) esperavam o e-mail fixo do mock antigo; a T-0003 deu um usuário fictício próprio a cada perfil de demonstração. O teste passou a ler o e-mail do próprio mock (`ce6da34`).

## Observação — teste instável
- `e2e/auth.spec.ts` "login com MFA… dispositivo compartilhado" falhou uma vez em 768 px no modo produção, com a máquina sob carga (agentes do backend rodando testes ao mesmo tempo), e passou na repetição; isolado, passou **36/36** (`--repeat-each=6`). Monitorar na CI; se reaparecer, aumentar a tolerância da navegação pós-MFA.

## Encaminhado para a T-0004 (design system, Codex)
1. `DataTable`: modo de paginação externa/por cursor, opção para desligar a busca local (hoje a tela de usuários mostra **duas buscas**) e placeholder configurável (o atual diz "Buscar por nome, vacina…").
2. `StatusBadge`: rótulos administrativos (Ativo, Desativado, Troca de senha pendente, MFA ativo/pendente/obrigatório, Bloqueado).
3. `FormField`: suporte ao terceiro genérico do React Hook Form (`TTransformedValues`) para esquemas com transform/default, removendo o adaptador local da T-0003.

## Pendências para a C-04 (Claude)
- Trocar a fachada `createAdminData(session)` (`src/features/admin/data.ts`) pelas chamadas reais da API, mantendo as respostas únicas de senha provisória. — **feito na C-04b** (o mock foi para `src/mocks/admin/data.ts`, só para testes).
