// `changes` de um evento de auditoria em linhas legíveis (pt-BR) para a tela de detalhe
// (revisão final do M01). As chaves e os valores conhecidos — os campos permitidos por ação em
// apps/api/src/core/audit/masking.ts — ganham rótulo; `before`/`after` viram "antes → depois";
// objetos e listas vazios somem. Chave ou valor desconhecido (ação nova) aparece como veio.
import { PERMISSION_CATALOG, PROBLEM_CODES, problemCodeInfo, type ProblemCode } from "@sl/contracts";
import * as C from "@sl/contracts";
import { formatNumber } from "@/lib/format";

export interface ChangeRow {
  label: string;
  value: string;
}
export interface ChangeContext {
  /** Unidades conhecidas (as da sessão), para trocar o id pelo nome. */
  units?: readonly { id: string; name: string }[];
  /** Inferido dos campos do evento CRM, para preservar os rótulos de agendamentos. */
  crmList?: C.CrmList;
  /** Inferido do tipo para não trocar os rótulos das exportações. */
  dataImport?: boolean;
  /** (ADR-0060) Evento de vacina, apresentação ou ficha clínica: "route" é a via, e não a rota da API. */
  catalog?: boolean;
}

/** Valor que a API grava no lugar de dados sensíveis. */
const MASK = "[oculto]";

