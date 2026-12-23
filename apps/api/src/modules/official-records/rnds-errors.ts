import { OFFICIAL_RECORD_REVIEW_CODES, type OfficialRecordTarget, type OfficialRecordState } from '@sl/contracts';
import type { RiaMissing } from './ria-bundle.js';

/**
 * As respostas da RNDS em português (ADR-0066): cada motivo com a mensagem e o cadastro que o resolve. O texto livre do
 * `OperationOutcome` pode trazer documento e nome, então só os códigos oficiais (CodeSystem RNDSErros 1.0.0) são lidos.
 */
export interface RndsIssue {
  readonly code: string;
  readonly message: string;
  readonly target: OfficialRecordTarget | null;
}

const issue = (code: string, target: OfficialRecordTarget | null, message: string): RndsIssue => ({
  code,
  message,
  target,
});

export const MISSING_ISSUES: Readonly<Record<RiaMissing, RndsIssue>> = {
  requester_id: issue(
    'requester_id',
    'settings',
    'Falta a credencial da unidade na RNDS. Abra a configuração do envio.',
  ),
  patient_identifier: issue(
    'patient_identifier',
    'patient',
    'Falta o CPF ou o CNS do paciente. Abra a ficha para completar o cadastro.',
  ),
  unit_cnes: issue('unit_cnes', 'unit', 'Falta o CNES da unidade. Abra o cadastro da unidade para completar.'),
  professional_cns: issue(
    'professional_cns',
    'professional',
    'Falta o CNS do aplicador. Abra o cadastro do profissional para completar o registro.',
  ),
  sipni_code: issue(
    'sipni_code',
    'vaccine',
    'A vacina está sem um código ativo do SI-PNI. Abra o catálogo para escolher o código.',
  ),
  manufacturer_code: issue(
    'manufacturer_code',
    'product',
    'Falta o código do fabricante na apresentação. Abra o catálogo para completar.',
  ),
  dose_code: issue(
    'dose_code',
    'responsible',
    'A tabela do PNI não tem um código para esta dose desta vacina no serviço privado. O responsável técnico precisa conferir.',
  ),
  context: issue(
    'context',
    'context',
    'Falta o grupo de atendimento e a condição maternal. Quem aplicou completa a informação.',
  ),
  leprosy_contact: issue(
    'leprosy_contact',
    'context',
    'Na BCG, falta dizer se a pessoa tem contato com hanseníase. Quem aplicou completa a informação.',
  ),
  clinical_data: issue(
    'clinical_data',
    'responsible',
    'Os dados da aplicação estão incompletos. O responsável técnico precisa conferir o registro.',
  ),
};

export const RNDS_INVALID_DATA_CODE = 'RNDS-DADOS';

