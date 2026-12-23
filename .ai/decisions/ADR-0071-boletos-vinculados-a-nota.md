# ADR-0071 — Boletos vinculados à nota que já está em Contas a pagar

- **Situação:** proposta (23/12/2026), implementada na branch `feature/claude-boletos-notas` (T-0108, contratos 0.94.0).
  Falta o OK do proprietário para publicar e para ligar em cada unidade.
- **Pedido do proprietário (23/12/2026):** "Quero um processo inteligente, moderno e intuitivo, com identificação
  automática, parcelamento e preenchimento dos vencimentos, eliminando retrabalho e evitando duplicidades financeiras."
- **Complementa:** ADR-0037 (leitura de documentos), ADR-0054 (nota recebida), ADR-0056 (Contábil), ADR-0057 (retenções),
  ADR-0059 (conciliação) e ADR-0064 (documento da conta).

## Contexto

A nota de vacina sem duplicatas cria uma conta única, com o total e sem vencimento. Dias depois chegam os boletos. O caso
que motivou o pedido (três boletos num PDF escaneado) mostrava a soma certa e, no fim, o botão "Lançar títulos": seguir em
frente criaria a mesma compra uma segunda vez.

### O que foi comprovado no código e com dados sintéticos

1. Os códigos e a soma vêm do leitor de código de barras do navegador. A API não achou texto nas páginas, e por isso o
   aviso "0 de 3 páginas lidas" aparece junto com três códigos válidos. As duas contas medem coisas diferentes.
2. A conta existente não é encontrada porque a busca não recebe CNPJ nem número (a página é imagem) e compara só o valor
   de cada boleto. A soma nunca é usada.
3. Mesmo encontrada, a conta não poderia ser dividida: só a conta "a conferir" se dividia, e a dela já está "em aberto".
4. Não havia dados do boleto (beneficiário, nosso número, página), rascunho, desfazer, troca de boleto nem "parcelar saldo".
5. A estrutura de parcelas já existe: títulos irmãos com o mesmo `group_id`. Não é preciso criar um registro "pai".

### O que não foi reproduzido

Campos de valor e vencimento vazios ao lado da soma. Com o mesmo tipo de arquivo, os campos vieram preenchidos nas duas
telas. A causa na máquina do proprietário não está provada. A tela nova elimina a possibilidade: a soma e as linhas saem
dos mesmos dados.

## Decisão

### 1. Uma compra é uma obrigação

- A obrigação é o conjunto de títulos com o mesmo `coalesce(group_id, id)`. O título original continua, com o mesmo id, a
  origem, a nota, os anexos e o histórico, e vira a primeira parcela.
- Vincular boletos distribui o saldo. **Não muda o total, não aprova, não paga, não cria despesa.**
- Invariante, conferida pelo banco na mesma transação: a soma dos valores e a soma do que falta pagar, das parcelas que
  valem, são iguais antes e depois (`finance_schedule_total`).
- O saldo que ainda não tem boleto é uma parcela sem vencimento. Ele aparece uma vez só, em todos os lugares.

### 2. Uma função do banco redistribui

`finance_title_reschedule` (dona `sl_owner`, no padrão de `finance_post`) é o único caminho para dividir, juntar ou desfazer
parcelas de uma conta já conferida. Ela trava as linhas em ordem, confere versão, origem e soma, cria as parcelas com a mesma
identidade contábil (origem, nota, categoria, competência e emissão), numera de novo e registra quem mudou. As travas dos
títulos só se abrem para ela: exigem que quem executa não seja `sl_app` e que a função tenha ligado `app.title_schedule`.

- **Já pago em parte:** a parcela original fecha no valor pago, com as baixas e a conciliação intactas. Só o que falta pagar
  vira parcela nova.
- **Retenção prevista:** a conta não se divide. O boleto único pelo líquido completa a conta.
- **Despesa fixa e guia da apuração:** só o boleto único. O valor vem da origem.

### 3. Aprovação

- Dividir ou mudar parcelas de uma conta em aberto ou aprovada a deixa "a aprovar por outra pessoa". Quem dividiu não
  aprova, como já valia para quem muda o valor. A tela avisa antes.
- O boleto que só completa a conta (mesmo valor) segue a regra que já existia para vencimento e código: a aprovação continua.
- Divergência aceita com motivo (outro beneficiário, número diferente, filial) sempre devolve a conta para a aprovação de
  outra pessoa. É essa a "conferência autorizada" do pedido.

### 4. O boleto tem registro próprio

