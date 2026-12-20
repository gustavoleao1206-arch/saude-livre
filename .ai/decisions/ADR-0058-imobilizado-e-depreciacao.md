# ADR-0058 — Imobilizado e depreciação

- **Situação:** aceita para construção. O proprietário autorizou a etapa 6 do Lucro Real em 19/12/2026 ("Etapa 8 e depois a 6"). Publicar
  ainda pede backup e novo OK.
- **Apoia-se em:** ADR-0056 (diário a partir dos fatos e fechamento), ADR-0052 (compras na Matriz e envio à Filial) e ADR-0045 (cadeia de
  frio).

## 1. O problema

A câmara fria comprada por R$ 18.000,00 não é despesa do mês: vira patrimônio e entra no resultado aos poucos, pela depreciação. Hoje o
plano de contas tem a conta Imobilizado, mas não existe cadastro dos bens, depreciação, transferência para a Filial nem baixa.

## 2. As regras da lei

| Regra | Fonte |
|---|---|
| Bem com vida útil acima de um ano vai para o ativo. Até R$ 1.200,00 por unidade, ou com vida de até um ano, pode ir direto para despesa, salvo quando a atividade exige um conjunto desses bens | RIR/2018, art. 313; IN RFB 1.700/2017, art. 120 |
| A depreciação conta a partir de quando o bem é instalado, posto em serviço ou fica em condições de produzir, e não passa do custo | RIR/2018, art. 317, §§ 2º e 3º; IN, art. 121 |
| Quota pela taxa anual sobre o custo, em quotas mensais, sem ajuste da taxa pelo dia de entrada ou de saída no mês | RIR/2018, art. 319; IN, art. 123, § 2º |
| A vida útil de referência é a do Anexo III da IN. Outra taxa pede prova | RIR/2018, art. 320; IN, art. 124 |
| Bem comprado usado: o maior entre a metade da vida do bem novo e o que resta da vida dele | RIR/2018, art. 322 |
| Terreno, obra de arte e antiguidade não depreciam | RIR/2018, art. 318 |
| Na venda ou na perda, o resultado é o valor da venda menos o valor contábil (custo menos a depreciação acumulada) | Decreto-Lei 1.598/1977, art. 31 |
| O crédito de CBS e IBS do bem de capital é integral e imediato | LC 214/2025, art. 108 |

O crédito da compra já entra pela tela Créditos de CBS e IBS (ADR-0054) e pela apuração (ADR-0057). Não é dividido em parcelas.

## 3. O cadastro

1. **Um cadastro por bem**, com número próprio da rede (0001, 0002…): descrição, tipo, uso, unidade, custo, data da compra, data em que
   entrou em uso, vida útil, e, se houver, fabricante, modelo, número de série e o equipamento da cadeia de frio correspondente.
2. **De onde vem:**
   - **Compra no Contas a pagar:** o bem aponta a conta (com todas as parcelas dela). A conta numa categoria ligada ao Imobilizado já
     lança o custo no ativo; o cadastro só diz quais bens são aqueles. Uma conta pode virar vários bens, e a soma não passa do valor dela.
   - **Já era da empresa:** sem conta a pagar no CRM. O custo e a depreciação até o início do Contábil entram em "Saldos de implantação".
3. **Categoria de sistema "Compra de imobilizado"**, já ligada à conta Imobilizado. Outras categorias ligadas à mesma conta também valem.
   Ela só se usa no Contas a pagar: na despesa do caixa e no ajuste de uma baixa, a compra não teria conta para ligar ao bem.
   O bem é cadastrado no CNPJ da compra e, se foi para a Filial, muda de unidade depois (§5).
   O grupo do Ativo não circulante não aceita conta criada pela rede: numa conta própria, o custo ficaria sem bem e sem depreciação.
4. **Compras a cadastrar:** a tela lista as contas de imobilizado cujo valor ainda não virou bem, e o fechamento do mês avisa. Avisa também
   quando os bens passam do valor da compra (conta cancelada, de outra categoria ou menor) e quando uma despesa do caixa caiu no
   Imobilizado por um vínculo feito depois. O valor da compra segue a conta que está no diário: trocar o vínculo não muda mês fechado.
5. **Tipo do bem** sugere a vida útil (Anexo III) e o uso. A pessoa pode mudar a vida; mais rápida que a da Receita, a tela avisa.

| Tipo | Anexo III | Vida | Uso sugerido |
|---|---|---|---|
| Câmara fria e refrigerador | 8418 | 10 anos | vacinação |
| Gerador e nobreak | 8502 e 8504 | 10 anos | vacinação |
| Equipamento de saúde | 9018 e 9025 | 10 anos | vacinação |
| Ar-condicionado | 8415 | 10 anos | administrativo |
| Móveis | 9402 e 9403 | 10 anos | administrativo |
| Computador | 8471 | 5 anos | administrativo |
| Telefonia e rede | 8517 | 5 anos | administrativo |
| Automóvel | 8703 | 5 anos | administrativo |
| Motocicleta | 8711 | 4 anos | administrativo |
| Instalações | Instalações | 10 anos | administrativo |
| Outro | — | a pessoa informa | administrativo |

## 4. A depreciação

