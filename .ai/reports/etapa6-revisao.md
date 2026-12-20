# Etapa 6 do Lucro Real (Imobilizado e depreciação): revisão independente

_19/12/2026. Um revisor independente leu o código da etapa, sem rodar testes nem usar o banco. Achou 17 itens: 2 altos, 3 médios e 12
baixos. O Claude conferiu cada um no código antes de corrigir. A regra está no ADR-0058._

O revisor conferiu que os lançamentos fecham em zero por CNPJ, que a soma das quotas fecha no custo e que mês fechado não muda sozinho.

## 1. Achados e correções

| # | Gravidade | Achado | Correção |
|---|---|---|---|
| 1 | Alta | Nenhuma categoria podia ser ligada à conta Imobilizado, e a sugestão do próprio CRM falhava | A conta aceita vínculo, com teste |
| 2 | Alta | O painel gerencial contava a compra inteira como despesa e a venda inteira como receita | O painel deixa de fora as contas do ativo, do passivo e do patrimônio, e soma a depreciação e a baixa. Um teste compara com a DRE |
| 3 | Média | Trocar o vínculo da categoria fazia a compra de um mês já fechado sumir ou aparecer na lista a cadastrar | Vale a conta que está no diário |
| 4 | Média | Despesa do caixa ou conta própria no grupo podia deixar um custo no ativo sem bem e sem depreciação | O caixa e o ajuste de baixa recusam a categoria ligada ao Imobilizado. O grupo não aceita conta própria. O fechamento avisa o que entrou por vínculo feito depois |
| 5 | Média | Rede suspensa durante a migração ficava sem as contas e as categorias novas | A reativação cria as duas |
| 6 | Baixa | O motivo de desfazer a baixa se perdia | Tabela própria, só de inclusão. A ficha mostra a baixa desfeita e os dois motivos |
| 7 | Baixa | O aviso do fechamento dizia "falta cadastrar" quando os bens passavam do valor da compra | Aviso próprio, na tela do fechamento e na ficha |
| 8 | Baixa | A depreciação do mês na lista era menor que a da DRE no mês de uma baixa | O bem baixado no mês aparece e soma na quota |
| 9 | Baixa | Aumentar o custo não repetia a conferência com a compra | Repete |
| 10 | Baixa | Cadastrar um bem e mudar a competência da conta ao mesmo tempo podia travar um ao outro | Mesma ordem nos dois: primeiro a conta, depois o Contábil |
| 11 | Baixa | "Já era da empresa" aceitava, sem aviso, compra posterior ao início do Contábil | Avisa, sem impedir |
| 12 | Baixa | A data da compra do bem pode ser anterior ao mês da conta | Limite registrado (ADR-0058 §10) |
| 13 | Baixa | Mudança de unidade com a data errada não se apaga | Limite registrado: cancelar o cadastro e refazer |
| 14 | Baixa | Rede com categoria própria de mesmo nome ficava sem a de sistema | A de sistema nasce com "(sistema)" no nome |
| 15 | Baixa | Depois de um conflito de versão, a ficha voltava para uma versão antiga | Relê da API e mostra o erro se a leitura falhar |
| 16 | Baixa | O texto de desfazer a baixa era impreciso | Corrigido |
| 17 | Baixa | A API fictícia diferia da real em duas regras | Alinhada |

O item 10 não tem teste próprio: a corrida é difícil de repetir. A ordem foi conferida no código.

## 2. Achados pelos testes, depois da revisão

- **O painel gerencial ficou lento.** As visões do Contábil dentro da consulta do painel impediam o banco de dividi-la entre processos. Com
  um ano de dados, o painel da rede passou de 0,31 s para 0,57 s, acima da meta de 0,5 s. As categorias de balanço e a depreciação agora
  são lidas antes, em consultas pequenas: 0,39 s.
- **O Contábil também ficaria lento com a base maior.** A consulta passou do custo em que o PostgreSQL compila antes de rodar (JIT), o que
  somava cerca de 0,5 s. A compilação fica desligada nessas leituras. A conferência do fechamento caiu de 3,3 s para 2,4 s.
- **Um teste antigo de "Receita extra" no caixa falhava:** a categoria "Venda de imobilizado" também serve a ela. A regra está no ADR-0058 §6.

## 3. Para saber antes de publicar

- **O painel gerencial muda de número.** As categorias ligadas a contas do ativo, do passivo ou do patrimônio saem das receitas e das
  despesas, em todos os períodos.
- **A compra de imobilizado só entra pelo Contas a pagar**, e no CNPJ da compra. O bem vai para a Filial por "Mudar de unidade", e a NF-e
  de transferência dele é emitida fora do CRM.
- **Conta própria no Ativo não circulante.** A versão no ar ainda deixa criar. Se a rede já criou alguma, ela continua, mas sem bem e sem
  depreciação. Conferir em Plano de contas antes de publicar.

## 4. Testes e ensaio

- **API:** 2.334 testes passaram, 38 foram pulados e 2 falharam por conta desatualizada no próprio teste de eliminação da rede. Corrigidos,
  o arquivo inteiro passou (22 de 22). Os testes do painel e do Contábil foram repetidos depois do ajuste de desempenho (47 de 47).
- **Telas:** 4.123 de 4.123.
- **Navegador, com a API fictícia:** 398 testes passaram, 43 foram pulados e nenhum falhou.
- **Desempenho** (25 mil vendas, um ano aberto, 200 bens): 14 de 14 medições na meta. Imobilizado do mês em 18 ms; DRE do mês em 0,7 s.
- **Ensaio da migração:** sete conjuntos de dados gerados pela versão que está no ar (`503b6771`) receberam as migrações das etapas 8 e 6.
  Depois entraram quatro bens em cada um, dois com baixa. As contas e as categorias novas apareceram em todos, e o Contábil fechou em zero e
  bateu com os módulos de origem.
