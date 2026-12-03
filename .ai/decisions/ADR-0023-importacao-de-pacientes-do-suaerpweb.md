# ADR-0023 — Importação do cadastro de pacientes do SuaERPWeb

**Status:** aceito (28/11/2026). **Contexto de negócio:** MIG-01, na branch `feature/claude-mig-importador-pacientes`, com as decisões D1 a D9 de 25/11. O pedido do proprietário de 28/11 foi "Em paralelo cadastre os clientes".

## Contexto

São 2.370 pacientes reais no relatório do SuaERPWeb, enriquecido pela Assertiva. Ao proprietário cabia decidir:

- **Onde:** a carga é feita uma vez, na produção (ccasaude.com), com backup antes. Nada de paciente real no `sl_dev` nem no `sl_real` do Mac.
- **O quê:** só o cadastro. O enriquecimento (situação do CPF, óbito provável e conferências da Receita) serve só para a lista de revisão, sem gravar o motivo.
- **Médico, indicação e "como conheceu":** ficam de fora, porque o cadastro não tem esses campos.

## Decisão

1. **Comando `patients:import`** (`apps/api/src/scripts/patients-import.ts`).
   - Lê um CSV exportado da planilha, sem dependência nova (`legacy-import/csv.ts`).
   - Cria cada pessoa pelo `PatientsService.create`. Assim valem a cifragem do CPF e do cartão SUS com índice cego, a recusa de identificador em uso, a provável duplicidade e a auditoria `patient.created`, com `origin: "suaerpweb"` e o comando como "sessão".
   - Sobe um módulo Nest mínimo, sem as tarefas agendadas da API.
2. **Modo de importação no `create`** (`PatientCreateOptions.importOrigin`, interno, fora da API HTTP). Não exige o sexo (o relatório não traz), a data de nascimento, o telefone do adulto nem o responsável do menor. O cadastro entra com as pendências que já existem ("sem o sexo informado", "sem data de nascimento", "menor sem responsável legal"). Continuam valendo:
   - o CPF do adulto;
   - o "ainda sem CPF" só para menor;
   - a recusa de identificador em uso;
   - o aviso de provável duplicidade.
3. **Tabela `patient_legacy_refs`.** Guarda, por rede, unidade, origem e código, o paciente e a data "cliente desde".
   - É única por `(tenant, source, source_unit_id, legacy_code)`, tem RLS com FORCE e o `sl_app` só pode ler e incluir.
   - A referência é gravada na mesma transação do cadastro (`afterInsert`). Rodar de novo pula o que já entrou, inclusive o menor sem CPF.
   - **Adendo de 03/12/2026 — o mesmo relatório por outra unidade.** O código vale por unidade de origem, porque cada SuaERPWeb numera do seu jeito. Na carga real, a mesma planilha enviada com outra unidade ativa ligaria os adultos pelo CPF, mas criaria de novo os 48 menores ainda sem CPF. Agora, antes das linhas, a carga lê os códigos dessa origem já importados por OUTRAS unidades.
     - Se a linha tem o mesmo código e é a mesma pessoa, ela conta como "já importado" e nada muda. Mesma pessoa quer dizer o mesmo CPF (pelo índice cego) ou, sem CPF, o mesmo nome normalizado e a mesma data de nascimento.
     - Código igual de outra pessoa é só coincidência entre dois SuaERPWeb, e a linha segue o caminho normal.
     - Fica um limite: se a recepção corrigir o nome ou o nascimento de um menor sem CPF, o reenvio por outra unidade cria o cadastro de novo, marcado como provável duplicidade.
4. **Regras de conversão** (D3 a D7 do MIG-01):
   - os nomes em maiúsculas viram "Maria da Silva";
   - o celular antigo de 8 dígitos ganha o 9;
   - nenhum telefone é marcado como WhatsApp;
   - o nome da mãe vai no campo próprio, sem cadastrar a mãe, porque não há o CPF dela;
   - nenhum consentimento é presumido;
   - CPF já cadastrado com nome parecido: o código é ligado a essa pessoa, sem mudar o cadastro;
   - CPF de outra pessoa: a linha fica de fora;
   - provável duplicidade sem CPF: o cadastro é criado e listado para a recepção.
5. **Ficam de fora da carga** e vão para a lista de revisão:
   - o adulto sem CPF válido;
   - a linha sem CPF e sem nascimento;
   - a linha sem código ou com código repetido.

   O `--dry-run` conta quantos ficam de fora, para o proprietário decidir antes da carga real.
6. **LGPD:**
   - a saída do comando tem só contagens por categoria;
   - a lista de revisão é um arquivo novo com permissão 0600, que o comando recusa em pasta do iCloud. Ela tem só a linha, o código de origem, o id no CRM e os motivos;
   - erros inesperados mostram só o tipo, nunca a mensagem, que pode trazer valores;
   - os testes usam só um relatório sintético (`test/support/legacy-patients.ts`).

## Consequências

- O roteiro da carga na produção está em `infra/production/importar-pacientes.md`. Ele começa pelos pré-requisitos de "Antes de dados reais" do `README` de produção.
- A recepção completa o sexo e o responsável do menor no atendimento, pelas pendências.
- As decisões D1 (reexportar com o sexo) e D2 (cadastrar a mãe como responsável) do MIG-01 ficam para quando o relatório trouxer esses dados.
