# ADR-0055 — Pacotes: a receita nasce na dose aplicada, e o que foi pago antes é adiantamento

- **Situação:** aceita. O proprietário autorizou a etapa 4 do Lucro Real em 19/12/2026 ("Pode começar"). No ar desde as 13h41 do mesmo dia (publicação 128), com as telas validadas pelo proprietário.
- **Muda:** decisão 38 do Financeiro (receita na confirmação da venda, `.ai/architecture/M06-revisao-financeiro.md`, §6) e a regra
  "uma nota por venda" do ADR-0015.
- **Apoia-se em:** ADR-0011 (razão financeiro), ADR-0016 (pacotes), ADR-0049 (conteúdo da nota), ADR-0052 (plano do Lucro Real) e
  ADR-0053 (custo gravado em cada saída).

## 1. O problema

O painel soma o pacote inteiro no dia da venda e o custo de cada dose no dia da aplicação. Um pacote de dez doses vendido em dezembro
infla dezembro e deixa o ano seguinte só com custo. No Lucro Real, a receita e o custo da dose precisam cair no mesmo mês.

## 2. Decisões

1. **A receita da vacina nasce quando a dose é aplicada.** Vale para a dose de pacote e para a avulsa, paga ou não.
2. **O serviço** (consulta, aplicação avulsa sem dose nossa) nasce na confirmação da venda, porque o CRM não registra quando ele é
   prestado. Fica como ponto a revisar se esse registro passar a existir.
3. **O razão da receita (`sale_revenue_entries`) só recebe inclusão.** Cada linha tem o dia do fato, a venda, o item, a dose, a
   aplicação, a unidade da venda, a unidade que aplicou, o valor com sinal e o dia em que a receita nasceu (`origin_on`, que dá a
   alíquota do imposto no estorno):
   - dose aplicada: o valor dela, no dia da aplicação;
   - dose estornada: a linha contrária, no dia do estorno;
   - cancelamento que muda o valor das doses já aplicadas: um ajuste no dia do cancelamento, mesmo sem nada a devolver;
   - serviço: o valor do item, no dia da confirmação.
4. **O valor da dose é a parte dela no total vigente do item**, pelo maior resto, com os pesos do rateio do pacote: a mesma conta que a
   nota já usa (`loadSaleContent`). A função `sale_dose_amounts` repete a conta no banco, e um teste compara as duas.
5. **Quem lança é o banco.** Gatilhos no fim da transação comparam o que deveria estar lançado com o que está e gravam só a diferença
   (`sale_revenue_sync`). Nenhum caminho escapa: aplicação, estorno, cancelamento ou troca.
   - Um defeito contábil **não impede a vacinação**: a falha vira aviso no log do banco, e a conferência diária acha a diferença,
     completa o lançamento e grava o evento de auditoria. Cada venda é completada na transação dela: uma com problema não para as
     outras nem apaga o registro.
   - A aplicação e o estorno travam a venda antes do estoque, na mesma ordem do cancelamento, para dois comandos não se esperarem.
6. **A receita é da unidade e do CNPJ que venderam**, que têm o contrato, recebem e emitem a nota. O custo continua no CNPJ que aplicou
   (ADR-0053). A linha guarda as duas unidades. *Para o contador:* se a dose vendida na Matriz e aplicada na Filial deve levar a
   receita junto com o custo na DRE por CNPJ (etapa 5).
7. **Adiantamento de clientes** = recebido − devolvido ou a devolver − receita já lançada, venda a venda, nunca abaixo de zero. O lado
   negativo é "a receber de doses já aplicadas". Inclui a dose avulsa paga e ainda não aplicada.
   - A conta sai de fatos com data (pagamento, correção, baixa, devolução e receita), reunidos na visão `sale_customer_events`. O saldo
     de qualquer dia é a soma até ele, e o movimento do mês fecha sempre:
     `saldo inicial + recebido − devolvido − receita + variação do que falta receber = saldo final`.
   - Cancelado o pacote, o saldo sai do adiantamento na criação da devolução ou do crédito.
8. **Pacote vencido com dose sem uso continua no adiantamento**, marcado como pendência. Nada vira receita sozinho: o destino (devolver,
   renovar ou reconhecer) é decisão de pessoa.
9. **O painel segue a aplicação.** Receita, resultado e margem usam o razão da receita. O total vendido continua, como indicador
   comercial separado ("Total vendido"), e é ele que se abre por forma de pagamento. Entra também o "Adiantamento de clientes" no fim do
   período. O ticket médio segue pela venda.
   - O custo da dose estornada passa a sair **no dia do estorno**, como a receita. Antes ele sumia do mês da aplicação.
10. **As vendas já feitas entram pela mesma regra**, com a data de cada aplicação, marcadas como ponto de partida (`opening`).
11. A rentabilidade por vacina (ADR-0045) e os relatórios comerciais continuam pela venda: medem o preço, não o resultado do mês.

## 3. CBS e IBS no pagamento antecipado

### 3.1 O que a lei diz (texto oficial lido em 19/12/2026)

LC 214/2025, art. 10, com a LC 227/2026, e Decreto 12.955/2026, art. 11, com o Decreto 13.194/2026 (de 02/12/2026):

