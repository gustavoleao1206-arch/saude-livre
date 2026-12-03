import type { PatientCreateRequestParsed } from '@sl/contracts';
import type { RequestAuth } from '../../../core/auth/request-auth.js';
import { ProblemException } from '../../../core/errors/problem.exception.js';
import type { ClientInfo } from '../../../core/http/client-info.js';
import type { TenantContext } from '../../../core/tenancy/tenant-context.js';
import type { TenantDb } from '../../../core/tenancy/tenant-db.service.js';
import { nameColumns, sharesNameWord } from '../patient-rules.js';
import type { PatientStore } from '../patient-store.js';
import type { PatientsService } from '../patients.service.js';
import {
  EXCLUSIONS,
  type Exclusion,
  FIELD_WARNINGS,
  type FieldWarning,
  LEGACY_SOURCE,
  type MappedRow,
  REVIEW_REASONS,
  type ReviewReason,
} from './rows.js';

/**
 * Importação do cadastro de pacientes do SuaERPWeb (MIG-01, ADR-0023), linha a linha, pelo serviço de pacientes:
 * CPF e cartão SUS cifrados com índice cego, conferência de identificador em uso e de provável duplicidade,
 * pendências e auditoria (`patient.created` com a origem). O código de origem entra na mesma transação do cadastro
 * (`patient_legacy_refs`): rodar de novo pula o que já entrou. Com `dryRun`, só consulta e conta.
 *
 * O resultado tem só contagens e, para a lista de revisão, a linha, o código de origem, o id do cadastro e os motivos
 * (códigos). Nenhum nome, CPF, telefone ou data sai daqui.
 */

export interface ImportCounts {
  total: number;
  /** Cadastros novos (no `dryRun`, os que seriam criados). */
  created: number;
  /** Menores entre os novos, e os que entram como "ainda sem CPF". */
  createdMinors: number;
  createdCpfPending: number;
  /** Código ligado a um cadastro que já existia com o mesmo CPF. */
  linked: number;
  /** Código já importado antes: pulado. */
  alreadyImported: number;
  /** CPF cadastrado em outra pessoa (nome sem palavra em comum): não entra. */
  cpfConflicts: number;
  excluded: Record<Exclusion, number>;
  review: Record<ReviewReason, number>;
  warnings: Record<FieldWarning, number>;
  /** Recusas da API pelo código do problema. */
  errors: Record<string, number>;
}

export interface ReviewEntry {
  readonly line: number;
  readonly code: string | null;
  readonly patientId: string | null;
  readonly reasons: readonly string[];
}

export interface ImportResult {
  readonly counts: ImportCounts;
  readonly review: ReviewEntry[];
}

export interface ImportDeps {
  readonly service: PatientsService;
  readonly store: PatientStore;
  readonly db: TenantDb;
  readonly context: TenantContext;
}

export interface ImportParams {
  readonly auth: RequestAuth;
  readonly client: ClientInfo;
  /** Unidade de onde veio o relatório (onde os cadastros ficam registrados). */
  readonly unitId: string;
  readonly rows: readonly MappedRow[];
  readonly dryRun: boolean;
  /**
   * (ADR-0033) Chamado depois de cada linha, com as contagens em andamento (o mesmo objeto, que continua mudando):
   * a tela acompanha o progresso e, numa falha no meio, guarda as contagens até ali.
   */
  readonly onProgress?: (processed: number, counts: Readonly<ImportCounts>) => void;
  /** (ADR-0033) Conferido antes de cada linha: verdadeiro interrompe (a prévia cancelada para de consultar). */
  /** Conferido antes de cada linha; pode consultar o banco (a rede suspensa no meio da carga para ali). */
  readonly shouldStop?: () => boolean | Promise<boolean>;
}

const zeroed = <K extends string>(keys: readonly K[]) =>
  Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;

export function emptyCounts(): ImportCounts {
  return {
    total: 0,
    created: 0,
    createdMinors: 0,
    createdCpfPending: 0,
    linked: 0,
    alreadyImported: 0,
    cpfConflicts: 0,
    excluded: zeroed(EXCLUSIONS),
    review: zeroed(REVIEW_REASONS),
    warnings: zeroed(FIELD_WARNINGS),
    errors: {},
  };
}

