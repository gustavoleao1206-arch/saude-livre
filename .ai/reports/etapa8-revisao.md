# Etapa 8 do Lucro Real (Apuração de CBS e IBS e retenções): revisão independente

_19/12/2026. Um revisor independente leu o código de `bb6c2005..ea2bec19`, sem rodar testes nem usar o banco. Achou 12 itens. O Claude
conferiu cada um no código antes de corrigir (`b5d4e2ed`) e escreveu teste para os que mudam comportamento. A regra está no ADR-0057._

O revisor não encontrou partida que não feche, mês fechado que mude sozinho nem dado de uma rede aparecendo em outra.

## 1. Achados e correções

| # | Achado | Correção |
|---|---|---|
| 1 | O número do documento não podia mais ser informado depois da baixa. Isso travava a pendência "despesa sem documento" do fechamento contábil (defeito que a etapa traria) | O documento que falta pode ser informado depois da baixa, uma vez. O que já existe não muda |
| 2 | Reabrir a apuração com a conta paga, estornar a baixa e fechar de novo deixava duas contas em aberto para o mesmo imposto | Fechar também cancela a conta sem baixa do fechamento reaberto. Conta paga em parte impede |
| 3 | A categoria "CBS e IBS da apuração" não nasceria nas redes que já existem, e o primeiro fechamento falharia | A migração cria a categoria. Confirmado no ensaio, com dados da versão do ar |
| 4 | O painel gerencial contava a guia dos tributos retidos como despesa, além da conta do fornecedor, que já entra pelo bruto | A guia saiu das despesas do painel |
| 5 | A DRE dizia que o CRM não calcula a apuração, e a categoria da apuração podia ser escolhida à mão, o que deduziria o imposto duas vezes | Texto corrigido. A categoria não aparece nas telas, e a API recusa |
| 6 | A conta da apuração não entrava no aviso de contas a aprovar | Entra, e a conta de nota recebida também |
| 7 | O preenchimento do mês dos créditos pulava a rede suspensa, e a migração poderia falhar nela | Alcança a rede suspensa. A rede em encerramento não muda |
| 8 | Fechar depois da data da estimativa criava a conta já vencida | Nesse caso vale o vencimento do saldo |
| 9 | Confirmar créditos em lote e fechar a apuração pegavam as travas em ordens diferentes, com risco de um bloquear o outro | Mesma ordem nos dois: primeiro a apuração, depois o crédito |
| 10 | A tela dizia que havia conta a pagar quando o que já foi pago cobria o imposto | Mensagem própria para esse caso |
| 11 | A API fictícia não seguia duas dessas regras | Alinhada |
| 12 | Um teste conferia o código de recusa errado | Corrigido |

O item 9 não tem teste próprio: a corrida é difícil de repetir. A ordem foi conferida no código.

## 2. Achado pelos testes

- **Um teste de navegador do Estoque falhava** (`stock.spec.ts`): procurava o menu com a estrutura antiga. A falha era do teste, e não da
  tela.

## 3. Limites conhecidos

- **Vacina e aplicação separadas** ficaram só como comparação do imposto. O CRM não emite NF-e de mercadoria, e falta confirmar o ICMS
  (ADR-0057 §7).
- **Conta de nota de serviço que nasceu pelo líquido antes desta versão:** a parte retida não está na despesa (ADR-0057 §9.9).
- **"Tributos retidos" já ligada à mão a uma conta de despesa** continua como a pessoa deixou. Nesse caso, a guia e a conta bruta entram as
  duas na DRE. Conferir em Plano de contas, na aba Vínculos.
- **Nota cancelada depois do fechamento do mês:** o estorno do crédito entra no primeiro mês aberto.
- **Antecipação paga em 2026 e dose aplicada em 2027:** o abatimento usa a alíquota de 2026, que foi dispensada (ADR-0057 §9.2).

## 4. Conferido e correto, pelo revisor

- **Lançamentos:** fecham em zero, e a diferença entre Filial e Matriz passa por Transferências entre unidades.
- **Fechamento:** ordem dos meses, travas, recusa quando o saldo mudou e repetição do pedido sem conta em dobro.
- **Vencimentos** do Ato Conjunto RFB/CGIBS 15 e o limite das retenções na baixa.
- **Segurança:** permissões só de rede, RLS forçada, permissões de escrita por coluna e auditoria. Os arquivos neutralizam fórmula.

O revisor não cobriu o desempenho, medido depois (seção 5).

## 5. Testes e ensaio

- **API:** 2.313 testes passaram e 37 foram pulados. **Telas:** 4.099 de 4.099.
- **Navegador, com a API fictícia:** 396 testes passaram, 43 foram pulados e um esgotou o tempo (correção da leitura de
  temperatura, no Estoque, que a etapa não mexe). O arquivo desse teste, repetido inteiro, passou (96 de 96).
- **Desempenho** (25 mil vendas, um ano aberto): apuração, comparação e retenções em menos de 50 ms; DRE do mês em 0,7 s; fechamento com as
  pendências em 3,4 s. As três telas novas entraram na medição depois da revisão.
- **Ensaio das migrações:** sete conjuntos de dados gerados pela versão que está no ar (`503b6771`) receberam as duas migrações. Contábil,
  Financeiro, estoque, créditos e acertos entre empresas bateram com os módulos de origem, e a categoria nova apareceu em todos.
