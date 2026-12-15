# Mock de pacientes — T-0005 / T-0006 / T-0007 / T-0025

Somente dados sintéticos gerados localmente. A fachada `features/patients/data.ts` continua sendo a única entrada das telas. Cada tenant tem estado em memória; cada usuário tem seus próprios recentes e contadores. Recarregar o navegador recria a massa, pois não há persistência em storage. Latência padrão aleatória de 200 a 400 ms por operação.

Para testes: `resetPatientsStore()`, `getPatientStore(tenantId?)` e `patientMockControls`. Os limites podem ser reduzidos com `patientMockControls.limits`; `latencyMs = 0` acelera os testes; `null` restaura a latência aleatória. Os limites usam janelas móveis de uma hora e 24 horas. A reativação usa `session.networkPermissions`, independentemente do perfil e do rótulo de apresentação. `isNetworkProfile(session)` permanece somente nas operações de administração dos termos, reconhecendo o perfil fictício `admin` pelo identificador da massa de sessões.

## Regras (uma por linha)

- `cpfLookup` exige `patients.write`, valida o CPF pelo contrato e retorna `PatientCpfLookupResultSchema`, sempre com `source: "simulated"` (ADR-0046). Só o CPF importa: a data de nascimento é opcional e, se vier, é validada e ignorada. CPF iniciado em `999` simula indisponibilidade; CPF iniciado em `000` não é encontrado (`matched: false`). Os demais trazem o nome e a data de nascimento fictícios, com a mesma regra da API: o nome pela soma dos dígitos e as mesmas listas; a data com o ano `1950 + dígitos 3 a 5 % 60`, o mês `1 + dígitos 6 e 7 % 12` e o dia `1 + dígitos 8 e 9 % 28`. Nome social e situação são `null`. (ADR-0047) Também como na API, vêm a mãe (`Marta`, `Helena`, `Rosa` ou `Lúcia` pela soma dos dígitos, com o sobrenome seguinte da lista), o telefone `+55823333` e o WhatsApp `+558299999` seguidos dos 4 últimos dígitos do CPF, e um endereço fictício em Maceió (CEP `57000000`, número `1 + 3 primeiros dígitos % 500`). (ADR-0048) Vêm também o sexo do primeiro nome (os nomes da lista alternam feminino e masculino, começando por `Ana`) e o e-mail `pessoa.` seguido dos 4 últimos dígitos do CPF e `@exemplo.test`. CPF iniciado em `001` é encontrado sem a mãe, os telefones, o e-mail e o endereço (o sexo continua).
- A consulta não grava CPF, nascimento ou resposta no mock. Só mantém horários de uso por pessoa: `cpfLookupsPerHour` (20) e `cpfLookupsPerDay` (100), separados dos limites de busca. Falhas e CPFs não encontrados também consomem esse limite.