export async function runLegacyImport(deps: ImportDeps, params: ImportParams): Promise<ImportResult> {
  const { auth, unitId, dryRun } = params;
  const tenantId = auth.session.tenantId;
  const counts = emptyCounts();
  const review: ReviewEntry[] = [];
  const scope = { tenantId, userId: auth.user.id, unitId };
  return deps.context.run(scope, async () => {
    const seenCodes = new Set<string>();
    const otherUnitRefs = await refsOfOtherUnits(deps, tenantId, unitId);
    /** No `dryRun`, os CPFs que as linhas anteriores teriam cadastrado (com o nome, para a conferência). */
    const plannedCpfs = new Map<string, string>();
    let processed = 0;
    for (const row of params.rows) {
      if (await params.shouldStop?.()) break;
      if (processed > 0) params.onProgress?.(processed, counts);
      processed += 1;
      counts.total += 1;
      for (const w of row.warnings) counts.warnings[w] += 1;
      const reasons: string[] = [...row.review];
      const note = (patientId: string | null) => {
        if (reasons.length > 0) review.push({ line: row.line, code: row.code, patientId, reasons });
      };
      let exclusion = row.exclusion;
      if (!exclusion && seenCodes.has(row.code!)) exclusion = 'codigo_repetido';
      if (exclusion) {
        // Fora da carga: só os motivos do enriquecimento continuam valendo (o resto é de cadastro novo).
        const kept = row.review.filter((r) => ENRICHMENT.has(r));
        counts.excluded[exclusion] += 1;
        for (const r of kept) counts.review[r] += 1;
        reasons.splice(0, reasons.length, exclusion, ...kept);
        note(null);
        continue;
      }
      const code = row.code!;
      seenCodes.add(code);
      let input: PatientCreateRequestParsed = row.input!;

      // 1. Código já importado: rodar de novo não duplica.
      const ref = await deps.db.run((tx) =>
        tx.patientLegacyRef.findUnique({
          where: {
            tenantId_source_sourceUnitId_legacyCode: {
              tenantId,
              source: LEGACY_SOURCE,
              sourceUnitId: unitId,
              legacyCode: code,
            },
          },
          select: { patientId: true },
        }),
      );
      if (ref) {
        counts.alreadyImported += 1;
        continue;
      }

      // 1b. O mesmo código, da MESMA pessoa, já importado por outra unidade: é o mesmo relatório enviado com outra
      // unidade ativa. Conta como já importado e não muda nada (sem isso, os menores ainda sem CPF entrariam
      // repetidos). Um código igual de outra pessoa é só coincidência entre dois SuaERPWeb e segue o caminho normal.
      const otherPatients = otherUnitRefs.get(code);
      if (otherPatients && (await samePersonAsAny(deps, tenantId, input, otherPatients))) {
        counts.alreadyImported += 1;
        continue;
      }

      // 2. CPF já cadastrado na rede (ou numa linha anterior do arquivo): liga o código à pessoa, sem mudar o cadastro.
      if (input.cpf) {
        const existing = await deps.db.run(async (tx) => {
          const id = await deps.store.findByIdentifier(tx, tenantId, 'cpf', input.cpf!);
          if (!id) return null;
          const person = await tx.patient.findUnique({ where: { id }, select: { fullName: true } });
          return person ? { id, fullName: person.fullName } : null;
        });
        const planned = plannedCpfs.get(input.cpf);
        const match = existing ?? (planned ? { id: null, fullName: planned } : null);
        if (match) {
          // O cadastro que já existe não muda: o que só valeria para um cadastro novo sai da revisão.
          const kept = reasons.filter((r) => r !== 'adulto_sem_telefone' && r !== 'menor_cpf_invalido');
          reasons.splice(0, reasons.length, ...kept);
          if (!sharesNameWord(match.fullName, input.fullName)) {
            counts.cpfConflicts += 1;
            reasons.push('cpf_de_outro_cadastro');
          } else {
            counts.linked += 1;
            reasons.push('cpf_ja_cadastrado');
            if (!dryRun && match.id) await linkRef(deps, params, code, row.registeredOn, match.id);
          }
          for (const r of reasons) if (isReview(r)) counts.review[r] += 1;
          note(match.id);
          continue;
        }
      }

      // 3. Cartão SUS de outro cadastro: entra sem ele.
      if (input.cns) {
        const other = await deps.db.run((tx) => deps.store.findByIdentifier(tx, tenantId, 'cns', input.cns!));
        if (other) {
          input = { ...input, cns: null };
          reasons.push('cartao_sus_ja_cadastrado');
        }
      }

      // 4. Cadastro novo (provável duplicidade: cria assim mesmo e lista para a recepção, D7).
      let patientId: string | null = null;
      if (dryRun) {
        const probe = {
          ...nameColumns({ fullName: input.fullName, socialName: null, motherName: input.motherName ?? null }),
          birthDate: input.birthDate ?? null,
        };
        const duplicates = await deps.db.run((tx) => deps.store.possibleDuplicates(tx, probe));
        if (duplicates.length > 0) reasons.push('duplicidade_provavel');
        if (input.cpf) plannedCpfs.set(input.cpf, input.fullName);
      } else {
        try {
          patientId = await create(deps, params, input, code, row.registeredOn).catch(async (error: unknown) => {
            if (!(error instanceof ProblemException) || error.code !== 'patient.possible_duplicate') throw error;
            reasons.push('duplicidade_provavel');
            const acknowledged = (error.duplicates ?? []).map((d) => d.id);
            return create(deps, params, { ...input, acknowledgedDuplicateIds: acknowledged }, code, row.registeredOn);
          });
        } catch (error) {
          if (!(error instanceof ProblemException)) throw error;
          counts.errors[error.code] = (counts.errors[error.code] ?? 0) + 1;
          reasons.push(`erro:${error.code}`);
          for (const r of reasons) if (isReview(r)) counts.review[r] += 1;
          note(null);
          continue;
        }
      }
      counts.created += 1;
      if (row.minor) counts.createdMinors += 1;
      if (input.cpfPending) counts.createdCpfPending += 1;
      for (const r of reasons) if (isReview(r)) counts.review[r] += 1;
      note(patientId);
    }
    if (processed > 0) params.onProgress?.(processed, counts);
    return { counts, review };
  });
}