const KEY_LABELS: Record<string, string> = {
  displayName: "Nome de exibição",
  contentType: "Tipo do arquivo",
  size: "Tamanho (bytes)",
  width: "Largura (pixels)",
  height: "Altura (pixels)",
  sha256: "SHA-256",
  fileSize: "Tamanho do arquivo (bytes)",
  tables: "Tabelas",
  rows: "Linhas",
  format: "Formato",
  created: "Novos",
  minors: "Menores",
  pending: "Ainda sem CPF",
  linked: "Ligados a um cadastro que já existia",
  alreadyImported: "Já importados",
  conflicts: "CPF de outra pessoa",
  excluded: "Fora da carga",
  review: "Para a recepção conferir",
  warnings: "Campos descartados",
  errors: "Recusas do cadastro",
  alreadyRegistered: "Já cadastrados",
  invalid: "Inválidos",
  processed: "Linhas processadas",
  errorType: "Tipo da falha",
  download: "Download",
  maxDownloads: "Máximo de downloads",
  downloads: "Downloads",

  previousStatus: "Situação anterior",
  itemKind: "Tipo do item",
  itemId: "Item",
  price: "Preço",
  validFrom: "Início da vigência",
  contactId: "Registro de contato",
  byAuthor: "Anulado pelo autor",
  resolution: "Destino da diferença",
  expired: "Venceu na viagem",
  received: "Doses recebidas",
  counted: "Doses contadas",
  discrepancy: "Diferença na conferência",
  lines: "Lotes",
  outOfRange: "Temperatura fora da faixa",
  temperature: "Temperatura da caixa (°C)",
  nfeKey: "Chave da NF-e de transferência",
  consumableId: "Insumo",
  consumableCount: "Insumos",
  consumables: "Insumos",
  countedLines: "Insumos contados",
  quantity: "Quantidade",
  category: "Categoria",
  unit: "Unidade de controle",
  gtin: "GTIN",
  ncm: "NCM",
  cest: "CEST",
  taxClassCode: "Classificação da CBS e do IBS",
  crossEntity: "Entre CNPJs",
  toUnitId: "Unidade de destino",
  fromUnitId: "Unidade de origem",
  saleUnitId: "Unidade da venda",
  cashIncomeLimit: "Limite de receita extra no caixa",
  mode: "Modo do lançamento",
  postReviewedAt: "Conferência posterior em",
  recurringId: "Modelo da despesa fixa",
  expectedAccountId: "Conta prevista",
  lastDueOn: "Último vencimento",
  firstDueOn: "Primeiro vencimento",
  decisionNote: "Nota da decisão",
  targetId: "Lançamento",
  target: "Tipo do lançamento",
  attempts: "Tentativas",
  errorCode: "Código do erro",
  environment: "Ambiente",
  packages: "Pacotes",
  lossMovementId: "Movimento da perda",
  lossReason: "Motivo da perda",
  productDiscarded: "Produto descartado",
  duplicatedFromId: "Pacote de origem da cópia",
  unitIds: "Unidades autorizadas",
  usageMonths: "Prazo de uso (meses)",
  list: "Lista",
  consentRevoked: "Autorização retirada",
  package: "Pacote",
  package_term: "Termo do pacote",
  ageFromMonths: "Idade inicial (meses)",
  ageToMonths: "Idade final (meses)",
  vaccineName: "Vacina",
  doses: "Número de doses",
  intervalDays: "Intervalo sugerido (dias)",
  position: "Ordem de aplicação",
  body: "Texto",
  totalDoses: "Total de doses",

  slotMinutes: "Intervalo entre horários (minutos)",
  capacityPerSlot: "Vagas por horário",
  minNoticeMinutes: "Antecedência mínima (minutos)",
  maxAdvanceDays: "Antecedência máxima (dias)",
  periods: "Quantidade de períodos",
  affectedAppointments: "Agendamentos afetados",
  date: "Data",
  time: "Hora",
  items: "Doses",
  toSell: "Doses a vender",
  overbookReason: "Motivo do encaixe",
  reserved: "Doses reservadas",
  beforeDueDate: "Avisos de intervalo mínimo",
  fromId: "Agendamento anterior",
  releasedDoses: "Doses liberadas",
  withoutReservation: "Doses sem reserva",
  byJob: "Registrado automaticamente",
  channel: "Canal",
  outcome: "Resultado do contato",
  reply: "Resposta",
  template: "Modelo da mensagem",
  released: "Reservas liberadas",
  reReserved: "Doses reservadas novamente",
  withoutStock: "Doses sem estoque",

  enabled: "Emissão automática ligada",
  taxRegime: "Regime tributário",
  municipalityCode: "Código IBGE do município",
  serviceCode: "Código de tributação nacional do serviço",
  issRate: "ISS (%)",
  cbsRate: "CBS (%)",
  ibsRate: "IBS (%)",
  amount: "Valor",

  cardGroup: "Linha no cartão de vacinas",
  alsoCovers: "Também conta para",
  kind: "Tipo",
  action: "Ação",
  screeningVersion: "Versão da triagem",
  entitlementId: "Direito de dose",
  lotId: "Lote",
  applicationId: "Aplicação",
  registry: "Registro profissional",
  council: "Conselho",
  results: "Resultados",
  truncated: "Resultados limitados",
  includeInactive: "Incluir inativos",
  dateFilter: "Filtro de nascimento",
  fields: "Campos alterados",
  identifiers: "Identificadores",
  guardians: "Responsáveis",
  consents: "Consentimentos",
  acknowledgedDuplicates: "Duplicidades confirmadas",
  candidates: "Candidatos",
  reasons: "Motivos",
  duplicateOfId: "Cadastro correto",
  moved: "Dados transferidos",
  dependents: "Dependentes",
  previousReason: "Motivo anterior",
  patientId: "Pessoa",
  guardianId: "Responsável",
  relationship: "Parentesco",
  isLegal: "Responsável legal",
  isFinancial: "Responsável financeiro",
  newGuardian: "Novo responsável",
  purpose: "Finalidade",
  channels: "Canais",
  givenBy: "Quem autorizou",
  termVersion: "Versão do termo",
  bucket: "Limite de uso",
  limit: "Limite",
  windowHours: "Janela (horas)",
  version: "Versão",
  controllers: "CNPJs controladores",
  fullName: "Nome civil",
  socialName: "Nome social",
  birthDate: "Data de nascimento",
  sex: "Sexo",
  motherName: "Nome da mãe",
  motherUndeclared: "Mãe não declarada",
  isPatient: "Também é paciente",
  cpf: "CPF",
  cpfPending: "Ainda sem CPF",
  cns: "CNS",
  foreignDocument: "Documento estrangeiro",
  phones: "Telefones",
  number: "Número",
  whatsapp: "WhatsApp",
  address: "Endereço",
  postalCode: "CEP",
  street: "Logradouro",
  complement: "Complemento",
  district: "Bairro",
  notes: "Observações administrativas",
  deceasedOn: "Data do óbito",
  inactivationReason: "Motivo da inativação",
  inactivationNote: "Detalhes da inativação",
  registeredUnitId: "Unidade de cadastro",
  termId: "Termo",
  givenByGuardianId: "Responsável que autorizou",
  endReason: "Motivo do encerramento",
  initialConsents: "Consentimentos iniciais",
  acknowledgedDuplicateIds: "Cadastros com duplicidade confirmada",
  via: "Forma de acesso",
  reason: "Motivo",
  failedAttempts: "Tentativas com falha",
  lockedMinutes: "Bloqueio (minutos)",
  method: "Método",
  stage: "Etapa",
  remaining: "Códigos de recuperação restantes",
  recoveryCodes: "Códigos de recuperação gerados",
  recoveryCodesRemoved: "Códigos de recuperação apagados",
  scope: "Abrangência",
  sessionsRevoked: "Sessões encerradas",
  devicesRevoked: "Dispositivos confiáveis removidos",
  route: "Rota",
  permission: "Permissão",
  permissions: "Permissões",
  permissionsAdded: "Permissões incluídas",
  permissionsRemoved: "Permissões removidas",
  requestedUnitId: "Unidade solicitada",
  rule: "Regra",
  roleId: "Papel",
  roleName: "Papel",
  roles: "Papéis",
  rolesAdded: "Papéis incluídos",
  unitId: "Unidade",
  unitName: "Unidade",
  from: "De",
  to: "Para",
  origin: "Origem",
  cnpj: "CNPJ",
  corporateName: "Razão social",
  tradeName: "Nome fantasia",
  legalEntityId: "Pessoa jurídica (CNPJ)",
  name: "Nome",
  description: "Descrição",
  unitCode: "Código da unidade",
  city: "Cidade",
  uf: "UF",
  timezone: "Fuso horário",
  cnes: "CNES",
  memberships: "Vínculos",
  added: "Vínculos incluídos",
  removed: "Vínculos removidos",
  email: "E-mail",
  expiresAt: "Válida até",
  hadMfa: "Tinha MFA cadastrado",
  status: "Situação",
  sessionIdleMinutes: "Inatividade da sessão (min)",
  sessionMaxHours: "Duração máxima da sessão (h)",
  mfaReauthIdleHours: "MFA pedido de novo após (horas sem uso)",
  sessionsShortened: "Sessões abertas encurtadas",
  ipLocked: "Endereço IP bloqueado no momento",
  pendingStep: "Passo pendente",
  before: "Antes",
  after: "Depois",
  // (ADR-0066) O Envio ao DATASUS.
  sending: "Envio ligado",
  sendingBefore: "Envio ligado antes",
  sendsFrom: "Início do envio",
  credentialChanged: "Credencial trocada",
  decision: "Decisão",
  cause: "Causa",
  state: "Situação",
};

