# T-0042 — Cartão CNPJ e endereço da unidade

## Entrega

Cartão da Receita no painel de edição do CNPJ, com consulta pela fachada existente, estados de espera/sucesso/erro, fonte e diferenças de nomes. Endereço opcional na criação e edição da unidade, cópia explícita do endereço do CNPJ e resumo na lista e no painel de detalhe/edição.

## Arquivos

- `apps/web/src/features/admin/organization.tsx`: integração do cartão, diferenças dos nomes junto aos campos, atualização das listas, campos de endereço, cópia e resumo da unidade.
- `apps/web/src/features/admin/components/receita-card.tsx`: seção do cartão, permissão de rede, consulta e mensagens acessíveis.
- `apps/web/src/features/admin/components/organization-address.ts`: apresentação compartilhada do endereço e do estado vazio.
- `apps/web/src/mocks/admin/data.ts`: `refreshLegalEntityFromReceita`, regras do provedor simulado, verificação de permissão e evento de auditoria.
- `apps/web/src/mocks/admin/store.ts`: endereço fictício em uma unidade; as outras permanecem sem endereço.
- `apps/web/tests/admin/organization.test.tsx`: 22 testes novos, incluindo seis cenários com axe.
- `.ai/handoffs/T-0042-codex.md`: este relatório.

`audit-changes.ts` já contém os cinco rótulos solicitados. Foi mantido e coberto por teste de regressão.

## Decisões de interface

- A consulta é independente do botão Salvar. Não fecha o painel nem sobrescreve os nomes do cadastro ou o formulário em edição. As diferenças aparecem como ajuda associada aos respectivos campos: “Na Receita: …”.
- Cartão completo com endereço, CNAEs formatados, situação/data, abertura, natureza jurídica, porte, data/hora da consulta e fonte. Dados ausentes recebem texto explícito; datas civis usam UTC para evitar recuo de um dia.
- Fonte simulada traz o aviso textual “Consulta simulada: sem valor oficial.”. O botão depende de `session.networkPermissions`; a espera e a conclusão são anunciadas por `aria-live`.
- Os erros usam a mensagem do catálogo e informam que o cadastro não mudou. Apenas indisponibilidade oferece “Tentar de novo”; o cartão anterior permanece visível.
- Os cinco campos de endereço são identificados como opcionais, usam os esquemas existentes e recebem os erros de campo da API. CEP é exibido com hífen e normalizado pelo contrato no envio. Apagar os campos grava nulo.
- “Usar o endereço do CNPJ” aparece conforme o CNPJ selecionado. Preenche os cinco campos somente ao clicar; cidade e UF são preenchidas apenas se vazias. Há orientação para conferir e editar o resultado antes de salvar.
- A lista e o painel de edição/detalhe mostram um resumo textual do endereço; na ausência dos cinco campos, “Endereço não informado”.
- Sem mudanças no relatório genérico, fachada real, contratos, dependências ou E2E. Sem acesso à rede e sem commits.

## Validação executada

- `pnpm --filter @sl/web lint`: aprovado.
- `pnpm --filter @sl/web typecheck`: aprovado após corrigir duas opções inválidas de tipagem nos testes.
- `pnpm --filter @sl/web test tests/admin/organization.test.tsx`: 22 testes aprovados.
- `pnpm --filter @sl/web test`: 112 arquivos e 2.244 testes aprovados.
- Axe: sem violações estruturais na lista, CNPJ sem consulta, CNPJ simulado, falha de consulta, criação e edição de unidade. Contraste desativado somente no axe/JSDOM, que não calcula layout/contraste; foram mantidos os tokens existentes, e a suíte de contraste existente passou na execução completa. Não houve inspeção visual em navegador.
- E2E não executados: o prompt reserva `e2e/**` ao Claude.
- Scope guard executado com a lista explícita dos sete arquivos acima e a política T-0042: aprovado. Essa verificação valida os caminhos informados, não substitui um diff completo do Git.

## Solicitações ao Claude

- Conferir/restaurar os metadados da worktree antes da revisão por diff e do commit. O `git status --short` inicial estava limpo; na conferência final, Git passou a responder `fatal: not a git repository: (null)`. O arquivo `.git` aponta para `/Users/luisamorim/Desktop/PROJETOS LEAO AMORIM TECNOLOGIA/saude-livre-crm/.git/worktrees/codex-T-0042`, que deixou de existir durante a tarefa. Nenhum metadado Git foi alterado pelo Codex. Os arquivos da entrega permanecem na worktree.
- Executar a validação E2E sob responsabilidade do Claude, incluindo a rota de refresh no servidor fictício dos E2E, se necessária.
