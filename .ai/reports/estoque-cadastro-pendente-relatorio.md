# Estoque — cadastro pendente no saldo inicial (14/12/2026)

Pedido do proprietário: "Criar a pendência", para a carga da Ponta Verde (MCZ-02). Na planilha há doses sem a
apresentação e, em parte, sem lote e validade. ADR-0045 (seção "cadastro pendente"), contratos 0.57.0, T-0087,
migração `20261214100000_estoque_cadastro_pendente`. **No ar desde 14/12/2026 às 20h05** (`producao` c499b6fe, `main`
1415dc76), com o backup do proprietário e a migração aplicada.

## O que a tela de saldo inicial passa a aceitar

Em **Estoque → Saldo inicial**, o mesmo pedido pode ter dois tipos de linha:

1. **Linhas completas** (como antes): apresentação, lote, validade, fabricação, doses e custo por dose opcional.
2. **Linhas com cadastro pendente** (novas, "Adicionar linha pendente"):
   - **Vacina** (do catálogo) e **Descrição na planilha** (obrigatórias), por exemplo "Hepatite A adulto" ou "Hepatite
     A infantil";
   - **Código no sistema antigo** (opcional);
   - **Lote** e **Validade** (opcionais, só quando se sabem: aaaa-mm-dd ou mês/ano);
   - **Quantidade de doses** e **Custo por dose** (opcional, R$ 169,00 ou 399,00).

Pode-se mandar só linhas pendentes. A mesma vacina, descrição, código, lote e validade não podem repetir no pedido.
Exemplos da planilha:
- "Penta, lote A20CB761A, 30/09/2027, 3 doses, R$ 169,00" → linha pendente com o lote e a validade;
- "Pneumo 20, 9 doses, R$ 399,00" → linha pendente sem lote e sem validade.

Continua valendo o que já valia:
- **outra pessoa** com permissão de ajuste aprova;
- só na **implantação** da unidade (antes do primeiro movimento de lote).

Lançar linhas pendentes **não fecha** a implantação para as linhas completas. A tela mostra "Esta unidade tem N doses
com cadastro pendente" com o link para a lista.

## O que acontece com as doses pendentes

- **Entram no físico e no valor da unidade**, numa coluna e num indicador próprios, "Cadastro pendente", fora do
  disponível.
- **Ficam bloqueadas:** não reservam, não aplicam, não vendem, não transferem, não devolvem, e nada vai à RNDS/SI-PNI.
- **Nada é inventado:** não viram lote. Sem lote ou validade, as telas dizem "Lote não informado" e "Validade não
  informada".
- **Alerta "Cadastro pendente":** crítico e travado como a quarentena, por unidade e vacina, até completar. Conta no
  resumo do dia (rotina de integridade) e abre a lista daquela vacina e unidade.
- **Inventário completo:** conta o pendente às cegas. A diferença acerta o pendente pelo razão dele. Contar zero
  encerra o pendente sem criar lote.
- **Quarentena do vencido:** ignora o pendente sem data; o alerta continua.

## Como completar

1. Cadastre no **Catálogo** a apresentação da vacina (fabricante, nome comercial, registro ANVISA e fatores), se ainda
   não existe. Sem ela, a tela de completar mostra o link do catálogo e nenhum formulário.
2. Em **Estoque → Cadastro pendente**, abra o registro. Ali estão os dados, o razão e "Completar o cadastro".
3. Informe, para uma parte ou para todas as doses:
   - a **apresentação** (só as da mesma vacina);
   - o **lote** e a **validade** (o formulário traz os da planilha, quando há, para confirmar);
   - a fabricação (opcional);
   - as **doses** (até 20 lotes; a soma não passa das restantes; o que sobrar continua pendente);
   - o **motivo**.
4. **Outra pessoa** com permissão de ajuste aprova em **Aprovações**. Só então, na mesma transação e com auditoria:
   - o lote é criado (ou reaproveitado com a mesma validade);
   - as doses entram nele como **saldo inicial**, e o pendente baixa pelo razão dele (só INSERT);
   - o físico da unidade não muda;
   - o custo por dose do pendente vira o custo do lote.
5. **Validade já vencida:** a tela avisa antes de enviar. Na aprovação, as doses entram **bloqueadas como vencidas**
   e vão para o fluxo de descarte.

Um pedido de completar por registro de cada vez. Rejeitar o pedido não mexe nas doses.

## Segurança e dados

- Três tabelas novas, todas com RLS forçada:
  - o registro (`stock_pending_items`), que nasce vazio;
  - o razão dele (`stock_pending_movements`), só com INSERT; o UPDATE e o DELETE são recusados no banco;
  - a contagem do inventário.
- As doses restantes mudam só pelo razão, por gatilho. A rede em encerramento fica congelada (`job_tenant_ids()`).
- A conferência do razão (`ledger_divergence`) também compara o restante de cada pendente com a soma do razão dele.
- **Migração aditiva**, com a conciliação antes e depois no banco de teste
  (`.ai/reports/estoque-cadastro-pendente-conciliacao.sql`). Saldos, razão, bloqueios, pedidos, inventários e contagens
  ficaram iguais nas 9 unidades. Saldo = razão em todas. Os pedidos que já existiam ficam com as colunas novas vazias.
- **Nenhuma apresentação provisória:** os fatores de conversão do catálogo não são tocados antes de completar.

## Testes executados (dados sintéticos, banco `sl_integ_estoque_test`)

- **API:** a suíte inteira (1.756 testes) e, depois dos ajustes, os arquivos afetados (670 testes), todos verdes. Inclui
  o teste novo `stock-pending.e2e.test.ts`, com 6 testes:
  - o lançamento;
  - a autoaprovação recusada (403);
  - a implantação que continua aberta;
  - o alerta, a central e o resumo;
  - completar, com o lote vencido bloqueado e o razão só de inclusão;
  - o inventário.
  Também o isolamento por rede (RLS) das três tabelas, a eliminação da rede e a cobertura das rotas do OpenAPI.
- **Contratos:** 448 de 448.
- **Web**, na branch já com as telas:
  - testes de tela e da API fictícia: 212 arquivos, 3.654 testes; lint, typecheck e prettier verdes;
  - E2E com mocks do estoque (`stock`, `supplies`, `record-actions`, `smoke` e o novo `stock-pending`): 137 de 137;
  - o E2E novo cobre o fluxo inteiro em claro e escuro, a 375, 768 e 1440 px, com o axe e sem rolagem lateral.
- **E2E de ponta a ponta contra a API real** (mesmo banco de teste): 98 passaram e 4 foram pulados, como de costume.