- Permissão específica em cada operação — `access.forbidden`.
- Corpo validado pelo esquema do contrato antes das regras de negócio; caminhos Zod com pontos, inclusive pessoas aninhadas — `validation_failed`.
- Nome com ao menos uma palavra de três letras (palavras de uma letra são ignoradas) ou identificador completo, conforme `classifyPatientQuery`; documento estrangeiro em campo próprio — `validation_failed` em `query`.
- Busca normalizada por todas as palavras do nome civil/social, CPF e telefone juntos quando ambíguos, CNS e documento tipo/país/número — sem erro no resultado vazio.
- Busca filtra nascimento e inativos, ordena prefixo/nome exibido e retorna até 50 com `truncated` — sem paginação.
- Até 300 buscas por hora e 30 buscas de identificador sem resultado por dia; prazo de liberação — `patient.usage_limit_reached` com `retryAfterSeconds`.
- Vinte últimos cadastros distintos abertos por `get`, por usuário; reabertura atualiza a ordem — sem erro.
- Até 300 cadastros distintos abertos por dia; reabrir não consome nova cota — `patient.usage_limit_reached`.
- Pessoa ou vínculo de outra pessoa inexistente — `resource.not_found`.
- Paciente exige nascimento e sexo; responsável legal novo exige nascimento — `validation_failed` no campo.
- CPF/documento obrigatório e marcação “Ainda sem CPF” restrita a menores — `validation_failed` em `cpf` ou `cpfPending`.
- Maior ou pessoa sem nascimento exige telefone; nascimento não pode ser futuro no fuso da unidade — `validation_failed` em `phones` ou `birthDate`.
- Idade, menoridade, pendências e eficácia legal calculadas a cada leitura no fuso da unidade ativa — sem erro.
- CPF repetido, inclusive em inativo e responsável novo — `patient.cpf_duplicate`, com caminho e `existingId`.
- CNS repetido, inclusive em inativo e responsável novo — `patient.cns_duplicate`, com caminho e `existingId`.
- Documento estrangeiro repetido por tipo/país/número — `patient.foreign_document_duplicate`, com caminho e `existingId`.
- Provável duplicidade por nome civil normalizado/nascimento ou nascimento/mãe/palavra comum de pelo menos três letras — `patient.possible_duplicate` com candidatos mínimos.
- Provável duplicidade exclui o próprio id, identificadores iguais e inativados como duplicado; confirmação vale para todos os novos do corpo — `patient.possible_duplicate` até os ids serem reconhecidos.
- Criação da pessoa, responsáveis novos, vínculos e consentimentos iniciais atômica; falha reverte tudo — código da regra que falhou.
- Menor precisa de legal efetivo; alteração de nascimento para menor aceita responsáveis no mesmo corpo — `patient.guardian_required`.
- Responsável deve existir, estar ativo, ter nascimento se legal, ser diferente e não formar ciclo direto/indireto — `patient.guardian_invalid`.
- Parentesco legal compatível com idade, até quatro vínculos ativos e sem responsável repetido — `patient.guardian_invalid` (ou `validation_failed` nas restrições do próprio esquema).
- Responsável já cadastrado sem nascimento só pode ser financeiro; se legal — `patient.guardian_invalid` em `guardianId` (ou `guardians.N.guardianId`), com “Informe antes a data de nascimento deste responsável legal”.
- Alteração de vínculo verifica parentesco antes de verificar perda do último legal — `patient.guardian_invalid` em `relationship` precede `patient.last_legal_guardian`.
- Responsável menor é permitido; a tela apresenta aviso — sem erro.
- Versão da edição, inativação e reativação deve ser atual — `resource.version_conflict`.
- Edição e novos vínculos recusam pessoa inativa — `patient.inactive`.
- Edição valida exigências somente dos campos alterados no resultado mesclado; CPF novo desmarca pendência — `validation_failed` no campo.
- Remover CPF sem documento nem pendência válida é recusado — `validation_failed` em `cpf`.
- Pendências calculadas para CPF ausente/pendente, telefone, nascimento, sexo e legal ausente; rótulos do contrato — sem erro.
- Encerrar ou alterar vínculo compara antes/depois e só recusa se remover o último legal efetivo de menor ativo; após óbito, vínculos financeiros e o legal já sem efeito podem ser alterados/encerrados; histórico permanece — `patient.last_legal_guardian`.
- Inativação comum do último legal é recusada; óbito é aceito e gera pendência no dependente — `patient.last_legal_guardian` ou sucesso no óbito.
- Revelar identificadores exige permissão própria, até 30/hora e 100/dia — `access.forbidden` ou `patient.usage_limit_reached`.
- Respostas de leitura usam máscaras curtas; números completos somente em `revealIdentifiers` — sem erro.
- Destino de duplicado deve ser outra pessoa ativa e sem relação de responsável/dependente, inclusive indireta — `patient.invalid_duplicate_target`.
- Unificação transfere identificadores ausentes e vínculos ativos; vínculos coincidentes são consolidados, podendo ultrapassar quatro responsáveis no destino — sucesso atômico.
- Unificação registra a interseção dos canais quando ambos têm consentimento e o estado do correto muda — `origin: duplicate_merge`.
- Reativar cadastro já ativo é recusado com `validation_failed` (caminho vazio, “O cadastro já está ativo”), sem alterar versão/data; versão divergente continua `resource.version_conflict`.
- Reativar óbito ou duplicado exige `patients.write` em `session.networkPermissions` — `access.forbidden` sem essa permissão de rede. Para os demais motivos basta `patients.write` nas permissões efetivas da unidade. Reativar duplicado acrescenta revogações dos canais remanescentes ao histórico, sem alterar os consentimentos do cadastro correto.
- Revogação total (`channels: []`) é aceita para inativo e menor sem legal efetivo, sem termo. Se solicitada por responsável, exige vínculo atual ou histórico com a pessoa — `consent.guardian_required` para responsável alheio.
- Revogação parcial mantém canais contidos no último registro da finalidade, o mesmo `givenBy` e `givenByGuardianId` e exatamente o mesmo `termId` — outro termo devolve `consent.term_invalid`. Não restabelece a eficácia perdida dos canais restantes.
- Qualquer canal novo ou troca de autor é autorização, mesmo com menos canais: exige pessoa ativa (`patient.inactive`), termo publicado da finalidade (`consent.term_invalid`) e, para menor, responsável legal efetivo; adulto pode autorizar por si ou por curador legal efetivo (`consent.guardian_required`).
- Estado de contato verifica, nesta ordem, `inactive`, `not_authorized`, `giver_no_longer_valid`, `no_contact`; menor usa contatos próprios e dos responsáveis legais; WhatsApp exige telefone marcado.
- Aos 18, autorização dada por mãe/pai/tutor/guardião perde eficácia; curador de adulto segue a regra do contrato — `giver_no_longer_valid` quando aplicável.
- Rascunhos visíveis e gerenciáveis só com `admin.settings.manage` de rede; versões crescentes — `access.forbidden`.
- Publicação grava os CNPJs ativos do tenant no rascunho; repetir publicação devolve o termo sem alterar o snapshot, recalculando `controllersOutdated` pelos CNPJs ativos.
- `controllers` no store do tenant contém os controladores ativos; mutações de CNPJ pelo mock administrativo sincronizam essa lista no mesmo tenant. Controladores são ordenados por razão social e depois CNPJ. Rascunhos mostram a prévia atual; publicados calculam `controllersOutdated` por CNPJ ausente.
- Erros em consentimentos iniciais apontam `initialConsents.N.termId` ou `initialConsents.N.givenByGuardianIndex`; cadastro e consentimentos continuam atômicos.

