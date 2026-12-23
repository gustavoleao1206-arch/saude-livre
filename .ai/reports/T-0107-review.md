# T-0107 — parecer de revisão (Claude, 23/12/2026)

**Situação: aprovada para integrar; ligar em produção é decisão do proprietário.** Diff inteiro relido (API, contratos, tela, testes, CI e chave da unidade).
Só dados fictícios. A nota real da clínica não foi aberta nem usada, e o banco de produção não foi acessado.

## Causa

| O que foi relatado | Situação | Evidência |
|---|---|---|
| Dois itens "Sem apresentação" | **Comprovado com nota fictícia:** o catálogo não tinha apresentação ativa daquelas vacinas | Tela anterior, antes de qualquer mudança. Em produção é a causa provável (o T-0098 registrou 29 vacinas sem apresentação): **falta validar no login do proprietário** |
| A lista não traz as vacinas | **Comprovado:** a tela já lia todas as páginas do catálogo. O defeito era não explicar o motivo, nem citar a apresentação desativada com o mesmo código | `stock-receiving.e2e`, "acha pelo GTIN a apresentação que ficaria fora da primeira página" |
| Nenhuma sugestão pelo nome | **Comprovado e corrigido:** a regra pedia metade das palavras do nome comercial somado ao da vacina, e quase nada passava | `receipt-match.test.ts` |
| Quantidade e validade vazias no formulário | **Não reproduzido** no Chrome nem no Firefox, ao abrir, alternar, recarregar e retomar | A tela nova mostra o valor da nota ao lado do campo, diz quando ele está em branco e volta ao da nota num toque |
| Código de barras | **Comprovado e corrigido:** o da caixa e o da unidade de imposto eram tratados como um só, e um código inválido sumia sem aviso | `receipt-match.test.ts` e `stock-receiving.e2e` |

## Os doze testes de aceite

API: `apps/api/test/supplies/stock-receiving.e2e.test.ts`, com PostgreSQL de teste. Tela: `apps/web/tests/stock/receiving-bench*.test.ts(x)`. Navegador:
`apps/web/e2e/recebimento.spec.ts` (Chrome e Firefox, API fictícia) e `recebimento-real.spec.ts` (Chrome, API e banco de teste de verdade).

| # | Esperado | Observado | Evidência |
|---|---|---|---|
| 01 | Dois itens com 20 CX e 21 CX, lotes e validades nos formulários; alternar sem perder | Passou, com nota fictícia de mesmo formato | Tela "01"; navegador "notebook: identifica pelo código…" |
| 02 | Achar a apresentação fora da primeira página, sem abrir a lista | Passou: o GTIN único identifica sozinho e o item ainda pede a conferência | API "acha pelo GTIN…"; tela "02 e 03" |
| 03 | Cadastrar no painel, voltar com o vínculo e reutilizar na próxima nota | Passou na tela e com o banco de verdade: a segunda nota já abriu identificada pelo vínculo | `recebimento-real.spec.ts`; API "a nota seguinte reconhece o código…" |
| 04 | GTIN ausente, inválido, duplicado, inativo e caixa divergente sem vínculo errado | Passou: nada é escolhido, e a tela diz o motivo de cada caso | API "GTIN ausente, inválido e desativado…"; tela "04"; navegador "a caixa de outra vacina…" |
| 05 | 41 doses só com 1 dose por caixa; 2 × 5 × 10 = 100; documento com 100 doses = 100; sem fator, pendente | Passou | API "conversão em doses"; regras "05" |
| 06 | 12 disponíveis, 6 retidas e 2 recusadas: físico +18, disponível +12, bloqueado +6; soma errada e recusa total | Passou, com os saldos lidos do livro do estoque | API "de 20 doses…", "lotes que não somam…", "item recusado por inteiro…"; `recebimento-real.spec.ts` |
| 07 | R$ 510,00 ÷ 50 = R$ 10,20; rateio, centavos, bonificação, divisor zero, preço de venda intacto | Passou: as parcelas fecham no centavo com o custo aceito | API "custo"; regras "07" |
| 08 | Rascunho antigo abre, é corrigido, sai e volta no mesmo item, sem movimento | Passou: zero e campo limpo de propósito voltam como estavam | Tela "08 a 10"; navegador "retoma no mesmo item…" |
| 09 | Reimportar, confirmar duas vezes e perder a resposta: uma entrada só | Passou: um recebimento, um movimento por lote e um título | API "conferência e duplicidade"; `recebimento-real.spec.ts` |
| 10 | Duas unidades, perfis diferentes, sem gravar na errada | Passou: a API recusa; quem não cadastra guarda a pendência | API "cada unidade recebe a própria nota…"; navegador "perfis…" |
| 11 | Entrada manual, insumo, pedido parcial, doação, retenção, recusa, leitor, estorno e integrações como antes | Passou na suíte completa e na tela anterior com a chave desligada | Seção "Testes" e "Antes e depois" |
| 12 | Notebook, tablet e celular; teclado, leitor, foco, lista extensa, falha de rede | Passou em 1366, 820 e 375 px, sem rolagem lateral, com verificação automática de acessibilidade | Navegador "celular", "tablet", "lista extensa" e "retoma…" |

Leitor de código de barras: testado como teclado (o código digitado e Enter). **Não testado com o aparelho.**

## Imagens, só com dados de teste

