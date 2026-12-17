# Vendas e caixa • Entrega de 17/12/2026

A solicitação direta do responsável pelo projeto incluiu web, API, contratos, banco, integrações e testes. Não foi fornecido número de tarefa. O ponto de partida é `09a46d12` e a branch de trabalho é `melhoria/frente-vendas-cca`. As alterações estão locais e sem commit. A implantação e a ativação operacional não foram autorizadas.

- [Relatório, matriz funcional, conferência e reversão](../../docs/vendas-cca/README.md)
- [Arquivos e componentes](../../docs/vendas-cca/arquivos.md)
- [Comandos, resultados e riscos](../../docs/vendas-cca/testes.md)
- [Capturas comparativas](../../docs/vendas-cca/telas/index.html)
- [Limites fiscais e clínicos](../../docs/vendas-cca/integracoes.md)

| Componente | Local em `apps/web/src/features` | Variantes e teste |
| --- | --- | --- |
| Balcão e painel | `sales/desk-*.tsx` | Unidade, perfil, temas, erro, teclado e retorno em `vendas-balcao.spec.ts` |
| Carrinho | `sales/quick-sale*.tsx` | Particular, dependentes, contrato e agenda em `quick-sale*.test.*` |
| Operação financeira | `sales/payment.tsx` e `cash/session.tsx` | Caixa fechado, aberto, troco e retomada em `vendas-balcao-real.spec.ts` e `vendas-balcao.spec.ts` |
| Filas | `applications` e `fiscal` | Revisão, retorno incerto e complementação em `official-records.test.tsx` e `national-screens.test.tsx` |

Na revisão, conferir especialmente as quatro migrações, a proteção de acesso por unidade, a demanda imediata, o recebimento concorrente e a reconciliação das filas. Conferir as dependências registradas no relatório de segurança. O serviço real de RNDS precisa de provisionamento e a decisão de canal fiscal exige validação individual de cada estabelecimento. Manter `SALES_DESK_UNITS` vazio até a autorização do piloto. A volta à interface anterior conserva as migrações. Não rodar rotinas de preparação de testes contra dados operacionais.
