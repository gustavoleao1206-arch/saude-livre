# Revisão da T-0030 (Claude): fornecedores sem AFE e sem licença sanitária

**Parecer: aprovada (23/11/2026, rodada 1).** Mesclada na branch `feature/claude-fornecedores-sem-licenca`, que vai ao `develop` com a API.

Atende ao pedido do proprietário (23/11): "No cadastro de fornecedores pode excluir: Número da AFE, Número da licença sanitária e a validade da licença". A API, a migração, os contratos e os dois E2E dos suprimentos são do Claude (`abbaca8`). Os contratos, feitos como 0.12.1, viraram **0.13.1** na integração com o M07a, que levou a 0.13.0.

## Conferido pelo Claude

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard`) | ✅ 19 arquivos, todos no escopo da T-0030 |
| `pnpm check --e2e` | ✅ contratos 177, web 1.856, API 1.014, OpenAPI em dia, gitleaks e auditoria de dependências |
| E2E com mocks | ✅ 214 de 215 na rodada completa. O que falhou, "axe e responsividade em 1440px dark", esperou o carregamento da aba Apresentações do catálogo, tela fora desta mudança, com a máquina carregada pelos testes do M07. Rodado de novo: 14 de 14 em `e2e/supplies.spec.ts` |
| E2E de ponta a ponta | ✅ 56 de 56, no banco separado `sl_forn_test` |
| Sem resto da licença | ✅ nenhum `license`, `afeNumber` nem `LicenseBadge` nas telas, nos mocks e nos testes |

## Entregue

- **Fornecedor:** o formulário, a lista e o detalhe não têm mais AFE, número da licença nem validade. O filtro e o selo da licença saíram.
- **Pedido de compra:** só trava para fornecedor desativado. O detalhe do pedido deixou de consultar o fornecedor, que só servia ao selo.
- **Recebimento:** sem o aviso de quarentena pela licença. O selo "Quarentena" dos recebimentos antigos continua.
- **Mocks:** acompanham a API, com quatro fornecedores ativos e sem os campos.

## Fica de fora

- O histórico: `StockReceipt.quarantine` e a origem de bloqueio `quarantine` continuam nos contratos, para os recebimentos e bloqueios antigos.