/** (ADR-0060) Os campos do catálogo de vacinas, que têm outro nome nos outros eventos. */
const CATALOG_KEY_LABELS: Record<string, string> = {
  route: "Via",
  abbreviation: "Sigla",
  immunizerType: "Tipo de imunizante",
  sipniCode: "Código do SI-PNI",
  aliases: "Nomes alternativos",
  manufacturer: "Fabricante",
  tradeName: "Nome comercial",
  anvisaRegistration: "Registro ANVISA",
  rndsManufacturerCode: "Fabricante na RNDS",
  dosesPerVial: "Doses por frasco",
  vialsPerPack: "Frascos por embalagem",
  openVialHours: "Validade depois de aberto (horas)",
  volumeMl: "Volume do frasco ou da seringa (mL)",
  storageMinC: "Temperatura mínima (°C)",
  storageMaxC: "Temperatura máxima (°C)",
  rights: "Direito de uso da foto",
  url: "Link da bula",
  edition: "Edição da bula",
  documentDate: "Data da bula",
  revision: "Revisão",
  replacedRevision: "Revisão substituída",
  fieldsChanged: "Campos da ficha alterados",
  sourceTitle: "Fonte",
  sourceDate: "Data da fonte",
  council: "Conselho de quem publicou",
};
const CATALOG_VALUE_LABELS: Record<string, Record<string, string>> = {
  route: C.VACCINE_ROUTE_LABELS,
  immunizerType: C.IMMUNIZER_TYPE_LABELS,
  rights: C.CATALOG_IMAGE_RIGHTS_LABELS,
  fieldsChanged: {
    ...C.CATALOG_CLINICAL_FIELD_LABELS,
    sourceTitle: "Fonte",
    sourceEdition: "Edição da fonte",
    sourceDate: "Data da fonte",
    sourceUrl: "Link da fonte",
  },
};

