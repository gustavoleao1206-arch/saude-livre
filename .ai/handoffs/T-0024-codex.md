# T-0024 — Relatório de entrega do Codex

## 1. Resumo

Implementação do frontend M13 na worktree, sem commits. A entrega depende do ajuste de integração de segurança descrito em **Solicitações ao Claude** para deixar a suíte inteira verde.

- `/fiscal`: notas da unidade ativa, filtros das cinco situações e Todas, paginação por cursor com Carregar mais, atualização manual, identificação da venda, tomador, valor, emissão e selo “Simulação — sem valor fiscal”. Menu Fiscal disponível com `fiscal.read`.
- `/fiscal/[id]`: detalhe com CNPJ/unidade, tomador, venda, valor, ISS/CBS/IBS e alíquotas, código do serviço, chave de acesso, tentativas, rejeição e cancelamento com autoria/data/motivo. Reenvio da rejeitada e diálogo de cancelamento da autorizada, com validação de 15–255 caracteres e contador.
- `/fiscal/configuracao`: acesso pela permissão de rede `fiscal.settings.manage`, cartão por CNPJ, chave de emissão automática, campos fiscais e alíquotas, mensagens junto dos campos, recarga após conflito de versão e texto do certificado sem upload.
- Venda: seção com consulta fiscal ao montar e após mudança de versão da venda, nota válida, link para o detalhe, emissão manual da venda paga e histórico menor de canceladas. `fiscal.not_configured` recebe a mensagem solicitada no topo da seção.
- Auditoria: rótulos dos campos fiscais, regime tributário traduzido e ações provenientes de `AUDIT_ACTION_LABELS`.
- Mock: validação pelos contratos, versão, permissões/unidade, CNPJs da rede, uma nota não cancelada por venda, venda paga, regras de reenvio/cancelamento, tributos em centavos e processamento explícito da fila em testes. `999999` rejeita com `E0312`; demais códigos autorizam com número sequencial por CNPJ e chave `SIM…`.

## 2. Arquivos criados/alterados

Novos:

- `apps/web/src/app/(app)/fiscal/page.tsx`
- `apps/web/src/app/(app)/fiscal/[id]/page.tsx`
- `apps/web/src/app/(app)/fiscal/configuracao/page.tsx`
- `apps/web/src/features/fiscal/shared.tsx`
- `apps/web/src/features/fiscal/list.tsx`
- `apps/web/src/features/fiscal/detail.tsx`
- `apps/web/src/features/fiscal/settings.tsx`
- `apps/web/src/features/fiscal/sale-section.tsx`
- `apps/web/src/mocks/fiscal/data.ts`
- `apps/web/tests/fiscal/fixtures.ts`
- `apps/web/tests/fiscal/mock.test.ts`
- `apps/web/tests/fiscal/screens.test.tsx`
- `.ai/handoffs/T-0024-codex.md`

Alterados:

- `apps/web/src/config/navigation.ts`
- `apps/web/src/features/sales/detail.tsx`
- `apps/web/src/features/admin/audit-changes.ts`
- `apps/web/tests/admin/audit-changes.test.ts`
- `apps/web/tests/commerce/screens.test.tsx`
- `apps/web/tests/commerce/screens-4b.test.tsx`
- `apps/web/tests/commerce/review-screens.test.tsx`
- `apps/web/tests/commerce/review-053-screens.test.tsx`
- `apps/web/tests/commerce/review-061-screens.test.tsx`
- `apps/web/tests/commerce/reload-screens.test.tsx`

Os seis testes de comércio receberam somente a substituição local da fachada fiscal com `vi.mock`. A fachada de produção `features/fiscal/data.ts`, os contratos, os arquivos de segurança, os componentes primitivos e os E2E foram preservados.

## 3. Decisões de interface e integração

