import { randomUUID } from 'node:crypto';
import {
  addDays,
  type BoletoDraft,
  BoletoDraftSchema,
  type BoletoDraftRow,
  type BoletoDraftRowInput,
  FINANCE_TITLE_FILE_NAME_HEADER,
  type FinanceObligation,
  FinanceObligationSchema,
  type FinanceTitle,
  type FinanceTitleSummary,
  FinanceTitleSchema,
  FinanceTitleSummarySchema,
  formatCnpj,
  formatDigitableLine,
  nfeAccessKeyCheckDigit,
  parsePaymentCode,
} from '@sl/contracts';
import type request from 'supertest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { todayIn } from '../../src/modules/patients/patient-rules.js';
import { createUser, signInAdmin, systemRoleIds, unitId } from './admin.js';
import { createTestApp, expectStatus, type TestApp, type TestBrowser } from './auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from './auth-fixtures.js';
import { boletoBarcode, boletoPage, placedPdf } from './documents.js';
import { chave } from './patients.js';

export const SUPPLIER_CNPJ = '11444777000161';
export const OTHER_SUPPLIER_CNPJ = '55666777000181';
const reais = (cents: number) =>
  (cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const br = (iso: string) => iso.split('-').reverse().join('/');

export interface PaperBoleto {
  readonly dueOn: string;
  readonly cents: number;
  /** Os 25 dígitos livres: outro número, outro boleto. */
  readonly free?: string;
  /** O número do documento impresso. */
  readonly number?: string;
  readonly cnpj?: string;
  readonly printedCents?: number;
  readonly printedDue?: string;
  /** Troca um dígito da linha. */
  readonly broken?: boolean;
}

/** A linha digitável de um boleto sintético; cada `free` é um boleto diferente. */
export function boletoLine(dueOn: string, cents: number, free = '1'.repeat(25)): string {
  const parsed = parsePaymentCode(boletoBarcode(dueOn, cents, free), todayIn('America/Maceio', new Date()));
  if (!parsed.ok) throw new Error('boleto sintético inválido');
  return parsed.digitableLine;
}
export const freeDigits = (n: number): string => String(n).padStart(25, '4');

/**
 * Uma rede sintética com um fornecedor, notas que entraram pelo Estoque sem vencimento e duas pessoas: quem lança (a
 * administradora) e quem aprova (o Financeiro da rede).
 */
export class BoletoWorld {
  readonly today = todayIn('America/Maceio', new Date());
  private constructor(
    readonly owner: PrismaClient,
    readonly t: TestApp,
    readonly net: NetworkFixture,
    readonly admin: TestBrowser,
    readonly approver: TestBrowser,
    readonly ownCnpj: string,
    readonly categoryId: string,
    readonly suppliers: ReadonlyMap<string, string>,
    private readonly productId: string,
  ) {}

  static async open(owner: PrismaClient): Promise<BoletoWorld> {
    const t = await createTestApp({ env: { DOCUMENT_READER: 'disabled' } });
    const net = await seedNetwork(owner, t.clock.now());
    const admin = await signInAdmin(t, net);
    const created = async (path: string, body: object) => {
      const res = await admin.post(path, body, chave());
      expectStatus(res, 201);
      return (res.body as { id: string }).id;
    };
    const categoryId = await created('/finance/categories', { direction: 'expense', name: 'Vacinas de teste' });
    const suppliers = new Map([
      [
        SUPPLIER_CNPJ,
        await created('/suppliers', { cnpj: SUPPLIER_CNPJ, corporateName: 'Distribuidora Fictícia Ltda' }),
      ],
      [
        OTHER_SUPPLIER_CNPJ,
        await created('/suppliers', { cnpj: OTHER_SUPPLIER_CNPJ, corporateName: 'Laboratório Fictício S.A.' }),
      ],
    ]);
    const vaccineId = await created('/vaccines', { name: 'Hepatite B', route: 'intramuscular' });
    const productId = await created('/vaccine-products', {
      vaccineId,
      manufacturer: 'Fabricante Fictício',
      tradeName: 'Hepatite B 10 doses',
      anvisaRegistration: '1234567890123',
      dosesPerVial: 10,
      vialsPerPack: 1,
      openVialHours: 6,
    });
    const roles = await systemRoleIds(owner, net.tenantId);
    const { browser: approver } = await createUser(
      t,
      admin,
      { memberships: [{ roleId: roles.finance, unitId: null }] },
      { login: true },
    );
    const ownCnpj = await inTenant(owner, net.tenantId, async (tx) => {
      const unit = await tx.unit.findUniqueOrThrow({ where: { id: unitId(net, 'MCZ-01') } });
      return (await tx.legalEntity.findUniqueOrThrow({ where: { id: unit.legalEntityId } })).cnpj;
    });
    return new BoletoWorld(owner, t, net, admin, approver!, ownCnpj, categoryId, suppliers, productId);
  }

  get unit(): string {
    return unitId(this.net, 'MCZ-01');
  }
  inT<T>(fn: Parameters<typeof inTenant<T>>[2]): Promise<T> {
    return inTenant(this.owner, this.net.tenantId, fn);
  }
  due(days: number): string {
    return addDays(this.today, days);
  }

  /** A nota entra pelo Estoque sem duplicatas: a conta nasce sem vencimento. Conferida, espera a aprovação. */
  async note(
    number: number,
    amount: string,
    options: { reviewed?: boolean; cnpj?: string } = {},
  ): Promise<FinanceTitle> {
    const cnpj = options.cnpj ?? SUPPLIER_CNPJ;
    const first43 = `272611${cnpj}55001${String(number).padStart(9, '0')}112345678`;
    const res = await this.admin.post(
      '/stock/receipts',
      {
        unitId: this.unit,
        supplierId: this.suppliers.get(cnpj),
        invoice: {
          accessKey: first43 + String(nfeAccessKeyCheckDigit(first43)),
          number,
          series: 1,
          issuedOn: addDays(this.today, -2),
          issuerCnpj: cnpj,
          recipientCnpj: this.ownCnpj,
          total: amount,
        },
        arrivalTemperatureC: 5,
        withoutOrderReason: 'Urgência sintética',
        items: [
          {
            productId: this.productId,
            commercialUnit: 'vial',
            quantity: 1,
            costs: { product: amount },
            lots: [{ lotNumber: `L${String(number)}`, expiresOn: addDays(this.today, 365), doses: 10 }],
          },
        ],
      },
      chave(),
    );
    expectStatus(res, 201);
    const row = await this.inT((tx) =>
      tx.financeTitle.findFirstOrThrow({ where: { origin: 'stock_receipt', documentNumber: String(number) } }),
    );
    if (options.reviewed === false || row.status !== 'to_review') return this.title(row.id);
    const edited = await this.admin.patch(`/finance/titles/${row.id}`, {
      version: row.version,
      categoryId: this.categoryId,
    });
    expectStatus(edited, 200);
    const { version } = FinanceTitleSchema.parse(edited.body);
    const reviewed = await this.admin.post(`/finance/titles/${row.id}/review`, { version }, chave());
    expectStatus(reviewed, 200);
    return FinanceTitleSchema.parse(reviewed.body);
  }

  async title(id: string): Promise<FinanceTitle> {
    const res = await this.admin.get(`/finance/titles/${id}`);
    expectStatus(res, 200);
    return FinanceTitleSchema.parse(res.body);
  }
  async summary(): Promise<FinanceTitleSummary> {
    const res = await this.admin.get('/finance/titles/summary?direction=payable');
    expectStatus(res, 200);
    return FinanceTitleSummarySchema.parse(res.body);
  }
  async obligation(id: string, b: TestBrowser = this.admin): Promise<FinanceObligation> {
    const res = await b.get(`/finance/titles/${id}/obligation`);
    expectStatus(res, 200);
    return FinanceObligationSchema.parse(res.body);
  }

  // ---------------------------------------------------------------- o papel

  /** Um PDF com uma ficha por página; os boletos do mesmo arranjo vão na mesma página. */
  pdf(pages: readonly (PaperBoleto | 'blank')[]): Buffer {
    return placedPdf(
      pages.map((b) => {
        if (b === 'blank') return [[40, 60, 'Página sem boleto']] as const;
        const line = formatDigitableLine(boletoLine(b.dueOn, b.cents, b.free));
        return boletoPage({
          line: b.broken
            ? line.replace(/\d$/, (d) => String((Number(d) + 1) % 10)).replace(/^\d{4}\d/, (h) => `${h.slice(0, 4)}8`)
            : line,
          beneficiary: 'Distribuidora Ficticia Ltda',
          cnpj: formatCnpj(b.cnpj ?? SUPPLIER_CNPJ),
          payer: 'Clinica de Teste Ltda',
          payerCnpj: formatCnpj(this.ownCnpj),
          number: b.number ?? '4521',
          dueOn: br(b.printedDue ?? b.dueOn),
          issuedOn: br(addDays(this.today, -2)),
          amount: reais(b.printedCents ?? b.cents),
        });
      }),
    );
  }

  // ---------------------------------------------------------------- a conferência

  async draft(targetId: string | null = null, b: TestBrowser = this.admin): Promise<BoletoDraft> {
    const res = await b.post('/finance/boleto-drafts', { unitId: this.unit, targetId }, chave());
    expectStatus(res, 201);
    return BoletoDraftSchema.parse(res.body);
  }
  addFileRaw(
    draftId: string,
    file: Buffer,
    name = 'boletos.pdf',
    key = chave(),
    b: TestBrowser = this.admin,
  ): Promise<request.Response> {
    return b.post(`/finance/boleto-drafts/${draftId}/files`, file, {
      headers: {
        'Content-Type': 'application/pdf',
        [FINANCE_TITLE_FILE_NAME_HEADER]: encodeURIComponent(name),
        ...key.headers,
      },
    });
  }
  async addFile(draftId: string, file: Buffer, name?: string): Promise<BoletoDraft> {
    const res = await this.addFileRaw(draftId, file, name);
    expectStatus(res, 200);
    return BoletoDraftSchema.parse(res.body);
  }
  async reopen(id: string, b: TestBrowser = this.admin): Promise<BoletoDraft> {
    const res = await b.get(`/finance/boleto-drafts/${id}`);
    expectStatus(res, 200);
    return BoletoDraftSchema.parse(res.body);
  }
  async save(
    draft: BoletoDraft,
    change: { rows?: readonly BoletoDraftRowInput[]; targets?: BoletoDraft['targets']; targetId?: string | null },
  ): Promise<BoletoDraft> {
    const res = await this.admin.put(`/finance/boleto-drafts/${draft.id}`, {
      version: draft.version,
      targetId: change.targetId === undefined ? (draft.target?.id ?? null) : change.targetId,
      rows: change.rows ?? draft.rows.map(rowInput),
      targets: change.targets ?? draft.targets,
    });
    expectStatus(res, 200);
    return BoletoDraftSchema.parse(res.body);
  }
  confirmRaw(
    draft: BoletoDraft,
    key = chave(),
    b: TestBrowser = this.admin,
    targetIds?: string[],
  ): Promise<request.Response> {
    return b.post(
      `/finance/boleto-drafts/${draft.id}/confirm`,
      {
        version: draft.version,
        planKey: draft.planKey,
        targetIds: targetIds ?? draft.groups.map((g) => g.target.id),
      },
      key,
    );
  }
  async confirm(draft: BoletoDraft): Promise<BoletoDraft> {
    const res = await this.confirmRaw(draft);
    expectStatus(res, 200);
    return BoletoDraftSchema.parse(res.body);
  }

  /** Um boleto digitado, com o que a pessoa preenche. */
  typed(line: string, extra: Partial<BoletoDraftRowInput> = {}): BoletoDraftRowInput {
    return { id: randomUUID(), source: 'typed', code: line, ...extra };
  }
  async approve(id: string, b: TestBrowser = this.approver): Promise<request.Response> {
    const { version } = await this.title(id);
    return b.post(`/finance/titles/${id}/approve`, { version }, chave());
  }

  /** Conta bancária com saldo aprovado, para as baixas. */
  async bank(): Promise<string> {
    const { legalEntityId } = await this.inT((tx) => tx.unit.findUniqueOrThrow({ where: { id: this.unit } }));
    const res = await this.admin.post(
      '/finance/accounts',
      {
        kind: 'bank',
        name: 'Conta de teste',
        legalEntityId,
        bankCode: '001',
        branch: '1234-5',
        accountNumber: '12345-6',
      },
      chave(),
    );
    expectStatus(res, 201);
    return (res.body as { id: string }).id;
  }
  pay(accountId: string, titleId: string, principal: string, b: TestBrowser = this.admin): Promise<request.Response> {
    return b.post(
      '/finance/settlement-batches',
      { accountId, settledOn: this.today, lines: [{ titleId, principal }] },
      chave(),
    );
  }

  /** O que não pode mudar com o vínculo: despesas, baixas, movimentos e o Contábil. */
  async ledger() {
    return this.inT(async (tx) => ({
      settlements: await tx.financeSettlement.count(),
      movements: await tx.financeMovement.count(),
      entries: await tx.accountingEntry.count(),
      receipts: await tx.stockReceipt.count(),
      total: (
        await tx.financeTitle.aggregate({
          where: { direction: 'payable', status: { not: 'cancelled' } },
          _sum: { amount: true },
        })
      )._sum.amount?.toFixed(2),
      divergences: await tx.$queryRaw`SELECT * FROM finance_ledger_divergences()`,
    }));
  }
}

/** A linha como a tela manda de volta. */
export function rowInput(row: BoletoDraftRow): BoletoDraftRowInput {
  return {
    id: row.id,
    fileId: row.fileId,
    page: row.page,
    source: row.source,
    code: row.code,
    amount: row.amount,
    dueOn: row.dueOn,
    dueConfirmed: row.dueConfirmed,
    beneficiaryName: row.beneficiaryName,
    beneficiaryCnpj: row.beneficiaryCnpj,
    payerCnpj: row.payerCnpj,
    nossoNumero: row.nossoNumero,
    documentRef: row.documentRef,
    parcelLabel: row.parcelLabel,
    interest: row.interest,
    fine: row.fine,
    discount: row.discount,
    withheld: row.withheld,
    differenceReason: row.differenceReason,
    targetId: row.targetId,
    excluded: row.excluded,
    rejectedIds: row.rejectedIds,
    acknowledged: row.acknowledged,
  };
}