const ISSUES: readonly RndsIssue[] = [
  ...Object.values(MISSING_ISSUES),
  issue('RNDS-FALTA', null, 'Falta um dado do cadastro para enviar.'),
  // O que falta e a lista não consegue apontar sozinha (um dado gravado que não serve): a mensagem gravada diz qual.
  issue(RNDS_INVALID_DATA_CODE, 'responsible', MISSING_ISSUES.clinical_data.message),
  issue('RNDS-CONTEXTO', 'context', MISSING_ISSUES.leprosy_contact.message),
  issue(
    'RNDS-PERFIL',
    'responsible',
    'O registro não passou na conferência do padrão oficial. Avise o suporte do CRM.',
  ),
  issue('RNDS-CONFERIR', null, 'O retorno do envio ficou incerto. O CRM está consultando a RNDS antes de repetir.'),
  issue('RNDS-NAO-LOCALIZADO', null, 'A RNDS confirmou que o pedido não chegou lá. O CRM vai enviar de novo sozinho.'),
  issue(
    'RNDS-DUPLICADA',
    null,
    'A RNDS diz que já existe um registro igual, mas o CRM não achou o vínculo. Confira se a dose foi enviada por outro sistema.',
  ),
  issue('RNDS-SEM-RESPOSTA', null, 'A RNDS não respondeu depois de várias tentativas. Tente de novo.'),
  issue('RNDS-INDISPONIVEL', null, 'A RNDS está fora do ar ou ocupada. O CRM tenta de novo sozinho.'),
  issue('RNDS-ACESSO', 'settings', 'A RNDS recusou o acesso. Confira a credencial e o CNES autorizado da unidade.'),
  issue('RNDS-PACIENTE', 'patient', 'A RNDS não encontrou o paciente. Confira o CPF ou o CNS na ficha.'),
  issue(
    'RNDS-PACIENTE-INATIVO',
    'patient',
    'O cadastro do paciente está inativo no CadSUS. Confira o CPF ou o CNS na ficha.',
  ),
  issue(
    'RNDS-PROFISSIONAL',
    'professional',
    'A RNDS não encontrou o profissional. Confira o CNS do aplicador no cadastro.',
  ),
  issue(
    'RNDS-VINCULO',
    'professional',
    'O aplicador não tem vínculo ativo com esta unidade no CNES. Atualize o CNES e tente de novo.',
  ),
  issue('RNDS-ESTABELECIMENTO', 'unit', 'A RNDS não reconheceu o CNES da unidade. Confira o cadastro da unidade.'),
  issue(
    'RNDS-CODIGO-INATIVO',
    'vaccine',
    'Um código usado está inativo na tabela oficial. Confira os códigos da vacina.',
  ),
  issue('RNDS-VACINA', 'vaccine', 'A RNDS não aceitou o código da vacina. Confira o código do SI-PNI no catálogo.'),
  issue('RNDS-FABRICANTE', 'product', 'A RNDS não aceitou o fabricante. Confira o código na apresentação da vacina.'),
  issue('RNDS-LOTE', 'responsible', 'A RNDS não aceitou o lote. O responsável técnico precisa conferir a aplicação.'),
  issue(
    'RNDS-LIMITE-DOSES',
    'responsible',
    'A RNDS já tem o número máximo de doses desta vacina para a pessoa. Confira o histórico.',
  ),
  issue('RNDS-DATA', 'responsible', 'A RNDS não aceitou a data da aplicação. O responsável técnico precisa conferir.'),
  issue(
    'RNDS-SUBSTITUICAO',
    'responsible',
    'A RNDS não aceitou a retificação: o registro anterior não confere ou já foi retificado.',
  ),
  issue(
    'RNDS-SEM-REGISTRO',
    'responsible',
    'O registro original não está confirmado neste ambiente. Confira antes de excluir.',
  ),
  issue('RNDS-EXCLUSAO', 'responsible', 'A RNDS não aceitou a exclusão. Só quem enviou o registro pode excluir.'),
  issue(
    'RNDS-RECUSADO',
    'responsible',
    'A RNDS recusou o registro sem dizer um motivo conhecido. O responsável técnico precisa conferir.',
  ),
  issue('RNDS-FALHA', null, 'O CRM não conseguiu preparar o registro. Ele tenta de novo sozinho.'),
  issue('SIM-LOTE', null, 'Lote não localizado no SI-PNI (simulação). Confira o lote e tente de novo.'),
  // Os códigos do transmissor anterior, que podem existir em linhas antigas da fila.
  issue(
    'RNDS-CREDENCIAMENTO',
    'settings',
    'A unidade ainda não tem a credencial da RNDS completa. Abra a configuração do envio.',
  ),
  issue('RNDS-COMBINACAO', 'responsible', MISSING_ISSUES.dose_code.message),
  issue('RNDS-TOKEN', 'settings', 'Não foi possível entrar na RNDS com a credencial da unidade.'),
];
const BY_CODE = new Map(ISSUES.map((i) => [i.code, i]));

export const rndsIssue = (code: string): RndsIssue => BY_CODE.get(code) ?? { ...BY_CODE.get('RNDS-RECUSADO')!, code };

/** Recusas que a configuração da unidade resolve: voltam à fila quando ela muda. */
export const RNDS_ACCESS_CODES = ['RNDS-ACESSO', 'RNDS-CREDENCIAMENTO', 'RNDS-TOKEN'];
/** O token ou o certificado deixou de valer: nenhuma dose da unidade passa, então a tentativa não conta. */
export const RNDS_TOKEN_ERRORS = ['ERR882', 'ERR883', 'ERR884', 'ERR931', 'ERR932'];
/** A RNDS diz, com código próprio, que o registro consultado não existe. */
export const RNDS_NOT_FOUND = ['ERR827', 'ERR829', 'MSG005', 'MSG006'];
export const RNDS_EXHAUSTED_CODE = 'RNDS-SEM-RESPOSTA';
export const RNDS_DUPLICATE_CODE = 'RNDS-DUPLICADA';
export const isReviewCode = (code: string | null): boolean =>
  code !== null && OFFICIAL_RECORD_REVIEW_CODES.includes(code);

