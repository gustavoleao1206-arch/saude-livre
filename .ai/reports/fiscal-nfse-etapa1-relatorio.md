# NFS-e — descrição automática, retrato da nota e IBS/CBS por vigência: relatório da etapa 1 (API)

_15/12/2026, Claude (sessão lateral do fiscal). ADR-0049, contratos 0.60.0. Branch `feature/claude-fiscal-nfse-descricao`._

## 1. Resumo

A parte do servidor da etapa 1 está pronta e testada no banco de teste:
- a descrição automática da nota, com vacina, lote, validade e valores;
- o retrato imutável do que a nota descreveu;
- a série da DPS por ambiente, que só avança;
- as alíquotas e as classificações do IBS/CBS por vigência, sem nada fixo no código;
- a prévia sem valor fiscal e o painel de diagnóstico.

As telas (as 11 abas, a prévia na venda e o retrato no detalhe da nota) são a T-0090, do Codex. A fachada e a API
fictícia da web já estão prontas para ela.

**Nada emite nota real.**
- A produção continua travada no servidor, e a emissão automática não liga sozinha.
- Os CNPJs, as inscrições e os códigos reais não estão no repositório: o administrador os cadastra pela tela.
- Os testes usam só dados sintéticos.

**O ponto que pede decisão antes da produção:** a SEFAZ Maceió mantém o GISS Online. Pela regra E0039, a API nacional
recusa hoje a DPS do Lucro Real em Maceió. O canal do emissor ficou configurável por CNPJ, e o "sistema da prefeitura"
aparece em vermelho no diagnóstico, sem integração inventada. As perguntas estão no ADR-0049, seção 7.

## 2. O que foi feito

### 2.1 Contratos 0.60.0 (`packages/contracts`)

- **`fiscal-description.ts`:** o motor puro, usado pela API, pela tela e pelos testes:
  - os modelos com variáveis e a validação deles;
  - o agrupamento por produto, lote, validade e preço;
  - os modos completo, compacto e continuação nas informações complementares (nunca corta o lote em silêncio);
  - o CPF mascarado na prévia;
  - o cálculo do IBS/CBS com a redução uma vez só, o ISS e os tributos aproximados.
- **`fiscal-config.ts`:** os esquemas da descrição por CNPJ, das sequências da DPS, das alíquotas e classificações, da
  prévia, do retrato e do diagnóstico.
- **`fiscal.ts`:**
  - os dados do estabelecimento (CNAE, cTribMun, ISS retido, natureza, município de incidência, canal do emissor,
    espera pela aplicação);
  - a série da DPS restrita a 1–49999 (regra E0010).
- Auditoria e problemas novos; CHANGELOG e OpenAPI regenerados.

### 2.2 Banco (migração `20261216100000_m13_descricao_retrato_e_regras_fiscais`, aditiva)

- **Seis tabelas novas**, todas com `tenant_id`, RLS forçado, purga pela ADR-0034 e só com as permissões necessárias:
  - `fiscal_description_settings`, por CNPJ;
  - `fiscal_dps_sequences`, por CNPJ, ambiente e série. Só avança;
  - `fiscal_tax_rates` e `fiscal_tax_classifications`, só INSERT e revogação, sem sobreposição no mesmo período;
  - `fiscal_document_snapshots` e `fiscal_document_snapshot_items`, só INSERT, com o item da venda, o direito de dose,
    a aplicação, a vacina, o produto e o lote.
- **Mudanças em tabelas existentes:**
  - `fiscal_settings` ganha os dados do estabelecimento, com padrões que não mudam nada do que já está gravado;
  - `fiscal_documents` ganha `snapshot_id` e `dps_environment`. A trava `fiscal_documents_guard` foi reescrita para eles.
- **A migração copia** a numeração atual (`dps_next_number` e o maior número usado) para a sequência, sem voltar nada.
- **CPF do paciente** (só se o administrador ligar o interruptor):
  - o banco guarda a descrição com o CPF mascarado (`***.xxx.xxx-**`);
  - o texto inteiro fica só cifrado, em `sealed_text`, com a chave do XML da nota e o retrato no AAD;
  - a emissão e a exportação da rede abrem o cifrado. A tela, a auditoria e os logs nunca veem o CPF inteiro.

### 2.3 API (`apps/api/src/modules/fiscal`)

- **A fila** monta o retrato quando a nota sai da fila. Com a espera ligada, a nota da dose para aplicar na hora espera
  a aplicação (até X minutos) para sair com o lote; o padrão é 0, como hoje.
- **O emissor nacional:**
  - usa a descrição e as informações complementares do retrato (`xDescServ` e `xInfComp`), e o `cTribMun`;
  - reserva o número na sequência por ambiente e série, uma vez, numa transação;
  - nunca reusa número. O número da DPS é outro que o da NFS-e.
