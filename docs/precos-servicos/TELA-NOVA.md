# Preços e serviços — tela nova (ADR-0062, T-0099)

## Como ligar

A tela nova entra desligada. Ela liga por unidade, com a variável do web `PRICES_REDESIGN_UNITS` (no Coolify, sem segredo):

- os ids das unidades separados por vírgulas, para ligar só nelas;
- `*`, para todas;
- vazia ou ausente, para continuar com a tela anterior.

Só o web lê a variável. As duas telas gravam nas mesmas rotas e mostram os mesmos preços: ligar ou desligar não mexe em dado nenhum. Não há
migração.

## O que conferir depois de ligar (5 minutos)

1. Abrir `Comercial › Vendas › Preços e serviços` com o menu aberto. A tabela mostra pelo menos 8 itens, cada um numa linha, com o valor
   inteiro, com os centavos e sem quebrar, e as ações "Histórico" e "Novo preço".
2. Digitar "meningo" na busca: aparecem as meningocócicas. Digitar "triplice": aparece a tríplice com acento.
3. Clicar em "Histórico" de um item: o painel abre à direita com o preço vigente em destaque. Fechar com Esc: a lista continua no mesmo ponto.
4. Clicar em "Novo preço" de um item, digitar um valor e **Cancelar**: nada muda. (Só confirme um preço novo se for de verdade.)
5. Trocar de unidade no topo do menu: a lista, a contagem e o nome da unidade mudam juntos.
6. No celular: cada item vira um cartão com o preço e os dois botões.

## Capturas

`capturas/antes-*.png` mostram a tela anterior; `capturas/depois-*.png`, a tela nova, com a mesma massa sintética e as mesmas larguras
(1300 × 950 com o menu aberto e 390 × 844), além de 1366 × 768, 1024 × 768, histórico, preço novo, Serviços e Alçadas. Nenhum valor das
capturas é preço real.

## Voltar atrás

Tirar o id da unidade da variável (ou esvaziá-la) e reiniciar o web. A tela anterior volta com os mesmos dados.
