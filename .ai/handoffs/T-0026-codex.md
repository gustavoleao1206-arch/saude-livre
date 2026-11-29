# T-0026 — Relatório de entrega do Codex

## 1. Resumo do que foi entregue

CRM modo A em `/crm`, com as listas Doses compradas e Oportunidades da unidade ativa, filtro por linha do cartão, paginação por cursor, data de cálculo, contatos autorizados, responsável legal de menor, doses disponíveis, vendas e preços. O aviso de Oportunidades distingue termo publicado, ausência de publicação e falha ao consultar os termos. Administradores das configurações têm acesso ao link de Configurações.

O diálogo registra somente canal, resultado e linhas de vacinas, validados pelo contrato. Não há campo de texto livre. A retirada da autorização exige confirmação explícita da finalidade e explica o efeito em todos os canais. Registro alcançado remove a pessoa das listas por 30 dias; tentativas sem sucesso preservam a pessoa e atualizam o último contato. Erros de canal e de linhas ficam associados aos campos; `crm.not_in_list` dispara nova consulta; `access.forbidden` fecha o diálogo e passa a consulta.

Histórico em `/crm/historico`, paginado e filtrável por `personId`, com horário da unidade, relação de quem foi contatado e selo de autorização retirada. As duas páginas usam `requireSession` e `SessionSync`. Fachadas e contratos foram apenas importados.

## 2. Arquivos criados/alterados

- `apps/web/src/app/(app)/crm/page.tsx` e `historico/page.tsx` — entradas protegidas.
- `apps/web/src/features/crm/contact-list.tsx` — abas, cartões, filtro e aviso do termo.
- `apps/web/src/features/crm/register-contact.tsx` — formulário fechado e confirmação.
- `apps/web/src/features/crm/history.tsx` — histórico geral e por pessoa.
- `apps/web/src/features/crm/shared.tsx` — contexto da unidade, navegação, paginação e estados.
- `apps/web/src/config/navigation.ts` — CRM disponível mediante `crm.read`.
- `apps/web/src/features/admin/audit-changes.ts` — tradução de listas, resultados e revogação, preservando o rótulo distinto de `opted_out` nos agendamentos.
- `apps/web/src/mocks/crm/data.ts` — implementação tipada de `CrmData`, com massa sintética validada pelos esquemas.
- `apps/web/src/mocks/session.ts` e `mocks.test.ts` — permissões de Recepção/Gerente e expectativa do menu.
- `apps/web/tests/crm/{fixtures.ts,mock.test.ts,screens.test.tsx}` — fixtures, 10 testes do mock e 28 testes de componente.
- `apps/web/tests/admin/audit-changes.test.ts` — regressão dos rótulos de auditoria.
- `.ai/handoffs/T-0026-codex.md` — este relatório.

## 3. Componentes e decisões de interface

- Cartões com hierarquia de pessoa, quem atende, canais, doses e ações; uma coluna nas larguras menores e duas em telas grandes. Contêineres com `min-w-0`, ações com quebra e e-mail com quebra de palavras.
- Tokens e componentes existentes de botão, abas, checkbox, diálogo e cabeçalho. Temas claro/escuro e redução de movimento seguem o design system existente.
- Abas navegáveis por setas; diálogo com foco contido, Escape e retorno do foco; erros recebem foco e usam `role="alert"`; avisos e carregamento usam região de status. Seleções preservam nome acessível mesmo com erro.
- Paginação descarta respostas de consultas anteriores, filtros e unidades; troca de sessão/unidade desmonta dados e formulários. Carregar mais preserva o foco inclusive na última página.
- Menu existente não oferece submenus: CRM permanece como entrada única, com navegação interna Lista de contatos/Histórico.
- Sem CPF, sem outros dados clínicos, sem contatos pessoais nos URLs, sem links que disparem comunicação. Telefones E.164 brasileiros são apresentados sem truncar o número; números internacionais preservam o valor retornado.