const VALUE_LABELS: Record<string, Record<string, string>> = {
  itemKind: C.SALE_ITEM_KIND_LABELS,
  format: { csv: "CSV", xlsx: "Excel (.xlsx)" },
  previousStatus: {
    ...C.TENANT_EXPORT_STATUS_LABELS,
    in_transit: "Em trânsito",
    done: "Concluída",
    reversed: "Estornada",
  },
  overbookReason: C.APPOINTMENT_OVERBOOK_REASON_LABELS,
  decision: {
    replace: "Retificar",
    exclude: "Excluir da RNDS",
    keep: "Manter na RNDS",
    external: "Registrada por outra via",
    release: "Liberar para envio",
  },
  cause: C.OFFICIAL_RECORD_EXCLUSION_CAUSE_LABELS,
  state: C.OFFICIAL_RECORD_STATE_LABELS,
  channel: C.CONSENT_CHANNEL_LABELS,
  list: C.CRM_LIST_LABELS,
  outcome: C.APPOINTMENT_CONTACT_OUTCOME_LABELS,
  reply: C.MESSAGE_REPLY_LABELS,
  template: C.OUTBOUND_MESSAGE_TEMPLATE_LABELS,

  taxRegime: C.FISCAL_TAX_REGIME_LABELS,
  cardGroup: C.VACCINE_CARD_GROUP_LABELS,
  alsoCovers: C.VACCINE_CARD_GROUP_LABELS,
  action: C.AUDIT_ACTION_LABELS,
  category: C.CONSUMABLE_CATEGORY_LABELS,
  unit: C.CONSUMABLE_UNIT_LABELS,
  kind: {
    ...C.CONSUMABLE_MOVEMENT_KIND_LABELS,
    ...C.SCHEDULE_EXCEPTION_KIND_LABELS,
    ...C.DATA_IMPORT_KIND_LABELS,
    ...C.FINANCE_TRANSFER_KIND_LABELS,
    name: "Nome",
    cpf: "CPF",
    cpf_lookup: "Consulta de CPF",
    cpf_or_phone: "CPF ou telefone",
    cns: "CNS",
    foreign_document: "Documento estrangeiro",
    phone: "Telefone",
    duplicate_check: "Conferência de duplicidade",
  },
  relationship: C.GUARDIAN_RELATIONSHIP_LABELS,
  purpose: C.CONSENT_PURPOSE_LABELS,
  channels: C.CONSENT_CHANNEL_LABELS,
  givenBy: C.CONSENT_GIVEN_BY_LABELS,
  previousReason: C.INACTIVATION_REASON_LABELS,
  reasons: C.DUPLICATE_REASON_LABELS,
  bucket: {
    patient_search: "Buscas",
    patient_view: "Cadastros abertos",
    identifier_reveal: "Mostrar documentos",
    searches: "Buscas",
    identifier_misses: "Documentos sem resultado",
    views: "Cadastros abertos",
    reveals: "Mostrar documentos",
    search: "Buscas",
    identifier_miss: "Documentos sem resultado",
    view: "Cadastros abertos",
    reveal: "Mostrar documentos",
  },
  reason: {
    ...C.APPOINTMENT_CANCEL_REASON_LABELS,
    ...C.INACTIVATION_REASON_LABELS,
    ...C.DUPLICATE_REASON_LABELS,
    account_locked: "Acesso bloqueado por excesso de tentativas",
    invalid_credentials: "E-mail ou senha incorretos",
    account_disabled: "Usuário desativado",
    temporary_password_expired: "Senha provisória vencida",
    temporary_password: "Troca da senha provisória",
    user_request: "Pedido do próprio usuário",
    current_password_invalid: "Senha atual não confere",
    too_many_attempts: "Excesso de senhas atuais erradas (sessão encerrada)",
  },
  via: {
    whatsapp: "WhatsApp",
    phone_call: "Ligação",
    sms: "SMS",
    email: "E-mail",
    in_person: "Presencial",
    password: "Senha",
    trusted_device: "Senha e dispositivo confiável",
    password_change: "Troca da senha provisória",
    totp: "Código do aplicativo autenticador",
    recovery_code: "Código de recuperação",
    mfa_enrollment: "Cadastro do MFA",
  },
  method: { ...C.CONSENT_METHOD_LABELS, totp: "Aplicativo autenticador", recovery_code: "Código de recuperação" },
  stage: { enrollment: "Cadastro do MFA" },
  scope: {
    current: "A atual",
    single: "Uma específica",
    others: "Todas as outras",
    all: "Todos",
    unit: "Unidade",
    network: "Rede inteira",
    ip: "Endereço IP de origem",
    device: "Dispositivo confiável",
    mfa: "Verificação em duas etapas (MFA)",
  },
  pendingStep: {
    password_change_required: "Troca da senha provisória",
    mfa_required: "Código do MFA",
    mfa_enrollment_required: "Cadastro do MFA",
  },
  origin: {
    ...C.CONSENT_ORIGIN_LABELS,
    "catalog:import-vaccines": "Importação do catálogo SBIm",
    "admin:bootstrap": "Comando de primeiro acesso (admin:bootstrap)",
    "admin:recover": "Comando de recuperação de acesso (admin:recover)",
  },
  rule: {
    network_only: "Permissão só de rede em papel de unidade",
    permissions_exceed: "Permissões além das suas",
    role_exceeds_operator: "Papel com permissões além das suas",
    last_admin: "Último administrador da rede",
    last_admin_permission: "Permissão que só os administradores atuais têm",
    unit_inactive: "Unidade desativada",
    self: "Os próprios vínculos",
    network_target: "Usuário com vínculo de rede",
    unit_out_of_scope: "Unidade fora do seu alcance",
    network_role: "Papel de rede",
  },
  resolution: C.STOCK_TRANSFER_RESOLUTION_LABELS,
  status: {
    ...C.STOCK_TRANSFER_STATUS_LABELS,
    active: "Ativo",
    inactive: "Inativo",
    disabled: "Desativado",
    ...C.PACKAGE_TERM_STATUS_LABELS,
  },
  rolesAdded: { network_admin: "Administrador da rede" },
};

