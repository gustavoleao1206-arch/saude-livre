# T-0108 — Parecer de revisão

**Tarefa:** boletos vinculados à nota que já está em Contas a pagar (ADR-0071, contratos 0.94.0)
**Branch:** `feature/claude-boletos-notas` · **Data:** 23/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** aprovada tecnicamente. Juntar, publicar e ligar esperam o OK do proprietário.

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

Duas revisões independentes, uma da API e do banco e outra das telas, feitas por quem não construiu. Nenhum achado mudava o total de uma compra.

**API e banco (9 achados).** Corrigidos com teste, menos o 4 e o 9:

| # | Achado | Correção |
|---|---|---|
| 1 | Desfazer uma troca podia devolver o boleto errado | A foto guarda qual boleto estava em cada parcela; desfazer é exato, na ordem inversa |
| 2 | Desfazer deixava na conta o código do boleto desfeito | O código sai; o que estava antes, sem boleto, é digitado de novo |
| 3 | Pela tela antiga, quem lança trocava o código de uma conta já aprovada | 403 em `PATCH` e `link-document`; mudar o valor encerra o boleto |
| 4 | O ADR prometia a marca de compra repetida no recebimento de vacinas | O arquivo é da T-0107. O ADR diz que ficou de fora, e a lista da seção 6 também |
| 5 | "2026/11" e "2026/12" contavam como o mesmo número | O número se compara inteiro |
| 6 | O rascunho aceitava como alvo a conta de outra unidade da rede | Só a própria unidade: 400 para quem acessa as duas, 404 para quem não acessa |
| 7 | A função do banco aceitava duas mudanças no mesmo item | Recusa a combinação |
| 8 | Vencimento diferente entrava sem aviso em três caminhos | Sempre pede a conferência da pessoa, também na troca |
| 9 | Desfazer não devolve a permissão de aprovar a quem dividiu | Mantido de propósito. A tela avisa antes, e o guia explica |

**Telas (18 achados).** Todos corrigidos: a linha saía do lugar enquanto a pessoa digitava; um arquivo com erro parava os outros; não dava para recusar a nota achada nem
escolher a nota de cada boleto; a mensagem de conta mudada não recarregava; fechar a janela no meio da leitura perdia o aviso; no celular, a rolagem voltava ao começo; e
detalhes de foco e de nomes para o leitor de tela.

**No ensaio completo, mais quatro:** as sugestões traziam todas as contas do fornecedor (agora, até três, e só as que esperam boleto); a sobra do saldo pedia confirmação com
um boleto ainda sem valor; a caixa de confirmar só marcava depois da resposta do servidor; e o rodapé fixo cobria o campo com o foco.

**Na última rodada, mais um:** depois de dividir uma nota, a despesa lançada à mão com o valor da parcela que ainda espera boleto passava sem aviso. Agora o aviso
compara o valor com o total da nota e com o da parcela (`boleto-linking.e2e`, teste 05).

### Segurança e LGPD

- Rede e unidade vêm da sessão. As quinze rotas novas estão no teste de isolamento entre redes, nos dois sentidos.
- As quatro tabelas têm RLS e só aceitam o que a API precisa; o histórico só recebe inclusão. O saldo só muda pela função do banco, que confere o total.
- Todo `POST` que grava pede `Idempotency-Key`. A confirmação trava a conferência, as contas e os códigos, e recusa a prévia velha.
- A linha digitável não vai para o endereço, o console, o armazenamento do navegador, os registros nem a auditoria (ensaios próprios). Na tela aparecem os seis últimos números.
- O arquivo é lido num processo à parte, com limite de tempo, tipo e tamanho. O texto lido é só dado.

### Antes e depois, no ensaio com banco real (nove notas inventadas)

| | Antes | Depois de vincular três boletos a uma nota |
|---|---|---|
| Total de Contas a pagar | R$ 41.423,33 | R$ 41.423,33 |
| Compras em aberto | 9 | 9, em 11 parcelas |
| Sem vencimento | R$ 41.423,33 | R$ 38.258,53 (menos R$ 3.164,80, o valor da nota) |
| A nota | R$ 3.164,80, 1 parcela, sem boleto | R$ 3.164,80, 3 parcelas, 3 boletos |
| Aprovação | espera outra pessoa | espera outra pessoa, em cada parcela |
| Pagamentos, caixa e Contábil | nenhum lançamento | nenhum lançamento |

## 5. Verificações executadas

Na máquina de desenvolvimento, em 23/12/2026, com dados sintéticos:

| Verificação | Resultado |
|---|---|
| `pnpm typecheck`, `pnpm lint`, `pnpm format:check` | sem erros (o lint mostra 2 avisos no site) |
| Contratos | 769 testes passaram |
| API com banco, em duas partes | 2.830 passaram e 44 foram pulados. Depois veio o ajuste do aviso de compra repetida, e os três arquivos ligados a ele passaram de novo (30) |
| Site | 4.792 testes passaram |
| Boletos e Financeiro no navegador, API fictícia, Chrome e Firefox, chaves ligadas | 80 passaram, 6 pulados (o caminho antigo, que roda com a chave desligada) |
| Financeiro novo com a chave dos boletos desligada, Chrome | 36 passaram |
| Telas anteriores (comércio, Financeiro, ações, menu), sem chaves, Chrome | 40 passaram |
| Ensaio completo dos boletos (navegador, API e PostgreSQL) | 29 passaram |
| Ensaio completo do Financeiro novo com a chave dos boletos desligada | 27 passaram |
| Ensaio completo do Financeiro anterior e do comércio, sem chaves | 60 passaram, com `CI=1` (sem isso a API local usa a leitura simulada, e o ensaio da DANFE falha) |
| Montagem do site como no servidor | passa com 1.750 MB de limite, como na versão anterior; o servidor usa 2.048 MB |
| CI da branch | ver a nota de entrega: a execução é a do último commit |

## 6. O que não foi verificado

- O PDF de verdade da Serraria e a conta real: não foram abertos, por instrução do proprietário. Os boletos dos testes são inventados.
- A causa dos campos vazios na máquina do proprietário (a soma aparecia e as linhas não): não foi reproduzida. Na tela nova a soma sai das próprias linhas.
- Foto de boleto tirada com um celular de verdade, e o leitor de tela num aparelho.
- Varredura do HawkScan: não rodou, porque falta a chave do serviço nesta máquina.
- **O recebimento de vacinas não avisa a compra repetida.** O arquivo é da T-0107. O quadro da conta mostra "Contas parecidas".
- A leitura por IA e a de páginas escaneadas continuam desligadas e não foram ligadas para testar.
- O caminho no Financeiro com duas pessoas que mexem na mesma conta: por regra, nenhuma das duas aprova, e falta uma terceira.