## 4. Mock e cobertura

O mock isola dados por tenant, restringe a unidade, aplica permissões, valida canal e linhas e devolve `crm.not_in_list` para quem saiu. Mantém afastamento por 30 dias nas duas listas e revogação apenas da finalidade escolhida, histórico decrescente e último contato. Consulta `getPatientStore(tenantId).terms` a cada leitura/registro de oportunidades; não usa controle paralelo de publicação.

A massa é estática e sintética, com três pessoas em cada lista, um menor com responsável e contatos exclusivos por WhatsApp. As doses disponíveis são fixtures; não reproduzem o cálculo clínico do backend. O histórico começa vazio e é preenchido pelos registros. O seed existente de pacientes publica termos fictícios das finalidades; testes removem o termo novo para conferir o bloqueio. As fachadas são trocadas com `vi.mock` no próprio arquivo dos testes de CRM, sem alterar o setup global.

Os testes cobrem abas por teclado, paginação, filtro, responsável, canais, doses/preços, publicação do termo, confirmação por finalidade, resultados alcançados e sem sucesso, erros 409/422/403, permissões, histórico, isolamento, prazo exato de 30 dias, resposta atrasada após filtro/unidade, falha e recarga, e ausência de documentos/nomes nos links.

## 5. Validações executadas

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, saída 0 |
| `pnpm --filter @sl/web typecheck` | Aprovado, saída 0 |
| `pnpm --filter @sl/web test` | 2.018 testes aprovados e 2 falhas fora do escopo; 101 arquivos aprovados de 103 |
| `pnpm --filter @sl/web test tests/crm tests/admin/audit-changes.test.ts src/mocks/mocks.test.ts` | 63 testes aprovados, em 4 arquivos |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Bloqueado antes dos testes: `listen EPERM: operation not permitted 0.0.0.0:3200` |
| `git diff --check` | Aprovado |
| `node scripts/scope-guard.mjs --base HEAD --branch feature/codex-T-0026` | Todos os arquivos dentro do escopo |

As duas falhas da suíte completa:

1. `src/lib/security/session-gate.test.ts`, “cobre todas as pastas do grupo (app)”: falta `crm` na lista do session gate. Pendência antecipada no prompt.
2. `src/components/shell/app-shell.test.tsx:62`, “menu renderizado respeita admin”: ainda exige um **botão CRM desabilitado**, comportamento antigo de “em breve”. Agora o item é um link disponível para `/crm`, conforme solicitado. O teste está fora de `.ai/scope/T-0026.json` e foi preservado.

O teste de expectativa dos menus em `src/mocks/mocks.test.ts`, permitido pelo escopo, foi atualizado para incluir CRM para a Recepção. Nenhum teste foi removido ou afrouxado.

## 6. Capturas e validação visual

Sem capturas: o sandbox bloqueou o servidor local na porta 3200. O layout responsivo e os temas foram implementados, mas não houve validação visual em navegador de 375, 768 e 1440 px. Não se declara a ausência de rolagem horizontal como verificada em navegador.

## 7. Escopo

Sem commits, rede externa, dependências novas ou alterações em backend, contratos, autenticação, fachadas, primitives, setup global ou E2E. Alterações mantidas na worktree para revisão do Claude.

## 8. Solicitações ao Claude e pendências

- Incluir `crm` no session gate e ajustar o teste do shell para exigir link disponível em `/crm`, incluindo a Recepção se ampliar a matriz de menus.
- Criar/conectar a API fictícia e os E2E de CRM sob responsabilidade do Claude.
- Executar E2E e revisão visual em 375, 768 e 1440 px, nos dois temas, em ambiente que permita iniciar o servidor.
- A lista real de oportunidades continua dependente de aprovação jurídica e publicação do termo; o aviso está implementado. Nenhuma publicação foi realizada.

Não há solicitação de dependência ou mudança de contrato.
