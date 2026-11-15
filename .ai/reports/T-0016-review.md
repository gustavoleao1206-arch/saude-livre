# Revisão da T-0016 (Claude): telas e mock das decisões 20 a 27 da 4a

**Parecer: aprovada na rodada 1 (14/11/2026), com um ajuste do Claude no E2E.**

## Conferido pelo Claude

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard --files`, 17 arquivos) | ✅ todos no escopo da T-0016; fachadas, `lib/**`, `test/**`, `e2e/support/**` e os `*-real` intactos |
| Lint, tipos, prettier | ✅ |
| Vitest | ✅ 1.486 de 1.486 em 76 arquivos |
| E2E com mocks e axe (fora do sandbox, porta 3212, build de produção) | ⚠️ na 1ª rodada, 2 falhas: "Gerente consulta…" (defeito do teste) e "fecha às cegas" (sob carga, não se repetiu). Depois do ajuste: ✅ 13 de 13, duas vezes |

## Ajuste do Claude

No cenário "Gerente consulta cancelamentos e diferenças", o teste trocava o perfil para Gerente e clicava em "Aprovações" na subnavegação. Esse link só existe para quem aprova, e a tela ainda estava com a sessão do Caixa. Agora o teste abre `/vendas/aprovacoes` direto, como fazem os outros cenários.

## Leitura dirigida

- **Conferência:**
  - "Sangrias a receber e suprimentos a entregar", com **Entregar** (o valor pedido) e **Recusar** (R$ 0,00, motivo obrigatório);
  - quem pediu não confirma;
  - sessão em uso sem esperado nem relatório.
- **Fechamento forçado:** às cegas (contado e justificativa antes de ver o esperado); a resposta `cash.session_active` é tratada.
- **Operador:** o suprimento vira pedido ("aguardando entrega", entregue ou recusado) e `cash.supply_pending` é mostrado no fechamento.
- **Aprovações:** o `detail` de `sale.self_approval` aparece (quem recebeu; quem aprovou o cancelamento).
- **Mock igual à API:**
  - sigilo do esperado, elegibilidade de 2 h pelo relógio do mock e suprimento pendente;
  - decisões 22 e 23, teto de despesas e comprovante repetido, tetos da configuração;
  - recibo com dependente; 24/12 e 31/12.
- **E2E novo de fechamento forçado:** usa a API fictícia no processo do teste, com `page.route`, para controlar o relógio sem mexer em `e2e/support`. É aceitável, e fica isolado ao próprio teste.