1. **Linear, por mês inteiro**, do mês em que o bem entrou em uso até o mês da baixa, incluídos os dois, ou até completar a vida útil. A
   quota é a diferença entre o acumulado do mês e o do mês anterior, com o acumulado arredondado: a soma fecha no custo, ao centavo.
2. **Não há processamento mensal.** A depreciação é mais um fato do diário (ADR-0056 §2): o mês aberto é calculado e o fechamento grava.
   Nada para esquecer de rodar.
3. **Um lançamento por CNPJ e mês**, com uma linha por unidade e uso. O detalhe de cada bem fica no mapa.
4. **Uso na vacinação** vai para "Depreciação dos equipamentos da vacinação", no custo dos serviços; **uso administrativo**, para
   "Depreciação", nas despesas.
5. **Corrigir** o custo, a data de uso, a vida ou o uso recalcula o bem. O que já foi gravado em mês fechado não muda: a diferença entra
   no primeiro mês aberto, como em todo o Contábil.

## 5. Mudança de unidade

Toda compra é da Matriz, e o equipamento da Filial sai de lá. A mudança guarda a data e a unidade nova:

- **No mesmo CNPJ:** muda só a unidade da depreciação.
- **Entre CNPJs da mesma empresa:** a origem baixa o custo e a depreciação acumulada contra "Transferências entre unidades", e o destino
  recebe os dois pelo mesmo valor. Na visão da empresa a soma é zero. A quota do mês da mudança fica no destino.
- **Entre empresas de raízes diferentes:** recusada. Aí é venda.

A NF-e de transferência do bem é emitida fora do CRM, como a das vacinas (ADR-0054).

## 6. Baixa

- **Motivos:** venda, descarte, perda ou roubo. Pede a data e a explicação.
- **Lançamento:** tira o custo e a depreciação acumulada; o valor contábil vai para "Resultado na venda e na baixa de imobilizado".
- **Venda:** o valor entra por uma conta a receber na categoria de sistema "Venda de imobilizado", ligada à mesma conta. A diferença entre
  os dois é o ganho ou a perda, sem conta de cálculo à parte. A tela lembra de lançar a conta a receber.
  A venda paga na hora também pode entrar como receita extra do caixa, na mesma categoria.
- **Desfazer a baixa** e **excluir um cadastro errado** pedem o motivo. A baixa desfeita, com os dois motivos, e o cadastro excluído
  continuam no histórico. Desfeita a baixa, a depreciação dos meses desde ela é recalculada.

## 7. Contas novas no plano

"Depreciação acumulada" (redutora, no ativo não circulante), "Depreciação dos equipamentos da vacinação" (custo), "Depreciação" (despesa) e
"Resultado na venda e na baixa de imobilizado" (outras receitas). O código é o próximo livre do grupo.

## 8. Tela, arquivo e acessos

- `/contabil/imobilizado`: total do custo, da depreciação e do valor contábil; compras a cadastrar; a lista com filtros; a ficha do bem, com
  a depreciação ano a ano, as mudanças de unidade e o histórico. A lista mostra os bens que ainda são da empresa no fim do mês e os baixados
  no próprio mês, porque a quota deles está na DRE: eles somam só na depreciação do mês. Os outros baixados têm filtro próprio.
- **Mapa do imobilizado** em CSV e Excel, por mês: custo, depreciação anterior, do mês e acumulada, e valor contábil de cada bem. Os baixados no
  mês também saem.
- **Painel gerencial:** a compra de imobilizado sai das despesas, e entram a depreciação e o valor contábil dos bens baixados. Vale para toda
  categoria ligada a uma conta do ativo, do passivo ou do patrimônio. Assim o resultado do painel é o da DRE.
- Ver: `accounting.read`. Mudar: `accounting.manage`. Arquivo: `fiscal.export`. Todas de rede: o Gerente não vê.

## 9. Para o contador conferir

1. A vida útil de cada tipo. Valor residual e vida útil econômica diferente da fiscal (CPC 27) não são tratados: a conta é a fiscal.
2. A divisão da depreciação entre custo e despesa.
3. Bens que a empresa já tinha: o custo, a data de uso e a depreciação até o início.
4. Benfeitoria em imóvel alugado: a amortização segue o prazo do contrato de aluguel, e a vida útil deve ser informada à mão.
5. Programa de computador é intangível: por enquanto, fica em Sistemas e assinaturas.
6. CBS, IBS e ICMS na venda ou na transferência de um bem usado.
7. O custo do bem é o valor da conta a pagar. A parte recuperável da CBS e do IBS já volta pela apuração, em "CBS e IBS recuperados nas
   compras", e não reduz o custo do bem.

## 10. Limites conhecidos

1. A data da compra do bem pode ser anterior ao mês da conta a pagar dele: a depreciação começa antes de o custo entrar no ativo. A tela
   sugere a data da conta.
2. A mudança de unidade não se apaga. Registrada com uma data posterior à real, a saída é cancelar o cadastro e refazer o bem.
3. O painel gerencial usa o vínculo de hoje entre a categoria e a conta. A DRE de um mês fechado guarda o da época.
4. Rede suspensa durante a migração recebe as contas e as categorias novas quando é reativada.

## 11. Fora desta etapa

Depreciação acelerada, reavaliação e redução ao valor recuperável, seguro e garantia do bem, etiqueta com código de barras, baixa parcial de
um bem e inventário físico do patrimônio.