const PERMISSION_KEYS = new Set(["permission", "permissions", "permissionsAdded", "permissionsRemoved"]);
/** Chaves cujo valor é o id de uma unidade (`from`/`to`: troca de unidade ativa). */
const UNIT_KEYS = new Set(["unitId", "requestedUnitId", "from", "to", "fromUnitId", "toUnitId", "saleUnitId"]);
const PERMISSION_LABELS = new Map<string, string>(PERMISSION_CATALOG.map((p) => [p.code, p.description]));
const PROBLEM_CODE_SET = new Set<string>(PROBLEM_CODES.map((p) => p.code));
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isEmpty = (value: unknown) =>
  value === null ||
  value === undefined ||
  value === "" ||
  (Array.isArray(value) && value.length === 0) ||
  (isRecord(value) && Object.values(value).every(isEmpty));
/** `{ before, after }` (só essas chaves): um par "antes → depois". */
const isPair = (value: unknown): value is { before?: unknown; after?: unknown } =>
  isRecord(value) &&
  Object.keys(value).length > 0 &&
  Object.keys(value).every((key) => key === "before" || key === "after");

export const labelOf = (key: string, ctx: ChangeContext = {}): string =>
  key
    .split(".")
    .map((part) => (ctx.catalog && CATALOG_KEY_LABELS[part]) || (KEY_LABELS[part] ?? part))
    .join(" › ");