- As três páginas são Server Components `async`, começam com `requireSession()` e renderizam `SessionSync`. Leitura dos guias locais do Next.js: `03-file-conventions/page.md` e `01-directives/use-client.md`.
- Dados de produção são lidos exclusivamente pela fachada existente. Mocks só entram nos arquivos de teste. Nenhuma dependência, requisição à rede externa ou dado real foi introduzido.
- A troca de identidade/unidade/permissões remonta o conteúdo fiscal para remover resultados e formulários da sessão anterior. A escrita considera a unidade da nota/venda ou permissão de rede; uma permissão de escrita só na unidade ativa não habilita ações numa nota de outra unidade.
- Atualizar permanece disponível para leitores, pois apenas repete consultas. Reenviar, Cancelar nota e Emitir nota exigem escrita.
- Reuso de diálogo Radix, campos com rótulos/erros associados, foco de validação, anúncios de carregamento/resultado, bloqueio durante envio e proteção contra cliques duplicados. Formulários usam `method="post"`.
- Configuração aceita vírgula decimal e normaliza para o contrato; campos opcionais vazios viram `null`. Conflito de versão recarrega os dados atuais e pede revisão antes de novo envio.
- Layout com `min-w-0`, colunas adaptáveis, quebra de texto/chaves e rolagem horizontal restrita à região da tabela. A conferência visual em navegador a 768 px não pôde ser executada devido ao bloqueio do servidor local.
- O mock usa `getFiscalStore`, `resetFiscalStore` e `processFiscalQueue` como controles de teste. A emissão automática no pagamento continua sendo responsabilidade do backend; a seção da venda consulta a fila da API.

## 4. Testes e verificações

| Verificação | Resultado final |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado, sem avisos |
| `pnpm --filter @sl/web typecheck` | Aprovado |
| `pnpm --filter @sl/web test` | **1.844 aprovados e 1 falha**, em 93 arquivos; falha de integração descrita abaixo |
| `pnpm exec prettier --check "apps/web/src/**/*.{ts,tsx,css}" "apps/web/tests/**/*.{ts,tsx}"` | Aprovado |
| `git diff --check` | Aprovado |
| `node scripts/scope-guard.mjs --base HEAD` | Todos os arquivos no escopo T-0024 |
| `WEB_PORT=3200 pnpm --filter @sl/web test:e2e` | Servidor não iniciou: `listen EPERM 0.0.0.0:3200` |

Os 20 testes fiscais (15 de componente e 5 do mock) passaram na suíte completa. Cobrem lista/filtros/cursor, selo de simulação, detalhe e tributos, reenvio e atualização da fila, motivo curto recusado/contador/cancelamento, campos obrigatórios e correção da configuração, erros de campo da API, conflito de versão, emissão na venda, emissão desligada, histórico cancelado, permissões de leitura/escrita/rede/unidade, mudança de unidade, recuperação de erro, menu ativo, versão, normalização das alíquotas, venda paga, unicidade, rejeição, configuração atual no reenvio e numeração das substituições. Há também teste dos rótulos fiscais na auditoria.

A única falha da suíte completa é `src/lib/security/session-gate.test.ts > rotas que exigem sessão > cobre todas as pastas do grupo (app)`: o diretório novo `fiscal` ainda não está em `SESSION_ROUTE_SEGMENTS`. O teste foi mantido sem alterações. O log completo da execução final ficou em `/tmp/T-0024-web-tests-final.log`.

## 5. Solicitações ao Claude

1. **Necessário para concluir a integração e deixar a suíte verde:** adicionar `"fiscal",` em `SESSION_ROUTE_SEGMENTS`, no arquivo `apps/web/src/lib/security/session-gate.ts`, entre `financeiro` e `fornecedores`, e executar novamente `pnpm --filter @sl/web test`. O arquivo é reservado ao Claude e proibido pelo escopo T-0024 (`apps/web/src/lib/**`); por isso não foi editado. As páginas novas já validam a sessão por `requireSession()` e não dependem desse cadastro para sua própria validação.
2. Executar os E2E e conferir visualmente lista, detalhe, configuração e seção da venda a 768 px em ambiente que permita iniciar o servidor. Nenhum E2E nem API fictícia de E2E foi criado ou alterado.

Nenhuma dependência ou alteração de backend/contrato solicitada. Alterações deixadas na worktree para revisão e commit pelo Claude.
