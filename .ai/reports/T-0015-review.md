# Revisão da T-0015 (Claude): telas e mock da revisão independente da 4a

**Parecer: aprovada na rodada 1 (14/11/2026).**

## Conferido pelo Claude

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard --files`, 18 arquivos) | ✅ todos no escopo da T-0015; fachadas, `lib/**`, `test/**`, `e2e/support/**` e os `*-real` intactos |
| Lint, tipos, prettier | ✅ |
| Vitest | ✅ 1.444 de 1.444 em 74 arquivos |
| E2E com mocks e axe (fora do sandbox, porta 3212, build de produção) | ✅ 12 de 12, com `/vendas/relatorios` no axe e na responsividade |

## Leitura dirigida

- **Resumo de vendas** (`/vendas/relatorios`, `features/sales/reports.tsx`):
  - página com `requireSession()` e `SessionSync`;
  - período limitado a 366 dias;
  - agrupamentos de quem confere só com `sales.approve`;
  - "Devolvido" e "Líquido" no recebido;
  - diferença com sinal e o texto "falta"/"sobra" (não só a cor);
  - tabela com caption e região focável.
- **Recibos:** botão só com `sales.write`; o pagamento corrigido mostra "Recibo anulado pela correção".
- **Sangria e suprimento:** a nota segue o contrato (obrigatória).
- **Aprovação:** `sale.price_changed` mostra a mensagem própria e só deixa rejeitar, como o conflito de versão.
- **Mock:** resumo, situação do pagamento, alçada em centavos, parcela mínima, recebido ≤ enviado, cofre com sangria pendente e recontagem iguais à API.

Observação: o período usa o campo de data nativo, e não o `date-picker` do design system pedido na T-0012-r2 para as vigências. É aceitável aqui (filtro de consulta, sem fuso nas datas), mas fica anotado para a homologação.