function formatScalar(key: string, value: unknown, ctx: ChangeContext): string {
  if (key === "cardGroup" && value === null) return "Outras vacinas";
  if (value === null || value === undefined || value === "") return "—";
  if (value === MASK) return "(oculto)";
  if (typeof value === "boolean") return value ? "Sim" : "Não";
  if (typeof value === "number") return formatNumber(value);
  if (typeof value !== "string") return JSON.stringify(value);
  if (key === "reason" && ctx.crmList) {
    const reason = C.CrmContactVoidReasonSchema.safeParse(value);
    if (reason.success) return C.CRM_CONTACT_VOID_REASON_LABELS[reason.data];
  }
  if (key === "outcome" && ctx.crmList) {
    const outcome = C.CrmContactOutcomeSchema.safeParse(value);
    if (outcome.success) return C.CRM_CONTACT_OUTCOME_LABELS[outcome.data];
  }
  if (key === "previousStatus" && ctx.dataImport) {
    const status = C.DataImportStatusSchema.safeParse(value);
    if (status.success) return C.DATA_IMPORT_STATUS_LABELS[status.data];
  }
  const known = (ctx.catalog && CATALOG_VALUE_LABELS[key]?.[value]) || VALUE_LABELS[key]?.[value];
  if (known) return known;
  if (key === "fields" || key === "identifiers")
    return value
      .split(".")
      .map((part) => labelOf(part, ctx))
      .join(" › ");
  if (key === "reason" && PROBLEM_CODE_SET.has(value)) return problemCodeInfo(value as ProblemCode).message;
  if (PERMISSION_KEYS.has(key)) return PERMISSION_LABELS.get(value) ?? value;
  if (UNIT_KEYS.has(key)) return ctx.units?.find((unit) => unit.id === value)?.name ?? value;
  if ((key === "date" || key === "documentDate" || key === "sourceDate") && /^\d{4}-\d{2}-\d{2}$/.test(value))
    return value.split("-").reverse().join("/");
  if (ISO_DATETIME.test(value) && !Number.isNaN(Date.parse(value))) return dateTime.format(new Date(value));
  return value;
}

function formatItem(key: string, item: unknown, ctx: ChangeContext): string {
  if (!isRecord(item)) return formatScalar(key, item, ctx);
  const routine = C.NotificationRoutineSchema.safeParse(item.routine);
  if (key === "items" && routine.success) {
    const label = C.NOTIFICATION_ROUTINE_CATALOG[routine.data].label;
    return `${label}: ${item.enabled ? "Ligada" : "Desligada"}${typeof item.days === "number" ? `; Antecedência: ${item.days} dias` : ""}`;
  }
  // Vínculo (papel × unidade): "Recepção (Ponta Verde)"; vínculo de rede: "(rede inteira)".
  if (typeof item.roleName === "string")
    return `${item.roleName} (${typeof item.unitName === "string" ? item.unitName : "rede inteira"})`;
  return Object.entries(item)
    .filter(([, value]) => !isEmpty(value))
    .map(([field, value]) => `${labelOf(field)}: ${formatValue(field, value, ctx)}`)
    .join("; ");
}