const isReview = (r: string): r is ReviewReason => (REVIEW_REASONS as readonly string[]).includes(r);
const ENRICHMENT = new Set<ReviewReason>([
  'obito_provavel',
  'cpf_situacao_receita',
  'nascimento_diverge_receita',
  'nome_diverge_receita',
]);

/**
 * Os códigos desta origem já importados por OUTRAS unidades da rede, com os cadastros a que apontam. Uma leitura só,
 * antes das linhas (o relatório tem até 10.000; o índice único começa pela unidade de origem).
 */
async function refsOfOtherUnits(deps: ImportDeps, tenantId: string, unitId: string): Promise<Map<string, string[]>> {
  const refs = await deps.db.run((tx) =>
    tx.patientLegacyRef.findMany({
      where: { tenantId, source: LEGACY_SOURCE, sourceUnitId: { not: unitId } },
      select: { legacyCode: true, patientId: true },
    }),
  );
  const byCode = new Map<string, string[]>();
  for (const r of refs) byCode.set(r.legacyCode, [...(byCode.get(r.legacyCode) ?? []), r.patientId]);
  return byCode;
}

/**
 * A linha é a mesma pessoa de um desses cadastros? Com CPF, pelo CPF (o índice cego aponta para um deles). Sem CPF,
 * pelo nome normalizado e pela data de nascimento, os dois iguais.
 */
async function samePersonAsAny(
  deps: ImportDeps,
  tenantId: string,
  input: PatientCreateRequestParsed,
  patientIds: readonly string[],
): Promise<boolean> {
  return deps.db.run(async (tx) => {
    if (input.cpf) {
      const owner = await deps.store.findByIdentifier(tx, tenantId, 'cpf', input.cpf);
      return owner !== null && patientIds.includes(owner);
    }
    if (!input.birthDate) return false;
    const { nameKey } = nameColumns({ fullName: input.fullName, socialName: null, motherName: null });
    const people = await tx.patient.findMany({
      where: { tenantId, id: { in: [...patientIds] } },
      select: { nameKey: true, birthDate: true },
    });
    return people.some((p) => p.nameKey === nameKey && p.birthDate?.toISOString().slice(0, 10) === input.birthDate);
  });
}

const refData = (params: ImportParams, code: string, registeredOn: string | null, patientId: string) => ({
  tenantId: params.auth.session.tenantId,
  source: LEGACY_SOURCE,
  sourceUnitId: params.unitId,
  legacyCode: code,
  legacyRegisteredOn: registeredOn ? new Date(`${registeredOn}T00:00:00.000Z`) : null,
  patientId,
  createdBy: params.auth.user.id,
});

async function create(
  deps: ImportDeps,
  params: ImportParams,
  input: PatientCreateRequestParsed,
  code: string,
  registeredOn: string | null,
): Promise<string> {
  const patient = await deps.service.create(params.auth, params.client, input, {
    importOrigin: LEGACY_SOURCE,
    afterInsert: async (tx, id) => {
      await tx.patientLegacyRef.create({ data: refData(params, code, registeredOn, id) });
    },
  });
  return patient.id;
}

async function linkRef(
  deps: ImportDeps,
  params: ImportParams,
  code: string,
  registeredOn: string | null,
  patientId: string,
): Promise<void> {
  await deps.db.run(async (tx) => {
    await tx.patientLegacyRef.create({ data: refData(params, code, registeredOn, patientId) });
  });
}