/** Código oficial da RNDS → motivo do CRM. A ordem é a de prioridade quando a resposta traz vários. */
const OFFICIAL: readonly (readonly [string, readonly string[]])[] = [
  [RNDS_DUPLICATE_CODE, ['ERR866', 'ERR823', 'MSG010', 'MSG011', 'MSG017']],
  [
    'RNDS-SUBSTITUICAO',
    ['MSG007', 'MSG008', 'MSG009', 'ERR822', 'ERR867', 'ERR868', 'ERR869', 'ERR870', 'ERR872', 'ERR875'],
  ],
  [
    'RNDS-ACESSO',
    ['ERR833', 'ERR880', 'ERR881', 'ERR882', 'ERR883', 'ERR884', 'ERR897', 'ERR916', 'ERR930', 'ERR931', 'ERR932'],
  ],
  ['RNDS-VINCULO', ['ERR820', 'ERR821', 'ERR879', 'ERR906']],
  ['RNDS-PROFISSIONAL', ['ERR831', 'ERR832', 'ERR901', 'ERR988']],
  ['RNDS-PACIENTE-INATIVO', ['ERR934']],
  ['RNDS-PACIENTE', ['MSG001', 'ERR876', 'ERR895', 'ERR983', 'ERR987', 'ERR997']],
  ['RNDS-ESTABELECIMENTO', ['ERR886', 'ERR900', 'ERR902', 'ERR978']],
  ['RNDS-CODIGO-INATIVO', ['ERR815']],
  ['RNDS-VACINA', ['ERR819']],
  ['RNDS-LIMITE-DOSES', ['ERR817']],
  ['RNDS-CONTEXTO', ['ERR1011']],
  ['RNDS-FABRICANTE', ['ERR1012']],
  ['RNDS-LOTE', ['ERR1013']],
  ['RNDS-DATA', ['ERR830', 'ERR974', 'ERR1010']],
  ['RNDS-EXCLUSAO', ['ERR825', 'ERR826']],
  [
    'RNDS-INDISPONIVEL',
    [
      'ERR843',
      'ERR844',
      'ERR845',
      'ERR846',
      'ERR847',
      'ERR863',
      'ERR864',
      'ERR865',
      'ERR905',
      'ERR927',
      'ERR928',
      'ERR929',
      'ERR989',
      'ERR990',
      'ERR991',
      'ERR992',
      'ERR993',
      'ERR994',
      'ERR998',
      'ERR999',
    ],
  ],
  // Falha do nosso documento: quem resolve é o suporte, não a sala.
  [
    'RNDS-PERFIL',
    [
      'ERR802',
      'ERR807',
      'ERR808',
      'ERR811',
      'ERR812',
      'ERR813',
      'ERR814',
      'ERR824',
      'ERR841',
      'ERR862',
      'ERR885',
      'ERR887',
      'ERR888',
      'ERR917',
      'ERR918',
      'ERR919',
      'ERR920',
      'ERR921',
      'ERR922',
      'ERR923',
      'ERR924',
      'ERR970',
      'ERR996',
    ],
  ],
];

/** Os códigos oficiais citados na resposta, em qualquer campo. Nada além do código sai daqui. */
export const officialCodes = (body: string): string[] => [
  ...new Set([...body.matchAll(/\b(?:ERR\d{3,4}|MSG\d{3})\b/g)].map((m) => m[0])),
];

/**
 * O motivo de uma resposta sem sucesso. `official` guarda os códigos da RNDS para o suporte (vai para o evento, sem dado
 * da pessoa).
 */
export function classifyRndsError(status: number, body: string): { code: string; official: string | null } {
  const found = officialCodes(body);
  const official = found.length ? found.slice(0, 4).join(',') : null;
  for (const [code, list] of OFFICIAL) if (list.some((c) => found.includes(c))) return { code, official };
  if (status === 401 || status === 403) return { code: 'RNDS-ACESSO', official };
  if (status === 408 || status === 429 || status >= 500) return { code: 'RNDS-INDISPONIVEL', official };
  return { code: 'RNDS-RECUSADO', official };
}

/** O motivo que a tela mostra para uma situação que não é erro. */
export const STATE_MESSAGES: Partial<Record<OfficialRecordState, string>> = {
  previous_record:
    'Esta dose foi estornada e aplicada de novo, e a RNDS ainda pode ter o registro anterior. Se ele espera uma decisão, comece por ele: excluído de lá, este sai sozinho.',
  before_start:
    'A dose foi aplicada antes de a unidade começar a enviar por aqui. Confira se ela já foi registrada por outro sistema.',
  exclusion_decision:
    'A aplicação foi estornada, mas o registro continua na RNDS. Decida se ele deve ser excluído ou mantido.',
};

/** (ADR-0072) A correção feita na Central que não pode sair sozinha: por que ela espera, e o que fazer. */
export const CORRECTION_MESSAGES = {
  before_start:
    'Este registro foi corrigido, e a dose é anterior ao início do envio por aqui. Confira se o sistema anterior a registrou e se lá também está certo.',
  busy: 'Este registro corrige outro que está em conferência na RNDS. Quando a resposta chegar, ele segue sozinho.',
  used: 'Este registro corrige outro que já está na RNDS, e ela aceita uma retificação por registro. Comece pelo anterior: excluído de lá, este sai sozinho; mantido, a RNDS continua com a versão anterior.',
  other:
    'Este registro corrige outro que não pode ser retificado por aqui: a RNDS já usou a única retificação dele, ou ele foi registrado por outra via. Confira o registro anterior antes de decidir.',
} as const;