[Identificação automática](../../docs/estoque-cca/evidencias/recebimento/1-identificacao-automatica.png) ·
[pendência](../../docs/estoque-cca/evidencias/recebimento/2-pendencia.png) ·
[cadastro no painel](../../docs/estoque-cca/evidencias/recebimento/3-cadastro-no-painel.png) ·
[revisão final](../../docs/estoque-cca/evidencias/recebimento/4-revisao-final.png) ·
[comprovante](../../docs/estoque-cca/evidencias/recebimento/5-comprovante.png) ·
[lista no celular](../../docs/estoque-cca/evidencias/recebimento/6-celular-lista.png) ·
[item no celular](../../docs/estoque-cca/evidencias/recebimento/7-celular-item.png) ·
[caixa diferente da nota](../../docs/estoque-cca/evidencias/recebimento/8-caixa-difere.png)

## Antes e depois da migração

Banco de teste voltado à versão anterior, com entradas, recusa, vínculos, lotes, movimentos e uma conferência aberta já gravados. A migração entrou em cerca de
4 segundos. As **210 tabelas (612 linhas) ficaram idênticas**, comparadas linha a linha pelo conteúdo, e nenhuma coluna nova foi preenchida.

## Revisão

| Frente | Achado |
|---|---|
| Rede e unidade | Tudo dentro de `TenantDb.run`, no tenant da sessão. Não há tabela nem rota nova. A conferência só vale na unidade dela |
| Permissões | As mesmas: `stock.receive`, `stock.catalog.manage` para cadastrar e `stock.costs.read` para ver custo. O `sl_app` só pode atualizar as três colunas novas do vínculo |
| Livro do estoque | Continua só com INSERT. A recusa total não cria lote nem movimento |
| Concorrência | A linha da conferência é travada na confirmação. A nota repetida é verificada antes da versão, para a resposta perdida não virar um conflito falso |
| Custo | Só aritmética inteira. As parcelas arredondadas fecham com o total aceito |
| Texto da nota | Só sugere, e aparece como texto. O volume e a sigla "CX" nunca viram doses |
| Dados pessoais | Nenhum. Fornecedor, GTIN e lote não vão para log nem para a URL |
| Acessibilidade | Nenhuma janela por cima. O foco volta ao item, as pendências levam ao campo e os avisos são anunciados |

**Corrigido durante a revisão:** o valor da nota com quatro casas quebrava ao abrir com a API de verdade; "Confirmar entrada" ficava trancado depois de uma resposta
perdida; a ajuda da validade alargava a página no celular; dados de teste parecidos demais com os do exemplo real.

## Testes

Neste computador, em 23/12/2026:

| Verificação | Resultado |
|---|---|
| Contratos | 59 arquivos, 763 testes, passou |
| API, recebimento (`stock-receiving.e2e`) | 23 testes, passou |
| API, estoque e compras (`test/supplies`) e eliminação da rede | passou |
| Site, estoque (`tests/stock`) | 54 arquivos, 763 testes, passou (antes da mudança: 52 e 726) |
| Site, compras, catálogo, gestão e `src` | 79 arquivos, 1.211 testes, passou |
| Navegador, `recebimento.spec.ts` | 7 cenários em cada navegador, no Chrome e no Firefox, passou |
| Navegador com API e PostgreSQL de teste (`fullstack-receiving`) | passou |
| Tela anterior, com a chave desligada: conferência, central, transferências, pendências, compras, insumos e entradas fiscais | passou |
| Tipos, lint, formatação e montagem de produção do site | passou |
| Memória da montagem, sem os testes, como na imagem | passa com 1.750 MB e falha com 1.700 (a versão atual passa com 1.800 e falha com 1.700) |

**CI da branch:** ver o fim deste parecer.

**HawkScan (varredura de segurança):** não executado, por falta da chave `HAWK_API_KEY` neste computador.

## Fora desta entrega

- **Defeito antigo no Estoque:** `packages/contracts/src/stock-center.ts` declara o lucro previsto sem aceitar negativo, e a API o devolve com sinal. Um lucro previsto
  negativo pode derrubar a tela. Visto na leitura do código, não reproduzido na API.
- **PDF e foto:** continuam trazendo só a chave da nota. Os itens vêm do XML.
- **Quantas doses vêm na caixa** continua no cadastro da apresentação. A nota não traz esse número.

## CI da branch

Rodada 51372765962, no commit `270478bd`: **os oito jobs passaram**, em 36 minutos.

| Job | Resultado |
|---|---|
| Testes da API, partes 1 e 2 | 230 arquivos, 2.817 testes, passou (45 pulados, como já era) |
| Testes do site e dos contratos, tipos e lint | 278 arquivos com 4.778 testes e 59 com 763, passou |
| Navegador, com a API fictícia | 532 cenários, passou (170 pulados) |
| Navegador, com API e banco de verdade; Vendas e caixa; segredos | passou |
| Telas novas | passou em 35 min 31 s, com limite de 45. Recebimento: 14 cenários no Chrome e no Firefox e 20 com API e PostgreSQL de teste |

**Neste computador, a API inteira não fechou limpa:** 15 falhas em quatro arquivos, com a máquina sobrecarregada por outras duas sessões. Repetidos sozinhos, três
arquivos passaram inteiros. No quarto (`isolation.e2e`), a varredura (c) passou outra vez dos 120 segundos e atrapalhou a contagem da seguinte (d). Os quatro passaram na CI, e
o isolamento passou nos 10 testes.