| Momento | Regra |
|---|---|
| Pagamento antes da dose | Antecipação sobre a parcela paga, sem ISS e PIS/COFINS na base (art. 11, §5º-A), pela alíquota do documento ou do pagamento, o que vier primeiro. Entra como débito |
| Documento do pagamento | Em até 5 dias, limitado ao 3º dia do período seguinte (§5º-B). Dispensado se a dose sair em até 5 dias, com a nota dela (§5º-C) |
| Dose aplicada | Valor definitivo pela alíquota do dia da aplicação. Se a antecipação foi menor, a diferença é débito; se foi maior, valem os arts. 38 e 491 (pagamento a maior) |
| Cancelamento antes da dose | Regras de cancelamento (art. 57), com documento próprio |

Não confirmado em fonte oficial: o tipo de documento do pagamento antecipado. Blogs citam a nota de débito 06 da NT 009 da NFS-e.

### 3.2 Decisões

12. **O CRM calcula a antecipação de cada pagamento e o acerto em cada dose**, por CNPJ e mês, com as alíquotas cadastradas por vigência
    (ADR-0049). Sem regra no dia, a tela mostra o que falta. Nenhuma alíquota é inventada.
13. A conta é feita na leitura, sobre fatos que não mudam, por uma função só de `@sl/contracts`. **O valor só é congelado na apuração
    (etapa 8)**, junto com o resto dos tributos do mês.
14. Dose aplicada e paga no mesmo dia não gera antecipação. *Para o contador:* usar ou não a dispensa dos 5 dias quando o pagamento e a
    dose caem em meses diferentes.
15. O abatimento é proporcional ao adiantamento que a dose consome. Se a alíquota subir entre o pagamento e a dose, aparece a diferença.
    Se cair, aparece "antecipado a maior".

## 4. Momento da nota do pacote, por CNPJ

16. A configuração fiscal do CNPJ ganha **"Nota do pacote": no pagamento ou em cada dose aplicada**. Todos começam em "no pagamento", como
    hoje, até a emissão pelo sistema funcionar (combinado com o proprietário em 19/12/2026). Motivo a mais: com a nota por dose, o pagamento
    também pede documento próprio, que o sistema ainda não emite. A tela avisa isso.
17. A escolha é **gravada na venda quando ela é quitada** (`sales.package_note_timing`). Mudar a configuração depois não altera venda já
    quitada: assim não há nota repetida nem faltando. As vendas que já existiam na publicação ficam "no pagamento".
18. No modo "em cada dose":
    - o que não é pacote na venda continua em uma nota no pagamento;
    - cada dose de pacote aplicada põe na fila uma nota com o valor dela e só o conteúdo dela;
    - dose estornada antes de emitir: a nota não sai, e volta à fila se a dose for aplicada de novo;
    - dose estornada depois de emitir: **a nota autorizada não é cancelada sozinha**; aparece como pendência;
    - cancelamento que muda o valor da dose já faturada: a nota aparece como "valor diferente", para cancelar e emitir outra.
19. O momento da nota muda a data da nota, não a do tributo (§3).
20. **A competência da nota da dose é o dia da aplicação** (`fiscal_documents.competence_at`), mesmo que ela saia depois. A da nota da venda
    segue como antes.
21. **O que conferir é calculado na leitura**, só para a nota autorizada: dose estornada, dose aplicada de novo depois da nota ou valor
    diferente. A frente de Vendas mostra "Conferir nota", e o Fiscal mostra "Conferir com a venda".
22. A nota rejeitada, ao ser reenviada, recalcula o valor pelo que a venda ou a dose tem agora. A nota em consulta conserva o que foi
    transmitido. A da dose estornada antes da emissão fica rejeitada (`DOSE-ESTORNADA`), sem reenvio manual.
    - A cada nova tentativa, a fila confere se o conteúdo gravado ainda vale. Se a dose foi estornada ou o valor mudou e nada foi
      transmitido, a nota é rejeitada (`DOSE-ESTORNADA` ou `NOTA-DESATUALIZADA`). Se a DPS já tinha número, a nota pode ter sido aceita:
      a fila **só consulta**, nunca envia de novo, e sem resposta ela fica para conferir (`NFSE-CONFERIR`).
23. Uma nota válida por venda **e por dose**: o índice único do ADR-0015 passa a considerar as duas.

### 4.1 Telas

- **Adiantamento de clientes** (`/financeiro/adiantamentos`, `finance.read`): o movimento do mês, por unidade e venda a venda.
- **Antecipação de CBS e IBS** (`/fiscal/antecipacao`, `fiscal.read`): o mês de cada CNPJ, com o aviso do ano de teste e a base legal.
- **Configuração fiscal › Estabelecimento**: a escolha "Nota do pacote".
- **Venda › Nota fiscal**: no modo "em cada dose", a nota dos itens fora do pacote, a de cada dose aplicada e as que faltam.
- **Painel gerencial**: receita e custo pela aplicação na Visão geral; total vendido e adiantamento em Vendas.

## 5. O que fica para depois

- Lançamentos contábeis e plano de contas (etapa 5), que leem estes mesmos fatos.
- Apuração com valores congelados e o documento do pagamento antecipado (etapa 8).
- Fechamento do mês: hoje, um lançamento atrasado entra no mês do fato.