Os termos e seus controladores são fictícios, sem valor jurídico. Telas de consentimento e de termos foram acrescentadas na T-0006. A implementação real, persistência, auditoria e segurança pertencem à integração do Claude.

## Revisão T-0007

- `PATCH` apenas com versão e/ou confirmações de duplicidade é recusado: `validation_failed`, caminho vazio, “Nenhuma alteração para salvar”.
- Não é possível apagar nascimento de quem tem responsável legal ativo: `validation_failed` em `birthDate`.
- Autorização do próprio titular exige nascimento: `validation_failed` em `givenBy` (ou `initialConsents.N.givenBy`). Revogações totais e parciais continuam permitidas.
- Nova autorização exige que `controllers` do termo inclua o CNPJ da unidade ativa: `consent.term_invalid` em `termId`. A comparação usa `session.units.find(unit => unit.id === session.activeUnitId).legalEntityCnpj`, incluindo CNPJ alfanumérico, sem mapa paralelo por entidade. Alterações administrativas continuam sincronizando a lista de controladores ativos usada na publicação dos termos. A validação não impede revogar.
- O mock administrativo apresenta “Paciente” nas listas gerais. Nome exibido só na consulta por `entityId` com `patients.read`.
- A busca global só consulta pessoas com Enter ou a ação explícita. Esse comportamento é da tela; o mock mantém os contadores por chamada.

Rodada 2 (contratos 0.3.4): tela e mock usam o CNPJ da unidade ativa e a permissão de escrita de rede fornecidos pela sessão. A tela oferece primeiro os termos publicados que nomeiam esse CNPJ, do mais recente ao mais antigo, sinaliza os demais e não os seleciona por padrão. `controllersOutdated` continua sendo um aviso sobre a rede inteira e não decide a cobertura da unidade.