- `finance_boletos` guarda o boleto de cada parcela: linha digitável, código de barras, valor do documento, vencimento,
  banco, nosso número, número do documento, beneficiário, CNPJs, arquivo e página, como foi lido e como a nota foi achada.
  Um boleto ativo por parcela e, com valor certo, um por rede (índices únicos). Um boleto trocado ou desfeito fica no
  histórico, com quem, quando e por quê.
- `finance_title_operations` só recebe inclusão: a foto de antes e depois de cada vínculo, parcelamento, troca ou
  desfazimento, sem códigos.
- O código continua também em `finance_titles.payment_code`, que as telas de pagamento já usam. Se outra tela mudar o
  código ou cancelar a conta, um gatilho encerra o boleto. A conferência diária do razão ganhou a comparação dos dois.
- Juros, multa, desconto, abatimento e retenção do boleto ficam separados do principal, com motivo. O valor lido nunca
  é ajustado para fechar a soma.

### 5. Conferência guardada na API

`finance_boleto_drafts` e `finance_boleto_draft_files` guardam o arquivo e o que já foi preenchido. A pessoa sai e volta, e
nada financeiro acontece até confirmar. Os arquivos passam para a conta na confirmação e saem do rascunho quando ele
termina ou é descartado.

A cada alteração a API devolve um **plano**: grupos por nota, parcelas de antes e depois, saldos e pendências, com uma
assinatura (`planKey`) das versões das contas. A confirmação manda a assinatura de volta: se algo mudou (uma baixa, outra
pessoa), nada é gravado e a tela recebe a prévia nova (`finance.preview_changed`). Confirmar de novo devolve o resultado que
já existe.

### 6. Identificar a conta

| Prova | O que o sistema faz |
|---|---|
| Boleto já registrado | Mostra onde ele está. Nunca move |
| Chave da NF-e no arquivo, de uma conta da unidade | Liga sozinho |
| CNPJ do beneficiário igual ao do fornecedor, número da nota (e série, se houver), mesma unidade, uma conta só e valor que cabe | Liga sozinho |
| Conta escolhida pela pessoa | Usa a conta, depois de conferir a compatibilidade |
| Só o número, só o fornecedor e o valor, ou só a soma | Sugere. A pessoa escolhe |

"Ligar sozinho" quer dizer preparar a prévia. A gravação sempre tem uma confirmação da pessoa. CNPJ do pagador de outra
empresa bloqueia. Beneficiário diferente, filial diferente e número diferente pedem motivo.

### 7. As mesmas regras para as duas telas e para as importações

- As rotas novas e as antigas (`link-document`, `split`) passam pela mesma função e pelas mesmas conferências.
- `POST /finance/titles` avisa quando a compra parece já lançada (`finance.possible_duplicate`) e só segue com a
  confirmação da pessoa. O recebimento de estoque ganha a marca `possible_duplicate` no mesmo caso.
- A busca de contas passa a usar a soma dos boletos, como indício.

### 8. Chave por unidade

`BOLETO_LINKING_UNITS`, própria e vazia por padrão. O Financeiro novo já está ligado na Serraria: usar a chave dele faria a
novidade aparecer lá na publicação, sem uma decisão separada. A tela nova serve às duas versões do Financeiro. As regras do
servidor valem com a chave desligada.

## Consequências

- Cinco pontos do banco mudam (quatro tabelas, uma função e três travas). Nenhuma linha existente é alterada pela migração,
  e a versão anterior do site funciona com o banco novo.
- Quem lançou a conta e quem vinculou os boletos não a aprovam. Numa rede com duas pessoas autorizadas, a mesma pessoa deve
  lançar e vincular, e a outra aprovar. A tela avisa antes de confirmar.
- Boleto antigo, lançado antes desta entrega, não ganha registro em `finance_boletos`: a tela o mostra pelo código da conta.
- Dividir uma conta de um mês contábil já fechado gera, no próximo fechamento, partidas que se anulam: o mesmo valor sai da
  conta original e entra nas parcelas, na mesma categoria.

## Alternativas descartadas

- **Registro "pai" acima dos títulos:** duplicaria o saldo em listas, fluxo de caixa e contabilidade, e exigiria migrar
  dados.
- **Cancelar a conta e lançar as parcelas:** perde a origem, a nota e a aprovação, e a compra aparece duas vezes no histórico.
- **Ligar a IA ou o reconhecimento de páginas:** o proprietário decidiu mantê-los desligados. O fluxo funciona sem eles.