- **11 rotas novas:**
  - descrição (ler e gravar) e numeração da DPS;
  - regras (listar, cadastrar e revogar, alíquotas e classificações);
  - prévia, retrato da nota e diagnóstico.
  Todas validadas pelos esquemas Zod, com permissão, `Idempotency-Key` nas criações e auditoria.
- **O diagnóstico** confere, sem chamada externa:
  - o certificado, a inscrição, o regime e os códigos;
  - o NBS, a série, a numeração e o ISS;
  - o IBS/CBS, a classificação e os tributos aproximados;
  - a descrição, o canal, o município e o ambiente.

### 2.4 Web (só a parte do Claude)

- A fachada `src/features/fiscal/data.ts` com as 11 funções novas.
- A API fictícia `src/mocks/fiscal/description.ts`, ligada ao mock fiscal, com o mesmo motor. A fila fictícia grava o
  retrato e a DPS.
- As rotas novas na API fictícia dos E2E.
- O teste `tests/fiscal/description-mock.test.ts`.
- **T-0090 preparada:** tarefa, prompt e escopo, que o Codex usa para fazer as telas.

## 3. Testes executados (saídas)

Todos no `sl_test`, um arquivo de cada vez. Depois, a migração foi desfeita no `sl_test`.

| Teste | Resultado |
|---|---|
| `test/fiscal/fiscal-description.e2e.test.ts` (12 cenários, ver o ADR-0049 seção 6) | 12/12 |
| `test/fiscal/fiscal-national.e2e.test.ts` | 12/12 |
| `test/fiscal/fiscal.e2e.test.ts` | 4/4 |
| `test/fiscal/fiscal-national-settings.e2e.test.ts` | 6/6 |
| `test/fiscal/fiscal-accounting-export.e2e.test.ts` | 6/6 |
| `test/fiscal/fiscal-certificate.e2e.test.ts` | 7/7 |
| `test/tenancy/rls-isolation.test.ts` (as 6 tabelas novas) | 646/646 |
| `test/isolation/isolation.e2e.test.ts` (as 11 rotas novas) | 10/10 |
| `test/platform/tenant-purge.e2e.test.ts` | 22/22 |
| `test/platform/tenant-export.e2e.test.ts` | 5/5 |
| `test/commerce/payments.e2e.test.ts` | 3/3 |
| `test/supplies/stock.e2e.test.ts` | 11/11 |
| API, testes unitários (`src`, inclui `dps.test.ts`) | 419/419 |
| `packages/contracts` (inclui `fiscal-description.test.ts`, 28) | 478/478 |
| `apps/web` (inclui a API fictícia nova) | 3.696/3.696 |
| Formatação, lint e tipos do projeto inteiro | sem erro |
| OpenAPI regenerado | em dia |

**A regressão do pedido**, R$ 580,00 com ISS de 3%, passou na nota e na prévia:
- ISS 17,40;
- base 562,60;
- CBS 2,03 e IBS estadual 0,23, total 2,26;
- valor líquido 580,00.

**Não executados:**
- **HawkScan (varredura dinâmica):** sem a chave `HAWK_API_KEY` nesta máquina.
- **O conjunto completo da API:** fica com a CI.

## 4. Segurança e LGPD

- O tenant vem da sessão; as tabelas novas têm RLS forçado.
- As guardas do banco devolvem a linha de outra rede para o RLS recusar, sem consultar a nota.
- O retrato, os itens e as regras só recebem INSERT. A sequência da DPS só avança. A volta e a exclusão são recusadas
  pelo banco, e os testes conferem isso.
- **Dados do paciente na descrição:** desligados no padrão.
  - O CPF fica mascarado na prévia e no banco, e inteiro só cifrado.
  - A auditoria registra os campos ligados, nunca o texto.
  - Se o administrador ligar, a política de privacidade e o inventário (pendências do proprietário no ADR-0047/0048)
    devem citar a nota fiscal.
- Custo, margem e saldo de estoque nunca entram na nota.
- O token do IBPT e a senha do certificado não entram no repositório, no log nem no chat. O IBPT é da etapa 2.

## 5. Limitações conhecidas

- **Dose cancelada depois do pagamento e antes da emissão:** a soma não fecha com o valor da nota, que fica rejeitada
  com `description_invalid` e a mensagem do motor. O ajuste automático entra com o cancelamento automático na
  devolução.
- **O valor local do IBS/CBS é informativo:** na nota nacional, quem calcula é a Sefin.
- **O emissor nacional segue no leiaute v1.01.** A v1.02 só importa se o canal for o nacional.

## 6. O que falta

- **T-0090 (Codex):** as telas. Depois, a revisão, o E2E e a ida para `develop` e `main` com a CI verde.
- **Etapas 2 a 4:** esperam as respostas do proprietário (ADR-0049, seção 7):
  - 2: IBPT, com o cadastro gratuito e o token;
  - 3: o lote escolhido na venda;
  - 4: o emissor de Maceió.
- **Produção Restrita, homologação e produção:** só com o OK do proprietário.