function formatValue(key: string, value: unknown, ctx: ChangeContext): string {
  if (Array.isArray(value)) return value.map((item) => formatItem(key, item, ctx)).join(", ");
  if (isRecord(value)) return formatItem(key, value, ctx);
  return formatScalar(key, value, ctx);
}

function walk(rows: ChangeRow[], prefix: string[], key: string, value: unknown, ctx: ChangeContext) {
  if (isEmpty(value) && !(key === "cardGroup" && value === null)) return;
  const contextualLabel =
    key === "items" &&
    Array.isArray(value) &&
    value.some((item) => isRecord(item) && C.NotificationRoutineSchema.safeParse(item.routine).success)
      ? "Rotinas de avisos"
      : key === "lines" && Array.isArray(value) && value.some((item) => isRecord(item) && "consumableId" in item)
        ? "Insumos"
        : key === "kind" && typeof value === "string" && value in C.SCHEDULE_EXCEPTION_KIND_LABELS
          ? "Tipo de exceção"
          : key === "via" &&
              typeof value === "string" &&
              ["whatsapp", "phone_call", "sms", "email", "in_person"].includes(value)
            ? "Confirmação por"
            : labelOf(key, ctx);
  const label = [...prefix, contextualLabel].join(" › ");
  if (isPair(value)) {
    const { before, after } = value;
    if (isRecord(before) || isRecord(after)) {
      pairRows(rows, [...prefix, labelOf(key)], before, after, ctx);
    } else {
      rows.push({ label, value: `${formatValue(key, before, ctx)} → ${formatValue(key, after, ctx)}` });
    }
    return;
  }
  if (isRecord(value)) {
    for (const [field, item] of Object.entries(value)) walk(rows, [...prefix, labelOf(key)], field, item, ctx);
    return;
  }
  rows.push({ label, value: formatValue(key, value, ctx) });
}

function pairRows(rows: ChangeRow[], prefix: string[], before: unknown, after: unknown, ctx: ChangeContext) {
  const b = isRecord(before) ? before : {};
  const a = isRecord(after) ? after : {};
  for (const field of new Set([...Object.keys(b), ...Object.keys(a)])) {
    if (isEmpty(b[field]) && isEmpty(a[field])) continue;
    rows.push({
      label: [...prefix, labelOf(field, ctx)].join(" › "),
      value: `${formatValue(field, b[field], ctx)} → ${formatValue(field, a[field], ctx)}`,
    });
  }
}

/** Linhas "rótulo: valor" do `changes` (vazio = nada a mostrar). */
export function describeChanges(changes: Record<string, unknown> | null, ctx: ChangeContext = {}): ChangeRow[] {
  if (!changes) return [];
  ctx = {
    ...ctx,
    crmList: C.CrmListSchema.safeParse(changes.list).data ?? ctx.crmList,
    dataImport: C.DataImportKindSchema.safeParse(changes.kind).success || ctx.dataImport,
  };
  const rows: ChangeRow[] = [];
  const { before, after, ...rest } = changes;
  // Alteração de cadastro: `before`/`after` no topo, só com os campos que mudaram.
  if (isRecord(before) || isRecord(after)) pairRows(rows, [], before, after, ctx);
  else {
    if (before !== undefined) rest.before = before;
    if (after !== undefined) rest.after = after;
  }
  for (const [key, value] of Object.entries(rest)) walk(rows, [], key, value, ctx);
  return rows;
}
