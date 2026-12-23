# T-0108 — Parecer de revisão

**Tarefa:** boletos vinculados à nota que já está em Contas a pagar (ADR-0071, contratos 0.94.0)
**Branch:** `feature/claude-boletos-notas` · **Data:** 23/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** @@DECISAO@@

## 1. O que muda

- **Uma compra é uma conta só.** Os boletos dividem o saldo dela em parcelas. O total, a aprovação, o caixa, o estoque e o Contábil não mudam por causa do
  vínculo.
- **Dois caminhos:** "Ler documento" reconhece o boleto, acha a nota e prepara tudo; "Vincular boletos" e "Parcelar saldo" partem da própria nota.
- **Conferência guardada.** A pessoa sai e volta sem perder o que preencheu. Nada financeiro acontece antes de confirmar.
- **Corrigir:** trocar, tirar e desfazer, com motivo e histórico.
- **Compra repetida:** lançar de novo uma nota que já existe mostra a conta existente, em todas as telas e nas duas unidades.

## 2. Matriz de preservação

| Função que já existia | Com a entrega | Prova |
|---|---|---|
| Lançar despesa, com e sem documento | igual; avisa se a compra já parece lançada | `finance-titles.e2e`, `boletos.test`, `financeiro.spec` |
| "Ler documento" de nota, conta de consumo e fatura | igual | `finance-documents.e2e`, `financeiro.spec`, `financeiro-real.spec` |
| "Completar a conta" da tela anterior | igual; também divide a conta já conferida | `finance-documents.e2e`, `boleto-linking.e2e` |
| Dividir a conta "a conferir" | igual | `finance-documents.e2e` |
| Quem lança não aprova | igual; quem dividiu também não aprova | `boleto-linking.e2e` (1, 6, 8), `boletos-real.spec` |
| Baixa, estorno e pagamento parcial | iguais; a baixa fica na parcela original | `boleto-linking.e2e` (6, 11), `finance-settlements.e2e` |
| Conciliação e Contábil | iguais; nenhum lançamento novo ao vincular | `boleto-linking.e2e` (1, 10: razão idêntico), suíte da API |
| Nota recebida, retenção, despesa fixa e guia | iguais; não se dividem | `boleto-linking.e2e`, suíte da API |
| Exportação e eliminação da rede | levam as quatro tabelas novas | `tenant-export`, `tenant-purge`, `wipe-lists` |
| Telas com a chave desligada | as mesmas | `boletos.test` (desligada), job "E2E" da CI |

## 3. Os 12 testes de aceite

Tudo com fornecedor, notas e boletos inventados. **API** é `boleto-linking.e2e.test.ts`, com PostgreSQL. **Real** é `boletos-real.spec.ts`: navegador, API e banco
locais. **Navegador** é `boletos.spec.ts`, no Chrome e no Firefox, com a API fictícia. **Tela** é `boletos.test.tsx`.

| # | Esperado | Observado | Prova |
|---|---|---|---|
| 01 | Três boletos de R$ 1.054,93, 1.054,93 e 1.054,94: uma obrigação, três parcelas, R$ 3.164,80, aprovação de outra pessoa | Igual. As duas parcelas de mesmo valor continuam. Quem lançou e vinculou recebe a recusa ao aprovar; a outra pessoa aprova | API, Real, Tela |
| 02 | Total em R$ 37.253,33; "Sem vencimento" passa a R$ 34.088,53; as outras duas notas intactas | Igual. As outras duas voltam byte a byte iguais. O livro-razão não muda | API, Real |
| 03 | Prova inequívoca monta sozinha; coincidência exige escolha; unidade sem acesso nunca | CNPJ com número, ou a chave da nota, montam a prévia. Mesmo valor, grafia parecida ou só o número sugerem | API, Tela, Real |
| 04 | IA desligada, página escaneada, campos ausentes: separa o lido do pendente, aceita correção e recupera | "Páginas com texto 0 de 2, códigos 2 de 2, prontos 1 de 2". O total só soma o que se sabe. A conferência volta do ponto em que parou | API, Real, Tela |
| 05 | Parcelas antes, boletos depois: continuam três. Boleto único e em etapas | Os três boletos entram nas mesmas três parcelas, com os mesmos números de registro | API, Real, Tela |
| 06 | R$ 1.000,00 com R$ 300,00 pagos e dois boletos de R$ 350,00: baixa intacta, saldo R$ 700,00 | Igual. A baixa e a conciliação ficam na parcela paga | API, Real |
| 07 | Mesmo PDF, renomeado, página repetida, outro caminho: sem saldo nem vínculo em dobro | "Já vinculados", com o link da conta. O boleto de outra conta avisa e não se move | API, Real, Tela |
| 08 | Um centavo, código inválido, outro beneficiário, data ambígua, nota paga ou cancelada: nada se ajusta sozinho | Cada caso para com a própria mensagem. Só com motivo escrito, e a conta volta para a aprovação de outra pessoa | API, Tela |
| 09 | Três boletos de duas notas: dois grupos; o sem destino fica pendente | Igual. O pendente continua na conferência guardada | API, Real |
| 10 | Duas sessões, falha no segundo vínculo, resposta perdida, baixa durante a prévia | Uma operação só, ou nada. A baixa no meio devolve a prévia nova e pede outra conferência | API, Real (duas abas), Navegador (409 e 503) |
| 11 | Trocar boleto vencido, corrigir vínculo, parcela conciliada | Troca e desfaz com motivo e histórico. Parcela paga ou conciliada recusa. O boleto antigo não volta a valer | API, Real, Tela |
| 12 | Os fluxos atuais, as duas unidades sem misturar | Suítes completas da API, do site e dos contratos; quem não é da unidade recebe "não encontrado" | API, suítes (seção 5) |

## 4. Achados da revisão

@@ACHADOS@@

## 5. Verificações executadas

@@VERIFICACOES@@

## 6. O que não foi verificado

- O PDF de verdade da Serraria e a conta real: não foram abertos, por instrução do proprietário. Os boletos dos testes são inventados.
- A causa dos campos vazios na máquina do proprietário (a soma aparecia e as linhas não): não foi reproduzida. Na tela nova a soma sai das próprias linhas.
- Foto de boleto tirada com um celular de verdade, e o leitor de tela num aparelho.
- Varredura do HawkScan: não rodou, porque falta a chave do serviço nesta máquina.
@@NAO@@
