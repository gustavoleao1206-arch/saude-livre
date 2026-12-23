import { randomBytes, randomUUIDv7 } from 'node:crypto';
import {
  type AuthStatus,
  BANK_STATEMENT_FILE_TYPE,
  formatDigitableLine,
  gtin14,
  isNetworkOnlyPermission,
  parsePaymentCode,
  patientCode,
  nfeAccessKeyCheckDigit,
  type MembershipInput,
  PERMISSION_CATALOG,
  type PermissionCode,
  type BrandSettings,
  type PublicBrand,
  type SecuritySettings,
  type TenantExportList,
  type DataImportList,
  type MotherLinkPreview,
  MotherLinkPreviewSchema,
  type SexBackfillPreview,
  SexBackfillPreviewSchema,
  type TenantLimits,
  type SessionContext,
  STOCK_ASSISTANT_QUESTIONS,
  UNIT_HEADER,
} from '@sl/contracts';
import type request from 'supertest';
import type { SystemRoleKey } from '../../src/core/access/system-roles.js';
import { CursorCodec, type NameCursorList } from '../../src/core/pagination/cursor.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { cnpjFrom } from '../support/admin.js';
import type { TestApp } from '../support/auth-app.js';
import type { TenantTable } from '../support/db.js';
import { withNetworkAdminLockHeld } from '../support/locks.js';
import { chave, cpfValido, type Familia, nascidoHa } from '../support/patients.js';
import { dateColumn, nameColumns } from '../../src/modules/patients/patient-rules.js';
import { type Comercial, idsComerciais } from '../support/commerce.js';
import { postStock } from '../support/stock.js';
import type { Suprimentos } from '../support/supplies.js';
import { idsSanitarios, PDF_SINTETICO, type Sanitario } from '../support/sanitary-api.js';
import { boletoLine, freeDigits } from '../support/boletos.js';
import { boletoBarcode, syntheticPdf } from '../support/documents.js';
import type { InsumosSemeados } from '../support/consumables.js';
import { formularioDaConferencia } from '../support/receipt-drafts.js';
import { fakePng } from '../support/images.js';
import { nfeXml } from '../support/nfe.js';
import type { AgendaSemeada } from '../support/appointments.js';
import type { PacotesSemeados } from '../support/packages.js';
import {
  administradoresAtivos,
  cadastrarEEntrar,
  dispositivoVivo,
  entrarComMfa,
  fotografia,
  idsDaLista,
  idsDe,
  itens,
  type Metodo,
  Navegador,
  novaSenha,
  novoEmail,
  permissoesDoPapel,
  recusasAuditadas,
  rnd,
  usuariosComVinculoEm,
  type Verificador,
} from './support.js';

// ================================================================== mundo da suíte

/** Um tenant visto pela suíte de acesso cruzado (a). */
export interface Lado {
  readonly nome: 'A' | 'B';
  readonly tenantId: string;
  /** Navegador do administrador da rede (o atacante mais privilegiado do tenant). */
  admin: Navegador;
  adminSenha: string;
  /** Segredo TOTP do administrador (para abrir outros logins dele com MFA). */
  readonly adminSegredo: string;
  adminId: string;
  readonly adminNome: string;
  readonly adminEmail: string;
  readonly cnpj: string;
  readonly razaoSocial: string;
  readonly legalEntityId: string;
  readonly unitId: string;
  readonly unitCode: string;
  /** Usuário comum, sem MFA, com senha definitiva conhecida. */
  readonly userId: string;
  readonly userEmail: string;
  readonly userSenha: string;
  readonly papeis: Record<SystemRoleKey, string>;
  readonly papelEmUso: { readonly id: string; readonly nome: string };
  readonly papelSemUso: string;
  sessionId: string;
  /** Dispositivo confiável VÁLIDO do administrador (renovado no começo de cada sentido de (a)). */
  trustedDeviceId: string;
  auditEventId: string;
  /** (M02) Mãe e criança cadastradas juntas, com o termo publicado e o consentimento inicial. */
  readonly familia: Familia;
  /** (M03/M04) Vacina, apresentação e fornecedor da rede. */
  readonly suprimentos: Suprimentos;
  readonly insumos: InsumosSemeados;
  /** (ADR-0045 etapa 4) Quarentena avaliada, descarte com arquivo e ocorrência do equipamento. */
  readonly sanitario: Sanitario;
  /** (ADR-0045 etapa 5) Execução da rotina semanal, o relatório dela e o limite da regra "sem movimento" da rede. */
  readonly gestao: { readonly execucaoId: string; readonly relatorioId: string; readonly limiteSemMovimento: number };
  /** (Etapa 4a) Serviço, preço, contas, categoria, adquirente e saldo inicial pendente da rede. */
  readonly comercial: Comercial;
  /** (M07a) Grade, exceção e um agendamento da rede. */
  readonly agenda: AgendaSemeada;
  /** (M09, C-18) Pacote com uma versão e o termo do pacote publicado. */
  readonly pacotes: PacotesSemeados;
  /** (ADR-0065) Orçamento com um pacote: a venda e o item dela. */
  readonly orcamento: { readonly vendaId: string; readonly itemId: string };
  /** (M15, ADR-0027) Exportação completa pronta para baixar (pedida pelo administrador, gerada pela plataforma). */
  readonly exportacaoId: string;
  /** (M15d, ADR-0029) Endereço da rede (cadastrado pela plataforma), com nome de exibição e logotipo próprios. */
  readonly marca: { readonly dominio: string; readonly nome: string; readonly logoSha256: string };
  /** (ADR-0033) Importação de fornecedores com a prévia pronta (só na memória da API). */
  readonly importacaoId: string;
  /** (ADR-0054) Nota de entrada em XML guardada pela API. */
  readonly notaId: string;
  /** (ADR-0054 §14) O crédito de CBS e IBS do item dessa nota. */
  readonly creditoId: string;
}

export type PersonaChave =
  | 'admin'
  | 'gerente'
  | 'recepcao'
  | 'gerenteDividido'
  | 'gerenteFinanceiro'
  | 'supervisor'
  | 'soUnidades'
  | 'soUsuarios'
  | 'soPapeis'
  | 'soAuditoria'
  | 'soConfig'
  | 'turbinado'
  | 'turbinadoGestor';

export type PapelPersonalizado =
  | 'soUnidades'
  | 'soUsuarios'
  | 'soPapeis'
  | 'soAuditoria'
  | 'soConfig'
  | 'supervisor'
  | 'soPainel'
  | 'turbinado'
  | 'turbinadoGestor';

export interface Mundo {
  readonly t: TestApp;
  readonly owner: PrismaClient;
  readonly A: Lado;
  readonly B: Lado;
  /** Unidades da rede A (INA = unidade desativada). */
  readonly un: {
    readonly MCZ: string;
    readonly REC: string;
    readonly SSA: string;
    readonly FOR: string;
    readonly INA: string;
  };
  readonly papel: Readonly<Record<SystemRoleKey | PapelPersonalizado, string>>;
  readonly nav: Readonly<Record<PersonaChave, Navegador>>;
  readonly id: Readonly<Record<PersonaChave, string>>;
  /**
   * Alvos da contenção (rede A), sem login:
   * - rede: só vínculo de rede (auditor);
   * - misto: financeiro (rede) + caixa na MCZ;
   * - foraDoAlcance: caixa na MCZ e na SSA;
   * - soSSA: caixa só na SSA;
   * - livre: caixa na MCZ (o gerente pode gerenciar — controle positivo);
   * - painel: papel "Só painel" na MCZ (o supervisor pode gerenciar — controle positivo);
   * - painelSSA: caixa na MCZ + "Só painel" na SSA (permissões contidas nas do gerente dividido em
   *   cada unidade, mas a SSA não é gerenciada por ele: só a regra 3.6.4 de unidades barra).
   */
  readonly alvo: Readonly<
    Record<'rede' | 'misto' | 'foraDoAlcance' | 'soSSA' | 'livre' | 'painel' | 'painelSSA', string>
  >;
  readonly nomeAlvoRede: string;
  /** Credenciais de um usuário com MFA cadastrado (para abrir sessões no passo `mfa_required`). */
  readonly credMfa: { readonly email: string; readonly senha: string; readonly segredo: string };
}

// ================================================================== matriz

export type PassoPendente = Exclude<AuthStatus, 'authenticated'>;

export type Acesso =
  | { readonly tipo: 'publica' }
  /** Sessão pré-auth no(s) passo(s) indicado(s); `authenticated` = também sessão completa. */
  | { readonly tipo: 'passos'; readonly passos: readonly AuthStatus[] }
  /** Sessão completa, sem permissão do catálogo (dados do próprio usuário). */
  | { readonly tipo: 'sessao' }
  /** Sessão completa + UMA das permissões, na unidade da requisição ou só de vínculo de rede. */
  | { readonly tipo: 'permissao'; readonly codigos: readonly PermissionCode[]; readonly escopo: 'unit' | 'network' };

/**
 * Chamada que passa pelos guards sem efeito colateral relevante (id aleatório ou corpo inválido):
 * as checagens genéricas (b, c, d, f, g, h) usam esta chamada; `status` é o resultado esperado
 * para quem TEM acesso.
 */
export interface Inocua {
  readonly caminho: string;
  readonly corpo?: object;
  readonly status: readonly number[];
  /** A rota exige `Idempotency-Key`: a varredura manda uma chave nova a cada chamada. */
  readonly idempotente?: true;
}

/** Dimensão que não se aplica à rota, com a justificativa (conferida no teste de cobertura). */
export interface NaoSeAplica {
  readonly na: string;
}

export type ProvaTenant = (m: Mundo, v: Verificador, atacante: Lado, vitima: Lado) => Promise<void>;
export type Prova = (m: Mundo, v: Verificador) => Promise<void>;

export interface Rota {
  readonly acesso: Acesso;
  readonly inocua: (m: Mundo) => Inocua;
  /** (a) acesso cruzado entre tenants. Roda nos dois sentidos (A → B e B → A). */
  readonly tenant: ProvaTenant | NaoSeAplica;
  /** (a) provas que mexem legitimamente em dados da vítima (contagem de falhas de login): fora da fotografia. */
  readonly tenantForaDaFotografia?: ProvaTenant;
  /** (b) além da checagem genérica do `X-Unit-Id`. */
  readonly unidade?: Prova;
  /** (d) além da checagem genérica das permissões só de rede. */
  readonly soRede?: Prova;
  /** (e) contenção do M01 3.6.2–3.6.7. */
  readonly contencao: Prova | NaoSeAplica;
  /** (h) GET que também exige a proteção CSRF (leituras de paciente com efeito, M02 3.5). */
  readonly csrfNaLeitura?: true;
  /**
   * (h) Webhook de provedor, público e de servidor a servidor: a assinatura do corpo substitui o CSRF. A justificativa
   * fica aqui; a varredura confere que, sem a assinatura, a resposta é a da chamada inócua.
   */
  readonly semCsrf?: string;
}

export const na = (motivo: string): NaoSeAplica => ({ na: motivo });
export const ehNa = (x: unknown): x is NaoSeAplica => typeof x === 'object' && x !== null && 'na' in x;

const SEM_TENANT_NA_SESSAO =
  'opera só sobre a sessão do próprio cookie: não recebe id, filtro nem referência a recurso; o tenant vem da ' +
  'sessão validada no servidor';
const SEM_ALVO =
  'sem usuário-alvo nem concessão de papel: as regras 3.6.2–3.6.7 não se aplicam (o acesso à rota é provado ' +
  'em (c) e (d))';

const permissao = (codigos: PermissionCode | PermissionCode[], escopo: 'unit' | 'network' = 'unit'): Acesso => ({
  tipo: 'permissao',
  codigos: typeof codigos === 'string' ? [codigos] : codigos,
  escopo,
});
const UNIDADES_REDE = permissao('admin.units.manage', 'network');
const USUARIOS = permissao('admin.users.manage');
const PAPEIS = permissao('admin.roles.manage', 'network');
const PACIENTES_LER = permissao('patients.read');
const PACIENTES_ESCREVER = permissao('patients.write');
const ESTOQUE_LER = permissao('stock.read');
const CATALOGO_GERIR = permissao('stock.catalog.manage', 'network');
// ADR-0060: quem vê o estoque ou quem vende; o histórico é de quem cadastra ou audita; publicar é do responsável técnico.
const CATALOGO_LER = permissao(['stock.read', 'sales.read']);
const CATALOGO_HISTORICO = permissao(['stock.catalog.manage', 'admin.audit.read'], 'network');
const CLINICA_PUBLICAR = permissao('stock.clinical.publish', 'network');
const FORNECEDORES_LER = permissao('suppliers.read');
const FORNECEDORES_GERIR = permissao('suppliers.manage', 'network');
const COMPRAS_LER = permissao('purchases.read');
const COMPRAS_ESCREVER = permissao('purchases.write');
const COMPRAS_APROVAR = permissao('purchases.approve');
const ALCADAS = permissao('admin.settings.manage', 'network');
const EST_LER = permissao('stock.read');
const EST_REDE = permissao('stock.read', 'network');
const EST_RECEBER = permissao('stock.receive');
const EST_AJUSTE = permissao('stock.adjust');
const EST_PERDA = permissao('stock.loss');
const EST_BLOQUEIO = permissao(['stock.block', 'stock.quality.release']);
const EST_LIBERAR = permissao(['stock.block', 'stock.quality.release', 'stock.recall.manage']);
const EST_RECOLHER = permissao('stock.recall.manage', 'network');
const EST_CONTAR = permissao('stock.count');
const EST_CANCELAR_INV = permissao(['stock.count', 'stock.adjust']);
const EST_CONFIG = permissao('stock.settings.manage');
const EST_TEMPERATURA = permissao('stock.temperature.record');
/** (ADR-0045 etapa 5) Regras dos alertas e reprocessamento das rotinas: gestor da rede toda. */
const EST_GESTAO_REDE = permissao('stock.settings.manage', 'network');
const EST_TRANSFERIR = permissao('stock.transfer');
const EST_PEDIR = permissao('stock.transfer.request');
const EST_CANCELAR_TRF = permissao(['stock.transfer', 'stock.transfer.request']);
const EST_RESOLVER = permissao('stock.transfer.resolve');
/** (M10a) O pedido de transferência da vítima (a semente sempre cria um nas duas redes). */
const transferenciaDe = (lado: Lado): string => lado.suprimentos.transferenciaId!;
// M10c (ADR-0030)
const ACERTO_LER = permissao('finance.read', 'network');
/**
 * (M10c) A configuração do acerto e um fechamento da rede, gravados pelo dono (sem passar pelas guardas do sl_app): a
 * taxa (R$ 7,77 no A, R$ 8,88 no B) marca a rede, e o fechamento de jan/2000 é o alvo das provas. O mundo semeia os
 * dois antes das fotografias; nas provas, a chamada só lê (idempotente). Devolve o fechamento.
 */
export async function acertoDe(m: Mundo, lado: Lado): Promise<string> {
  return runInTenantTransaction(m.owner, { tenantId: lado.tenantId }, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO intercompany_settings (tenant_id, fee_per_dose, updated_by)
      VALUES (${lado.tenantId}::uuid, ${lado.nome === 'A' ? 7.77 : 8.88}, ${lado.adminId}::uuid)
      ON CONFLICT (tenant_id) DO NOTHING`;
    const atual = await tx.intercompanyClosing.findFirst({ where: { number: 1 }, select: { id: true } });
    if (atual) return atual.id;
    const criado = await tx.intercompanyClosing.create({
      data: {
        tenantId: lado.tenantId,
        number: 1,
        competence: new Date('2000-01-01T00:00:00Z'),
        status: 'closed',
        dueOn: new Date('2000-02-10T00:00:00Z'),
        closedAt: new Date(),
        closedBy: lado.adminId,
      },
      select: { id: true },
    });
    return criado.id;
  });
}
interface CentralSemeada {
  readonly aplicacaoId: string;
  readonly previsaoId: string;
  readonly reacaoId: string;
}
/**
 * (ADR-0068) Uma dose aplicada, uma previsão de retorno e uma reação em cada rede, gravadas pelo dono antes das
 * fotografias; nas provas, a chamada só lê. A dose sai do lote da semente e usa um direito a mais da venda semeada.
 */
export async function centralDe(m: Mundo, lado: Lado): Promise<CentralSemeada> {
  const { tenantId, adminId: userId, unitId } = lado;
  return runInTenantTransaction(m.owner, { tenantId, userId }, async (tx) => {
    const atual = await tx.adverseEvent.findFirst({ select: { id: true, applicationId: true } });
    if (atual) {
      const previsao = await tx.doseForecast.findFirstOrThrow({ select: { id: true } });
      return { aplicacaoId: atual.applicationId, previsaoId: previsao.id, reacaoId: atual.id };
    }
    const registro = { council: 'COREN', number: '123456', uf: 'AL' };
    const pessoa = { tenantId, patientPersonId: lado.familia.filhoId };
    const lote = await tx.stockLot.findUniqueOrThrow({ where: { id: lado.suprimentos.loteId } });
    const direito = await tx.doseEntitlement.create({
      data: {
        tenantId,
        saleId: lado.comercial.vendaId,
        saleItemId: lado.comercial.itemId,
        vaccineId: lado.suprimentos.vacinaId,
        beneficiaryPersonId: lado.familia.filhoId,
        doseIndex: 3,
        intent: 'immediate',
        soldUnitId: unitId,
      },
    });
    // A versão da triagem que a aplicação cita: a API só a grava na primeira aplicação.
    await tx.screeningQuestionnaire.create({ data: { tenantId, version: 1, createdBy: userId } });
    await tx.screeningQuestion.create({
      data: { tenantId, version: 1, position: 1, text: 'Está com febre hoje?', riskAnswer: 'yes', blocking: false },
    });
    const aplicacao = await tx.vaccineApplication.create({
      data: {
        ...pessoa,
        unitId,
        entitlementId: direito.id,
        vaccineId: direito.vaccineId,
        productId: lote.productId,
        lotId: lote.id,
        dose: 'D1',
        route: 'intramuscular',
        site: 'left_deltoid',
        appliedBy: userId,
        vaccinatorCouncil: registro.council,
        vaccinatorNumber: registro.number,
        vaccinatorUf: registro.uf,
        screeningVersion: 1,
        stockMovementId: await postStock(tx, {
          unitId,
          lotId: lote.id,
          kind: 'consume',
          onHand: -1,
          recordedBy: userId,
        }),
      },
    });
    await tx.doseEntitlement.update({
      where: { id: direito.id },
      data: { status: 'applied', applicationUnitId: unitId },
    });
    const previsao = await tx.doseForecast.create({
      data: {
        ...pessoa,
        unitId,
        vaccineId: direito.vaccineId,
        dueOn: new Date('2099-01-10'),
        basis: 'manual',
        status: 'review',
        createdBy: userId,
      },
    });
    const reacao = await tx.adverseEvent.create({
      data: { ...pessoa, unitId, applicationId: aplicacao.id, createdBy: userId },
    });
    await tx.adverseEventEntry.create({
      data: {
        ...pessoa,
        eventId: reacao.id,
        seq: 1,
        kind: 'report',
        onsetAt: new Date(),
        severity: 'not_serious',
        status: 'open',
        notification: 'pending',
        // Cifrado fictício: nenhuma prova abre o texto.
        description: new Uint8Array([1]),
        recordedBy: userId,
        ...registro,
      },
    });
    return { aplicacaoId: aplicacao.id, previsaoId: previsao.id, reacaoId: reacao.id };
  });
}
/**
 * (ADR-0045 etapa 3) Uma cotação aberta em cada rede (a apresentação e o fornecedor da semente), gravada pelo dono antes
 * das fotografias; nas provas, a chamada só lê. Devolve a cotação.
 */
export async function cotacaoDe(m: Mundo, lado: Lado): Promise<string> {
  return runInTenantTransaction(m.owner, { tenantId: lado.tenantId }, async (tx) => {
    const atual = await tx.purchaseQuote.findFirst({ where: { number: 1 }, select: { id: true } });
    if (atual) return atual.id;
    const unidade = await tx.unit.findUniqueOrThrow({ where: { id: lado.unitId }, select: { legalEntityId: true } });
    const cotacao = await tx.purchaseQuote.create({
      data: {
        tenantId: lado.tenantId,
        number: 1,
        unitId: lado.unitId,
        legalEntityId: unidade.legalEntityId,
        title: `Cotação ${lado.nome}`,
        createdBy: lado.adminId,
      },
      select: { id: true },
    });
    await tx.purchaseQuoteItem.create({
      data: {
        tenantId: lado.tenantId,
        quoteId: cotacao.id,
        position: 1,
        productId: lado.suprimentos.apresentacaoId,
        packs: 1,
        dosesPerPack: 1,
      },
    });
    await tx.purchaseQuoteSupplier.create({
      data: { tenantId: lado.tenantId, quoteId: cotacao.id, supplierId: lado.suprimentos.fornecedorId },
    });
    return cotacao.id;
  });
}
/**
 * (0.57.0, ADR-0045) Um cadastro pendente do saldo inicial em cada rede (um pedido de saldo inicial, o registro e o
 * lançamento do razão dele), gravado pelo dono antes das fotografias: a unidade da semente já tem movimento, e o saldo
 * inicial pela API fecharia. O pedido nasce pendente (gatilho do banco); para o registro basta que exista. Nas provas, a
 * chamada só lê. Devolve o registro.
 */
export async function pendenteDe(m: Mundo, lado: Lado): Promise<string> {
  return runInTenantTransaction(m.owner, { tenantId: lado.tenantId }, async (tx) => {
    const atual = await tx.stockPendingItem.findFirst({ where: { unitId: lado.unitId }, select: { id: true } });
    if (atual) return atual.id;
    const pedido = await tx.stockRequest.create({
      data: {
        tenantId: lado.tenantId,
        kind: 'opening',
        unitId: lado.unitId,
        reason: `Saldo inicial com cadastro pendente ${lado.nome}`,
        lines: [],
        pendingLines: [],
        requestedBy: lado.adminId,
      },
      select: { id: true },
    });
    const item = await tx.stockPendingItem.create({
      data: {
        tenantId: lado.tenantId,
        unitId: lado.unitId,
        vaccineId: lado.suprimentos.vacinaId,
        sourceDescription: `Pendente do isolamento ${lado.nome}`,
        dosesInitial: 3,
        openingRequestId: pedido.id,
        createdBy: lado.adminId,
      },
      select: { id: true },
    });
    await tx.stockPendingMovement.create({
      data: {
        tenantId: lado.tenantId,
        pendingItemId: item.id,
        unitId: lado.unitId,
        kind: 'opening',
        dosesDelta: 3,
        requestId: pedido.id,
        recordedBy: lado.adminId,
      },
    });
    return item.id;
  });
}

/** Item da cotação semeada (para as escolhas e os preços). */
/**
 * (ADR-0056) O Contábil de cada rede: um centro de custo, uma dispensa de documento e um fechamento já reaberto (o mês segue
 * aberto, com o diário calculado), gravados pelo dono antes das fotografias; nas provas, a chamada só lê.
 */
export async function contabilDe(
  m: Mundo,
  lado: Lado,
): Promise<{ contaId: string; centroId: string; dispensaId: string; fechamentoId: string }> {
  return runInTenantTransaction(m.owner, { tenantId: lado.tenantId }, async (tx) => {
    const { id: contaId } = await tx.accountingAccount.findFirstOrThrow({ where: { systemKey: 'utilities_power' } });
    const autor = { tenantId: lado.tenantId, createdBy: lado.adminId };
    const centro =
      (await tx.accountingCostCenter.findFirst({ select: { id: true } })) ??
      (await tx.accountingCostCenter.create({ data: { ...autor, name: `Centro ${lado.nome}` }, select: { id: true } }));
    const dispensa =
      (await tx.accountingDocumentWaiver.findFirst({ select: { id: true } })) ??
      (await tx.accountingDocumentWaiver.create({
        data: {
          tenantId: lado.tenantId,
          titleId: lado.comercial.tituloId,
          reason: `Sem nota ${lado.nome}`,
          waivedBy: lado.adminId,
        },
        select: { id: true },
      }));
    const fechamento =
      (await tx.accountingClosing.findFirst({ select: { id: true } })) ??
      (await tx.accountingClosing.create({
        data: {
          tenantId: lado.tenantId,
          month: new Date('2026-01-01T00:00:00Z'),
          closedBy: lado.adminId,
          entries: 0,
          reopenedAt: new Date(),
          reopenedBy: lado.adminId,
          reopenReason: 'Semente do isolamento',
        },
        select: { id: true },
      }));
    return { contaId, centroId: centro.id, dispensaId: dispensa.id, fechamentoId: fechamento.id };
  });
}
/** (ADR-0058) Um bem do imobilizado de cada rede, gravado antes das fotografias. */
export async function bemDe(m: Mundo, lado: Lado): Promise<string> {
  return runInTenantTransaction(m.owner, { tenantId: lado.tenantId }, async (tx) => {
    const bem =
      (await tx.fixedAsset.findFirst({ select: { id: true } })) ??
      (await tx.fixedAsset.create({
        data: {
          tenantId: lado.tenantId,
          number: 1,
          source: 'prior',
          unitId: lado.unitId,
          legalEntityId: lado.legalEntityId,
          name: `Bem ${lado.nome}`,
          kind: 'furniture',
          use: 'administrative',
          cost: '100.00',
          acquiredOn: new Date('2026-01-01T00:00:00Z'),
          lifeMonths: 120,
          createdBy: lado.adminId,
        },
        select: { id: true },
      }));
    return bem.id;
  });
}
/** (ADR-0059) O extrato do banco de cada rede: um lançamento a conciliar e outro já ignorado. */
export async function extratoDe(
  m: Mundo,
  lado: Lado,
): Promise<{
  extratoId: string;
  linhaId: string;
  linhaIgnoradaId: string;
  conciliacaoId: string;
  movimentoId: string;
}> {
  const conta = lado.comercial.contaBancoId;
  return runInTenantTransaction(m.owner, { tenantId: lado.tenantId }, async (tx) => {
    const movimento = await tx.financeMovement.findFirstOrThrow({
      where: { accountId: conta, kind: { not: 'opening' } },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    if ((await tx.bankStatementImport.count()) === 0) {
      const extrato = await tx.bankStatementImport.create({
        data: {
          tenantId: lado.tenantId,
          accountId: conta,
          fileHash: 'c'.repeat(64),
          periodStart: new Date('2026-01-01T00:00:00Z'),
          periodEnd: new Date('2026-01-31T00:00:00Z'),
          lineCount: 2,
          addedCount: 2,
          importedBy: lado.adminId,
        },
        select: { id: true },
      });
      await tx.bankStatementLine.createMany({
        data: ['A CONCILIAR', 'IGNORADO'].map((memo, position) => ({
          tenantId: lado.tenantId,
          importId: extrato.id,
          accountId: conta,
          position,
          postedOn: new Date('2026-01-10T00:00:00Z'),
          amount: '10.00',
          fitId: String(position),
          type: 'CREDIT',
          memo: `${memo} ${lado.nome}`,
        })),
      });
      const ignorada = await tx.bankStatementLine.findFirstOrThrow({ where: { position: 1 }, select: { id: true } });
      await tx.$queryRaw`
        SELECT bank_reconcile(${conta}::uuid, 'ignored', ${[ignorada.id]}::uuid[], ${[] as string[]}::uuid[], 'duplicate',
                              NULL, ${lado.adminId}::uuid)`;
    }
    const linhas = await tx.bankStatementLine.findMany({ orderBy: { position: 'asc' }, select: { id: true } });
    return {
      extratoId: (await tx.bankStatementImport.findFirstOrThrow({ select: { id: true } })).id,
      linhaId: linhas[0]!.id,
      linhaIgnoradaId: linhas[1]!.id,
      conciliacaoId: (await tx.bankReconciliation.findFirstOrThrow({ select: { id: true } })).id,
      movimentoId: movimento.id,
    };
  });
}
/** (ADR-0059) Lista de uma conta: só o da própria rede; a conta e o cursor da outra são recusados. */
function listaDaConta(
  lista: 'statements' | 'lines' | 'movements',
  cursor: 'bank_statements' | 'bank_lines' | 'bank_movements',
): Rota {
  const rota = `GET /finance/bank-reconciliation/${lista}`;
  const caminho = (id: string) => `/finance/bank-reconciliation/${lista}?accountId=${id}`;
  return {
    acesso: FIN_LER,
    inocua: () => ({ caminho: caminho(rnd()), status: [404] }),
    tenant: async (m, v, atk, vic) => {
      const dela = await extratoDe(m, vic);
      const minhas = await atk.admin.get(caminho(atk.comercial.contaBancoId));
      if (!v.status(rota, minhas, 200)) return;
      v.verdade(rota, idsDaLista(minhas).length > 0, 'lista vazia: a prova não exercitou nada');
      semIdsDe(v, rota, minhas, vic);
      const texto = JSON.stringify(minhas.body);
      for (const id of Object.values(dela)) v.verdade(rota, !texto.includes(id), `id ${id} de outro tenant`);
      await comoInexistente(
        v,
        `${rota} da conta de outro tenant`,
        (id) => atk.admin.get(caminho(id)),
        vic.comercial.contaBancoId,
      );
      const alvo = { statements: dela.extratoId, lines: dela.linhaId, movements: dela.movimentoId }[lista];
      await cursorAlheio(m, v, `cursor emitido em outro tenant (${cursor})`, atk, vic, cursor, alvo);
    },
    contencao: na(SEM_ALVO),
  };
}
/** (ADR-0060) A foto, a bula e a ficha clínica (rascunho) do catálogo de cada rede. Devolve a ficha. */
export async function catalogoDe(m: Mundo, lado: Lado): Promise<string> {
  return runInTenantTransaction(m.owner, { tenantId: lado.tenantId }, async (tx) => {
    const atual = await tx.vaccineClinicalSheet.findFirst({ select: { id: true } });
    if (atual) return atual.id;
    const { tenantId, adminId } = lado;
    const { vacinaId, apresentacaoId } = lado.suprimentos;
    await tx.vaccineProductImage.create({
      data: {
        tenantId,
        productId: apresentacaoId,
        contentType: 'image/png',
        data: new Uint8Array([1]),
        sizeBytes: 1,
        sha256: 'a'.repeat(64),
        width: 64,
        height: 64,
        rights: 'own',
        updatedBy: adminId,
      },
    });
    await tx.vaccineProductLeaflet.create({
      data: { tenantId, productId: apresentacaoId, url: `https://bula-${lado.nome}.exemplo.test`, verifiedBy: adminId },
    });
    const ficha = await tx.vaccineClinicalSheet.create({
      data: { tenantId, vaccineId: vacinaId, revision: 1, createdBy: adminId, updatedBy: adminId },
      select: { id: true },
    });
    return ficha.id;
  });
}
const FICHA_VAZIA = {
  indications: null,
  ageRange: null,
  doses: null,
  intervals: null,
  administration: null,
  precautions: null,
  sourceTitle: null,
  sourceEdition: null,
  sourceDate: null,
  sourceUrl: null,
};
const FICHA_DO_BEM = {
  name: 'Invasão',
  kind: 'furniture',
  use: 'administrative',
  cost: '100.00',
  acquiredOn: '2026-01-01',
  inServiceOn: null,
  lifeMonths: 120,
  firstUsedOn: null,
  manufacturer: null,
  model: null,
  serialNumber: null,
  equipmentId: null,
  note: null,
};
/** (ADR-0057) A apuração de cada rede: um ajuste anulado e um fechamento já reaberto, gravados antes das fotografias. */
export async function apuracaoDe(
  m: Mundo,
  lado: Lado,
): Promise<{ empresa: string; ajusteId: string; fechamentoId: string }> {
  return runInTenantTransaction(m.owner, { tenantId: lado.tenantId }, async (tx) => {
    const empresa = lado.cnpj.slice(0, 8);
    const base = { tenantId: lado.tenantId, companyRoot: empresa, month: new Date('2027-01-01T00:00:00Z') };
    const ajuste =
      (await tx.fiscalAssessmentAdjustment.findFirst({ select: { id: true } })) ??
      (await tx.fiscalAssessmentAdjustment.create({
        data: { ...base, tax: 'cbs', amount: '1.00', reason: `Ajuste ${lado.nome}`, recordedBy: lado.adminId },
        select: { id: true },
      }));
    let fechamento = await tx.fiscalAssessment.findFirst({ select: { id: true } });
    if (!fechamento) {
      fechamento = await tx.fiscalAssessment.create({
        data: {
          ...base,
          headLegalEntityId: lado.legalEntityId,
          closedBy: lado.adminId,
          reopenedAt: new Date(),
          reopenedBy: lado.adminId,
          reopenReason: 'Semente do isolamento',
        },
        select: { id: true },
      });
      const zero = { carriedIn: 0, debits: 0, credits: 0, adjustments: 0, payable: 0, carriedOut: 0 };
      await tx.fiscalAssessmentLine.createMany({
        data: ['cbs', 'ibs'].map((tax) => ({
          ...zero,
          tenantId: lado.tenantId,
          assessmentId: fechamento!.id,
          tax,
          dueOn: new Date('2027-03-31T00:00:00Z'),
        })),
      });
    }
    return { empresa, ajusteId: ajuste.id, fechamentoId: fechamento.id };
  });
}
const itemDaCotacao = async (m: Mundo, lado: Lado): Promise<string> =>
  runInTenantTransaction(m.owner, { tenantId: lado.tenantId }, async (tx) => {
    const item = await tx.purchaseQuoteItem.findFirstOrThrow({
      where: { quoteId: await cotacaoDe(m, lado) },
      select: { id: true },
    });
    return item.id;
  });
const CUSTOS_LER = permissao('stock.costs.read');
const MARGENS_LER = permissao(['stock.costs.read', 'sales.prices.manage']);
const taxaDe = async (m: Mundo, lado: Lado): Promise<string | null> =>
  runInTenantTransaction(m.owner, { tenantId: lado.tenantId }, async (tx) => {
    const row = await tx.intercompanySettings.findUnique({ where: { tenantId: lado.tenantId } });
    return row ? row.feePerDose.toFixed(2) : null;
  });
// Etapa 4a
const VENDAS_LER = permissao('sales.read');
const PRECOS_GERIR = permissao('sales.prices.manage', 'network');
const FIN_LER = permissao('finance.read');
const PAINEL = permissao('dashboard.management.read');
const FIN_ESCREVER = permissao('finance.write');
const CTB_LER = permissao('accounting.read', 'network');
const CTB_GERIR = permissao('accounting.manage', 'network');
const CTB_FECHAR = permissao('accounting.close', 'network');
const FIN_ESCREVER_REDE = permissao('finance.write', 'network');
const FIN_APROVAR = permissao('finance.approve', 'network');
const FIN_CONFIG = permissao('finance.settings.manage', 'network');
const VENDAS_ESCREVER = permissao('sales.write');
// M08 (ADR-0013)
const APLIC_LER = permissao('applications.read');
const APLIC_ESCREVER = permissao('applications.write');
const APLIC_ESTORNAR = permissao('applications.reverse');
// ADR-0068: a fila e os retornos também são da recepção, que vende e agenda; o serviço confere cada unidade.
const CENTRAL_FILA = permissao(['applications.read', 'applications.write', 'appointments.manage']);
const CENTRAL_CLINICA = permissao(['applications.read', 'applications.write']);
// M13 (ADR-0015)
const FISCAL_LER = permissao('fiscal.read');
// ADR-0050: as notas do CNPJ, buscadas no Ambiente Nacional, só num vínculo de rede.
const FISCAL_LER_REDE = permissao('fiscal.read', 'network');
const FISCAL_ESCREVER = permissao('fiscal.write');
// ADR-0054: envia o XML quem recebe a mercadoria, quem a transfere ou quem escreve no Fiscal.
const NOTA_ENVIAR = permissao(['stock.receive', 'stock.transfer', 'fiscal.write']);
const FISCAL_CONFIG = permissao('fiscal.settings.manage', 'network');
// ADR-0032: a exportação contábil mensal por CNPJ.
const FISCAL_EXPORTAR = permissao('fiscal.export', 'network');
const SEM_RETENCAO = {
  sphere: 'private',
  onSite: false,
  rates: { irrf: '0', csll: '0', pis: '0', cofins: '0', iss: '0' },
};
// ADR-0057: a apuração junta os CNPJs da empresa, só num vínculo de rede.
const APURACAO_LER = permissao('fiscal.assessment.read', 'network');
const APURACAO_GERIR = permissao('fiscal.assessment.manage', 'network');
const CRM_LER = permissao('crm.read');
const CRM_CONTATAR = permissao('crm.contact');
const PACOTES_LER = permissao('packages.read');
const PACOTES_GERIR = permissao('packages.manage', 'network');
// M07a (ADR-0018)
const AG_LER = permissao('appointments.read');
const AG_GERIR = permissao('appointments.manage');
const AG_CONFIG = permissao('appointments.settings');
const AG_ATENDER = permissao('appointments.attend');
const VENDAS_APROVAR = permissao('sales.approve');
const CAIXA_OPERAR = permissao('sales.cash.operate');
const CAIXA_OPCOES = permissao(['sales.write', 'sales.cash.operate']);
const CAIXA_CONFERIR = permissao(['sales.approve', 'finance.read']);
const SANGRIA_RECEBER = permissao(['sales.approve', 'finance.write']);
// 0.16.0 (decisão 35): o pedido de estorno é visto por quem confere ou por quem pediu.
const ESTORNO_CAIXA_LER = permissao(['sales.approve', 'sales.cash.operate']);
// Etapa 4b
const EMPRESAS_LER = permissao('companies.read');
const EMPRESAS_GERIR = permissao('companies.manage', 'network');

// ------------------------------------------------------------------ apoio das provas

/** Versão atual de um cadastro (as provas que editam precisam dela). */
async function versaoAtual(m: Mundo, lado: Lado, id: string): Promise<number> {
  const row = await m.owner.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${lado.tenantId}, true)`;
    return tx.patient.findFirstOrThrow({ where: { tenantId: lado.tenantId, id }, select: { version: true } });
  });
  return row.version;
}

type Resposta = request.Response;

/** Ação sobre registro de outro tenant ≡ ação sobre id inexistente (404 idêntico). */
async function semRastro(
  v: Verificador,
  contexto: string,
  nav: Navegador,
  metodo: Metodo,
  caminho: (id: string) => string,
  idDaVitima: string,
  corpo?: object,
  idempotente = false,
): Promise<void> {
  const opcoes = () => (idempotente ? chave() : {});
  const alvo = await nav.send(metodo, caminho(idDaVitima), corpo, opcoes());
  const inexistente = await nav.send(metodo, caminho(rnd()), corpo, opcoes());
  v.indistinguivel(contexto, alvo, inexistente);
}

/** Mesma resposta para o id real do outro tenant e para um id inexistente (filtros e referências). */
/** (M12) Período dos relatórios nas provas: de 300 dias atrás até amanhã (o relógio dos testes começa agora). */
function periodoDosRelatorios(): string {
  const dia = (deslocamento: number) => new Date(Date.now() + deslocamento * 86_400_000).toISOString().slice(0, 10);
  return `from=${dia(-300)}&to=${dia(1)}`;
}

async function comoInexistente(
  v: Verificador,
  contexto: string,
  enviar: (id: string) => Promise<Resposta>,
  idDaVitima: string,
): Promise<Resposta> {
  const alvo = await enviar(idDaVitima);
  const inexistente = await enviar(rnd());
  v.mesmaResposta(contexto, alvo, inexistente);
  return alvo;
}

/** Itens da lista: todos do tenant do atacante, nenhum do tenant da vítima. */
async function soDoProprio(
  m: Mundo,
  v: Verificador,
  contexto: string,
  res: Resposta,
  atacante: Lado,
  vitima: Lado,
  tabela: TenantTable,
  opcoes: { podeSerVazia?: boolean } = {},
): Promise<void> {
  if (!v.status(contexto, res, 200)) return;
  const [proprios, alheios] = await Promise.all([
    idsDe(m.owner, atacante.tenantId, tabela),
    idsDe(m.owner, vitima.tenantId, tabela),
  ]);
  const ids = idsDaLista(res);
  if (!opcoes.podeSerVazia) v.verdade(contexto, ids.length > 0, 'lista vazia: a prova não exercitou nada');
  for (const id of ids) {
    if (!proprios.has(id)) v.falha(contexto, `item ${id} não pertence ao tenant ${atacante.nome}`);
    if (alheios.has(id)) v.falha(contexto, `item ${id} pertence ao tenant ${vitima.nome}`);
  }
}

/**
 * Novo login do administrador do lado, com MFA e "lembrar este dispositivo": devolve o id do
 * dispositivo confiável criado. As provas de (a) sobre dispositivos precisam de um alvo válido dos
 * dois lados — os anteriores são revogados pelos controles de (b) e pelas próprias provas de (a)
 * (`DELETE /me/trusted-devices`, `PUT /me/password`).
 */
export async function dispositivoNovo(m: Mundo, lado: Lado): Promise<string> {
  const { nav } = await entrarComMfa(m.t, lado.adminEmail, lado.adminSenha, { secret: lado.adminSegredo });
  const atual = itens(await nav.get('/me/trusted-devices')).find((d) => d.current === true);
  if (!atual) throw new Error(`login do administrador ${lado.nome} não criou dispositivo confiável`);
  if (!(await dispositivoVivo(m.owner, lado.tenantId, atual.id))) {
    throw new Error(`dispositivo confiável do administrador ${lado.nome} não está válido no banco`);
  }
  return atual.id;
}

/** Itens de `GET /lookups/assignable-roles/by-unit`: papéis por entrada (`unitId` nulo = rede). */
const papeisDoLote = (
  res: Resposta,
): { unitId: string | null; roles: { id: string; name: string; scope: string }[] }[] =>
  (res.body as { items?: { unitId: string | null; roles: { id: string; name: string; scope: string }[] }[] } | null)
    ?.items ?? [];

const vazia = (v: Verificador, contexto: string, res: Resposta): void => {
  if (v.status(contexto, res, 200)) v.igual(contexto, idsDaLista(res), []);
};

/**
 * Cursor VÁLIDO emitido na outra rede (para o administrador dela, na posição de um registro dela).
 * Na rede do atacante vale o mesmo que um cursor inválido: `validation_failed` em `cursor`.
 */
const cursorDe = (m: Mundo, dono: Lado, lista: NameCursorList, id: string): string =>
  CursorCodec.fromEnv(m.t.env).encodeName(
    lista,
    { tenantId: dono.tenantId, userId: dono.adminId },
    { name: 'Posição na outra rede', id },
  );

/** O mês corrente do relógio do teste (`AAAA-MM`). */
const mesDe = (m: Mundo): string => m.t.clock.now().toISOString().slice(0, 7);

/** (ADR-0074) A Visão geral pede o período. */
const PERIODO_DA_CENTRAL = { from: '2026-01-01', to: '2026-12-31' };

/** Cursor da outra rede: recusado como inválido, igual para um registro dela ou um id qualquer. */
async function cursorAlheio(
  m: Mundo,
  v: Verificador,
  contexto: string,
  atk: Lado,
  vic: Lado,
  lista: NameCursorList,
  idDaVitima: string,
): Promise<void> {
  const rota = {
    users: '/users',
    units: '/units',
    legal_entities: '/legal-entities',
    vaccines: '/vaccines',
    vaccine_products: '/vaccine-products',
    // (ADR-0054 §11)
    consumables: '/consumables',
    consumable_movements: `/stock/consumables/movements?unitId=${atk.unitId}`,
    suppliers: '/suppliers',
    purchase_orders: '/purchase-orders',
    // (ADR-0045 etapa 3)
    purchase_quotes: '/purchase-quotes',
    stock_balances: '/stock/balances',
    stock_movements: '/stock/movements',
    stock_receipts: '/stock/receipts',
    stock_requests: '/stock/requests',
    stock_blocks: '/stock/blocks',
    stock_open_vials: '/stock/open-vials',
    stock_transfers: '/stock/transfers',
    stock_recalls: '/stock/recalls',
    stock_inventories: '/stock/inventories',
    temperature_readings: '/cold-equipments',
    sale_services: '/sale-services',
    // O histórico exige o item: o atacante pede o da própria rede.
    sale_price_history: `/sale-prices/history?itemKind=vaccine&itemId=${atk.suprimentos.vacinaId}`,
    finance_openings: '/finance/openings',
    cash_sessions: `/cash/sessions?unitId=${atk.unitId}`,
    cash_transfers: `/cash/transfers?unitId=${atk.unitId}`,
    cash_reversal_requests: `/cash/reversal-requests?unitId=${atk.unitId}`,
    sales: `/sales?unitId=${atk.unitId}`,
    sale_requests: `/sale-requests?unitId=${atk.unitId}`,
    sale_refunds: `/sale-refunds?unitId=${atk.unitId}`,
    dose_entitlements: `/dose-entitlements?unitId=${atk.unitId}`,
    client_companies: '/client-companies',
    company_contracts: '/company-contracts',
    finance_titles: '/finance/titles',
    finance_transfers: '/finance/transfers',
    finance_movements: `/finance/accounts/${atk.comercial.cofreId}/movements`,
    fiscal_documents: `/fiscal/documents?unitId=${atk.unitId}`,
    // ADR-0050: as notas do Ambiente Nacional são por CNPJ (o atacante pede as do próprio).
    fiscal_distribution_notes: `/fiscal/distribution/notes?legalEntityId=${atk.legalEntityId}`,
    // ADR-0054: as notas de entrada em XML dos CNPJs que o usuário acompanha.
    nfe_documents: '/fiscal/nfe-documents',
    // ADR-0054 §14: os créditos de CBS e IBS dos mesmos CNPJs.
    fiscal_credits: '/fiscal/credits',
    // ADR-0055: o adiantamento de clientes e a antecipação de CBS e IBS, das unidades e CNPJs que o usuário acompanha.
    customer_advances: `/finance/customer-advances/sales?month=${mesDe(m)}`,
    // ADR-0064: a busca por cliente recebe o cursor no corpo; os lançamentos do fluxo, no endereço.
    customer_advance_customers: '/finance/customer-advances/customers/search',
    finance_cash_movements: '/finance/movements?from=2026-01-01&to=2026-12-31',
    fiscal_advance_taxes: `/fiscal/advance-taxes/sales?month=${mesDe(m)}`,
    vaccine_packages: '/vaccine-packages',
    crm_contact_list: `/crm/contact-list?unitId=${atk.unitId}&list=offers`,
    crm_contacts: `/crm/contacts?unitId=${atk.unitId}`,
    finance_recurring_payables: '/finance/recurring-payables',
    official_records: `/official-records?unitId=${atk.unitId}`,
    // ADR-0066: a busca do envio ao DATASUS recebe o cursor no corpo.
    official_record_applications: '/official-records/applications/search',
    // M10c (ADR-0030): o extrato e os fechamentos do acerto entre CNPJs (de rede).
    intercompany_entries: '/finance/intercompany/entries',
    intercompany_closings: '/finance/intercompany/closings',
    // ADR-0045 etapa 4: as ocorrências do equipamento (o atacante pede as do próprio) e os descartes.
    cold_equipment_events: `/cold-equipments/${atk.suprimentos.equipamentoId}/events`,
    stock_disposals: '/stock/disposals',
    // (0.57.0) O cadastro pendente do saldo inicial.
    stock_pending_items: '/stock/pending-items',
    // ADR-0045 etapa 5: as execuções das rotinas, os relatórios programados e o histórico das movimentações.
    stock_routine_runs: '/stock/routines/runs',
    stock_scheduled_reports: '/stock/scheduled-reports',
    stock_audit_movements: '/stock/audit/movements',
    // ADR-0056: o diário e as perdas, por CNPJ (o atacante pede os do próprio).
    accounting_entries: `/accounting/entries?legalEntityId=${atk.legalEntityId}&month=${mesDe(m)}`,
    accounting_losses: `/accounting/losses?legalEntityId=${atk.legalEntityId}`,
    // ADR-0058: os bens do imobilizado.
    accounting_fixed_assets: `/accounting/fixed-assets?legalEntityId=${atk.legalEntityId}&month=${mesDe(m)}`,
    // ADR-0059: o extrato do banco, os lançamentos e o que falta, por conta (o atacante pede os da própria).
    bank_statements: `/finance/bank-reconciliation/statements?accountId=${atk.comercial.contaBancoId}`,
    bank_lines: `/finance/bank-reconciliation/lines?accountId=${atk.comercial.contaBancoId}`,
    bank_movements: `/finance/bank-reconciliation/movements?accountId=${atk.comercial.contaBancoId}`,
    missing_documents: `/finance/missing-documents?month=${mesDe(m)}`,
    // ADR-0060: o catálogo da unidade do atacante.
    catalog_vaccines: `/catalog/vaccines?unitId=${atk.unitId}`,
    catalog_products: `/catalog/products?unitId=${atk.unitId}`,
    company_contract_imports: '/company-contract-imports',
    // ADR-0068: as consultas da Central vão no corpo do pedido.
    vaccination_doses: '/vaccination-center/doses/query',
    vaccination_applications: '/vaccination-center/applications/query',
    vaccination_returns: '/vaccination-center/returns/query',
    adverse_events: '/vaccination-center/reactions/query',
    // ADR-0074: a sala por atendimento e o faturamento das doses.
    vaccination_attendances: '/vaccination-center/room/query',
    vaccination_revenue: '/vaccination-center/overview/revenue',
  }[lista];
  const alvo = await comoInexistente(
    v,
    contexto,
    (id) => {
      const cursor = cursorDe(m, vic, lista, id);
      return /\/(search|query|revenue)$/.test(rota)
        ? atk.admin.post(rota, {
            cursor,
            ...(rota.startsWith('/vaccination-center') ? { unitId: null } : {}),
            ...(lista === 'vaccination_revenue' ? PERIODO_DA_CENTRAL : {}),
          })
        : atk.admin.get(`${rota}${rota.includes('?') ? '&' : '?'}cursor=${cursor}`);
    },
    idDaVitima,
  );
  v.problema(contexto, alvo, 'validation_failed', 'cursor');
}

/** (C-10) Corpo de recebimento válido na rede do atacante (para variar só um campo). */
const corpoRecebimento = (atk: Lado) => ({
  unitId: atk.unitId,
  supplierId: atk.suprimentos.fornecedorId,
  invoice: {
    accessKey: chaveDevolucao(atk),
    number: 777,
    series: 1,
    issuedOn: '2026-11-01',
    issuerCnpj: atk.suprimentos.fornecedorCnpj,
    recipientCnpj: atk.cnpj,
    total: '1.00',
  },
  arrivalTemperatureC: 5,
  withoutOrderReason: 'Teste de isolamento',
  items: [
    {
      productId: atk.suprimentos.apresentacaoId,
      commercialUnit: 'dose',
      quantity: 1,
      costs: { product: '1.00' },
      lots: [{ lotNumber: 'ISO1', expiresOn: '2099-01-31', doses: 1 }],
    },
  ],
});
/** (C-10) Chave de NF-e válida emitida pelo fornecedor do atacante. */
function chaveDevolucao(atk: Lado): string {
  const first43 = `272611${atk.suprimentos.fornecedorCnpj}55001${String(777).padStart(9, '0')}112345678`;
  return first43 + String(nfeAccessKeyCheckDigit(first43));
}

/** (C-10) Resposta 200 sem nenhum id da outra rede no corpo. */
function semIdsDe(v: Verificador, contexto: string, res: Resposta, vic: Lado): void {
  if (!v.status(contexto, res, 200)) return;
  const texto = JSON.stringify(res.body);
  const s = vic.suprimentos;
  for (const id of [
    vic.unitId,
    s.loteId,
    s.recebimentoId,
    s.pedidoEstoqueId,
    s.bloqueioId,
    s.recolhimentoId,
    s.inventarioId,
    s.equipamentoId,
    s.leituraId,
    s.vacinaId,
    s.apresentacaoId,
    s.fornecedorId,
    ...(s.codigoFornecedorId ? [s.codigoFornecedorId] : []),
    s.conferenciaId,
    // ADR-0045 etapa 4: quarentena, avaliação, perda, descarte, arquivo e ocorrência da outra rede.
    ...idsSanitarios(vic.sanitario),
    // ADR-0045 etapa 5: a execução da rotina e o relatório programado da outra rede.
    vic.gestao.execucaoId,
    vic.gestao.relatorioId,
    ...idsComerciais(vic.comercial),
  ]) {
    if (texto.includes(id)) v.falha(contexto, `a resposta traz o id ${id} do tenant ${vic.nome}`);
  }
}

/** (C-10) Unidade da outra rede num parâmetro: recusada igual a uma unidade inexistente. */
async function unidadeAlheia(
  v: Verificador,
  contexto: string,
  enviar: (unitId: string) => Promise<Resposta>,
  vic: Lado,
): Promise<void> {
  const alvo = await comoInexistente(v, contexto, enviar, vic.unitId);
  v.problema(contexto, alvo, 'validation_failed', 'unitId');
}

/** (C-13) Lista por unidade: a da própria rede não traz ids da outra; a unidade da outra é recusada como inexistente. */
function listaDaUnidade(rota: string, caminho: (unitId: string) => string): ProvaTenant {
  return async (_m, v, atk, vic) => {
    semIdsDe(v, rota, await atk.admin.get(caminho(atk.unitId)), vic);
    await unidadeAlheia(v, `${rota} com a unidade de outro tenant`, (unitId) => atk.admin.get(caminho(unitId)), vic);
  };
}

/**
 * (ADR-0068) Consulta da Central: a da própria rede não traz ids da outra, os filtros com ids e o CPF da outra não acham
 * nada, e a unidade e o cursor dela são recusados como inexistentes.
 */
function consultaDaCentral(
  caminho: string,
  lista: NameCursorList,
  proprios: (atk: CentralSemeada & { direitoId: string }) => string,
  filtros: (vic: Lado) => object[],
): ProvaTenant {
  return async (m, v, atk, vic) => {
    const propria = await atk.admin.post(caminho, { unitId: null, limit: 100, period: 'all' });
    semIdsDe(v, caminho, propria, vic);
    const { aplicacaoId, reacaoId } = await centralDe(m, vic);
    const texto = JSON.stringify(propria.body);
    for (const alheio of [aplicacaoId, reacaoId, vic.comercial.direitoId, vic.familia.filhoId])
      v.igual(`${caminho}: nada da outra rede`, texto.includes(alheio), false);
    const seu = proprios({ ...(await centralDe(m, atk)), direitoId: atk.comercial.direitoId });
    v.verdade(
      caminho,
      texto.includes(seu),
      'a consulta não trouxe o registro da própria rede: a prova não exercitou nada',
    );
    for (const filtro of filtros(vic)) {
      const res = await atk.admin.post(caminho, { unitId: null, period: 'all', ...filtro });
      if (v.status(`${caminho} com filtro da outra rede`, res, 200))
        v.igual(`${caminho} com filtro da outra rede`, (res.body as { items: unknown[] }).items, []);
    }
    await unidadeAlheia(
      v,
      `${caminho} com a unidade de outro tenant`,
      (unitId) => atk.admin.post(caminho, { unitId }),
      vic,
    );
    await cursorAlheio(m, v, `cursor de ${caminho} emitido em outro tenant`, atk, vic, lista, rnd());
  };
}

/** (ADR-0068) A data do retorno com a unidade, a pessoa, a vacina ou a dose contratada da outra rede. */
async function previsaoAlheia(
  v: Verificador,
  atk: Lado,
  vic: Lado,
  enviar: (corpo: Record<string, unknown>) => Promise<Resposta>,
): Promise<void> {
  const corpo = {
    unitId: atk.unitId,
    personId: atk.familia.filhoId,
    vaccineId: atk.suprimentos.vacinaId,
    entitlementId: null,
  };
  await unidadeAlheia(v, 'retorno na unidade de outro tenant', (unitId) => enviar({ ...corpo, unitId }), vic);
  await comoInexistente(
    v,
    'retorno da pessoa de outro tenant',
    (personId) => enviar({ ...corpo, personId }),
    vic.familia.filhoId,
  );
  await comoInexistente(
    v,
    'retorno da vacina de outro tenant',
    (vaccineId) => enviar({ ...corpo, vaccineId }),
    vic.suprimentos.vacinaId,
  );
  await comoInexistente(
    v,
    'retorno da dose contratada em outro tenant',
    (entitlementId) => enviar({ ...corpo, entitlementId }),
    vic.comercial.direitoId,
  );
}

const relatoDeReacao = () => ({
  onsetAt: new Date(Date.now() - 60_000).toISOString(),
  severity: 'not_serious',
  notification: 'pending',
  description: 'Relato fictício do teste de isolamento',
});

/** (C-13) Ação sobre um registro da outra rede pelo id: idêntica à de um id inexistente. */
function porId(
  rota: string,
  metodo: Metodo,
  caminho: (id: string) => string,
  alvo: (vic: Lado) => string,
  corpo?: (atk: Lado) => object,
  idempotente = true,
): ProvaTenant {
  return (_m, v, atk, vic) =>
    semRastro(v, rota, atk.admin, metodo, caminho, alvo(vic), corpo ? corpo(atk) : undefined, idempotente);
}

const ISOLAMENTO = 'Teste de isolamento';

/** (ADR-0067) A importação de contrato do próprio atacante, com a versão de agora. */
async function importacaoPropria(v: Verificador, atk: Lado): Promise<{ caminho: string; version: number }> {
  const caminho = `/company-contract-imports/${atk.comercial.importacaoContratoId}`;
  const res = await atk.admin.get(caminho);
  v.status('a própria importação de contrato', res, 200);
  return { caminho, version: (res.body as { version: number }).version };
}
/** (ADR-0067) Um aditivo de verdade, esperando decisão, na rede da vítima: nem pelo contrato dela, nem pelo próprio. */
const aditivoAlheio =
  (acao: 'approve' | 'reject'): ProvaTenant =>
  async (_m, v, atk, vic) => {
    const rota = `POST /company-contracts/{id}/amendments/{amendmentId}/${acao}`;
    const { contratoId, aditivoContratoId: id } = vic.comercial;
    const corpo = { version: 1, ...(acao === 'reject' && { reason: ISOLAMENTO }) };
    await semRastro(
      v,
      rota,
      atk.admin,
      'post',
      (contrato) => `/company-contracts/${contrato}/amendments/${id}/${acao}`,
      contratoId,
      corpo,
      true,
    );
    const proprio = `/company-contracts/${atk.comercial.contratoId}`;
    const { version } = (await atk.admin.get(proprio)).body as { version: number };
    const res = await comoInexistente(
      v,
      `${rota}: aditivo de outro tenant no próprio contrato`,
      (alvo) => atk.admin.post(`${proprio}/amendments/${alvo}/${acao}`, { ...corpo, version }, chave()),
      id,
    );
    v.igual(`${rota}: aditivo de outro tenant`, res.status, 404);
  };
/** (ADR-0045 etapa 4) Avaliação técnica válida (liberar 1 dose). */
const AVALIACAO = {
  decision: 'release',
  doses: 1,
  justification: 'Teste de isolamento entre redes',
  evidence: 'Laudo do isolamento',
};
const itemDe = (atk: Lado) => ({
  itemKind: 'vaccine',
  itemId: atk.suprimentos.vacinaId,
  beneficiaryPersonId: atk.familia.filhoId,
  quantity: 1,
  intent: 'scheduled',
});

/** Recusas sem efeito: fotografia do tenant (sem colunas voláteis e sem a auditoria) antes e depois. */
/**
 * (ADR-0040) Um menor da vítima, sem responsável e com o nome da mãe da família dela, gravado direto no banco (como a
 * carga inicial): a prévia do atacante não o conta, e a ligação que só daria certo contando-o (`expectedLinkable` + 1)
 * é recusada sem ligar nada. A prévia da própria vítima o conta (controle positivo). No fim o menor é inativado.
 */
async function maesDeOutraRede(m: Mundo, v: Verificador, atk: Lado, vic: Lado, ligar: boolean): Promise<void> {
  const previa = async (nav: Navegador, contexto: string): Promise<Omit<MotherLinkPreview, 'checkedAt'> | null> => {
    const res = await nav.get('/patients/mother-links/preview');
    if (!v.status(contexto, res, 200)) return null;
    const { checkedAt: _, ...contagens } = MotherLinkPreviewSchema.parse(res.body);
    return contagens;
  };
  const doAtacante = await previa(atk.admin, 'GET /patients/mother-links/preview (atacante, antes)');
  const daVitima = await previa(vic.admin, 'GET /patients/mother-links/preview (vítima, antes)');
  if (!doAtacante || !daVitima) return;
  const id = randomUUIDv7();
  const naRede = <T>(fn: (tx: Parameters<Parameters<typeof runInTenantTransaction>[2]>[0]) => Promise<T>) =>
    runInTenantTransaction(m.owner, { tenantId: vic.tenantId }, fn);
  await naRede((tx) =>
    tx.patient.create({
      data: {
        tenantId: vic.tenantId,
        id,
        fullName: `Menor Isolamento Sem Responsável ${vic.nome}`,
        ...nameColumns({
          fullName: `Menor Isolamento Sem Responsável ${vic.nome}`,
          socialName: null,
          motherName: vic.familia.nomeMae,
        }),
        birthDate: dateColumn(nascidoHa(3, m.t.clock.now())),
        sex: 'female',
        motherName: vic.familia.nomeMae,
        cpfPending: true,
        registeredUnitId: vic.unitId,
        status: 'active',
      },
    }),
  );
  try {
    v.igual(
      'a prévia do atacante não conta o menor sem responsável da outra rede',
      await previa(atk.admin, 'GET /patients/mother-links/preview (atacante, depois)'),
      doAtacante,
    );
    v.igual(
      'a prévia da vítima conta o menor dela (controle positivo)',
      (await previa(vic.admin, 'GET /patients/mother-links/preview (vítima, depois)'))?.linkable,
      daVitima.linkable + 1,
    );
    if (ligar) {
      const res = await atk.admin.post(
        '/patients/mother-links',
        { expectedLinkable: doAtacante.linkable + 1 },
        chave(),
      );
      v.problema('POST /patients/mother-links contando o menor da outra rede', res, 'patient.mother_links_changed');
      v.igual(
        'o menor da outra rede continua sem vínculo',
        await naRede((tx) => tx.patientGuardian.count({ where: { patientId: id } })),
        0,
      );
    }
  } finally {
    // Cadastro de pessoa não se exclui (trigger): sai das contas pela inativação.
    await naRede((tx) =>
      tx.patient.update({
        where: { id },
        data: {
          status: 'inactive',
          inactivationReason: 'other',
          inactivatedAt: m.t.clock.now(),
          version: { increment: 1 },
        },
      }),
    );
  }
}

/**
 * (ADR-0069) Um paciente da vítima sem sexo e com primeiro nome inequívoco, gravado direto no banco (como a carga
 * inicial): a prévia do atacante não o conta, e a gravação que só daria certo contando-o (`expectedFillable` + 1) é
 * recusada sem gravar nada. A prévia da própria vítima o conta (controle positivo). No fim o cadastro é inativado.
 */
async function sexoDeOutraRede(m: Mundo, v: Verificador, atk: Lado, vic: Lado, gravar: boolean): Promise<void> {
  const previa = async (nav: Navegador, contexto: string): Promise<Omit<SexBackfillPreview, 'checkedAt'> | null> => {
    const res = await nav.get('/patients/sex-backfill/preview');
    if (!v.status(contexto, res, 200)) return null;
    const { checkedAt: _, ...contagens } = SexBackfillPreviewSchema.parse(res.body);
    return contagens;
  };
  const doAtacante = await previa(atk.admin, 'GET /patients/sex-backfill/preview (atacante, antes)');
  const daVitima = await previa(vic.admin, 'GET /patients/sex-backfill/preview (vítima, antes)');
  if (!doAtacante || !daVitima) return;
  const id = randomUUIDv7();
  // "Mariana" está no dicionário do ADR-0069: a prévia da vítima tem de contá-lo como feminino.
  const fullName = `Mariana Isolamento Sem Sexo ${vic.nome}`;
  const naRede = <T>(fn: (tx: Parameters<Parameters<typeof runInTenantTransaction>[2]>[0]) => Promise<T>) =>
    runInTenantTransaction(m.owner, { tenantId: vic.tenantId }, fn);
  await naRede((tx) =>
    tx.patient.create({
      data: {
        tenantId: vic.tenantId,
        id,
        fullName,
        ...nameColumns({ fullName, socialName: null, motherName: null }),
        birthDate: dateColumn(nascidoHa(30, m.t.clock.now())),
        sex: null,
        cpfPending: false,
        registeredUnitId: vic.unitId,
        status: 'active',
      },
    }),
  );
  try {
    v.igual(
      'a prévia do atacante não conta o paciente sem sexo da outra rede',
      await previa(atk.admin, 'GET /patients/sex-backfill/preview (atacante, depois)'),
      doAtacante,
    );
    v.igual(
      'a prévia da vítima conta o paciente dela (controle positivo)',
      (await previa(vic.admin, 'GET /patients/sex-backfill/preview (vítima, depois)'))?.female,
      daVitima.female + 1,
    );
    if (gravar) {
      const res = await atk.admin.post(
        '/patients/sex-backfill',
        { expectedFillable: doAtacante.fillable + 1 },
        chave(),
      );
      v.problema('POST /patients/sex-backfill contando o paciente da outra rede', res, 'patient.sex_backfill_changed');
      v.igual(
        'o paciente da outra rede continua sem sexo',
        await naRede((tx) => tx.patient.findUnique({ where: { id }, select: { sex: true } })),
        { sex: null },
      );
    }
  } finally {
    // Cadastro de pessoa não se exclui (trigger): sai das contas pela inativação.
    await naRede((tx) =>
      tx.patient.update({
        where: { id },
        data: {
          status: 'inactive',
          inactivationReason: 'other',
          inactivatedAt: m.t.clock.now(),
          version: { increment: 1 },
        },
      }),
    );
  }
}

async function semEfeito(m: Mundo, v: Verificador, contexto: string, acao: () => Promise<void>): Promise<void> {
  const antes = await fotografia(m.owner, m.A.tenantId, { volateis: true, semAuditoria: true });
  const recusasAntes = await recusasAuditadas(m.owner, m.A.tenantId);
  const contador = { recusas: 0 };
  contadorAtual = contador;
  try {
    await acao();
  } finally {
    contadorAtual = null;
  }
  v.igual(
    `${contexto}: nada gravado pelas tentativas recusadas`,
    await fotografia(m.owner, m.A.tenantId, { volateis: true, semAuditoria: true }),
    antes,
  );
  v.igual(
    `${contexto}: toda recusa 403/409 das regras 3.6 é auditada (auth.access_denied)`,
    (await recusasAuditadas(m.owner, m.A.tenantId)) - recusasAntes,
    contador.recusas,
  );
}

let contadorAtual: { recusas: number } | null = null;

/** Recusa de uma regra 3.6 (contada para conferir a auditoria em `semEfeito`). */
function recusa(
  v: Verificador,
  contexto: string,
  res: Resposta,
  code: Parameters<Verificador['problema']>[2],
  campo?: string,
) {
  if (contadorAtual) contadorAtual.recusas += 1;
  v.problema(contexto, res, code, campo);
}

const membros = (...pares: [string, string | null][]): { memberships: MembershipInput[] } => ({
  memberships: pares.map(([roleId, unitId]) => ({ roleId, unitId })),
});

const novoUsuario = (memberships: { memberships: MembershipInput[] }) => ({
  name: 'Pessoa Tentativa de Concessão',
  email: novoEmail('tentativa'),
  ...memberships,
});

/**
 * Corrida pelo último administrador (2.4.3), na rede B: dois administradores agem um sobre o outro
 * AO MESMO TEMPO. A sobreposição é garantida: o teste segura a trava do tenant e só a solta
 * quando as DUAS requisições estão paradas nela (`pg_locks`), depois de passarem pelos guards e
 * antes de conferirem o conjunto de administradores. Sem a trava, as duas passariam pela
 * checagem e a rede ficaria sem administrador; com ela, exatamente uma passa e a outra recebe
 * `access.last_admin`.
 */
async function corridaPeloUltimoAdministrador(
  m: Mundo,
  v: Verificador,
  acao: 'desativar' | 'trocar vínculos',
): Promise<void> {
  const lado = m.B;
  const segundo = await cadastrarEEntrar(m.t, lado.admin, membros([lado.papeis.network_admin, null]).memberships);
  const antes = await administradoresAtivos(m.owner, lado.tenantId);
  v.igual(`corrida (${acao}): pré-condição, dois administradores ativos na rede B`, antes.length, 2);
  const enviar = (nav: Navegador, alvo: string) =>
    acao === 'desativar'
      ? nav.post(`/users/${alvo}/deactivate`)
      : nav.put(`/users/${alvo}/memberships`, membros([lado.papeis.cashier, lado.unitId]));
  const { result: respostas, waited } = await withNetworkAdminLockHeld(
    m.owner,
    lado.tenantId,
    () => Promise.all([enviar(lado.admin, segundo.id), enviar(segundo.nav, lado.adminId)]),
    { waiters: 2 },
  );
  v.igual(`corrida (${acao}): as duas ações esperaram pela trava do tenant`, waited, 2);
  v.igual(
    `corrida (${acao}): exatamente uma das duas ações passa`,
    respostas.filter((r) => r.status === 200).length,
    1,
  );
  const recusada = respostas.find((r) => r.status !== 200);
  const code = (recusada?.body as { code?: string } | undefined)?.code;
  v.verdade(
    `corrida (${acao}): a outra ação é recusada com access.last_admin`,
    recusada?.status === 409 && code === 'access.last_admin',
    `${recusada?.status} ${JSON.stringify(recusada?.body)}`,
  );
  const depois = await administradoresAtivos(m.owner, lado.tenantId);
  v.igual(`corrida (${acao}): a rede B continua com exatamente um administrador ativo`, depois.length, 1);
  if (depois[0] === segundo.id) {
    lado.admin = segundo.nav;
    lado.adminId = segundo.id;
  }
}

// ================================================================== a matriz (uma entrada por operação do OpenAPI)

export const ROTAS: Readonly<Record<string, Rota>> = {
  // ---------------------------------------------------------------- sistema
  'GET /health': {
    acesso: { tipo: 'publica' },
    inocua: () => ({ caminho: '/health', status: [200] }),
    tenant: na('pública: só o estado do serviço e do banco, sem nenhum dado de tenant'),
    contencao: na(SEM_ALVO),
  },

  // ---------------------------------------------------------------- autenticação
  'POST /auth/login': {
    acesso: { tipo: 'publica' },
    inocua: () => ({ caminho: '/auth/login', corpo: {}, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      // O corpo não escolhe tenant, unidade nem usuário: campos extras são ignorados (ou recusados).
      const nav = new Navegador(m.t);
      const res = await nav.post('/auth/login', {
        email: atk.userEmail,
        password: atk.userSenha,
        tenantId: vic.tenantId,
        unitId: vic.unitId,
        userId: vic.adminId,
      });
      if (res.status === 400) return;
      if (!v.status('login com ids do outro tenant no corpo', res, 200)) return;
      const me = await nav.get('/me');
      if (v.status('login: GET /me', me, 200)) {
        const ctx = me.body as SessionContext;
        v.igual('login: o tenant da sessão vem do servidor', ctx.tenant.id, atk.tenantId);
        v.igual('login: o usuário da sessão é o das credenciais', ctx.user.id, atk.userId);
        const unidadesDaVitima = await idsDe(m.owner, vic.tenantId, 'units');
        v.verdade('login: nenhuma unidade do outro tenant', !ctx.units.some((u) => unidadesDaVitima.has(u.id)));
      }
      const cabecalho = await nav.get('/me', { headers: { [UNIT_HEADER]: vic.unitId } });
      v.problema('login: X-Unit-Id do outro tenant', cabecalho, 'access.unit_not_allowed');
      v.status('login: logout', await nav.post('/auth/logout'), 204);
    },
    tenantForaDaFotografia: async (m, v, _atk, vic) => {
      // E-mail de outro tenant com senha errada ≡ e-mail inexistente (não revela a conta).
      const nav = new Navegador(m.t);
      const senha = 'Senha errada de outra rede 123';
      const alvo = await nav.post('/auth/login', { email: vic.adminEmail, password: senha });
      const inexistente = await nav.post('/auth/login', { email: novoEmail('ninguem'), password: senha });
      v.problema('login com e-mail de outro tenant', alvo, 'auth.invalid_credentials');
      v.mesmaResposta('login: e-mail de outro tenant ≡ e-mail inexistente', alvo, inexistente);
    },
    contencao: na(SEM_ALVO),
  },
  'POST /auth/login/tenant': {
    acesso: { tipo: 'publica' },
    inocua: () => ({ caminho: '/auth/login/tenant', corpo: {}, status: [400] }),
    tenant: async (m, v, _atk, vic) => {
      // M15b (ADR-0028): sem a escolha cifrada do próprio login, nenhuma rede é escolhida; a da vítima responde igual a
      // uma rede inexistente.
      const nav = new Navegador(m.t);
      const alvo = await nav.post('/auth/login/tenant', { tenantId: vic.tenantId });
      const inexistente = await nav.post('/auth/login/tenant', { tenantId: rnd() });
      v.problema('escolha da rede da vítima sem a escolha do login', alvo, 'auth.login_choice_expired');
      v.mesmaResposta('escolha da rede da vítima ≡ rede inexistente', alvo, inexistente);
    },
    contencao: na(SEM_ALVO),
  },
  'POST /auth/mfa/verify': {
    acesso: { tipo: 'passos', passos: ['mfa_required'] },
    inocua: () => ({ caminho: '/auth/mfa/verify', corpo: {}, status: [400] }),
    tenant: na(SEM_TENANT_NA_SESSAO),
    contencao: na(SEM_ALVO),
  },
  'POST /auth/password/change-required': {
    acesso: { tipo: 'passos', passos: ['password_change_required'] },
    inocua: () => ({ caminho: '/auth/password/change-required', corpo: {}, status: [400] }),
    tenant: na(SEM_TENANT_NA_SESSAO),
    contencao: na(SEM_ALVO),
  },
  // ADR-0035: a redefinição de senha por e-mail (pública).
  'POST /auth/password/forgot': {
    acesso: { tipo: 'publica' },
    inocua: () => ({ caminho: '/auth/password/forgot', corpo: {}, status: [400] }),
    tenant: na(
      'pública: o corpo só leva o e-mail, a resposta é a mesma para qualquer e-mail e o link vai só para a caixa do ' +
        'titular, nunca na resposta (provado em test/auth/password-reset.e2e.test.ts)',
    ),
    tenantForaDaFotografia: async (m, v, _atk, vic) => {
      // E-mail de outro tenant ≡ e-mail inexistente (não revela a conta). Fora da fotografia: com o e-mail ligado, o
      // pedido grava o link na rede da vítima, como faria o titular.
      const nav = new Navegador(m.t);
      const alvo = await nav.post('/auth/password/forgot', { email: vic.adminEmail });
      const inexistente = await nav.post('/auth/password/forgot', { email: novoEmail('ninguem') });
      v.mesmaResposta('pedido de redefinição com e-mail de outro tenant ≡ e-mail inexistente', alvo, inexistente);
    },
    contencao: na(SEM_ALVO),
  },
  'POST /auth/password/reset': {
    acesso: { tipo: 'publica' },
    inocua: () => ({ caminho: '/auth/password/reset', corpo: {}, status: [400] }),
    tenant: na(
      'pública: o corpo não escolhe rede, conta nem unidade; a rede vem do link pelo HMAC do token no servidor, e um ' +
        'token desconhecido responde como um vencido (provado em test/auth/password-reset.e2e.test.ts)',
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /auth/mfa/enroll': {
    acesso: { tipo: 'passos', passos: ['mfa_enrollment_required', 'authenticated'] },
    // Sem MFA: inicia o cadastro (pendente até a confirmação); com MFA: 409 mfa_already_enrolled.
    inocua: () => ({ caminho: '/auth/mfa/enroll', status: [200, 409] }),
    tenant: na(SEM_TENANT_NA_SESSAO),
    contencao: na(SEM_ALVO),
  },
  'POST /auth/mfa/enroll/confirm': {
    acesso: { tipo: 'passos', passos: ['mfa_enrollment_required', 'authenticated'] },
    inocua: () => ({ caminho: '/auth/mfa/enroll/confirm', corpo: {}, status: [400] }),
    tenant: na(SEM_TENANT_NA_SESSAO),
    contencao: na(SEM_ALVO),
  },
  'POST /auth/logout': {
    acesso: { tipo: 'publica' },
    inocua: () => ({ caminho: '/auth/logout', status: [204] }),
    tenant: na('encerra só a sessão do próprio cookie (idempotente, sem id nem filtro)'),
    contencao: na(SEM_ALVO),
  },

  // ---------------------------------------------------------------- meu perfil
  // M14b (decisão M14-2): a sugestão de compra.
  'GET /purchase-suggestions': {
    acesso: COMPRAS_ESCREVER,
    inocua: () => ({ caminho: '/purchase-suggestions', status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const alvo = await comoInexistente(
        v,
        'sugestão de compra de uma unidade de outro tenant',
        (id) => atk.admin.get(`/purchase-suggestions?unitId=${id}`),
        vic.unitId,
      );
      v.problema('sugestão de compra de uma unidade de outro tenant', alvo, 'validation_failed', 'unitId');
    },
    contencao: na(SEM_ALVO),
  },
  // M14 (ADR-0025): a central de avisos e as rotinas prontas.
  'GET /notifications': {
    acesso: { tipo: 'sessao' },
    inocua: () => ({ caminho: '/notifications', status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const alvo = await comoInexistente(
        v,
        'avisos de uma unidade de outro tenant',
        (id) => atk.admin.get(`/notifications?unitId=${id}`),
        vic.unitId,
      );
      v.problema('avisos de uma unidade de outro tenant', alvo, 'validation_failed', 'unitId');
    },
    contencao: na(SEM_ALVO),
  },
  'POST /notifications/seen': {
    acesso: { tipo: 'sessao' },
    inocua: () => ({ caminho: '/notifications/seen', corpo: {}, status: [400], idempotente: true }),
    tenant: na(
      'grava só as marcas de "visto" da própria pessoa, no próprio tenant: a chave é texto e não abre nenhum registro',
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /notification-settings': {
    acesso: ALCADAS,
    inocua: () => ({ caminho: '/notification-settings', status: [200] }),
    tenant: na('a configuração é da rede da sessão: não recebe id, filtro nem referência de outro tenant'),
    contencao: na(SEM_ALVO),
  },
  'PUT /notification-settings': {
    acesso: ALCADAS,
    inocua: () => ({ caminho: '/notification-settings', corpo: {}, status: [400] }),
    tenant: na('a configuração é da rede da sessão: não recebe id, filtro nem referência de outro tenant'),
    contencao: na(SEM_ALVO),
  },
  'GET /me': {
    acesso: { tipo: 'sessao' },
    inocua: () => ({ caminho: '/me', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const res = await atk.admin.get('/me');
      if (!v.status('GET /me', res, 200)) return;
      const ctx = res.body as SessionContext;
      v.igual('GET /me: tenant', ctx.tenant.id, atk.tenantId);
      v.igual('GET /me: usuário', ctx.user.id, atk.adminId);
      const [proprias, alheias] = await Promise.all([
        idsDe(m.owner, atk.tenantId, 'units'),
        idsDe(m.owner, vic.tenantId, 'units'),
      ]);
      for (const u of ctx.units) {
        v.verdade('GET /me: unidade do próprio tenant', proprias.has(u.id) && !alheias.has(u.id), u.id);
      }
    },
    soRede: async (m, v) => {
      // Vínculo de UNIDADE com permissões só de rede (gravado à força): nenhuma delas vale.
      const gravadas = await permissoesDoPapel(m.owner, m.A.tenantId, m.papel.turbinado);
      v.verdade(
        'pré-condição: o papel de unidade tem as permissões só de rede no banco',
        gravadas.some((c) => isNetworkOnlyPermission(c)),
      );
      const res = await m.nav.turbinado.get('/me');
      if (!v.status('GET /me (vínculo de unidade com permissões só de rede)', res, 200)) return;
      const permissoes = (res.body as SessionContext).permissions;
      v.igual(
        'SessionContext.permissions sem nenhuma permissão só de rede vinda de vínculo de unidade',
        permissoes.filter((c) => isNetworkOnlyPermission(c)),
        [],
      );
    },
    contencao: na(SEM_ALVO),
  },
  'PUT /me/active-unit': {
    acesso: { tipo: 'sessao' },
    inocua: () => ({ caminho: '/me/active-unit', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const alvo = await atk.admin.put('/me/active-unit', { unitId: vic.unitId });
      const inexistente = await atk.admin.put('/me/active-unit', { unitId: rnd() });
      v.indistinguivel('PUT /me/active-unit com unidade de outro tenant', alvo, inexistente, 'access.unit_not_allowed');
      const cabecalho = await atk.admin.get('/me', { headers: { [UNIT_HEADER]: vic.unitId } });
      const cabecalhoInexistente = await atk.admin.get('/me', { headers: { [UNIT_HEADER]: rnd() } });
      v.indistinguivel('X-Unit-Id de outro tenant', cabecalho, cabecalhoInexistente, 'access.unit_not_allowed');
    },
    unidade: async (m, v) => {
      const ativa = async () => ((await m.nav.gerente.get('/me')).body as SessionContext).activeUnitId;
      const antes = await ativa();
      v.problema(
        'gerente troca para unidade sem vínculo (SSA)',
        await m.nav.gerente.put('/me/active-unit', { unitId: m.un.SSA }),
        'access.unit_not_allowed',
      );
      v.problema(
        'gerente troca para unidade de outro tenant',
        await m.nav.gerente.put('/me/active-unit', { unitId: m.B.unitId }),
        'access.unit_not_allowed',
      );
      v.problema(
        'administrador troca para unidade desativada',
        await m.nav.admin.put('/me/active-unit', { unitId: m.un.INA }),
        'access.unit_not_allowed',
      );
      v.igual('a unidade ativa do gerente não mudou com as recusas', await ativa(), antes);
      // Controle positivo: unidade com vínculo.
      const rec = await m.nav.gerente.put('/me/active-unit', { unitId: m.un.REC });
      if (v.status('gerente troca para REC (com vínculo)', rec, 200)) {
        v.igual('unidade ativa REC', (rec.body as SessionContext).activeUnitId, m.un.REC);
      }
      v.status('gerente volta para MCZ', await m.nav.gerente.put('/me/active-unit', { unitId: m.un.MCZ }), 200);
    },
    contencao: na(SEM_ALVO),
  },
  'PUT /me/password': {
    acesso: { tipo: 'sessao' },
    inocua: () => ({ caminho: '/me/password', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk) => {
      // Troca de verdade: afeta só o próprio usuário (a fotografia da vítima confere o resto).
      const nova = novaSenha();
      const res = await atk.admin.put('/me/password', { currentPassword: atk.adminSenha, newPassword: nova });
      if (v.status('PUT /me/password', res, 204)) atk.adminSenha = nova;
      v.status('a sessão do atacante continua', await atk.admin.get('/me'), 200);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /me/sessions': {
    acesso: { tipo: 'sessao' },
    inocua: () => ({ caminho: '/me/sessions', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const res = await atk.admin.get('/me/sessions');
      await soDoProprio(m, v, 'GET /me/sessions', res, atk, vic, 'sessions');
      v.verdade('GET /me/sessions sem a sessão da vítima', !idsDaLista(res).includes(vic.sessionId));
    },
    contencao: na(SEM_ALVO),
  },
  'DELETE /me/sessions': {
    acesso: { tipo: 'sessao' },
    inocua: () => ({ caminho: '/me/sessions', status: [204] }),
    tenant: async (_m, v, atk) => {
      v.status('DELETE /me/sessions (as outras do próprio usuário)', await atk.admin.delete('/me/sessions'), 204);
    },
    contencao: na(SEM_ALVO),
  },
  'DELETE /me/sessions/{id}': {
    acesso: { tipo: 'sessao' },
    inocua: () => ({ caminho: `/me/sessions/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'DELETE /me/sessions/:id', atk.admin, 'delete', (id) => `/me/sessions/${id}`, vic.sessionId),
    contencao: na(SEM_ALVO),
  },
  'GET /me/trusted-devices': {
    acesso: { tipo: 'sessao' },
    inocua: () => ({ caminho: '/me/trusted-devices', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      v.verdade(
        'pré-condição: o dispositivo confiável da vítima está válido',
        await dispositivoVivo(m.owner, vic.tenantId, vic.trustedDeviceId),
      );
      // O atacante também precisa de dispositivo válido (o `DELETE /me/trusted-devices` dele já rodou):
      // com a lista vazia, a prova não distinguiria isolamento de lista vazia.
      const proprio = await dispositivoNovo(m, atk);
      const res = await atk.admin.get('/me/trusted-devices');
      await soDoProprio(m, v, 'GET /me/trusted-devices', res, atk, vic, 'trusted_devices');
      v.verdade('GET /me/trusted-devices traz o dispositivo do próprio atacante', idsDaLista(res).includes(proprio));
      v.verdade('GET /me/trusted-devices sem o dispositivo da vítima', !idsDaLista(res).includes(vic.trustedDeviceId));
    },
    contencao: na(SEM_ALVO),
  },
  'DELETE /me/trusted-devices': {
    acesso: { tipo: 'sessao' },
    inocua: () => ({ caminho: '/me/trusted-devices', status: [204] }),
    tenant: async (_m, v, atk) => {
      v.status(
        'DELETE /me/trusted-devices (os do próprio usuário)',
        await atk.admin.delete('/me/trusted-devices'),
        204,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'DELETE /me/trusted-devices/{id}': {
    acesso: { tipo: 'sessao' },
    inocua: () => ({ caminho: `/me/trusted-devices/${rnd()}`, status: [404] }),
    tenant: async (m, v, atk, vic) => {
      // Alvo VÁLIDO: um dispositivo já revogado também responderia 404, sem provar o isolamento.
      v.verdade(
        'pré-condição: o dispositivo confiável da vítima está válido',
        await dispositivoVivo(m.owner, vic.tenantId, vic.trustedDeviceId),
      );
      await semRastro(
        v,
        'DELETE /me/trusted-devices/:id',
        atk.admin,
        'delete',
        (id) => `/me/trusted-devices/${id}`,
        vic.trustedDeviceId,
      );
      v.verdade(
        'o dispositivo confiável da vítima continua válido',
        await dispositivoVivo(m.owner, vic.tenantId, vic.trustedDeviceId),
      );
    },
    contencao: na(SEM_ALVO),
  },

  // ---------------------------------------------------------------- CNPJs
  'GET /legal-entities': {
    acesso: UNIDADES_REDE,
    inocua: () => ({ caminho: '/legal-entities', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /legal-entities',
        await atk.admin.get('/legal-entities?limit=100'),
        atk,
        vic,
        'legal_entities',
      );
      vazia(
        v,
        'busca pela razão social de outro tenant',
        await atk.admin.get(`/legal-entities?q=${encodeURIComponent(vic.razaoSocial)}`),
      );
      vazia(v, 'busca pelo CNPJ de outro tenant', await atk.admin.get(`/legal-entities?q=${vic.cnpj}`));
      await cursorAlheio(m, v, 'cursor emitido em outro tenant (CNPJs)', atk, vic, 'legal_entities', vic.legalEntityId);
    },
    contencao: na(SEM_ALVO),
  },
  'POST /legal-entities': {
    acesso: UNIDADES_REDE,
    inocua: () => ({ caminho: '/legal-entities', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      // CNPJ é único POR tenant: o de outra rede não aparece como "duplicado" (não revela a existência).
      const res = await atk.admin.post('/legal-entities', {
        cnpj: vic.cnpj,
        corporateName: `Cruzada ${atk.nome} Ltda`,
      });
      v.status('cadastro de CNPJ que existe só em outro tenant', res, 201);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /legal-entities/{id}': {
    acesso: UNIDADES_REDE,
    inocua: () => ({ caminho: `/legal-entities/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'GET /legal-entities/:id', atk.admin, 'get', (id) => `/legal-entities/${id}`, vic.legalEntityId),
    contencao: na(SEM_ALVO),
  },
  'PATCH /legal-entities/{id}': {
    acesso: UNIDADES_REDE,
    inocua: () => ({ caminho: `/legal-entities/${rnd()}`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /legal-entities/:id',
        atk.admin,
        'patch',
        (id) => `/legal-entities/${id}`,
        vic.legalEntityId,
        {
          corporateName: 'Invasão Ltda',
        },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /legal-entities/{id}/deactivate': {
    acesso: UNIDADES_REDE,
    inocua: () => ({ caminho: `/legal-entities/${rnd()}/deactivate`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /legal-entities/:id/deactivate',
        atk.admin,
        'post',
        (id) => `/legal-entities/${id}/deactivate`,
        vic.legalEntityId,
      ),
    contencao: na(SEM_ALVO),
  },
  // ADR-0022: a consulta do cartão CNPJ na Receita (simulada nos testes).
  'POST /legal-entities/{id}/receita-refresh': {
    acesso: UNIDADES_REDE,
    inocua: () => ({ caminho: `/legal-entities/${rnd()}/receita-refresh`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /legal-entities/:id/receita-refresh',
        atk.admin,
        'post',
        (id) => `/legal-entities/${id}/receita-refresh`,
        vic.legalEntityId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /legal-entities/{id}/reactivate': {
    acesso: UNIDADES_REDE,
    inocua: () => ({ caminho: `/legal-entities/${rnd()}/reactivate`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /legal-entities/:id/reactivate',
        atk.admin,
        'post',
        (id) => `/legal-entities/${id}/reactivate`,
        vic.legalEntityId,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /vaccines': {
    acesso: ESTOQUE_LER,
    inocua: () => ({ caminho: '/vaccines', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(m, v, 'GET /vaccines', await atk.admin.get('/vaccines?limit=100'), atk, vic, 'vaccines');
      vazia(
        v,
        'busca pelo nome da vacina de outro tenant',
        await atk.admin.get(`/vaccines?q=${encodeURIComponent(vic.suprimentos.vacinaNome)}`),
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (vaccines)',
        atk,
        vic,
        'vaccines',
        vic.suprimentos.vacinaId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /vaccines': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: '/vaccines', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      // O nome é único POR tenant: o de outra rede não aparece como duplicado (não revela a existência).
      const res = await atk.admin.post('/vaccines', { name: vic.suprimentos.vacinaNome, route: 'oral' }, chave());
      v.status('cadastro de vacina com o nome de outro tenant', res, 201);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /vaccines/{id}': {
    acesso: ESTOQUE_LER,
    inocua: () => ({ caminho: `/vaccines/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'GET /vaccines/:id', atk.admin, 'get', (id) => `/vaccines/${id}`, vic.suprimentos.vacinaId),
    contencao: na(SEM_ALVO),
  },
  'PATCH /vaccines/{id}': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/vaccines/${rnd()}`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'PATCH /vaccines/:id', atk.admin, 'patch', (id) => `/vaccines/${id}`, vic.suprimentos.vacinaId, {
        version: 1,
        name: 'Invasão',
      }),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccines/{id}/deactivate': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/vaccines/${rnd()}/deactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /vaccines/:id/deactivate',
        atk.admin,
        'post',
        (id) => `/vaccines/${id}/deactivate`,
        vic.suprimentos.vacinaId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccines/{id}/reactivate': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/vaccines/${rnd()}/reactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /vaccines/:id/reactivate',
        atk.admin,
        'post',
        (id) => `/vaccines/${id}/reactivate`,
        vic.suprimentos.vacinaId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  // ------------------------------------------------------------------ ADR-0060: o catálogo
  'GET /catalog/vaccines': {
    acesso: CATALOGO_LER,
    inocua: (m) => ({ caminho: `/catalog/vaccines?unitId=${m.un.MCZ}`, status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const lista = `/catalog/vaccines?unitId=${atk.unitId}`;
      await soDoProprio(m, v, 'GET /catalog/vaccines', await atk.admin.get(`${lista}&limit=100`), atk, vic, 'vaccines');
      vazia(
        v,
        'busca no catálogo pelo nome de outro tenant (vaccines)',
        await atk.admin.get(`${lista}&q=${encodeURIComponent(vic.suprimentos.vacinaNome)}`),
      );
      await unidadeAlheia(
        v,
        'catálogo na unidade de outro tenant (vaccines)',
        (unitId) => atk.admin.get(`/catalog/vaccines?unitId=${unitId}`),
        vic,
      );
      await comoInexistente(
        v,
        'preço do contrato de outro tenant (vaccines)',
        (id) => atk.admin.get(`${lista}&contractId=${id}`),
        vic.comercial.contratoId,
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (catalog_vaccines)',
        atk,
        vic,
        'catalog_vaccines',
        vic.suprimentos.vacinaId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /catalog/products': {
    acesso: CATALOGO_LER,
    inocua: (m) => ({ caminho: `/catalog/products?unitId=${m.un.MCZ}`, status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const lista = `/catalog/products?unitId=${atk.unitId}`;
      await soDoProprio(
        m,
        v,
        'GET /catalog/products',
        await atk.admin.get(`${lista}&limit=100`),
        atk,
        vic,
        'vaccine_products',
      );
      vazia(
        v,
        'busca no catálogo pelo nome de outro tenant (products)',
        await atk.admin.get(`${lista}&q=${encodeURIComponent(vic.suprimentos.apresentacaoNome)}`),
      );
      await unidadeAlheia(
        v,
        'catálogo na unidade de outro tenant (products)',
        (unitId) => atk.admin.get(`/catalog/products?unitId=${unitId}`),
        vic,
      );
      await comoInexistente(
        v,
        'preço do contrato de outro tenant (products)',
        (id) => atk.admin.get(`${lista}&contractId=${id}`),
        vic.comercial.contratoId,
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (catalog_products)',
        atk,
        vic,
        'catalog_products',
        vic.suprimentos.apresentacaoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /catalog/indicators': {
    acesso: ESTOQUE_LER,
    inocua: (m) => ({ caminho: `/catalog/indicators?unitId=${m.un.MCZ}`, status: [200] }),
    tenant: (_m, v, atk, vic) =>
      unidadeAlheia(
        v,
        'indicadores do catálogo na unidade de outro tenant',
        (unitId) => atk.admin.get(`/catalog/indicators?unitId=${unitId}`),
        vic,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /catalog/compare': {
    acesso: CATALOGO_LER,
    inocua: (m) => ({
      caminho: `/catalog/compare?unitId=${m.un.MCZ}&vaccines=${rnd()},${rnd()}`,
      status: [200],
    }),
    tenant: async (_m, v, atk, vic) => {
      // Vacina e apresentação de outra rede contam só como "não encontradas", como um id qualquer.
      for (const [campo, proprio, alheio] of [
        ['vaccines', atk.suprimentos.vacinaId, vic.suprimentos.vacinaId],
        ['products', atk.suprimentos.apresentacaoId, vic.suprimentos.apresentacaoId],
      ] as const) {
        const comparar = (id: string) =>
          atk.admin.get(`/catalog/compare?unitId=${atk.unitId}&${campo}=${proprio},${id}`);
        const semHora = async (id: string) => {
          const res = await comparar(id);
          v.status(`comparação com ${campo} de outro tenant`, res, 200);
          return { ...(res.body as { missing: number }), checkedAt: '' };
        };
        const alvo = await semHora(alheio);
        v.igual(`comparação com ${campo} de outro tenant`, alvo, await semHora(rnd()));
        v.igual(`comparação com ${campo} de outro tenant: não encontrado`, alvo.missing, 1);
      }
      await unidadeAlheia(
        v,
        'comparação na unidade de outro tenant',
        (unitId) => atk.admin.get(`/catalog/compare?unitId=${unitId}&vaccines=${atk.suprimentos.vacinaId},${rnd()}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /catalog/similar': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: '/catalog/similar?name=Nenhuma%20parecida', status: [200] }),
    tenant: async (_m, v, atk, vic) =>
      vazia(
        v,
        'cadastro parecido com o de outro tenant',
        await atk.admin.get(`/catalog/similar?gtin=${vic.suprimentos.gtin}`),
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /catalog/vaccines/{id}': {
    acesso: CATALOGO_LER,
    inocua: (m) => ({ caminho: `/catalog/vaccines/${rnd()}?unitId=${m.un.MCZ}`, status: [404] }),
    tenant: async (_m, v, atk, vic) => {
      await semRastro(
        v,
        'GET /catalog/vaccines/:id',
        atk.admin,
        'get',
        (id) => `/catalog/vaccines/${id}?unitId=${atk.unitId}`,
        vic.suprimentos.vacinaId,
      );
      await unidadeAlheia(
        v,
        'GET /catalog/vaccines/:id na unidade de outro tenant',
        (unitId) => atk.admin.get(`/catalog/vaccines/${atk.suprimentos.vacinaId}?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /catalog/vaccines/{id}/stock': {
    acesso: CATALOGO_LER,
    inocua: (m) => ({ caminho: `/catalog/vaccines/${rnd()}/stock?unitId=${m.un.MCZ}`, status: [404] }),
    tenant: async (_m, v, atk, vic) => {
      await semRastro(
        v,
        'GET /catalog/vaccines/:id/stock',
        atk.admin,
        'get',
        (id) => `/catalog/vaccines/${id}/stock?unitId=${atk.unitId}`,
        vic.suprimentos.vacinaId,
      );
      await unidadeAlheia(
        v,
        'GET /catalog/vaccines/:id/stock na unidade de outro tenant',
        (unitId) => atk.admin.get(`/catalog/vaccines/${atk.suprimentos.vacinaId}/stock?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /catalog/vaccines/{id}/commercial': {
    acesso: CATALOGO_LER,
    inocua: (m) => ({ caminho: `/catalog/vaccines/${rnd()}/commercial?unitId=${m.un.MCZ}`, status: [404] }),
    tenant: async (_m, v, atk, vic) => {
      await semRastro(
        v,
        'GET /catalog/vaccines/:id/commercial',
        atk.admin,
        'get',
        (id) => `/catalog/vaccines/${id}/commercial?unitId=${atk.unitId}`,
        vic.suprimentos.vacinaId,
      );
      await unidadeAlheia(
        v,
        'GET /catalog/vaccines/:id/commercial na unidade de outro tenant',
        (unitId) => atk.admin.get(`/catalog/vaccines/${atk.suprimentos.vacinaId}/commercial?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /catalog/vaccines/{id}/integrations': {
    acesso: ESTOQUE_LER,
    inocua: (m) => ({ caminho: `/catalog/vaccines/${rnd()}/integrations?unitId=${m.un.MCZ}`, status: [404] }),
    tenant: async (_m, v, atk, vic) => {
      await semRastro(
        v,
        'GET /catalog/vaccines/:id/integrations',
        atk.admin,
        'get',
        (id) => `/catalog/vaccines/${id}/integrations?unitId=${atk.unitId}`,
        vic.suprimentos.vacinaId,
      );
      await unidadeAlheia(
        v,
        'GET /catalog/vaccines/:id/integrations na unidade de outro tenant',
        (unitId) => atk.admin.get(`/catalog/vaccines/${atk.suprimentos.vacinaId}/integrations?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /catalog/vaccines/{id}/clinical': {
    acesso: CATALOGO_LER,
    inocua: (m) => ({ caminho: `/catalog/vaccines/${rnd()}/clinical?unitId=${m.un.MCZ}`, status: [404] }),
    tenant: async (_m, v, atk, vic) => {
      await semRastro(
        v,
        'GET /catalog/vaccines/:id/clinical',
        atk.admin,
        'get',
        (id) => `/catalog/vaccines/${id}/clinical?unitId=${atk.unitId}`,
        vic.suprimentos.vacinaId,
      );
      await unidadeAlheia(
        v,
        'GET /catalog/vaccines/:id/clinical na unidade de outro tenant',
        (unitId) => atk.admin.get(`/catalog/vaccines/${atk.suprimentos.vacinaId}/clinical?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /catalog/vaccines/{id}/history': {
    acesso: CATALOGO_HISTORICO,
    inocua: () => ({ caminho: `/catalog/vaccines/${rnd()}/history`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /catalog/vaccines/:id/history',
        atk.admin,
        'get',
        (id) => `/catalog/vaccines/${id}/history`,
        vic.suprimentos.vacinaId,
      ),
    contencao: na(SEM_ALVO),
  },
  'PUT /catalog/vaccines/{id}/aliases': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/catalog/vaccines/${rnd()}/aliases`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PUT /catalog/vaccines/{id}/aliases',
        atk.admin,
        'put',
        (id) => `/catalog/vaccines/${id}/aliases`,
        vic.suprimentos.vacinaId,
        { version: 1, aliases: [] },
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /catalog/products/{id}/image': {
    acesso: CATALOGO_LER,
    inocua: () => ({ caminho: `/catalog/products/${rnd()}/image`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /catalog/products/:id/image',
        atk.admin,
        'get',
        (id) => `/catalog/products/${id}/image`,
        vic.suprimentos.apresentacaoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'PUT /catalog/products/{id}/image': {
    acesso: CATALOGO_GERIR,
    // Sem imagem no corpo: recusado antes de gravar qualquer coisa.
    inocua: () => ({ caminho: `/catalog/products/${rnd()}/image?rights=own`, corpo: {}, status: [422] }),
    tenant: async (_m, v, atk, vic) => {
      const enviar = (id: string) =>
        atk.admin.put(`/catalog/products/${id}/image?rights=own`, fakePng(64, 64), {
          headers: { 'Content-Type': 'image/png' },
        });
      v.indistinguivel(
        'PUT /catalog/products/:id/image',
        await enviar(vic.suprimentos.apresentacaoId),
        await enviar(rnd()),
      );
    },
    contencao: na(SEM_ALVO),
  },
  'DELETE /catalog/products/{id}/image': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/catalog/products/${rnd()}/image?seen=2026-01-01T00:00:00.000Z`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'DELETE /catalog/products/{id}/image',
        atk.admin,
        'delete',
        (id) => `/catalog/products/${id}/image?seen=2026-01-01T00:00:00.000Z`,
        vic.suprimentos.apresentacaoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'PUT /catalog/products/{id}/leaflet': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/catalog/products/${rnd()}/leaflet`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PUT /catalog/products/{id}/leaflet',
        atk.admin,
        'put',
        (id) => `/catalog/products/${id}/leaflet`,
        vic.suprimentos.apresentacaoId,
        { url: 'https://invasao.exemplo.test', edition: null, documentDate: null, confirmed: true },
      ),
    contencao: na(SEM_ALVO),
  },
  'DELETE /catalog/products/{id}/leaflet': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/catalog/products/${rnd()}/leaflet?seen=2026-01-01T00:00:00.000Z`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'DELETE /catalog/products/{id}/leaflet',
        atk.admin,
        'delete',
        (id) => `/catalog/products/${id}/leaflet?seen=2026-01-01T00:00:00.000Z`,
        vic.suprimentos.apresentacaoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /catalog/vaccines/{id}/clinical-sheets': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({
      // O rascunho pode começar em branco: a recusa é a da vacina que não existe.
      caminho: `/catalog/vaccines/${rnd()}/clinical-sheets`,
      corpo: {},
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /catalog/vaccines/{id}/clinical-sheets',
        atk.admin,
        'post',
        (id) => `/catalog/vaccines/${id}/clinical-sheets`,
        vic.suprimentos.vacinaId,
        { ...FICHA_VAZIA, productId: null },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'PATCH /catalog/clinical-sheets/{id}': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/catalog/clinical-sheets/${rnd()}`, corpo: {}, status: [400] }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /catalog/clinical-sheets/{id}',
        atk.admin,
        'patch',
        (id) => `/catalog/clinical-sheets/${id}`,
        await catalogoDe(m, vic),
        { ...FICHA_VAZIA, version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /catalog/clinical-sheets/{id}/submit': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/catalog/clinical-sheets/${rnd()}/submit`, corpo: {}, status: [400] }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'POST /catalog/clinical-sheets/{id}/submit',
        atk.admin,
        'post',
        (id) => `/catalog/clinical-sheets/${id}/submit`,
        await catalogoDe(m, vic),
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /catalog/clinical-sheets/{id}/return': {
    acesso: CLINICA_PUBLICAR,
    inocua: () => ({ caminho: `/catalog/clinical-sheets/${rnd()}/return`, corpo: {}, status: [400] }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'POST /catalog/clinical-sheets/{id}/return',
        atk.admin,
        'post',
        (id) => `/catalog/clinical-sheets/${id}/return`,
        await catalogoDe(m, vic),
        { version: 1, reason: 'Invasão' },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /catalog/clinical-sheets/{id}/publish': {
    acesso: CLINICA_PUBLICAR,
    inocua: () => ({ caminho: `/catalog/clinical-sheets/${rnd()}/publish`, corpo: {}, status: [400] }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'POST /catalog/clinical-sheets/{id}/publish',
        atk.admin,
        'post',
        (id) => `/catalog/clinical-sheets/${id}/publish`,
        await catalogoDe(m, vic),
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /catalog/clinical-sheets/{id}/discard': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/catalog/clinical-sheets/${rnd()}/discard`, corpo: {}, status: [400] }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'POST /catalog/clinical-sheets/{id}/discard',
        atk.admin,
        'post',
        (id) => `/catalog/clinical-sheets/${id}/discard`,
        await catalogoDe(m, vic),
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /vaccine-products': {
    acesso: ESTOQUE_LER,
    inocua: () => ({ caminho: '/vaccine-products', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /vaccine-products',
        await atk.admin.get('/vaccine-products?limit=100'),
        atk,
        vic,
        'vaccine_products',
      );
      vazia(
        v,
        'busca pelo nome comercial de outro tenant',
        await atk.admin.get(`/vaccine-products?q=${encodeURIComponent(vic.suprimentos.apresentacaoNome)}`),
      );
      vazia(v, 'busca pelo GTIN de outro tenant', await atk.admin.get(`/vaccine-products?q=${vic.suprimentos.gtin}`));
      vazia(
        v,
        'filtro pela vacina de outro tenant',
        await atk.admin.get(`/vaccine-products?vaccineId=${vic.suprimentos.vacinaId}`),
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (vaccine-products)',
        atk,
        vic,
        'vaccine_products',
        vic.suprimentos.apresentacaoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /vaccine-products': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: '/vaccine-products', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const corpo = (vaccineId: string) => ({
        vaccineId,
        manufacturer: 'Fabricante Cruzado',
        tradeName: `Cruzada ${atk.nome}`,
        anvisaRegistration: '1111111111111',
        dosesPerVial: 1,
        vialsPerPack: 1,
      });
      const alvo = await comoInexistente(
        v,
        'apresentação apontando a vacina de outro tenant',
        (id) => atk.admin.post('/vaccine-products', corpo(id), chave()),
        vic.suprimentos.vacinaId,
      );
      v.problema('apresentação apontando a vacina de outro tenant', alvo, 'validation_failed', 'vaccineId');
      // GTIN é único POR tenant.
      const gtin = await atk.admin.post(
        '/vaccine-products',
        { ...corpo(atk.suprimentos.vacinaId), gtin: vic.suprimentos.gtin },
        chave(),
      );
      v.status('apresentação com o GTIN de outro tenant', gtin, 201);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /vaccine-products/{id}': {
    acesso: ESTOQUE_LER,
    inocua: () => ({ caminho: `/vaccine-products/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /vaccine-products/:id',
        atk.admin,
        'get',
        (id) => `/vaccine-products/${id}`,
        vic.suprimentos.apresentacaoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /vaccine-products/{id}/note-hint': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/vaccine-products/${rnd()}/note-hint`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /vaccine-products/:id/note-hint',
        atk.admin,
        'get',
        (id) => `/vaccine-products/${id}/note-hint`,
        vic.suprimentos.apresentacaoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'PATCH /vaccine-products/{id}': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/vaccine-products/${rnd()}`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /vaccine-products/:id',
        atk.admin,
        'patch',
        (id) => `/vaccine-products/${id}`,
        vic.suprimentos.apresentacaoId,
        { version: 1, tradeName: 'Invasão' },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccine-products/{id}/deactivate': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/vaccine-products/${rnd()}/deactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /vaccine-products/:id/deactivate',
        atk.admin,
        'post',
        (id) => `/vaccine-products/${id}/deactivate`,
        vic.suprimentos.apresentacaoId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccine-products/{id}/reactivate': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/vaccine-products/${rnd()}/reactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /vaccine-products/:id/reactivate',
        atk.admin,
        'post',
        (id) => `/vaccine-products/${id}/reactivate`,
        vic.suprimentos.apresentacaoId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  // ADR-0054 §11: insumos.
  'GET /consumables': {
    acesso: ESTOQUE_LER,
    inocua: () => ({ caminho: '/consumables', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /consumables',
        await atk.admin.get('/consumables?limit=100'),
        atk,
        vic,
        'consumables',
      );
      vazia(
        v,
        'busca pelo nome do insumo de outro tenant',
        await atk.admin.get(`/consumables?q=${encodeURIComponent(vic.insumos.insumoNome)}`),
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (consumables)',
        atk,
        vic,
        'consumables',
        vic.insumos.insumoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /consumables': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: '/consumables', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      // O nome é único POR tenant.
      const res = await atk.admin.post(
        '/consumables',
        { name: vic.insumos.insumoNome, category: 'application', unit: 'unit' },
        chave(),
      );
      v.status('insumo com o nome de outro tenant', res, 201);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /consumables/{id}': {
    acesso: ESTOQUE_LER,
    inocua: () => ({ caminho: `/consumables/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'GET /consumables/{id}', atk.admin, 'get', (id) => `/consumables/${id}`, vic.insumos.insumoId),
    contencao: na(SEM_ALVO),
  },
  'GET /consumables/{id}/note-hint': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/consumables/${rnd()}/note-hint`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /consumables/{id}/note-hint',
        atk.admin,
        'get',
        (id) => `/consumables/${id}/note-hint`,
        vic.insumos.insumoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'PATCH /consumables/{id}': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/consumables/${rnd()}`, corpo: { version: 1, name: 'Invasão' }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'PATCH /consumables/{id}', atk.admin, 'patch', (id) => `/consumables/${id}`, vic.insumos.insumoId, {
        version: 1,
        name: 'Invasão',
      }),
    contencao: na(SEM_ALVO),
  },
  'POST /consumables/{id}/deactivate': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/consumables/${rnd()}/deactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /consumables/{id}/deactivate',
        atk.admin,
        'post',
        (id) => `/consumables/${id}/deactivate`,
        vic.insumos.insumoId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /consumables/{id}/reactivate': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/consumables/${rnd()}/reactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /consumables/{id}/reactivate',
        atk.admin,
        'post',
        (id) => `/consumables/${id}/reactivate`,
        vic.insumos.insumoId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /suppliers': {
    acesso: FORNECEDORES_LER,
    inocua: () => ({ caminho: '/suppliers', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(m, v, 'GET /suppliers', await atk.admin.get('/suppliers?limit=100'), atk, vic, 'suppliers');
      vazia(
        v,
        'busca pela razão social de fornecedor de outro tenant',
        await atk.admin.get(`/suppliers?q=${encodeURIComponent(vic.suprimentos.fornecedorNome)}`),
      );
      vazia(
        v,
        'busca pelo CNPJ de fornecedor de outro tenant',
        await atk.admin.get(`/suppliers?q=${vic.suprimentos.fornecedorCnpj}`),
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (suppliers)',
        atk,
        vic,
        'suppliers',
        vic.suprimentos.fornecedorId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /suppliers': {
    acesso: FORNECEDORES_GERIR,
    inocua: () => ({ caminho: '/suppliers', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      // CNPJ do fornecedor é único POR tenant.
      const res = await atk.admin.post(
        '/suppliers',
        {
          cnpj:
            vic.suprimentos.fornecedorCnpj === atk.suprimentos.fornecedorCnpj
              ? '11222333000181'
              : vic.suprimentos.fornecedorCnpj,
          corporateName: `Cruzada ${atk.nome} Ltda`,
        },
        chave(),
      );
      v.status('cadastro de fornecedor com o CNPJ de outro tenant', res, 201);
    },
    contencao: na(SEM_ALVO),
  },
  'POST /suppliers/cnpj-lookup': {
    acesso: FORNECEDORES_GERIR,
    inocua: () => ({ caminho: '/suppliers/cnpj-lookup', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      // O CNPJ do fornecedor da vítima: a busca não revela o cadastro de outro tenant. Vem a Receita (simulada) ou,
      // se a prova do `POST /suppliers` já cadastrou o mesmo CNPJ na rede do atacante, o cadastro do próprio atacante.
      const cnpj = vic.suprimentos.fornecedorCnpj;
      if (cnpj === atk.suprimentos.fornecedorCnpj) return;
      const res = await atk.admin.post('/suppliers/cnpj-lookup', { cnpj });
      if (!v.status('busca pelo CNPJ de fornecedor de outro tenant', res, 200)) return;
      const existing = (res.body as { existing: { id: string; corporateName: string } | null }).existing;
      v.verdade(
        'o fornecedor de outro tenant não aparece como cadastrado',
        existing === null ||
          (existing.id !== vic.suprimentos.fornecedorId && existing.corporateName !== vic.suprimentos.fornecedorNome),
        JSON.stringify(existing),
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /suppliers/{id}': {
    acesso: FORNECEDORES_LER,
    inocua: () => ({ caminho: `/suppliers/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'GET /suppliers/:id', atk.admin, 'get', (id) => `/suppliers/${id}`, vic.suprimentos.fornecedorId),
    contencao: na(SEM_ALVO),
  },
  'GET /suppliers/{id}/note-hint': {
    acesso: FORNECEDORES_GERIR,
    inocua: () => ({ caminho: `/suppliers/${rnd()}/note-hint`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /suppliers/:id/note-hint',
        atk.admin,
        'get',
        (id) => `/suppliers/${id}/note-hint`,
        vic.suprimentos.fornecedorId,
      ),
    contencao: na(SEM_ALVO),
  },
  'PATCH /suppliers/{id}': {
    acesso: FORNECEDORES_GERIR,
    inocua: () => ({ caminho: `/suppliers/${rnd()}`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /suppliers/:id',
        atk.admin,
        'patch',
        (id) => `/suppliers/${id}`,
        vic.suprimentos.fornecedorId,
        { version: 1, corporateName: 'Invasão Ltda' },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /suppliers/{id}/deactivate': {
    acesso: FORNECEDORES_GERIR,
    inocua: () => ({ caminho: `/suppliers/${rnd()}/deactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /suppliers/:id/deactivate',
        atk.admin,
        'post',
        (id) => `/suppliers/${id}/deactivate`,
        vic.suprimentos.fornecedorId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /suppliers/{id}/reactivate': {
    acesso: FORNECEDORES_GERIR,
    inocua: () => ({ caminho: `/suppliers/${rnd()}/reactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /suppliers/:id/reactivate',
        atk.admin,
        'post',
        (id) => `/suppliers/${id}/reactivate`,
        vic.suprimentos.fornecedorId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  // ADR-0045 (0.53.0, etapa 3): cotações de compra.
  'GET /purchase-quotes': {
    acesso: COMPRAS_ESCREVER,
    inocua: () => ({ caminho: '/purchase-quotes', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /purchase-quotes',
        await atk.admin.get('/purchase-quotes?limit=100'),
        atk,
        vic,
        'purchase_quotes',
      );
      vazia(
        v,
        'cotações filtradas pela unidade de outro tenant',
        await atk.admin.get(`/purchase-quotes?unitId=${vic.unitId}`),
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (cotações)',
        atk,
        vic,
        'purchase_quotes',
        await cotacaoDe(m, vic),
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /purchase-quotes': {
    acesso: COMPRAS_ESCREVER,
    inocua: () => ({ caminho: '/purchase-quotes', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const corpo = (o: { unitId?: string; supplierId?: string; productId?: string }) => ({
        unitId: o.unitId ?? atk.unitId,
        items: [{ productId: o.productId ?? atk.suprimentos.apresentacaoId, packs: 1 }],
        supplierIds: [o.supplierId ?? atk.suprimentos.fornecedorId],
      });
      const casos: [string, string, (id: string) => object, string][] = [
        ['cotação na unidade de outro tenant', 'unitId', (id) => corpo({ unitId: id }), vic.unitId],
        [
          'cotação com o fornecedor de outro tenant',
          'supplierIds.0',
          (id) => corpo({ supplierId: id }),
          vic.suprimentos.fornecedorId,
        ],
        [
          'cotação com a apresentação de outro tenant',
          'items.0.productId',
          (id) => corpo({ productId: id }),
          vic.suprimentos.apresentacaoId,
        ],
      ];
      for (const [contexto, campo, montar, idDaVitima] of casos) {
        const alvo = await comoInexistente(
          v,
          contexto,
          (id) => atk.admin.post('/purchase-quotes', montar(id), chave()),
          idDaVitima,
        );
        v.problema(contexto, alvo, 'validation_failed', campo);
      }
    },
    contencao: na(SEM_ALVO),
  },
  'GET /purchase-quotes/{id}': {
    acesso: COMPRAS_ESCREVER,
    inocua: () => ({ caminho: `/purchase-quotes/${rnd()}`, status: [404] }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'GET /purchase-quotes/:id',
        atk.admin,
        'get',
        (id) => `/purchase-quotes/${id}`,
        await cotacaoDe(m, vic),
      ),
    contencao: na(SEM_ALVO),
  },
  'PUT /purchase-quotes/{id}/responses/{supplierId}': {
    acesso: COMPRAS_ESCREVER,
    inocua: () => ({
      caminho: `/purchase-quotes/${rnd()}/responses/${rnd()}`,
      corpo: { version: 1, status: 'declined' },
      status: [404],
    }),
    tenant: async (m, v, atk, vic) => {
      await semRastro(
        v,
        'PUT /purchase-quotes/:id/responses/:supplierId (cotação de outro tenant)',
        atk.admin,
        'put',
        (id) => `/purchase-quotes/${id}/responses/${atk.suprimentos.fornecedorId}`,
        await cotacaoDe(m, vic),
        { version: 1, status: 'declined' },
      );
      // Na cotação do atacante, o fornecedor da outra rede não existe.
      const propria = await cotacaoDe(m, atk);
      const contexto = 'proposta do fornecedor de outro tenant na própria cotação';
      const alvo = await comoInexistente(
        v,
        contexto,
        (id) => atk.admin.put(`/purchase-quotes/${propria}/responses/${id}`, { version: 1, status: 'declined' }),
        vic.suprimentos.fornecedorId,
      );
      v.problema(contexto, alvo, 'resource.not_found');
    },
    contencao: na(SEM_ALVO),
  },
  'POST /purchase-quotes/{id}/orders': {
    acesso: COMPRAS_ESCREVER,
    inocua: () => ({
      caminho: `/purchase-quotes/${rnd()}/orders`,
      corpo: { version: 1, selections: [{ itemId: rnd(), supplierId: rnd() }] },
      status: [404],
    }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'POST /purchase-quotes/:id/orders',
        atk.admin,
        'post',
        (id) => `/purchase-quotes/${id}/orders`,
        await cotacaoDe(m, vic),
        { version: 1, selections: [{ itemId: await itemDaCotacao(m, vic), supplierId: vic.suprimentos.fornecedorId }] },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /purchase-quotes/{id}/cancel': {
    acesso: COMPRAS_ESCREVER,
    inocua: () => ({
      caminho: `/purchase-quotes/${rnd()}/cancel`,
      corpo: { version: 1, reason: 'Teste de isolamento' },
      status: [404],
    }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'POST /purchase-quotes/:id/cancel',
        atk.admin,
        'post',
        (id) => `/purchase-quotes/${id}/cancel`,
        await cotacaoDe(m, vic),
        { version: 1, reason: 'Teste de isolamento' },
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /purchase-orders': {
    acesso: COMPRAS_LER,
    inocua: () => ({ caminho: '/purchase-orders', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /purchase-orders',
        await atk.admin.get('/purchase-orders?limit=100'),
        atk,
        vic,
        'purchase_orders',
      );
      vazia(
        v,
        'filtro pelo fornecedor de outro tenant',
        await atk.admin.get(`/purchase-orders?supplierId=${vic.suprimentos.fornecedorId}`),
      );
      vazia(v, 'filtro pela unidade de outro tenant', await atk.admin.get(`/purchase-orders?unitId=${vic.unitId}`));
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (pedidos)',
        atk,
        vic,
        'purchase_orders',
        vic.suprimentos.pedidoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /purchase-orders': {
    acesso: COMPRAS_ESCREVER,
    inocua: () => ({ caminho: '/purchase-orders', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const corpo = (o: { unitId?: string; supplierId?: string; productId?: string }) => ({
        unitId: o.unitId ?? atk.unitId,
        supplierId: o.supplierId ?? atk.suprimentos.fornecedorId,
        items: [{ productId: o.productId ?? atk.suprimentos.apresentacaoId, packs: 1, packPrice: '1.00' }],
      });
      const casos: [string, string, (id: string) => object, string][] = [
        ['pedido na unidade de outro tenant', 'unitId', (id) => corpo({ unitId: id }), vic.unitId],
        [
          'pedido com o fornecedor de outro tenant',
          'supplierId',
          (id) => corpo({ supplierId: id }),
          vic.suprimentos.fornecedorId,
        ],
        [
          'pedido com a apresentação de outro tenant',
          'items.0.productId',
          (id) => corpo({ productId: id }),
          vic.suprimentos.apresentacaoId,
        ],
      ];
      for (const [contexto, campo, montar, idDaVitima] of casos) {
        const alvo = await comoInexistente(
          v,
          contexto,
          (id) => atk.admin.post('/purchase-orders', montar(id), chave()),
          idDaVitima,
        );
        v.problema(contexto, alvo, 'validation_failed', campo);
      }
    },
    contencao: na(SEM_ALVO),
  },
  'GET /purchase-orders/{id}': {
    acesso: COMPRAS_LER,
    inocua: () => ({ caminho: `/purchase-orders/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /purchase-orders/:id',
        atk.admin,
        'get',
        (id) => `/purchase-orders/${id}`,
        vic.suprimentos.pedidoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'PATCH /purchase-orders/{id}': {
    acesso: COMPRAS_ESCREVER,
    inocua: () => ({ caminho: `/purchase-orders/${rnd()}`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /purchase-orders/:id',
        atk.admin,
        'patch',
        (id) => `/purchase-orders/${id}`,
        vic.suprimentos.pedidoId,
        {
          version: 1,
          notes: 'Invasão',
        },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /purchase-orders/{id}/submit': {
    acesso: COMPRAS_ESCREVER,
    inocua: () => ({ caminho: `/purchase-orders/${rnd()}/submit`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /purchase-orders/:id/submit',
        atk.admin,
        'post',
        (id) => `/purchase-orders/${id}/submit`,
        vic.suprimentos.pedidoId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /purchase-orders/{id}/approve': {
    acesso: COMPRAS_APROVAR,
    inocua: () => ({ caminho: `/purchase-orders/${rnd()}/approve`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /purchase-orders/:id/approve',
        atk.admin,
        'post',
        (id) => `/purchase-orders/${id}/approve`,
        vic.suprimentos.pedidoId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /purchase-orders/{id}/reject': {
    acesso: COMPRAS_APROVAR,
    inocua: () => ({
      caminho: `/purchase-orders/${rnd()}/reject`,
      corpo: { version: 1, reason: 'Teste de isolamento' },
      status: [404],
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /purchase-orders/:id/reject',
        atk.admin,
        'post',
        (id) => `/purchase-orders/${id}/reject`,
        vic.suprimentos.pedidoId,
        { version: 1, reason: 'Teste de isolamento' },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /purchase-orders/{id}/send': {
    acesso: COMPRAS_ESCREVER,
    inocua: () => ({ caminho: `/purchase-orders/${rnd()}/send`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /purchase-orders/:id/send',
        atk.admin,
        'post',
        (id) => `/purchase-orders/${id}/send`,
        vic.suprimentos.pedidoId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /purchase-orders/{id}/cancel': {
    acesso: COMPRAS_ESCREVER,
    inocua: () => ({
      caminho: `/purchase-orders/${rnd()}/cancel`,
      corpo: { version: 1, reason: 'Teste de isolamento' },
      status: [404],
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /purchase-orders/:id/cancel',
        atk.admin,
        'post',
        (id) => `/purchase-orders/${id}/cancel`,
        vic.suprimentos.pedidoId,
        { version: 1, reason: 'Teste de isolamento' },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /purchase-orders/{id}/close': {
    acesso: COMPRAS_ESCREVER,
    inocua: () => ({
      caminho: `/purchase-orders/${rnd()}/close`,
      corpo: { version: 1, reason: 'Teste de isolamento' },
      status: [404],
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /purchase-orders/:id/close',
        atk.admin,
        'post',
        (id) => `/purchase-orders/${id}/close`,
        vic.suprimentos.pedidoId,
        { version: 1, reason: 'Teste de isolamento' },
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /settings/purchase-approval-limits': {
    acesso: ALCADAS,
    inocua: () => ({ caminho: '/settings/purchase-approval-limits', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const res = await atk.admin.get('/settings/purchase-approval-limits');
      if (!v.status('GET /settings/purchase-approval-limits', res, 200)) return;
      const [proprios, alheios] = await Promise.all([
        idsDe(m.owner, atk.tenantId, 'roles'),
        idsDe(m.owner, vic.tenantId, 'roles'),
      ]);
      const ids = (res.body as { items: { roleId: string }[] }).items.map((i) => i.roleId);
      v.verdade('alçadas: lista com os papéis da rede', ids.length > 0, 'lista vazia: a prova não exercitou nada');
      for (const id of ids) {
        if (!proprios.has(id)) v.falha('alçadas', `papel ${id} não pertence ao tenant ${atk.nome}`);
        if (alheios.has(id)) v.falha('alçadas', `papel ${id} pertence ao tenant ${vic.nome}`);
      }
    },
    contencao: na(SEM_ALVO),
  },
  'PUT /settings/purchase-approval-limits': {
    acesso: ALCADAS,
    inocua: () => ({ caminho: '/settings/purchase-approval-limits', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const contexto = 'alçada para o papel de outro tenant';
      const alvo = await comoInexistente(
        v,
        contexto,
        (id) => atk.admin.put('/settings/purchase-approval-limits', { limits: [{ roleId: id, maxTotal: null }] }),
        vic.papeis.network_admin,
      );
      v.problema(contexto, alvo, 'validation_failed', 'limits.0.roleId');
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/summary': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/summary?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(
        v,
        'GET /stock/summary (própria unidade)',
        await atk.admin.get(`/stock/summary?unitId=${atk.unitId}`),
        vic,
      );
      await unidadeAlheia(
        v,
        'GET /stock/summary com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/summary?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  // ADR-0045 (0.50.0): a central do estoque e os lotes com vencimento, risco e origem.
  'GET /stock/center': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/center?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(v, 'GET /stock/center (todas as unidades)', await atk.admin.get('/stock/center'), vic);
      semIdsDe(
        v,
        'GET /stock/center (própria unidade)',
        await atk.admin.get(`/stock/center?unitId=${atk.unitId}`),
        vic,
      );
      await unidadeAlheia(
        v,
        'GET /stock/center com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/center?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/center/lots': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/center/lots?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(v, 'GET /stock/center/lots (todas as unidades)', await atk.admin.get('/stock/center/lots'), vic);
      await unidadeAlheia(
        v,
        'GET /stock/center/lots com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/center/lots?unitId=${unitId}`),
        vic,
      );
      semIdsDe(
        v,
        'GET /stock/center/lots com a vacina de outro tenant',
        await atk.admin.get(`/stock/center/lots?unitId=${atk.unitId}&vaccineId=${vic.suprimentos.vacinaId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  // ADR-0045 (0.51.0, etapa 2): leitura do código, casamento da nota, códigos do fornecedor, reservas e saídas.
  'POST /stock/scan': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/scan', corpo: { unitId: rnd(), code: 'ISO-1' }, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      // O GTIN e o lote da outra rede (lidos no frasco): nada da apresentação nem do lote dela.
      semIdsDe(
        v,
        'POST /stock/scan com o GTIN e o lote de outro tenant',
        await atk.admin.post('/stock/scan', {
          unitId: atk.unitId,
          code: `01${gtin14(vic.suprimentos.gtin)!}10L${vic.nome}1`,
        }),
        vic,
      );
      semIdsDe(
        v,
        'POST /stock/scan com o lote de outro tenant digitado',
        await atk.admin.post('/stock/scan', { unitId: atk.unitId, code: `L${vic.nome}1` }),
        vic,
      );
      await unidadeAlheia(
        v,
        'POST /stock/scan com a unidade de outro tenant',
        (unitId) => atk.admin.post('/stock/scan', { unitId, code: 'ISO-1' }),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /stock/receipts/match': {
    acesso: EST_RECEBER,
    inocua: () => ({
      caminho: '/stock/receipts/match',
      corpo: { unitId: rnd(), supplierId: rnd(), items: [{ description: 'ISO' }] },
      status: [400],
    }),
    tenant: async (_m, v, atk, vic) => {
      // O código, o GTIN, o registro e o nome da apresentação da outra rede não casam com o cadastro dela.
      const corpo = (unitId: string, supplierId: string) => ({
        unitId,
        supplierId,
        items: [
          {
            supplierCode: `COD-${vic.nome}`,
            gtin: vic.suprimentos.gtin,
            anvisaCode: vic.nome === 'A' ? '1234567890123' : '9876543210987',
            description: vic.suprimentos.apresentacaoNome,
          },
        ],
      });
      semIdsDe(
        v,
        'POST /stock/receipts/match com os códigos de outro tenant',
        await atk.admin.post('/stock/receipts/match', corpo(atk.unitId, atk.suprimentos.fornecedorId)),
        vic,
      );
      // (ADR-0061) Sem o fornecedor cadastrado, o cadastro da outra rede também não aparece.
      semIdsDe(
        v,
        'POST /stock/receipts/match sem fornecedor, com os códigos de outro tenant',
        await atk.admin.post('/stock/receipts/match', { ...corpo(atk.unitId, rnd()), supplierId: null }),
        vic,
      );
      const alvo = await comoInexistente(
        v,
        'POST /stock/receipts/match com o fornecedor de outro tenant',
        (id) => atk.admin.post('/stock/receipts/match', corpo(atk.unitId, id)),
        vic.suprimentos.fornecedorId,
      );
      v.problema(
        'POST /stock/receipts/match com o fornecedor de outro tenant',
        alvo,
        'validation_failed',
        'supplierId',
      );
      await unidadeAlheia(
        v,
        'POST /stock/receipts/match com a unidade de outro tenant',
        (unitId) => atk.admin.post('/stock/receipts/match', corpo(unitId, atk.suprimentos.fornecedorId)),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/supplier-codes': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: '/stock/supplier-codes', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(v, 'GET /stock/supplier-codes', await atk.admin.get('/stock/supplier-codes'), vic);
      semIdsDe(
        v,
        'GET /stock/supplier-codes com o fornecedor de outro tenant',
        await atk.admin.get(`/stock/supplier-codes?supplierId=${vic.suprimentos.fornecedorId}`),
        vic,
      );
      semIdsDe(
        v,
        'GET /stock/supplier-codes com a apresentação de outro tenant',
        await atk.admin.get(`/stock/supplier-codes?productId=${vic.suprimentos.apresentacaoId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'DELETE /stock/supplier-codes/{id}': {
    acesso: CATALOGO_GERIR,
    inocua: () => ({ caminho: `/stock/supplier-codes/${rnd()}`, status: [404] }),
    tenant: async (m, v, atk, vic) => {
      if (!vic.suprimentos.codigoFornecedorId) {
        v.falha('DELETE /stock/supplier-codes/:id', `a semente do tenant ${vic.nome} não tem o código do fornecedor`);
        return;
      }
      await porId(
        'DELETE /stock/supplier-codes/:id',
        'delete',
        (id) => `/stock/supplier-codes/${id}`,
        (x) => x.suprimentos.codigoFornecedorId!,
        undefined,
        false,
      )(m, v, atk, vic);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/reservations': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/reservations?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(v, 'GET /stock/reservations (todas as unidades)', await atk.admin.get('/stock/reservations'), vic);
      semIdsDe(
        v,
        'GET /stock/reservations com a vacina de outro tenant',
        await atk.admin.get(`/stock/reservations?unitId=${atk.unitId}&vaccineId=${vic.suprimentos.vacinaId}`),
        vic,
      );
      await unidadeAlheia(
        v,
        'GET /stock/reservations com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/reservations?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/outflows': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/outflows?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(v, 'GET /stock/outflows (todas as unidades)', await atk.admin.get('/stock/outflows'), vic);
      semIdsDe(
        v,
        'GET /stock/outflows com a vacina de outro tenant',
        await atk.admin.get(`/stock/outflows?unitId=${atk.unitId}&vaccineId=${vic.suprimentos.vacinaId}`),
        vic,
      );
      await unidadeAlheia(
        v,
        'GET /stock/outflows com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/outflows?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/balances': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/balances?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(
        v,
        'GET /stock/balances (própria unidade)',
        await atk.admin.get(`/stock/balances?unitId=${atk.unitId}&includeEmpty=true`),
        vic,
      );
      await unidadeAlheia(
        v,
        'GET /stock/balances com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/balances?unitId=${unitId}&includeEmpty=true`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/balances/network': {
    acesso: EST_REDE,
    inocua: () => ({ caminho: '/stock/balances/network', status: [200] }),
    tenant: async (_m, v, atk, vic) =>
      semIdsDe(v, 'GET /stock/balances/network', await atk.admin.get('/stock/balances/network'), vic),
    contencao: na(SEM_ALVO),
  },
  'GET /stock/movements': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/movements', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /stock/movements',
        await atk.admin.get('/stock/movements?limit=100'),
        atk,
        vic,
        'stock_movements',
        { podeSerVazia: true },
      );
      vazia(
        v,
        'movimentos filtrados pelo lote de outro tenant',
        await atk.admin.get(`/stock/movements?lotId=${vic.suprimentos.loteId}`),
      );
      vazia(
        v,
        'movimentos filtrados pela unidade de outro tenant',
        await atk.admin.get(`/stock/movements?unitId=${vic.unitId}`),
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/alerts': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/alerts', status: [200] }),
    tenant: async (_m, v, atk, vic) => semIdsDe(v, 'GET /stock/alerts', await atk.admin.get('/stock/alerts'), vic),
    contencao: na(SEM_ALVO),
  },
  'GET /stock/receipts': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/receipts', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /stock/receipts',
        await atk.admin.get('/stock/receipts?limit=100'),
        atk,
        vic,
        'stock_receipts',
        { podeSerVazia: true },
      );
      vazia(
        v,
        'recebimentos do fornecedor de outro tenant',
        await atk.admin.get(`/stock/receipts?supplierId=${vic.suprimentos.fornecedorId}`),
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/receipts/options': {
    acesso: EST_RECEBER,
    inocua: () => ({ caminho: `/stock/receipts/options?unitId=${rnd()}&issuerCnpj=11222333000181`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const res = await atk.admin.get(
        `/stock/receipts/options?unitId=${atk.unitId}&issuerCnpj=${vic.suprimentos.fornecedorCnpj}`,
      );
      if (v.status('opções do recebimento com o CNPJ do fornecedor de outro tenant', res, 200)) {
        v.igual('fornecedor de outro tenant nas opções do recebimento', res.body, {
          supplier: null,
          orderItems: [],
          branchPurchase: null,
          ownNote: false,
        });
      }
      semIdsDe(
        v,
        'GET /stock/receipts/options (fornecedor próprio)',
        await atk.admin.get(
          `/stock/receipts/options?unitId=${atk.unitId}&issuerCnpj=${atk.suprimentos.fornecedorCnpj}`,
        ),
        vic,
      );
      await unidadeAlheia(
        v,
        'opções do recebimento com a unidade de outro tenant',
        (unitId) =>
          atk.admin.get(`/stock/receipts/options?unitId=${unitId}&issuerCnpj=${atk.suprimentos.fornecedorCnpj}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/receipts/{id}': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/receipts/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /stock/receipts/:id',
        atk.admin,
        'get',
        (id) => `/stock/receipts/${id}`,
        vic.suprimentos.recebimentoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/receipts': {
    acesso: EST_RECEBER,
    inocua: () => ({ caminho: '/stock/receipts', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await unidadeAlheia(
        v,
        'recebimento na unidade de outro tenant',
        (unitId) => atk.admin.post('/stock/receipts', { ...corpoRecebimento(atk), unitId }, chave()),
        vic,
      );
      const alvo = await comoInexistente(
        v,
        'recebimento com o fornecedor de outro tenant',
        (id) => atk.admin.post('/stock/receipts', { ...corpoRecebimento(atk), supplierId: id }, chave()),
        vic.suprimentos.fornecedorId,
      );
      v.problema('recebimento com o fornecedor de outro tenant', alvo, 'validation_failed', 'supplierId');
    },
    contencao: na(SEM_ALVO),
  },
  // (ADR-0061) A conferência da nota em andamento.
  'GET /stock/receipt-drafts': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/receipt-drafts?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /stock/receipt-drafts', (unitId) => `/stock/receipt-drafts?unitId=${unitId}`),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/receipt-drafts': {
    acesso: EST_RECEBER,
    inocua: () => ({ caminho: '/stock/receipt-drafts', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await unidadeAlheia(
        v,
        'conferência na unidade de outro tenant',
        (unitId) =>
          atk.admin.post(
            '/stock/receipt-drafts',
            { unitId, source: null, fromXml: false, pendingCount: 1, form: formularioDaConferencia() },
            chave(),
          ),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/receipt-drafts/{id}': {
    acesso: EST_RECEBER,
    inocua: () => ({ caminho: `/stock/receipt-drafts/${rnd()}`, status: [404] }),
    tenant: porId(
      'GET /stock/receipt-drafts/:id',
      'get',
      (id) => `/stock/receipt-drafts/${id}`,
      (vic) => vic.suprimentos.conferenciaId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'PUT /stock/receipt-drafts/{id}': {
    acesso: EST_RECEBER,
    inocua: () => ({
      caminho: `/stock/receipt-drafts/${rnd()}`,
      corpo: { version: 1, pendingCount: 1, form: formularioDaConferencia() },
      status: [404],
    }),
    tenant: porId(
      'PUT /stock/receipt-drafts/:id',
      'put',
      (id) => `/stock/receipt-drafts/${id}`,
      (vic) => vic.suprimentos.conferenciaId,
      () => ({ version: 1, pendingCount: 1, form: formularioDaConferencia() }),
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'DELETE /stock/receipt-drafts/{id}': {
    acesso: EST_RECEBER,
    inocua: () => ({ caminho: `/stock/receipt-drafts/${rnd()}?version=1`, status: [404] }),
    tenant: porId(
      'DELETE /stock/receipt-drafts/:id',
      'delete',
      (id) => `/stock/receipt-drafts/${id}?version=1`,
      (vic) => vic.suprimentos.conferenciaId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/receipts/{id}/reversal': {
    acesso: EST_RECEBER,
    inocua: () => ({
      caminho: `/stock/receipts/${rnd()}/reversal`,
      corpo: { reason: 'Teste de isolamento' },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/receipts/:id/reversal',
        atk.admin,
        'post',
        (id) => `/stock/receipts/${id}/reversal`,
        vic.suprimentos.recebimentoId,
        { reason: 'Teste de isolamento' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/returns': {
    acesso: EST_RECEBER,
    inocua: () => ({ caminho: '/stock/returns', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const alvo = await comoInexistente(
        v,
        'devolução de um lote de outro tenant',
        (id) =>
          atk.admin.post(
            '/stock/returns',
            {
              unitId: atk.unitId,
              supplierId: atk.suprimentos.fornecedorId,
              returnInvoiceKey: chaveDevolucao(atk),
              reason: 'Teste de isolamento',
              lines: [{ lotId: id, doses: 1 }],
            },
            chave(),
          ),
        vic.suprimentos.loteId,
      );
      v.problema('devolução de um lote de outro tenant', alvo, 'validation_failed', 'lines.0.lotId');
    },
    contencao: na(SEM_ALVO),
  },
  'POST /stock/openings': {
    acesso: EST_RECEBER,
    inocua: () => ({ caminho: '/stock/openings', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const alvo = await comoInexistente(
        v,
        'saldo inicial com a apresentação de outro tenant',
        (id) =>
          atk.admin.post(
            '/stock/openings',
            {
              unitId: atk.unitId,
              reason: 'Teste de isolamento',
              lines: [{ productId: id, lotNumber: 'ISO1', expiresOn: '2099-01-31', doses: 1 }],
            },
            chave(),
          ),
        vic.suprimentos.apresentacaoId,
      );
      v.problema('saldo inicial com a apresentação de outro tenant', alvo, 'validation_failed', 'lines.0.productId');
      // (0.57.0) A linha com cadastro pendente com a vacina de outro tenant.
      const pendente = await comoInexistente(
        v,
        'saldo inicial pendente com a vacina de outro tenant',
        (id) =>
          atk.admin.post(
            '/stock/openings',
            {
              unitId: atk.unitId,
              reason: 'Teste de isolamento',
              pendingLines: [{ vaccineId: id, sourceDescription: 'Pendente do isolamento', doses: 1 }],
            },
            chave(),
          ),
        vic.suprimentos.vacinaId,
      );
      v.problema(
        'saldo inicial pendente com a vacina de outro tenant',
        pendente,
        'validation_failed',
        'pendingLines.0.vaccineId',
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /stock/lots/{id}/expiry-correction': {
    acesso: EST_RECEBER,
    inocua: () => ({
      caminho: `/stock/lots/${rnd()}/expiry-correction`,
      corpo: { expiresOn: '2099-01-31', reason: 'Teste de isolamento' },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/lots/:id/expiry-correction',
        atk.admin,
        'post',
        (id) => `/stock/lots/${id}/expiry-correction`,
        vic.suprimentos.loteId,
        { expiresOn: '2099-01-31', reason: 'Teste de isolamento' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /stock/requests': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/requests', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /stock/requests',
        await atk.admin.get('/stock/requests?limit=100'),
        atk,
        vic,
        'stock_requests',
        { podeSerVazia: true },
      );
    },
    contencao: na(SEM_ALVO),
  },
  // (0.57.0, ADR-0045) O cadastro pendente do saldo inicial.
  'GET /stock/pending-items': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/pending-items', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /stock/pending-items',
        await atk.admin.get('/stock/pending-items?limit=100'),
        atk,
        vic,
        'stock_pending_items',
      );
      vazia(
        v,
        'cadastros pendentes da unidade de outro tenant',
        await atk.admin.get(`/stock/pending-items?unitId=${vic.unitId}`),
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (cadastro pendente)',
        atk,
        vic,
        'stock_pending_items',
        await pendenteDe(m, vic),
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/pending-items/{id}': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/pending-items/${rnd()}`, status: [404] }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'GET /stock/pending-items/:id',
        atk.admin,
        'get',
        (id) => `/stock/pending-items/${id}`,
        await pendenteDe(m, vic),
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/pending-items/{id}/completion': {
    acesso: EST_RECEBER,
    inocua: () => ({ caminho: `/stock/pending-items/${rnd()}/completion`, corpo: {}, status: [400] }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/pending-items/:id/completion',
        atk.admin,
        'post',
        (id) => `/stock/pending-items/${id}/completion`,
        await pendenteDe(m, vic),
        {
          reason: 'Teste de isolamento',
          lines: [
            {
              productId: atk.suprimentos.apresentacaoId,
              lotNumber: 'ISO-PEND-1',
              expiresOn: '2099-01-31',
              doses: 1,
            },
          ],
        },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/requests/{id}/approve': {
    acesso: EST_AJUSTE,
    inocua: () => ({ caminho: `/stock/requests/${rnd()}/approve`, corpo: { reason: null }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/requests/:id/approve',
        atk.admin,
        'post',
        (id) => `/stock/requests/${id}/approve`,
        vic.suprimentos.pedidoEstoqueId,
        { reason: null },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/requests/{id}/reject': {
    acesso: EST_AJUSTE,
    inocua: () => ({
      caminho: `/stock/requests/${rnd()}/reject`,
      corpo: { reason: 'Teste de isolamento' },
      status: [404],
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/requests/:id/reject',
        atk.admin,
        'post',
        (id) => `/stock/requests/${id}/reject`,
        vic.suprimentos.pedidoEstoqueId,
        { reason: 'Teste de isolamento' },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/losses': {
    acesso: EST_PERDA,
    inocua: () => ({ caminho: '/stock/losses', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const alvo = await comoInexistente(
        v,
        'perda de um lote de outro tenant',
        (id) => atk.admin.post('/stock/losses', { unitId: atk.unitId, lotId: id, doses: 1, reason: 'broken' }, chave()),
        vic.suprimentos.loteId,
      );
      v.problema('perda de um lote de outro tenant', alvo, 'validation_failed', 'lotId');
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/blocks': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/blocks', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /stock/blocks',
        await atk.admin.get('/stock/blocks?limit=100'),
        atk,
        vic,
        'stock_blocks',
        { podeSerVazia: true },
      );
      vazia(
        v,
        'bloqueios do lote de outro tenant',
        await atk.admin.get(`/stock/blocks?lotId=${vic.suprimentos.loteId}`),
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /stock/blocks': {
    acesso: EST_BLOQUEIO,
    inocua: () => ({ caminho: '/stock/blocks', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const alvo = await comoInexistente(
        v,
        'bloqueio de um lote de outro tenant',
        (id) =>
          atk.admin.post(
            '/stock/blocks',
            { unitId: atk.unitId, lotId: id, doses: 1, reason: 'Teste de isolamento' },
            chave(),
          ),
        vic.suprimentos.loteId,
      );
      v.problema('bloqueio de um lote de outro tenant', alvo, 'validation_failed', 'lotId');
    },
    contencao: na(SEM_ALVO),
  },
  'POST /stock/blocks/{id}/release': {
    acesso: EST_LIBERAR,
    inocua: () => ({
      caminho: `/stock/blocks/${rnd()}/release`,
      corpo: { doses: 1, note: 'Teste de isolamento' },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/blocks/:id/release',
        atk.admin,
        'post',
        (id) => `/stock/blocks/${id}/release`,
        vic.suprimentos.bloqueioId,
        { doses: 1, note: 'Teste de isolamento' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- ADR-0045 etapa 4: gestão sanitária
  'GET /stock/blocks/{id}': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/blocks/${rnd()}`, status: [404] }),
    tenant: porId(
      'GET /stock/blocks/:id',
      'get',
      (id) => `/stock/blocks/${id}`,
      (vic) => vic.sanitario.quarentenaId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/blocks/{id}/evaluations': {
    acesso: permissao('stock.quality.release'),
    inocua: () => ({
      caminho: `/stock/blocks/${rnd()}/evaluations`,
      corpo: AVALIACAO,
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /stock/blocks/:id/evaluations',
      'post',
      (id) => `/stock/blocks/${id}/evaluations`,
      (vic) => vic.sanitario.quarentenaId,
      () => AVALIACAO,
    ),
    contencao: na(SEM_ALVO),
  },
  'PUT /stock/lot-locations': {
    acesso: EST_TEMPERATURA,
    inocua: () => ({ caminho: '/stock/lot-locations', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const lote = await comoInexistente(
        v,
        'lote de outro tenant no equipamento',
        (id) =>
          atk.admin.put('/stock/lot-locations', {
            unitId: atk.unitId,
            lotId: id,
            equipmentId: atk.suprimentos.equipamentoId,
          }),
        vic.suprimentos.loteId,
      );
      v.problema('lote de outro tenant no equipamento', lote, 'validation_failed', 'lotId');
      const equipamento = await comoInexistente(
        v,
        'equipamento de outro tenant',
        (id) =>
          atk.admin.put('/stock/lot-locations', { unitId: atk.unitId, lotId: atk.suprimentos.loteId, equipmentId: id }),
        vic.suprimentos.equipamentoId,
      );
      v.problema('equipamento de outro tenant', equipamento, 'validation_failed', 'equipmentId');
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/losses/summary': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/losses/summary?from=2026-01-01&to=2026-12-31', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(v, 'central de perdas', await atk.admin.get('/stock/losses/summary?from=2020-01-01&to=2099-12-31'), vic);
      await unidadeAlheia(
        v,
        'central de perdas com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/losses/summary?unitId=${unitId}&from=2020-01-01&to=2099-12-31`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/disposals/pending': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/disposals/pending?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /stock/disposals/pending', (u) => `/stock/disposals/pending?unitId=${u}`),
    contencao: na(SEM_ALVO),
  },
  'GET /stock/disposals': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/disposals', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /stock/disposals',
        await atk.admin.get('/stock/disposals?limit=100'),
        atk,
        vic,
        'stock_disposals',
      );
      vazia(v, 'descartes da unidade de outro tenant', await atk.admin.get(`/stock/disposals?unitId=${vic.unitId}`));
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (descartes)',
        atk,
        vic,
        'stock_disposals',
        vic.sanitario.descarteId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /stock/disposals': {
    acesso: EST_PERDA,
    inocua: () => ({ caminho: '/stock/disposals', corpo: {}, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      // Dois dias antes: a data nunca fica no futuro no fuso da unidade (a recusa é pela perda, não pela data).
      const disposedOn = new Date(m.t.clock.now().getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
      const alvo = await comoInexistente(
        v,
        'descarte da perda de outro tenant',
        (id) =>
          atk.admin.post(
            '/stock/disposals',
            { unitId: atk.unitId, destination: 'health_authority', disposedOn, movementIds: [id] },
            chave(),
          ),
        vic.sanitario.perdaMovimentoId,
      );
      v.problema('descarte da perda de outro tenant', alvo, 'stock.disposal_invalid');
    },
    contencao: na(SEM_ALVO),
  },
  'POST /stock/disposals/{id}/cancel': {
    acesso: EST_AJUSTE,
    inocua: () => ({
      caminho: `/stock/disposals/${rnd()}/cancel`,
      corpo: { reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /stock/disposals/:id/cancel',
      'post',
      (id) => `/stock/disposals/${id}/cancel`,
      (vic) => vic.sanitario.descarteId,
      () => ({ reason: ISOLAMENTO }),
    ),
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- ADR-0045 etapa 5: inteligência gerencial
  'GET /stock/alert-rules': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/alert-rules', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      const res = await atk.admin.get('/stock/alert-rules');
      semIdsDe(v, 'GET /stock/alert-rules', res, vic);
      const regra = (res.body as { items?: { kind: string; threshold: number | null }[] }).items?.find(
        (r) => r.kind === 'no_movement',
      );
      v.verdade(
        'regra "sem movimento" é a da própria rede',
        regra?.threshold === atk.gestao.limiteSemMovimento,
        `limite ${String(regra?.threshold)} (o da rede ${atk.nome} é ${String(atk.gestao.limiteSemMovimento)})`,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'PUT /stock/alert-rules/{kind}': {
    acesso: EST_GESTAO_REDE,
    inocua: () => ({ caminho: '/stock/alert-rules/no_movement', corpo: {}, status: [400] }),
    // A regra é por tipo de alerta, e a rede vem da sessão: salvar a do próprio tipo não toca a da outra rede (a
    // fotografia da vítima confere). Os mesmos valores semeados, para a regra do atacante não mudar.
    tenant: async (_m, v, atk) => {
      const res = await atk.admin.put('/stock/alert-rules/no_movement', {
        enabled: true,
        priority: 'medium',
        threshold: atk.gestao.limiteSemMovimento,
      });
      if (v.status('PUT /stock/alert-rules/no_movement (própria rede)', res, 200)) {
        v.verdade(
          'regra salva na própria rede',
          (res.body as { threshold?: number }).threshold === atk.gestao.limiteSemMovimento,
          JSON.stringify(res.body),
        );
      }
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/routines': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/routines', status: [200] }),
    tenant: async (_m, v, atk, vic) => semIdsDe(v, 'GET /stock/routines', await atk.admin.get('/stock/routines'), vic),
    contencao: na(SEM_ALVO),
  },
  'GET /stock/routines/runs': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/routines/runs', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /stock/routines/runs',
        await atk.admin.get('/stock/routines/runs?limit=100'),
        atk,
        vic,
        'stock_routine_runs',
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (rotinas)',
        atk,
        vic,
        'stock_routine_runs',
        vic.gestao.execucaoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /stock/routines/{routine}/run': {
    acesso: EST_GESTAO_REDE,
    inocua: () => ({ caminho: '/stock/routines/rotina_inexistente/run', status: [400] }),
    tenant: na(
      'A rotina vem do catálogo e o período e as unidades vêm da rede da sessão: não há id da outra rede para apontar',
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /stock/daily-summary': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/daily-summary', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(v, 'GET /stock/daily-summary', await atk.admin.get('/stock/daily-summary'), vic);
      await unidadeAlheia(
        v,
        'resumo do dia com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/daily-summary?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  // ADR-0045, etapa 5: gráficos e assistente sem IA (só leitura, unidades e vacina pela sessão).
  'GET /stock/insights': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/insights', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(v, 'GET /stock/insights', await atk.admin.get('/stock/insights?months=24'), vic);
      await unidadeAlheia(
        v,
        'gráficos com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/insights?unitId=${unitId}`),
        vic,
      );
      v.problema(
        'gráficos com a vacina de outro tenant',
        await atk.admin.get(`/stock/insights?vaccineId=${vic.suprimentos.vacinaId}`),
        'validation_failed',
        'vaccineId',
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/assistant/{question}': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/assistant/rupture_7d', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      for (const q of STOCK_ASSISTANT_QUESTIONS) {
        semIdsDe(v, `GET /stock/assistant/${q}`, await atk.admin.get(`/stock/assistant/${q}`), vic);
      }
      await unidadeAlheia(
        v,
        'assistente com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/assistant/near_expiry?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/scheduled-reports': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/scheduled-reports', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /stock/scheduled-reports',
        await atk.admin.get('/stock/scheduled-reports?limit=100'),
        atk,
        vic,
        'stock_scheduled_reports',
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (relatórios programados)',
        atk,
        vic,
        'stock_scheduled_reports',
        vic.gestao.relatorioId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/scheduled-reports/{id}': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/scheduled-reports/${rnd()}`, status: [404] }),
    tenant: porId(
      'GET /stock/scheduled-reports/:id',
      'get',
      (id) => `/stock/scheduled-reports/${id}`,
      (vic) => vic.gestao.relatorioId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /stock/scheduled-reports/{id}/export': {
    acesso: permissao(['reports.export']),
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/stock/scheduled-reports/${rnd()}/export`, status: [404] }),
    tenant: porId(
      'GET /stock/scheduled-reports/:id/export',
      'get',
      (id) => `/stock/scheduled-reports/${id}/export`,
      (vic) => vic.gestao.relatorioId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /stock/audit/movements': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/audit/movements', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /stock/audit/movements',
        await atk.admin.get('/stock/audit/movements?limit=100'),
        atk,
        vic,
        'stock_movements',
      );
      semIdsDe(v, 'GET /stock/audit/movements', await atk.admin.get('/stock/audit/movements?limit=100'), vic);
      await unidadeAlheia(
        v,
        'histórico com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/audit/movements?unitId=${unitId}`),
        vic,
      );
      vazia(
        v,
        'histórico do lote de outro tenant',
        await atk.admin.get(`/stock/audit/movements?lotId=${vic.suprimentos.loteId}`),
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (histórico)',
        atk,
        vic,
        'stock_audit_movements',
        vic.sanitario.perdaMovimentoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/audit/movements/export': {
    acesso: permissao(['reports.export']),
    csrfNaLeitura: true,
    inocua: () => ({ caminho: '/stock/audit/movements/export?from=data-invalida', status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await unidadeAlheia(
        v,
        'CSV do histórico com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/audit/movements/export?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/lots/{id}/trace': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/lots/${rnd()}/trace`, status: [404] }),
    tenant: porId(
      'GET /stock/lots/:id/trace',
      'get',
      (id) => `/stock/lots/${id}/trace`,
      (vic) => vic.suprimentos.loteId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /stock/recalls/{id}/report': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/recalls/${rnd()}/report`, status: [404] }),
    tenant: porId(
      'GET /stock/recalls/:id/report',
      'get',
      (id) => `/stock/recalls/${id}/report`,
      (vic) => vic.suprimentos.recolhimentoId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /stock/attachments': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/attachments?ownerType=disposal&ownerId=${rnd()}`, status: [404] }),
    tenant: porId(
      'GET /stock/attachments',
      'get',
      (id) => `/stock/attachments?ownerType=disposal&ownerId=${id}`,
      (vic) => vic.sanitario.descarteId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/attachments': {
    acesso: permissao(['stock.loss', 'stock.quality.release', 'stock.temperature.record']),
    // Corpo JSON não é arquivo: recusado antes de procurar o registro.
    inocua: () => ({
      caminho: `/stock/attachments?ownerType=disposal&ownerId=${rnd()}&fileName=manifesto.pdf`,
      corpo: {},
      status: [422],
      idempotente: true,
    }),
    tenant: async (_m, v, atk, vic) => {
      for (const [ownerType, alvoId] of [
        ['disposal', vic.sanitario.descarteId],
        ['block_evaluation', vic.sanitario.avaliacaoId],
        ['equipment_event', vic.sanitario.ocorrenciaId],
      ] as const) {
        const contexto = `arquivo para ${ownerType} de outro tenant`;
        const alvo = await comoInexistente(
          v,
          contexto,
          (id) =>
            atk.admin.send(
              'post',
              `/stock/attachments?ownerType=${ownerType}&ownerId=${id}&fileName=manifesto.pdf`,
              PDF_SINTETICO,
              { headers: { 'Content-Type': 'application/pdf', ...chave().headers } },
            ),
          alvoId,
        );
        v.problema(contexto, alvo, 'resource.not_found');
      }
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/attachments/{id}/file': {
    acesso: EST_LER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/stock/attachments/${rnd()}/file`, status: [404] }),
    tenant: porId(
      'GET /stock/attachments/:id/file',
      'get',
      (id) => `/stock/attachments/${id}/file`,
      (vic) => vic.sanitario.anexoId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  // M10a (ADR-0024): transferência entre unidades.
  'GET /stock/transfers': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/transfers', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /stock/transfers',
        await atk.admin.get('/stock/transfers?limit=100'),
        atk,
        vic,
        'stock_transfers',
        { podeSerVazia: true },
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/transfers/units': {
    acesso: EST_CANCELAR_TRF,
    inocua: () => ({ caminho: '/stock/transfers/units', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /stock/transfers/units',
        await atk.admin.get('/stock/transfers/units'),
        atk,
        vic,
        'units',
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/transfers/{id}': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/transfers/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /stock/transfers/:id',
        atk.admin,
        'get',
        (id) => `/stock/transfers/${id}`,
        transferenciaDe(vic),
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/transfers/requests': {
    acesso: EST_PEDIR,
    inocua: () => ({ caminho: '/stock/transfers/requests', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const alvo = await comoInexistente(
        v,
        'pedido de transferência a uma unidade de outro tenant',
        (id) =>
          atk.admin.post(
            '/stock/transfers/requests',
            { fromUnitId: id, toUnitId: atk.unitId, items: [{ productId: atk.suprimentos.apresentacaoId, doses: 1 }] },
            chave(),
          ),
        vic.unitId,
      );
      v.problema('pedido de transferência a uma unidade de outro tenant', alvo, 'validation_failed', 'fromUnitId');
    },
    contencao: na(SEM_ALVO),
  },
  'POST /stock/transfers': {
    acesso: EST_TRANSFERIR,
    inocua: () => ({ caminho: '/stock/transfers', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const alvo = await comoInexistente(
        v,
        'envio para uma unidade de outro tenant',
        (id) =>
          atk.admin.post(
            '/stock/transfers',
            {
              fromUnitId: atk.unitId,
              toUnitId: id,
              lines: [{ lotId: atk.suprimentos.loteId, doses: 1 }],
              temperature: 5,
            },
            chave(),
          ),
        vic.unitId,
      );
      v.problema('envio para uma unidade de outro tenant', alvo, 'validation_failed', 'toUnitId');
    },
    contencao: na(SEM_ALVO),
  },
  'POST /stock/transfers/{id}/approve': {
    acesso: EST_PEDIR,
    inocua: () => ({
      caminho: `/stock/transfers/${rnd()}/approve`,
      corpo: { version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/transfers/:id/approve',
        atk.admin,
        'post',
        (id) => `/stock/transfers/${id}/approve`,
        transferenciaDe(vic),
        { version: 1 },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/transfers/{id}/dispatch': {
    acesso: EST_TRANSFERIR,
    inocua: () => ({
      caminho: `/stock/transfers/${rnd()}/dispatch`,
      corpo: { version: 1, lines: [{ lotId: rnd(), doses: 1 }], temperature: 5 },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/transfers/:id/dispatch',
        atk.admin,
        'post',
        (id) => `/stock/transfers/${id}/dispatch`,
        transferenciaDe(vic),
        { version: 1, lines: [{ lotId: atk.suprimentos.loteId, doses: 1 }], temperature: 5 },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/transfers/{id}/reject': {
    acesso: EST_PEDIR,
    inocua: () => ({
      caminho: `/stock/transfers/${rnd()}/reject`,
      corpo: { version: 1, reason: 'Teste de isolamento' },
      status: [404],
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/transfers/:id/reject',
        atk.admin,
        'post',
        (id) => `/stock/transfers/${id}/reject`,
        transferenciaDe(vic),
        { version: 1, reason: 'Teste de isolamento' },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/transfers/{id}/cancel': {
    acesso: EST_CANCELAR_TRF,
    inocua: () => ({
      caminho: `/stock/transfers/${rnd()}/cancel`,
      corpo: { version: 1, reason: 'Teste de isolamento' },
      status: [404],
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/transfers/:id/cancel',
        atk.admin,
        'post',
        (id) => `/stock/transfers/${id}/cancel`,
        transferenciaDe(vic),
        { version: 1, reason: 'Teste de isolamento' },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/transfers/{id}/receive': {
    acesso: EST_TRANSFERIR,
    inocua: () => ({
      caminho: `/stock/transfers/${rnd()}/receive`,
      corpo: { version: 1, temperature: 5, counts: [{ lineId: rnd(), doses: 1 }] },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/transfers/:id/receive',
        atk.admin,
        'post',
        (id) => `/stock/transfers/${id}/receive`,
        transferenciaDe(vic),
        { version: 1, temperature: 5, counts: [{ lineId: rnd(), doses: 1 }] },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/transfers/{id}/resolve': {
    acesso: EST_RESOLVER,
    inocua: () => ({
      caminho: `/stock/transfers/${rnd()}/resolve`,
      corpo: { version: 1, note: 'Teste de isolamento', lines: [{ lineId: rnd(), resolution: 'lost' }] },
      status: [404],
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/transfers/:id/resolve',
        atk.admin,
        'post',
        (id) => `/stock/transfers/${id}/resolve`,
        transferenciaDe(vic),
        { version: 1, note: 'Teste de isolamento', lines: [{ lineId: rnd(), resolution: 'lost' }] },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/transfers/{id}/fiscal-issues/{issueId}/resolve': {
    acesso: FISCAL_ESCREVER,
    inocua: () => ({
      caminho: `/stock/transfers/${rnd()}/fiscal-issues/${rnd()}/resolve`,
      corpo: { resolution: 'note_cancelled' },
      status: [404],
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/transfers/:id/fiscal-issues/:issueId/resolve',
        atk.admin,
        'post',
        (id) => `/stock/transfers/${id}/fiscal-issues/${rnd()}/resolve`,
        transferenciaDe(vic),
        { resolution: 'note_cancelled' },
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /stock/recalls': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/recalls', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /stock/recalls',
        await atk.admin.get('/stock/recalls?limit=100'),
        atk,
        vic,
        'stock_recalls',
        { podeSerVazia: true },
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /stock/recalls': {
    acesso: EST_RECOLHER,
    inocua: () => ({ caminho: '/stock/recalls', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const alvo = await comoInexistente(
        v,
        'recolhimento com a vacina de outro tenant',
        (id) =>
          atk.admin.post(
            '/stock/recalls',
            { vaccineId: id, lotNumber: 'ISO9', reason: 'Teste de isolamento' },
            chave(),
          ),
        vic.suprimentos.vacinaId,
      );
      v.problema('recolhimento com a vacina de outro tenant', alvo, 'validation_failed', 'vaccineId');
    },
    contencao: na(SEM_ALVO),
  },
  'POST /stock/recalls/{id}/end': {
    acesso: EST_RECOLHER,
    inocua: () => ({ caminho: `/stock/recalls/${rnd()}/end`, corpo: { reason: 'Teste de isolamento' }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/recalls/:id/end',
        atk.admin,
        'post',
        (id) => `/stock/recalls/${id}/end`,
        vic.suprimentos.recolhimentoId,
        { reason: 'Teste de isolamento' },
      ),
    contencao: na(SEM_ALVO),
  },
  // ADR-0038: os frascos multidose abertos (só os da própria rede, nas unidades em que lê o estoque).
  'GET /stock/open-vials': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/open-vials', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /stock/open-vials',
        await atk.admin.get('/stock/open-vials?limit=100'),
        atk,
        vic,
        'stock_open_vials',
        { podeSerVazia: true },
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/inventories': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/inventories', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /stock/inventories',
        await atk.admin.get('/stock/inventories?limit=100'),
        atk,
        vic,
        'stock_inventories',
        { podeSerVazia: true },
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/inventories/{id}': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/inventories/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /stock/inventories/:id',
        atk.admin,
        'get',
        (id) => `/stock/inventories/${id}`,
        vic.suprimentos.inventarioId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/inventories': {
    acesso: EST_CONTAR,
    inocua: () => ({ caminho: '/stock/inventories', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) =>
      unidadeAlheia(
        v,
        'inventário na unidade de outro tenant',
        (unitId) => atk.admin.post('/stock/inventories', { unitId }, chave()),
        vic,
      ),
    contencao: na(SEM_ALVO),
  },
  'PUT /stock/inventories/{id}/counts': {
    acesso: EST_CONTAR,
    inocua: () => ({
      caminho: `/stock/inventories/${rnd()}/counts`,
      corpo: { version: 1, counts: [{ lotId: rnd(), countedDoses: 1 }] },
      status: [404],
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PUT /stock/inventories/:id/counts',
        atk.admin,
        'put',
        (id) => `/stock/inventories/${id}/counts`,
        vic.suprimentos.inventarioId,
        { version: 1, counts: [{ lotId: rnd(), countedDoses: 1 }] },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/inventories/{id}/submit': {
    acesso: EST_CONTAR,
    inocua: () => ({ caminho: `/stock/inventories/${rnd()}/submit`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/inventories/:id/submit',
        atk.admin,
        'post',
        (id) => `/stock/inventories/${id}/submit`,
        vic.suprimentos.inventarioId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/inventories/{id}/approve': {
    acesso: EST_AJUSTE,
    inocua: () => ({ caminho: `/stock/inventories/${rnd()}/approve`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/inventories/:id/approve',
        atk.admin,
        'post',
        (id) => `/stock/inventories/${id}/approve`,
        vic.suprimentos.inventarioId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /stock/inventories/{id}/cancel': {
    acesso: EST_CANCELAR_INV,
    inocua: () => ({
      caminho: `/stock/inventories/${rnd()}/cancel`,
      corpo: { version: 1, reason: 'Teste de isolamento' },
      status: [404],
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/inventories/:id/cancel',
        atk.admin,
        'post',
        (id) => `/stock/inventories/${id}/cancel`,
        vic.suprimentos.inventarioId,
        { version: 1, reason: 'Teste de isolamento' },
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /stock/minimums': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/minimums?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(
        v,
        'GET /stock/minimums (própria unidade)',
        await atk.admin.get(`/stock/minimums?unitId=${atk.unitId}`),
        vic,
      );
      await unidadeAlheia(
        v,
        'GET /stock/minimums com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/minimums?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'PUT /stock/minimums': {
    acesso: EST_CONFIG,
    inocua: () => ({ caminho: '/stock/minimums', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await unidadeAlheia(
        v,
        'mínimos na unidade de outro tenant',
        (unitId) => atk.admin.put('/stock/minimums', { unitId, minimums: [] }),
        vic,
      );
      const contexto = 'mínimo de uma vacina de outro tenant';
      const alvo = await comoInexistente(
        v,
        contexto,
        (id) => atk.admin.put('/stock/minimums', { unitId: atk.unitId, minimums: [{ vaccineId: id, minDoses: 1 }] }),
        vic.suprimentos.vacinaId,
      );
      v.problema(contexto, alvo, 'validation_failed', 'minimums.0.vaccineId');
    },
    contencao: na(SEM_ALVO),
  },
  // ADR-0045 (0.53.0, etapa 3): inteligência comercial e financeira do estoque (só leitura, menos os parâmetros).
  'GET /stock/minimums/suggestions': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/minimums/suggestions?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(
        v,
        'GET /stock/minimums/suggestions (própria unidade)',
        await atk.admin.get(`/stock/minimums/suggestions?unitId=${atk.unitId}`),
        vic,
      );
      await unidadeAlheia(
        v,
        'GET /stock/minimums/suggestions com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/minimums/suggestions?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/transfer-suggestions': {
    acesso: EST_LER,
    inocua: () => ({ caminho: '/stock/transfer-suggestions', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(v, 'GET /stock/transfer-suggestions', await atk.admin.get('/stock/transfer-suggestions'), vic);
      semIdsDe(
        v,
        'GET /stock/transfer-suggestions com a vacina de outro tenant',
        await atk.admin.get(`/stock/transfer-suggestions?vaccineId=${vic.suprimentos.vacinaId}`),
        vic,
      );
      const contexto = 'GET /stock/transfer-suggestions para a unidade de outro tenant';
      const alvo = await comoInexistente(
        v,
        contexto,
        (id) => atk.admin.get(`/stock/transfer-suggestions?toUnitId=${id}`),
        vic.unitId,
      );
      v.problema(contexto, alvo, 'validation_failed', 'toUnitId');
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/supplier-comparison': {
    acesso: CUSTOS_LER,
    inocua: () => ({ caminho: '/stock/supplier-comparison', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(v, 'GET /stock/supplier-comparison', await atk.admin.get('/stock/supplier-comparison'), vic);
      semIdsDe(
        v,
        'GET /stock/supplier-comparison com a vacina de outro tenant',
        await atk.admin.get(`/stock/supplier-comparison?vaccineId=${vic.suprimentos.vacinaId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/margin-settings': {
    acesso: MARGENS_LER,
    inocua: () => ({ caminho: '/stock/margin-settings', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      const res = await atk.admin.get('/stock/margin-settings');
      semIdsDe(v, 'GET /stock/margin-settings', res, vic);
      if (JSON.stringify(res.body).includes(vic.legalEntityId)) {
        v.falha('GET /stock/margin-settings', `a resposta traz o CNPJ do tenant ${vic.nome}`);
      }
    },
    contencao: na(SEM_ALVO),
  },
  'PUT /stock/margin-settings/{legalEntityId}': {
    acesso: PRECOS_GERIR,
    inocua: () => ({ caminho: `/stock/margin-settings/${rnd()}`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PUT /stock/margin-settings/:legalEntityId',
        atk.admin,
        'put',
        (id) => `/stock/margin-settings/${id}`,
        vic.legalEntityId,
        { taxPct: '10' },
      ),
    contencao: na(SEM_ALVO),
  },
  // ADR-0053 (0.67.0): o custo médio por produto e CNPJ, e o custo informado de um lote que entrou sem custo.
  'GET /stock/costs': {
    acesso: CUSTOS_LER,
    inocua: () => ({ caminho: `/stock/costs?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const res = await atk.admin.get('/stock/costs');
      semIdsDe(v, 'GET /stock/costs (todas as unidades)', res, vic);
      if (JSON.stringify(res.body).includes(vic.legalEntityId)) {
        v.falha('GET /stock/costs', `a resposta traz o CNPJ do tenant ${vic.nome}`);
      }
      await unidadeAlheia(
        v,
        'GET /stock/costs com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/costs?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /stock/costs/inform': {
    acesso: EST_AJUSTE,
    inocua: () => ({ caminho: '/stock/costs/inform', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const corpo = { doses: 1, unitCost: '1.00', reason: 'Teste de isolamento' };
      const alvo = await comoInexistente(
        v,
        'custo informado no lote de outro tenant',
        (lotId) => atk.admin.post('/stock/costs/inform', { ...corpo, unitId: atk.unitId, lotId }, chave()),
        vic.suprimentos.loteId,
      );
      v.problema('custo informado no lote de outro tenant', alvo, 'resource.not_found');
      await unidadeAlheia(
        v,
        'custo informado na unidade de outro tenant',
        (unitId) => atk.admin.post('/stock/costs/inform', { ...corpo, unitId, lotId: atk.suprimentos.loteId }, chave()),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  // ADR-0054 §11: o saldo dos insumos.
  'GET /stock/consumables': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/consumables?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(v, 'GET /stock/consumables', await atk.admin.get(`/stock/consumables?unitId=${atk.unitId}`), vic);
      await unidadeAlheia(
        v,
        'GET /stock/consumables com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/consumables?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/consumables/movements': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/consumables/movements?unitId=${rnd()}`, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /stock/consumables/movements',
        await atk.admin.get(`/stock/consumables/movements?unitId=${atk.unitId}`),
        atk,
        vic,
        'consumable_movements',
      );
      vazia(
        v,
        'movimentos do insumo de outro tenant',
        await atk.admin.get(`/stock/consumables/movements?unitId=${atk.unitId}&consumableId=${vic.insumos.insumoId}`),
      );
      await unidadeAlheia(
        v,
        'GET /stock/consumables/movements com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/consumables/movements?unitId=${unitId}`),
        vic,
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (stock/consumables/movements)',
        atk,
        vic,
        'consumable_movements',
        vic.insumos.movimentoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /stock/consumables/outputs': {
    acesso: EST_PERDA,
    inocua: () => ({ caminho: '/stock/consumables/outputs', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const corpo = (unitId: string, consumableId: string) => ({
        unitId,
        kind: 'consumption' as const,
        lines: [{ consumableId, quantity: 1 }],
      });
      const alvo = await comoInexistente(
        v,
        'outputs com o insumo de outro tenant',
        (id) => atk.admin.post('/stock/consumables/outputs', corpo(atk.unitId, id), chave()),
        vic.insumos.insumoId,
      );
      v.problema('outputs com o insumo de outro tenant', alvo, 'validation_failed', 'lines.0.consumableId');
      await unidadeAlheia(
        v,
        'outputs na unidade de outro tenant',
        (unitId) => atk.admin.post('/stock/consumables/outputs', corpo(unitId, atk.insumos.insumoId), chave()),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /stock/consumables/openings': {
    acesso: EST_RECEBER,
    inocua: () => ({ caminho: '/stock/consumables/openings', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const corpo = (unitId: string, consumableId: string) => ({
        unitId,
        reason: 'Teste de isolamento',
        lines: [{ consumableId, quantity: 1, unitCost: '1.00' }],
      });
      const alvo = await comoInexistente(
        v,
        'openings com o insumo de outro tenant',
        (id) => atk.admin.post('/stock/consumables/openings', corpo(atk.unitId, id), chave()),
        vic.insumos.insumoId,
      );
      v.problema('openings com o insumo de outro tenant', alvo, 'validation_failed', 'lines.0.consumableId');
      await unidadeAlheia(
        v,
        'openings na unidade de outro tenant',
        (unitId) => atk.admin.post('/stock/consumables/openings', corpo(unitId, atk.insumos.insumoId), chave()),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /stock/consumables/counts': {
    acesso: EST_CONTAR,
    inocua: () => ({ caminho: '/stock/consumables/counts', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const corpo = (unitId: string, consumableId: string) => ({
        unitId,
        reason: 'Teste de isolamento',
        lines: [{ consumableId, counted: 1, expected: 0 }],
      });
      const alvo = await comoInexistente(
        v,
        'counts com o insumo de outro tenant',
        (id) => atk.admin.post('/stock/consumables/counts', corpo(atk.unitId, id), chave()),
        vic.insumos.insumoId,
      );
      v.problema('counts com o insumo de outro tenant', alvo, 'validation_failed', 'lines.0.consumableId');
      await unidadeAlheia(
        v,
        'counts na unidade de outro tenant',
        (unitId) => atk.admin.post('/stock/consumables/counts', corpo(unitId, atk.insumos.insumoId), chave()),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /stock/consumables/movements/{id}/reverse': {
    acesso: EST_AJUSTE,
    inocua: () => ({
      caminho: `/stock/consumables/movements/${rnd()}/reverse`,
      corpo: { reason: 'Teste de isolamento' },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /stock/consumables/movements/{id}/reverse',
        atk.admin,
        'post',
        (id) => `/stock/consumables/movements/${id}/reverse`,
        vic.insumos.movimentoId,
        { reason: 'Teste de isolamento' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /stock/profitability': {
    acesso: CUSTOS_LER,
    inocua: () => ({ caminho: `/stock/profitability?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(v, 'GET /stock/profitability (todas as unidades)', await atk.admin.get('/stock/profitability'), vic);
      await unidadeAlheia(
        v,
        'GET /stock/profitability com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/profitability?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/abc': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/stock/abc?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      for (const criterio of ['quantity', 'revenue', 'capital', 'applied']) {
        semIdsDe(v, `GET /stock/abc (${criterio})`, await atk.admin.get(`/stock/abc?criterion=${criterio}`), vic);
      }
      await unidadeAlheia(
        v,
        'GET /stock/abc com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/stock/abc?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /cold-equipments': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/cold-equipments?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(
        v,
        'GET /cold-equipments (própria unidade)',
        await atk.admin.get(`/cold-equipments?unitId=${atk.unitId}`),
        vic,
      );
      await unidadeAlheia(
        v,
        'GET /cold-equipments com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/cold-equipments?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /cold-equipments': {
    acesso: EST_CONFIG,
    inocua: () => ({ caminho: '/cold-equipments', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) =>
      unidadeAlheia(
        v,
        'equipamento na unidade de outro tenant',
        (unitId) => atk.admin.post('/cold-equipments', { unitId, name: 'Intruso', kind: 'other' }, chave()),
        vic,
      ),
    contencao: na(SEM_ALVO),
  },
  'PATCH /cold-equipments/{id}': {
    acesso: EST_CONFIG,
    inocua: () => ({ caminho: `/cold-equipments/${rnd()}`, corpo: { version: 1, name: 'Invasão' }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /cold-equipments/:id',
        atk.admin,
        'patch',
        (id) => `/cold-equipments/${id}`,
        vic.suprimentos.equipamentoId,
        { version: 1, name: 'Invasão' },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /cold-equipments/{id}/deactivate': {
    acesso: EST_CONFIG,
    inocua: () => ({ caminho: `/cold-equipments/${rnd()}/deactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /cold-equipments/:id/deactivate',
        atk.admin,
        'post',
        (id) => `/cold-equipments/${id}/deactivate`,
        vic.suprimentos.equipamentoId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /cold-equipments/{id}/reactivate': {
    acesso: EST_CONFIG,
    inocua: () => ({ caminho: `/cold-equipments/${rnd()}/reactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /cold-equipments/:id/reactivate',
        atk.admin,
        'post',
        (id) => `/cold-equipments/${id}/reactivate`,
        vic.suprimentos.equipamentoId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /cold-equipments/{id}/readings': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/cold-equipments/${rnd()}/readings`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /cold-equipments/:id/readings',
        atk.admin,
        'get',
        (id) => `/cold-equipments/${id}/readings`,
        vic.suprimentos.equipamentoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /cold-equipments/{id}/readings': {
    acesso: EST_TEMPERATURA,
    inocua: (m) => ({
      caminho: `/cold-equipments/${rnd()}/readings`,
      corpo: { currentC: 5, measuredAt: m.t.clock.now().toISOString() },
      status: [404],
      idempotente: true,
    }),
    tenant: (m, v, atk, vic) =>
      semRastro(
        v,
        'POST /cold-equipments/:id/readings',
        atk.admin,
        'post',
        (id) => `/cold-equipments/${id}/readings`,
        vic.suprimentos.equipamentoId,
        {
          currentC: 5,
          measuredAt: m.t.clock.now().toISOString(),
        },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /cold-equipments/{id}/readings/{readingId}/correction': {
    acesso: EST_TEMPERATURA,
    inocua: (m) => ({
      caminho: `/cold-equipments/${rnd()}/readings/${rnd()}/correction`,
      corpo: { currentC: 5, measuredAt: m.t.clock.now().toISOString(), reason: 'Teste de isolamento' },
      status: [404],
      idempotente: true,
    }),
    tenant: (m, v, atk, vic) =>
      semRastro(
        v,
        'POST /cold-equipments/:id/readings/:readingId/correction',
        atk.admin,
        'post',
        (id) => `/cold-equipments/${vic.suprimentos.equipamentoId}/readings/${id}/correction`,
        vic.suprimentos.leituraId,
        { currentC: 5, measuredAt: m.t.clock.now().toISOString(), reason: 'Teste de isolamento' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /cold-equipments/{id}/readings/{readingId}/confirm': {
    acesso: permissao('stock.quality.release'),
    inocua: () => ({ caminho: `/cold-equipments/${rnd()}/readings/${rnd()}/confirm`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /cold-equipments/:id/readings/:readingId/confirm',
        atk.admin,
        'post',
        (id) => `/cold-equipments/${vic.suprimentos.equipamentoId}/readings/${id}/confirm`,
        vic.suprimentos.leituraId,
      ),
    contencao: na(SEM_ALVO),
  },
  // ADR-0045 etapa 4: ocorrências do equipamento e os lotes guardados nele.
  'GET /cold-equipments/{id}/events': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/cold-equipments/${rnd()}/events`, status: [404] }),
    tenant: async (m, v, atk, vic) => {
      await semRastro(
        v,
        'GET /cold-equipments/:id/events',
        atk.admin,
        'get',
        (id) => `/cold-equipments/${id}/events`,
        vic.suprimentos.equipamentoId,
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (ocorrências do equipamento)',
        atk,
        vic,
        'cold_equipment_events',
        vic.sanitario.ocorrenciaId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /cold-equipments/{id}/events': {
    acesso: EST_TEMPERATURA,
    inocua: (m) => ({
      caminho: `/cold-equipments/${rnd()}/events`,
      corpo: { kind: 'occurrence', startedAt: m.t.clock.now().toISOString(), description: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: (m, v, atk, vic) =>
      semRastro(
        v,
        'POST /cold-equipments/:id/events',
        atk.admin,
        'post',
        (id) => `/cold-equipments/${id}/events`,
        vic.suprimentos.equipamentoId,
        { kind: 'occurrence', startedAt: m.t.clock.now().toISOString(), description: ISOLAMENTO },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /cold-equipments/{id}/lots': {
    acesso: EST_LER,
    inocua: () => ({ caminho: `/cold-equipments/${rnd()}/lots`, status: [404] }),
    tenant: porId(
      'GET /cold-equipments/:id/lots',
      'get',
      (id) => `/cold-equipments/${id}/lots`,
      (vic) => vic.suprimentos.equipamentoId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },

  // ---------------------------------------------------------------- unidades
  'GET /units': {
    acesso: UNIDADES_REDE,
    inocua: () => ({ caminho: '/units', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(m, v, 'GET /units', await atk.admin.get('/units?limit=100'), atk, vic, 'units');
      const filtro = await comoInexistente(
        v,
        'filtro legalEntityId de outro tenant',
        (id) => atk.admin.get(`/units?legalEntityId=${id}`),
        vic.legalEntityId,
      );
      vazia(v, 'filtro legalEntityId de outro tenant', filtro);
      vazia(v, 'busca pelo código de unidade de outro tenant', await atk.admin.get(`/units?q=${vic.unitCode}`));
      await cursorAlheio(m, v, 'cursor emitido em outro tenant (unidades)', atk, vic, 'units', vic.unitId);
    },
    contencao: na(SEM_ALVO),
  },
  'POST /units': {
    acesso: UNIDADES_REDE,
    inocua: () => ({ caminho: '/units', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const base = { name: 'Unidade Cruzada', city: 'Sobral', uf: 'CE', timezone: 'America/Fortaleza' };
      const alvo = await comoInexistente(
        v,
        'POST /units com CNPJ de outro tenant',
        (id) => atk.admin.post('/units', { ...base, code: 'CRZ-01', legalEntityId: id }),
        vic.legalEntityId,
      );
      v.problema('POST /units com CNPJ de outro tenant', alvo, 'validation_failed', 'legalEntityId');
      // Código de unidade é único POR tenant: o de outra rede não aparece como duplicado.
      const res = await atk.admin.post('/units', { ...base, code: vic.unitCode, legalEntityId: atk.legalEntityId });
      v.status('cadastro de unidade com código que existe só em outro tenant', res, 201);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /units/{id}': {
    acesso: UNIDADES_REDE,
    inocua: () => ({ caminho: `/units/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) => semRastro(v, 'GET /units/:id', atk.admin, 'get', (id) => `/units/${id}`, vic.unitId),
    contencao: na(SEM_ALVO),
  },
  'PATCH /units/{id}': {
    acesso: UNIDADES_REDE,
    inocua: () => ({ caminho: `/units/${rnd()}`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'PATCH /units/:id', atk.admin, 'patch', (id) => `/units/${id}`, vic.unitId, { name: 'Invasão' }),
    contencao: na(SEM_ALVO),
  },
  'POST /units/{id}/deactivate': {
    acesso: UNIDADES_REDE,
    inocua: () => ({ caminho: `/units/${rnd()}/deactivate`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'POST /units/:id/deactivate', atk.admin, 'post', (id) => `/units/${id}/deactivate`, vic.unitId),
    contencao: na(SEM_ALVO),
  },
  'POST /units/{id}/reactivate': {
    acesso: UNIDADES_REDE,
    inocua: () => ({ caminho: `/units/${rnd()}/reactivate`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'POST /units/:id/reactivate', atk.admin, 'post', (id) => `/units/${id}/reactivate`, vic.unitId),
    contencao: na(SEM_ALVO),
  },

  // ---------------------------------------------------------------- usuários
  'GET /users': {
    acesso: USUARIOS,
    inocua: () => ({ caminho: '/users', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(m, v, 'GET /users', await atk.admin.get('/users?limit=100'), atk, vic, 'users');
      await comoInexistente(
        v,
        'filtro unitId de outro tenant',
        (id) => atk.admin.get(`/users?unitId=${id}&limit=100`),
        vic.unitId,
      );
      vazia(
        v,
        'filtro roleId de outro tenant',
        await comoInexistente(
          v,
          'filtro roleId de outro tenant',
          (id) => atk.admin.get(`/users?roleId=${id}`),
          vic.papeis.cashier,
        ),
      );
      vazia(
        v,
        'busca pelo e-mail de usuário de outro tenant',
        await atk.admin.get(`/users?q=${encodeURIComponent(vic.userEmail)}`),
      );
      await cursorAlheio(m, v, 'cursor emitido em outro tenant (usuários)', atk, vic, 'users', vic.userId);
    },
    contencao: async (m, v) => {
      const doGerente = await usuariosComVinculoEm(m.owner, m.A.tenantId, [m.un.MCZ, m.un.REC]);
      const res = await m.nav.gerente.get('/users?limit=100');
      if (v.status('gerente lista usuários', res, 200)) {
        const ids = idsDaLista(res);
        for (const id of ids)
          v.verdade('gerente só vê quem tem vínculo nas unidades que gerencia (3.6.6)', doGerente.has(id), id);
        v.verdade('gerente não vê usuário só de rede', !ids.includes(m.alvo.rede));
        v.verdade('gerente não vê usuário só da SSA', !ids.includes(m.alvo.soSSA));
        v.verdade('controle: gerente vê o alvo misto (vínculo na MCZ)', ids.includes(m.alvo.misto));
      }
      const filtrada = await m.nav.gerente.get(`/users?unitId=${m.un.SSA}&limit=100`);
      if (v.status('gerente filtra por unidade que não gerencia', filtrada, 200)) {
        for (const id of idsDaLista(filtrada))
          v.verdade('filtro unitId não amplia o alcance do gerente', doGerente.has(id), id);
      }
      const doSupervisor = await usuariosComVinculoEm(m.owner, m.A.tenantId, [m.un.MCZ]);
      const sup = await m.nav.supervisor.get('/users?limit=100');
      if (v.status('supervisor lista usuários', sup, 200)) {
        for (const id of idsDaLista(sup))
          v.verdade('supervisor só vê quem tem vínculo na MCZ', doSupervisor.has(id), id);
      }
    },
  },
  'POST /users': {
    acesso: USUARIOS,
    inocua: () => ({ caminho: '/users', corpo: {}, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      const corpo = (roleId: string, unitId: string) => ({
        name: 'Pessoa Cruzada',
        email: novoEmail('cruzada'),
        ...membros([roleId, unitId]),
      });
      const papel = await comoInexistente(
        v,
        'POST /users com papel de outro tenant',
        (id) => atk.admin.post('/users', corpo(id, atk.unitId)),
        vic.papeis.cashier,
      );
      v.problema('POST /users com papel de outro tenant', papel, 'validation_failed', 'memberships.0.roleId');
      const unidade = await comoInexistente(
        v,
        'POST /users com unidade de outro tenant',
        (id) => atk.admin.post('/users', corpo(atk.papeis.cashier, id)),
        vic.unitId,
      );
      v.problema('POST /users com unidade de outro tenant', unidade, 'validation_failed', 'memberships.0.unitId');
      // M15b (ADR-0028): o e-mail é único POR REDE. O de um usuário de outra rede é aceito como qualquer e-mail novo
      // (a exceção documentada do ADR-0008 acabou): nada revela que ele existe lá. A conta nasce só nesta rede.
      const email = await atk.admin.post('/users', { ...corpo(atk.papeis.cashier, atk.unitId), email: vic.userEmail });
      if (v.status('POST /users com e-mail de outro tenant (aceito, ADR-0028)', email, 201)) {
        const criado = (email.body as { user: { id: string } }).user.id;
        v.verdade(
          'a conta com o e-mail da outra rede nasce nesta rede',
          (await idsDe(m.owner, atk.tenantId, 'users')).has(criado),
        );
        v.verdade('e não na outra', !(await idsDe(m.owner, vic.tenantId, 'users')).has(criado));
      }
    },
    soRede: async (m, v) => {
      await semEfeito(m, v, 'POST /users por quem tem admin.users.manage só de unidade', async () => {
        for (const papel of ['finance', 'auditor', 'network_admin'] as const) {
          recusa(
            v,
            `vínculo de unidade (com as só de rede no papel) não concede papel de rede ${papel}`,
            await m.nav.turbinadoGestor.post('/users', novoUsuario(membros([m.papel[papel], null]))),
            'access.cannot_grant_permission',
            'memberships.0.roleId',
          );
        }
      });
    },
    contencao: async (m, v) => {
      await semEfeito(m, v, 'POST /users fora do alcance', async () => {
        const casos: [string, Navegador, { memberships: MembershipInput[] }, string][] = [
          ['gerente concede papel de rede', m.nav.gerente, membros([m.papel.finance, null]), 'memberships.0.roleId'],
          [
            'gerente com papel de rede concede papel de rede, sem admin.users.manage de rede (3.6.2)',
            m.nav.gerenteFinanceiro,
            membros([m.papel.finance, null]),
            'memberships.0.roleId',
          ],
          [
            'gerente da MCZ concede papel na SSA, onde é só recepção (3.6.2)',
            m.nav.gerenteDividido,
            membros([m.papel.soPainel, m.un.SSA]),
            'memberships.0.roleId',
          ],
          [
            'gerente concede papel em unidade que não gerencia',
            m.nav.gerente,
            membros([m.papel.cashier, m.un.SSA]),
            'memberships.0.roleId',
          ],
          [
            'gerente: um dos vínculos fora do alcance',
            m.nav.gerente,
            membros([m.papel.cashier, m.un.MCZ], [m.papel.cashier, m.un.SSA]),
            'memberships.1.roleId',
          ],
          [
            'supervisor concede papel com permissões que não tem',
            m.nav.supervisor,
            membros([m.papel.reception, m.un.MCZ]),
            'memberships.0.roleId',
          ],
          [
            'só usuários (rede) concede caixa (permissões que não tem)',
            m.nav.soUsuarios,
            membros([m.papel.cashier, m.un.MCZ]),
            'memberships.0.roleId',
          ],
          [
            'só usuários (rede) concede financeiro',
            m.nav.soUsuarios,
            membros([m.papel.finance, null]),
            'memberships.0.roleId',
          ],
        ];
        for (const [contexto, nav, vinculos, campo] of casos) {
          recusa(v, contexto, await nav.post('/users', novoUsuario(vinculos)), 'access.cannot_grant_permission', campo);
        }
      });
      // Controles positivos: dentro do alcance, o cadastro funciona.
      v.status(
        'gerente cadastra caixa na MCZ',
        await m.nav.gerente.post('/users', novoUsuario(membros([m.papel.cashier, m.un.MCZ]))),
        201,
      );
      v.status(
        'supervisor cadastra "Só painel" na MCZ',
        await m.nav.supervisor.post('/users', novoUsuario(membros([m.papel.soPainel, m.un.MCZ]))),
        201,
      );
    },
  },
  'GET /users/{id}': {
    acesso: USUARIOS,
    inocua: () => ({ caminho: `/users/${rnd()}`, status: [404] }),
    tenant: async (_m, v, atk, vic) => {
      await semRastro(v, 'GET /users/:id', atk.admin, 'get', (id) => `/users/${id}`, vic.userId);
      await semRastro(v, 'GET /users/:id (administrador)', atk.admin, 'get', (id) => `/users/${id}`, vic.adminId);
    },
    contencao: async (m, v) => {
      await semRastro(v, 'gerente lê usuário só de rede', m.nav.gerente, 'get', (id) => `/users/${id}`, m.alvo.rede);
      await semRastro(v, 'gerente lê usuário só da SSA', m.nav.gerente, 'get', (id) => `/users/${id}`, m.alvo.soSSA);
      await semRastro(
        v,
        'supervisor lê usuário só da SSA',
        m.nav.supervisor,
        'get',
        (id) => `/users/${id}`,
        m.alvo.soSSA,
      );
      v.status(
        'controle: gerente lê o alvo misto (vínculo na MCZ)',
        await m.nav.gerente.get(`/users/${m.alvo.misto}`),
        200,
      );
    },
  },
  'PATCH /users/{id}': {
    acesso: USUARIOS,
    inocua: () => ({ caminho: `/users/${rnd()}`, corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await semRastro(v, 'PATCH /users/:id', atk.admin, 'patch', (id) => `/users/${id}`, vic.userId, {
        name: 'Invasão',
      });
      // M15b (ADR-0028): mudar para o e-mail de um usuário de outra rede é aceito como qualquer outro. Numa conta nova
      // desta rede, para não mexer nas sessões das pessoas da suíte.
      const nova = await atk.admin.post('/users', {
        name: 'Pessoa Para Trocar E-mail',
        email: novoEmail('troca'),
        ...membros([atk.papeis.cashier, atk.unitId]),
      });
      if (v.status('PATCH /users/:id (conta nova para a prova)', nova, 201)) {
        const id = (nova.body as { user: { id: string } }).user.id;
        v.status(
          'PATCH /users/:id com e-mail de outro tenant (aceito, ADR-0028)',
          await atk.admin.patch(`/users/${id}`, { email: vic.adminEmail }),
          200,
        );
      }
    },
    contencao: async (m, v) => {
      const corpo = { name: 'Nome Alterado Indevidamente' };
      await semEfeito(m, v, 'PATCH /users/:id fora do alcance', async () => {
        const casos: [string, Navegador, string][] = [
          ['gerente edita usuário com vínculo de rede (misto)', m.nav.gerente, m.alvo.misto],
          [
            'gerente com papel de rede, sem admin.users.manage de rede, sobre usuário de rede (3.6.5)',
            m.nav.gerenteFinanceiro,
            m.alvo.misto,
          ],
          [
            'gerente da MCZ, só recepção na SSA, sobre usuário com vínculo na SSA (3.6.4)',
            m.nav.gerenteDividido,
            m.alvo.painelSSA,
          ],
          ['gerente edita usuário com vínculo em unidade que não gerencia', m.nav.gerente, m.alvo.foraDoAlcance],
          ['gerente edita o administrador da rede', m.nav.gerente, m.id.admin],
          ['gerente edita a própria conta', m.nav.gerente, m.id.gerente],
          ['supervisor edita usuário mais privilegiado (recepção)', m.nav.supervisor, m.id.recepcao],
          ['só usuários (rede) edita auditor (permissões que não tem)', m.nav.soUsuarios, m.alvo.rede],
          ['administrador edita a própria conta', m.nav.admin, m.id.admin],
        ];
        for (const [contexto, nav, alvo] of casos) {
          recusa(v, contexto, await nav.patch(`/users/${alvo}`, corpo), 'access.cannot_manage_target');
        }
        await semRastro(
          v,
          'gerente edita usuário só de rede',
          m.nav.gerente,
          'patch',
          (id) => `/users/${id}`,
          m.alvo.rede,
          corpo,
        );
      });
      v.status(
        'controle: gerente edita caixa da MCZ',
        await m.nav.gerente.patch(`/users/${m.alvo.livre}`, { name: 'Caixa Livre Renomeado' }),
        200,
      );
      v.status(
        'controle: gerente com papel de rede edita caixa da MCZ',
        await m.nav.gerenteFinanceiro.patch(`/users/${m.alvo.livre}`, { name: 'Caixa Livre Outra Vez' }),
        200,
      );
      v.status(
        'controle: gerente dividido edita caixa da MCZ',
        await m.nav.gerenteDividido.patch(`/users/${m.alvo.livre}`, { name: 'Caixa Livre De Novo' }),
        200,
      );
      v.status(
        'controle: supervisor edita "Só painel" da MCZ',
        await m.nav.supervisor.patch(`/users/${m.alvo.painel}`, { name: 'Painel Renomeado' }),
        200,
      );
    },
  },
  'POST /users/{id}/reset-password': {
    acesso: USUARIOS,
    inocua: () => ({ caminho: `/users/${rnd()}/reset-password`, status: [404] }),
    tenant: async (_m, v, atk, vic) => {
      await semRastro(
        v,
        'POST /users/:id/reset-password',
        atk.admin,
        'post',
        (id) => `/users/${id}/reset-password`,
        vic.adminId,
      );
      await semRastro(
        v,
        'POST /users/:id/reset-password (comum)',
        atk.admin,
        'post',
        (id) => `/users/${id}/reset-password`,
        vic.userId,
      );
    },
    contencao: async (m, v) => {
      await semEfeito(m, v, 'nova senha provisória fora do alcance', async () => {
        const casos: [string, Navegador, string][] = [
          ['gerente gera senha do administrador da rede', m.nav.gerente, m.id.admin],
          [
            'gerente com papel de rede, sem admin.users.manage de rede, sobre usuário de rede (3.6.5)',
            m.nav.gerenteFinanceiro,
            m.alvo.misto,
          ],
          [
            'gerente da MCZ, só recepção na SSA, sobre usuário com vínculo na SSA (3.6.4)',
            m.nav.gerenteDividido,
            m.alvo.painelSSA,
          ],
          ['gerente gera senha de usuário com vínculo de rede', m.nav.gerente, m.alvo.misto],
          ['gerente gera senha de usuário de unidade que não gerencia', m.nav.gerente, m.alvo.foraDoAlcance],
          ['gerente gera a própria senha', m.nav.gerente, m.id.gerente],
          ['supervisor gera senha de usuário mais privilegiado', m.nav.supervisor, m.id.recepcao],
        ];
        for (const [contexto, nav, alvo] of casos) {
          recusa(v, contexto, await nav.post(`/users/${alvo}/reset-password`), 'access.cannot_manage_target');
        }
        await semRastro(
          v,
          'gerente gera senha de usuário só de rede',
          m.nav.gerente,
          'post',
          (id) => `/users/${id}/reset-password`,
          m.alvo.rede,
        );
      });
      const ok = await m.nav.gerente.post(`/users/${m.alvo.livre}/reset-password`);
      if (v.status('controle: gerente gera senha do caixa da MCZ', ok, 200)) {
        v.verdade(
          'controle: senha provisória devolvida',
          typeof (ok.body as { temporaryPassword?: unknown }).temporaryPassword === 'string',
        );
      }
    },
  },
  'POST /users/{id}/reset-mfa': {
    acesso: USUARIOS,
    inocua: () => ({ caminho: `/users/${rnd()}/reset-mfa`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'POST /users/:id/reset-mfa', atk.admin, 'post', (id) => `/users/${id}/reset-mfa`, vic.adminId),
    contencao: async (m, v) => {
      await semEfeito(m, v, 'reset de MFA fora do alcance', async () => {
        const casos: [string, Navegador, string][] = [
          ['gerente redefine o MFA do administrador da rede', m.nav.gerente, m.id.admin],
          [
            'gerente com papel de rede, sem admin.users.manage de rede, sobre usuário de rede (3.6.5)',
            m.nav.gerenteFinanceiro,
            m.alvo.misto,
          ],
          [
            'gerente da MCZ, só recepção na SSA, sobre usuário com vínculo na SSA (3.6.4)',
            m.nav.gerenteDividido,
            m.alvo.painelSSA,
          ],
          ['gerente redefine o MFA de usuário com vínculo de rede', m.nav.gerente, m.alvo.misto],
          ['gerente redefine o próprio MFA', m.nav.gerente, m.id.gerente],
          ['supervisor redefine o MFA de usuário mais privilegiado', m.nav.supervisor, m.id.recepcao],
          ['só usuários (rede) redefine o MFA do gerente (permissões que não tem)', m.nav.soUsuarios, m.id.gerente],
        ];
        for (const [contexto, nav, alvo] of casos) {
          recusa(v, contexto, await nav.post(`/users/${alvo}/reset-mfa`), 'access.cannot_manage_target');
        }
        await semRastro(
          v,
          'gerente redefine MFA de usuário só de rede',
          m.nav.gerente,
          'post',
          (id) => `/users/${id}/reset-mfa`,
          m.alvo.rede,
        );
      });
      v.status(
        'controle: gerente redefine o MFA do caixa da MCZ',
        await m.nav.gerente.post(`/users/${m.alvo.livre}/reset-mfa`),
        200,
      );
    },
  },
  'POST /users/{id}/deactivate': {
    acesso: USUARIOS,
    inocua: () => ({ caminho: `/users/${rnd()}/deactivate`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'POST /users/:id/deactivate', atk.admin, 'post', (id) => `/users/${id}/deactivate`, vic.adminId),
    contencao: async (m, v) => {
      await semEfeito(m, v, 'desativação fora do alcance', async () => {
        const casos: [string, Navegador, string][] = [
          ['gerente desativa o administrador da rede', m.nav.gerente, m.id.admin],
          [
            'gerente com papel de rede, sem admin.users.manage de rede, sobre usuário de rede (3.6.5)',
            m.nav.gerenteFinanceiro,
            m.alvo.misto,
          ],
          [
            'gerente da MCZ, só recepção na SSA, sobre usuário com vínculo na SSA (3.6.4)',
            m.nav.gerenteDividido,
            m.alvo.painelSSA,
          ],
          ['gerente desativa usuário com vínculo de rede', m.nav.gerente, m.alvo.misto],
          ['gerente desativa usuário de unidade que não gerencia', m.nav.gerente, m.alvo.foraDoAlcance],
          ['gerente desativa a si mesmo', m.nav.gerente, m.id.gerente],
          ['supervisor desativa usuário mais privilegiado', m.nav.supervisor, m.id.recepcao],
          ['o administrador (único) desativa a si mesmo', m.nav.admin, m.id.admin],
        ];
        for (const [contexto, nav, alvo] of casos) {
          recusa(v, contexto, await nav.post(`/users/${alvo}/deactivate`), 'access.cannot_manage_target');
        }
        await semRastro(
          v,
          'gerente desativa usuário só de rede',
          m.nav.gerente,
          'post',
          (id) => `/users/${id}/deactivate`,
          m.alvo.rede,
        );
        await semRastro(
          v,
          'gerente desativa usuário só da SSA',
          m.nav.gerente,
          'post',
          (id) => `/users/${id}/deactivate`,
          m.alvo.soSSA,
        );
      });
      v.status(
        'controle: gerente desativa o caixa da MCZ',
        await m.nav.gerente.post(`/users/${m.alvo.livre}/deactivate`),
        200,
      );
      v.status(
        'controle: gerente reativa o caixa da MCZ',
        await m.nav.gerente.post(`/users/${m.alvo.livre}/reactivate`),
        200,
      );
      v.igual('a rede A continua com o administrador ativo', await administradoresAtivos(m.owner, m.A.tenantId), [
        m.id.admin,
      ]);
      await corridaPeloUltimoAdministrador(m, v, 'desativar');
    },
  },
  'POST /users/{id}/reactivate': {
    acesso: USUARIOS,
    inocua: () => ({ caminho: `/users/${rnd()}/reactivate`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'POST /users/:id/reactivate', atk.admin, 'post', (id) => `/users/${id}/reactivate`, vic.userId),
    contencao: async (m, v) => {
      v.status(
        'preparação: administrador desativa o alvo misto',
        await m.nav.admin.post(`/users/${m.alvo.misto}/deactivate`),
        200,
      );
      v.status(
        'preparação: administrador desativa o alvo fora do alcance',
        await m.nav.admin.post(`/users/${m.alvo.foraDoAlcance}/deactivate`),
        200,
      );
      await semEfeito(m, v, 'reativação fora do alcance', async () => {
        recusa(
          v,
          'gerente reativa usuário com vínculo de rede',
          await m.nav.gerente.post(`/users/${m.alvo.misto}/reactivate`),
          'access.cannot_manage_target',
        );
        recusa(
          v,
          'gerente reativa usuário de unidade que não gerencia',
          await m.nav.gerente.post(`/users/${m.alvo.foraDoAlcance}/reactivate`),
          'access.cannot_manage_target',
        );
      });
      v.status(
        'limpeza: administrador reativa o alvo misto',
        await m.nav.admin.post(`/users/${m.alvo.misto}/reactivate`),
        200,
      );
      v.status(
        'limpeza: administrador reativa o alvo fora do alcance',
        await m.nav.admin.post(`/users/${m.alvo.foraDoAlcance}/reactivate`),
        200,
      );
    },
  },
  'GET /users/{id}/memberships': {
    acesso: USUARIOS,
    inocua: () => ({ caminho: `/users/${rnd()}/memberships`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'GET /users/:id/memberships', atk.admin, 'get', (id) => `/users/${id}/memberships`, vic.userId),
    contencao: async (m, v) => {
      await semRastro(
        v,
        'gerente lê vínculos de usuário só de rede',
        m.nav.gerente,
        'get',
        (id) => `/users/${id}/memberships`,
        m.alvo.rede,
      );
      await semRastro(
        v,
        'gerente lê vínculos de usuário só da SSA',
        m.nav.gerente,
        'get',
        (id) => `/users/${id}/memberships`,
        m.alvo.soSSA,
      );
      v.status(
        'controle: gerente lê vínculos do caixa da MCZ',
        await m.nav.gerente.get(`/users/${m.alvo.livre}/memberships`),
        200,
      );
    },
  },
  'PUT /users/{id}/memberships': {
    acesso: USUARIOS,
    inocua: () => ({ caminho: `/users/${rnd()}/memberships`, corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await semRastro(
        v,
        'PUT /users/:id/memberships',
        atk.admin,
        'put',
        (id) => `/users/${id}/memberships`,
        vic.userId,
        membros([atk.papeis.cashier, atk.unitId]),
      );
      const papel = await comoInexistente(
        v,
        'PUT memberships com papel de outro tenant',
        (id) => atk.admin.put(`/users/${atk.userId}/memberships`, membros([id, atk.unitId])),
        vic.papeis.cashier,
      );
      v.problema('PUT memberships com papel de outro tenant', papel, 'validation_failed', 'memberships.0.roleId');
      const unidade = await comoInexistente(
        v,
        'PUT memberships com unidade de outro tenant',
        (id) => atk.admin.put(`/users/${atk.userId}/memberships`, membros([atk.papeis.cashier, id])),
        vic.unitId,
      );
      v.problema('PUT memberships com unidade de outro tenant', unidade, 'validation_failed', 'memberships.0.unitId');
    },
    soRede: async (m, v) => {
      await semEfeito(m, v, 'PUT memberships por quem tem admin.users.manage só de unidade', async () => {
        recusa(
          v,
          'vínculo de unidade (com as só de rede no papel) não concede o papel de administrador da rede',
          await m.nav.turbinadoGestor.put(
            `/users/${m.alvo.painel}/memberships`,
            membros([m.papel.network_admin, null]),
          ),
          'access.cannot_grant_permission',
          'memberships.0.roleId',
        );
      });
    },
    contencao: async (m, v) => {
      await semEfeito(m, v, 'troca de vínculos fora do alcance', async () => {
        recusa(
          v,
          'gerente altera os próprios vínculos',
          await m.nav.gerente.put(
            `/users/${m.id.gerente}/memberships`,
            membros([m.papel.unit_manager, m.un.MCZ], [m.papel.unit_manager, m.un.SSA]),
          ),
          'access.cannot_edit_own_memberships',
        );
        recusa(
          v,
          'o administrador (único) tira o próprio papel de administrador',
          await m.nav.admin.put(`/users/${m.id.admin}/memberships`, membros([m.papel.reception, m.un.MCZ])),
          'access.cannot_edit_own_memberships',
        );
        recusa(
          v,
          'supervisor altera os próprios vínculos',
          await m.nav.supervisor.put(
            `/users/${m.id.supervisor}/memberships`,
            membros([m.papel.unit_manager, m.un.MCZ]),
          ),
          'access.cannot_edit_own_memberships',
        );
        recusa(
          v,
          'gerente com papel de rede concede papel de rede, sem admin.users.manage de rede (3.6.2)',
          await m.nav.gerenteFinanceiro.put(`/users/${m.alvo.livre}/memberships`, membros([m.papel.finance, null])),
          'access.cannot_grant_permission',
          'memberships.0.roleId',
        );
        recusa(
          v,
          'gerente com papel de rede troca os vínculos de usuário de rede (3.6.5)',
          await m.nav.gerenteFinanceiro.put(`/users/${m.alvo.misto}/memberships`, membros([m.papel.cashier, m.un.MCZ])),
          'access.cannot_manage_target',
        );
        recusa(
          v,
          'gerente da MCZ leva usuário para a SSA, onde é só recepção (3.6.2)',
          await m.nav.gerenteDividido.put(
            `/users/${m.alvo.painel}/memberships`,
            membros([m.papel.soPainel, m.un.MCZ], [m.papel.soPainel, m.un.SSA]),
          ),
          'access.cannot_grant_permission',
          'memberships.1.roleId',
        );
        recusa(
          v,
          'gerente da MCZ troca os vínculos de usuário com vínculo na SSA (3.6.4)',
          await m.nav.gerenteDividido.put(
            `/users/${m.alvo.painelSSA}/memberships`,
            membros([m.papel.soPainel, m.un.MCZ]),
          ),
          'access.cannot_manage_target',
        );
        recusa(
          v,
          'gerente troca os vínculos do administrador da rede',
          await m.nav.gerente.put(`/users/${m.id.admin}/memberships`, membros([m.papel.cashier, m.un.MCZ])),
          'access.cannot_manage_target',
        );
        recusa(
          v,
          'gerente troca os vínculos de usuário com vínculo de rede',
          await m.nav.gerente.put(`/users/${m.alvo.misto}/memberships`, membros([m.papel.cashier, m.un.MCZ])),
          'access.cannot_manage_target',
        );
        recusa(
          v,
          'gerente leva o caixa para unidade que não gerencia',
          await m.nav.gerente.put(`/users/${m.alvo.livre}/memberships`, membros([m.papel.cashier, m.un.SSA])),
          'access.cannot_grant_permission',
          'memberships.0.roleId',
        );
        recusa(
          v,
          'gerente concede papel de rede ao caixa',
          await m.nav.gerente.put(`/users/${m.alvo.livre}/memberships`, membros([m.papel.finance, null])),
          'access.cannot_grant_permission',
          'memberships.0.roleId',
        );
        recusa(
          v,
          'supervisor concede papel com permissões que não tem',
          await m.nav.supervisor.put(`/users/${m.alvo.painel}/memberships`, membros([m.papel.reception, m.un.MCZ])),
          'access.cannot_grant_permission',
          'memberships.0.roleId',
        );
        await semRastro(
          v,
          'gerente troca vínculos de usuário só de rede',
          m.nav.gerente,
          'put',
          (id) => `/users/${id}/memberships`,
          m.alvo.rede,
          membros([m.papel.cashier, m.un.MCZ]),
        );
      });
      v.status(
        'controle: gerente leva o caixa para REC',
        await m.nav.gerente.put(`/users/${m.alvo.livre}/memberships`, membros([m.papel.cashier, m.un.REC])),
        200,
      );
      v.status(
        'controle: gerente devolve o caixa para MCZ',
        await m.nav.gerente.put(`/users/${m.alvo.livre}/memberships`, membros([m.papel.cashier, m.un.MCZ])),
        200,
      );
      v.igual('a rede A continua com o administrador ativo', await administradoresAtivos(m.owner, m.A.tenantId), [
        m.id.admin,
      ]);
      await corridaPeloUltimoAdministrador(m, v, 'trocar vínculos');
    },
  },

  // ---------------------------------------------------------------- papéis e permissões
  'GET /roles': {
    acesso: PAPEIS,
    inocua: () => ({ caminho: '/roles', status: [200] }),
    tenant: async (m, v, atk, vic) => soDoProprio(m, v, 'GET /roles', await atk.admin.get('/roles'), atk, vic, 'roles'),
    contencao: na(SEM_ALVO),
  },
  'POST /roles': {
    acesso: PAPEIS,
    inocua: () => ({ caminho: '/roles', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      // Nome de papel é único POR tenant: o de outra rede não aparece como duplicado.
      const res = await atk.admin.post('/roles', {
        name: vic.papelEmUso.nome,
        scope: 'unit',
        permissions: ['dashboard.view'],
      });
      v.status('cadastro de papel com nome que existe só em outro tenant', res, 201);
    },
    soRede: async (m, v) => {
      await semEfeito(m, v, 'papel de unidade com permissão só de rede', async () => {
        const res = await m.nav.admin.post('/roles', {
          name: 'Unidade com auditoria',
          scope: 'unit',
          permissions: ['admin.audit.read'],
        });
        v.problema(
          'POST /roles de unidade com permissão só de rede (recusado no contrato)',
          res,
          'validation_failed',
          'permissions',
        );
      });
    },
    contencao: async (m, v) => {
      await semEfeito(m, v, 'POST /roles com permissões que o operador não tem', async () => {
        for (const permissao of ['finance.read', 'admin.users.manage'] as const) {
          recusa(
            v,
            `só papéis (rede) cria papel com ${permissao}`,
            await m.nav.soPapeis.post('/roles', {
              name: `Tentativa ${permissao}`,
              scope: 'network',
              permissions: [permissao],
            }),
            'access.cannot_grant_permission',
            'permissions',
          );
        }
      });
      v.status(
        'controle: só papéis cria papel com a permissão que tem',
        await m.nav.soPapeis.post('/roles', {
          name: 'Gestor de papéis 2',
          scope: 'network',
          permissions: ['admin.roles.manage'],
        }),
        201,
      );
    },
  },
  'GET /roles/{id}': {
    acesso: PAPEIS,
    inocua: () => ({ caminho: `/roles/${rnd()}`, status: [404] }),
    tenant: async (_m, v, atk, vic) => {
      await semRastro(v, 'GET /roles/:id', atk.admin, 'get', (id) => `/roles/${id}`, vic.papelEmUso.id);
      await semRastro(
        v,
        'GET /roles/:id (papel do sistema)',
        atk.admin,
        'get',
        (id) => `/roles/${id}`,
        vic.papeis.network_admin,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'PATCH /roles/{id}': {
    acesso: PAPEIS,
    inocua: () => ({ caminho: `/roles/${rnd()}`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'PATCH /roles/:id', atk.admin, 'patch', (id) => `/roles/${id}`, vic.papelEmUso.id, {
        name: 'Invasão',
      }),
    soRede: async (m, v) => {
      await semEfeito(m, v, 'PATCH de papel de unidade com permissão só de rede', async () => {
        recusa(
          v,
          'administrador põe permissão só de rede em papel de unidade',
          await m.nav.admin.patch(`/roles/${m.papel.soPainel}`, {
            permissions: ['dashboard.view', 'admin.audit.read'],
          }),
          'access.network_only_permission',
        );
      });
    },
    contencao: async (m, v) => {
      const doAdministrador = await permissoesDoPapel(m.owner, m.A.tenantId, m.papel.network_admin);
      await semEfeito(m, v, 'PATCH /roles fora do alcance', async () => {
        recusa(
          v,
          'só papéis acrescenta ao próprio papel permissão que não tem (autoescalada)',
          await m.nav.soPapeis.patch(`/roles/${m.papel.soPapeis}`, {
            permissions: ['admin.roles.manage', 'admin.users.manage'],
          }),
          'access.cannot_grant_permission',
          'permissions',
        );
        // Retirar também é contido: quem tem menos não rebaixa o papel de quem tem mais (3.6.4).
        for (const [nome, papel, permissions] of [
          ['administrador da rede', m.papel.network_admin, ['admin.roles.manage', 'admin.users.manage']],
          ['auditor (cegar a auditoria)', m.papel.auditor, ['dashboard.view']],
        ] as const) {
          recusa(
            v,
            `só papéis retira permissões do papel ${nome}, que tem permissões além das dele`,
            await m.nav.soPapeis.patch(`/roles/${papel}`, { permissions }),
            'access.cannot_grant_permission',
            'permissions',
          );
        }
        for (const tirar of ['admin.roles.manage', 'admin.users.manage']) {
          recusa(
            v,
            `o administrador (único) tira ${tirar} do papel de administrador`,
            await m.nav.admin.patch(`/roles/${m.papel.network_admin}`, {
              permissions: doAdministrador.filter((c) => c !== tirar),
            }),
            'access.last_admin',
          );
        }
      });
      v.igual(
        'as permissões do papel de administrador continuam as mesmas',
        await permissoesDoPapel(m.owner, m.A.tenantId, m.papel.network_admin),
        doAdministrador,
      );
    },
  },
  'DELETE /roles/{id}': {
    acesso: PAPEIS,
    inocua: () => ({ caminho: `/roles/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'DELETE /roles/:id', atk.admin, 'delete', (id) => `/roles/${id}`, vic.papelSemUso),
    contencao: async (m, v) => {
      // Excluir papel não pode tirar o acesso de ninguém (inclusive o do último administrador).
      await semEfeito(m, v, 'exclusão de papel em uso', async () => {
        v.problema(
          'excluir o papel de administrador (do sistema)',
          await m.nav.admin.delete(`/roles/${m.papel.network_admin}`),
          'role.system_immutable',
        );
        v.problema(
          'excluir papel personalizado em uso',
          await m.nav.admin.delete(`/roles/${m.papel.soUsuarios}`),
          'role.in_use',
        );
        v.problema(
          'só papéis exclui o próprio papel (em uso)',
          await m.nav.soPapeis.delete(`/roles/${m.papel.soPapeis}`),
          'role.in_use',
        );
      });
    },
  },
  'GET /permissions': {
    acesso: PAPEIS,
    inocua: () => ({ caminho: '/permissions', status: [200] }),
    tenant: async (_m, v, atk) => {
      const res = await atk.admin.get('/permissions');
      if (v.status('GET /permissions', res, 200)) {
        v.igual(
          'GET /permissions é o catálogo global (sem dado de tenant)',
          ((res.body as { items: { code: string }[] }).items ?? []).map((p) => p.code),
          PERMISSION_CATALOG.map((p) => p.code),
        );
      }
    },
    contencao: na(SEM_ALVO),
  },

  // ---------------------------------------------------------------- opções para selects
  'GET /lookups/assignable-roles': {
    acesso: USUARIOS,
    inocua: () => ({ caminho: '/lookups/assignable-roles', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'assignable-roles (rede)',
        await atk.admin.get('/lookups/assignable-roles'),
        atk,
        vic,
        'roles',
      );
      await soDoProprio(
        m,
        v,
        'assignable-roles (unidade)',
        await atk.admin.get(`/lookups/assignable-roles?unitId=${atk.unitId}`),
        atk,
        vic,
        'roles',
      );
      vazia(
        v,
        'assignable-roles com unidade de outro tenant',
        await comoInexistente(
          v,
          'assignable-roles com unidade de outro tenant',
          (id) => atk.admin.get(`/lookups/assignable-roles?unitId=${id}`),
          vic.unitId,
        ),
      );
    },
    soRede: async (m, v) => {
      vazia(
        v,
        'admin.users.manage só de unidade não lista papéis de rede',
        await m.nav.turbinadoGestor.get('/lookups/assignable-roles'),
      );
    },
    contencao: async (m, v) => {
      vazia(v, 'gerente: papéis de rede', await m.nav.gerente.get('/lookups/assignable-roles'));
      vazia(
        v,
        'gerente: unidade que não gerencia',
        await m.nav.gerente.get(`/lookups/assignable-roles?unitId=${m.un.SSA}`),
      );
      vazia(
        v,
        'gerente com papel de rede: papéis de rede (3.6.2)',
        await m.nav.gerenteFinanceiro.get('/lookups/assignable-roles'),
      );
      vazia(
        v,
        'gerente da MCZ: papéis da SSA, onde é só recepção',
        await m.nav.gerenteDividido.get(`/lookups/assignable-roles?unitId=${m.un.SSA}`),
      );
      const daMcz = await m.nav.gerente.get(`/lookups/assignable-roles?unitId=${m.un.MCZ}`);
      if (v.status('gerente: papéis da MCZ', daMcz, 200)) {
        v.verdade(
          'gerente: só papéis de unidade',
          itens(daMcz).every((r) => r.scope === 'unit'),
        );
        v.verdade('controle: gerente concede caixa na MCZ', idsDaLista(daMcz).includes(m.papel.cashier));
      }
      const contidos = async (contexto: string, res: Resposta, permitidas: readonly string[]) => {
        if (!v.status(contexto, res, 200)) return;
        for (const id of idsDaLista(res)) {
          const permissoes = await permissoesDoPapel(m.owner, m.A.tenantId, id);
          v.verdade(
            `${contexto}: papel ${id} contido nas permissões do operador`,
            permissoes.every((c) => permitidas.includes(c)),
            permissoes.join(','),
          );
        }
      };
      const sup = await m.nav.supervisor.get(`/lookups/assignable-roles?unitId=${m.un.MCZ}`);
      await contidos('supervisor (MCZ)', sup, ['admin.users.manage', 'dashboard.view']);
      v.verdade('controle: supervisor concede "Só painel"', idsDaLista(sup).includes(m.papel.soPainel));
      await contidos('só usuários (rede)', await m.nav.soUsuarios.get('/lookups/assignable-roles'), [
        'admin.users.manage',
      ]);
    },
  },
  'GET /lookups/assignable-roles/by-unit': {
    acesso: USUARIOS,
    inocua: () => ({ caminho: '/lookups/assignable-roles/by-unit?unitIds=network', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      // Papéis de rede e da unidade do atacante: só do próprio tenant (e não vazio).
      const res = await atk.admin.get(`/lookups/assignable-roles/by-unit?unitIds=network,${atk.unitId}`);
      if (v.status('lote: rede + unidade própria', res, 200)) {
        const [proprios, alheios] = await Promise.all([
          idsDe(m.owner, atk.tenantId, 'roles'),
          idsDe(m.owner, vic.tenantId, 'roles'),
        ]);
        const lote = papeisDoLote(res);
        v.igual(
          'lote: um item por entrada, na ordem',
          lote.map((item) => item.unitId),
          [null, atk.unitId],
        );
        for (const item of lote) {
          v.verdade(`lote (${item.unitId ?? 'rede'}) não vazio`, item.roles.length > 0, 'a prova não exercitou nada');
          for (const role of item.roles) {
            if (!proprios.has(role.id)) v.falha('lote', `papel ${role.id} não pertence ao tenant ${atk.nome}`);
            if (alheios.has(role.id)) v.falha('lote', `papel ${role.id} pertence ao tenant ${vic.nome}`);
          }
        }
      }
      // Unidade da outra rede ≡ unidade inexistente: mesmo status e lista vazia (o corpo só ecoa o id pedido).
      for (const id of [vic.unitId, rnd()]) {
        const alheia = await atk.admin.get(`/lookups/assignable-roles/by-unit?unitIds=${id}`);
        if (v.status('lote com unidade de outro tenant ou inexistente', alheia, 200)) {
          v.igual('lote com unidade de outro tenant ou inexistente', papeisDoLote(alheia), [{ unitId: id, roles: [] }]);
        }
      }
    },
    soRede: async (m, v) => {
      const res = await m.nav.turbinadoGestor.get(`/lookups/assignable-roles/by-unit?unitIds=network,${m.un.MCZ}`);
      if (v.status('admin.users.manage só de unidade: lote', res, 200)) {
        const [rede, mcz] = papeisDoLote(res);
        v.igual('admin.users.manage só de unidade não lista papéis de rede no lote', rede?.roles ?? null, []);
        v.verdade(
          'lote: só papéis de unidade na MCZ',
          (mcz?.roles ?? []).every((r) => r.scope === 'unit'),
        );
      }
    },
    contencao: async (m, v) => {
      // A MESMA regra da rota de uma unidade, entrada a entrada, para cada nível de operador:
      // rede, unidades gerenciadas ou não, unidade em que é só recepção, unidade desativada e inexistente.
      const entradas: (string | null)[] = [null, m.un.MCZ, m.un.REC, m.un.SSA, m.un.FOR, m.un.INA, rnd()];
      const lista = entradas.map((id) => id ?? 'network').join(',');
      const operadores: PersonaChave[] = [
        'admin',
        'gerente',
        'gerenteDividido',
        'gerenteFinanceiro',
        'supervisor',
        'soUsuarios',
        'turbinadoGestor',
        'recepcao',
      ];
      for (const chave of operadores) {
        const nav = m.nav[chave];
        const lote = await nav.get(`/lookups/assignable-roles/by-unit?unitIds=${lista}`);
        const avulsas: Resposta[] = [];
        for (const id of entradas) {
          avulsas.push(
            await nav.get(id === null ? '/lookups/assignable-roles' : `/lookups/assignable-roles?unitId=${id}`),
          );
        }
        const primeira = avulsas[0]!;
        if (primeira.status !== 200) {
          // Sem a permissão: o lote é recusado do mesmo jeito.
          v.igual(
            `${chave}: lote recusado como a rota de uma unidade`,
            [lote.status, (lote.body as { code?: string }).code],
            [primeira.status, (primeira.body as { code?: string }).code],
          );
          continue;
        }
        if (!v.status(`${chave}: lote`, lote, 200)) continue;
        const itensDoLote = papeisDoLote(lote);
        v.igual(
          `${chave}: um item por entrada, na ordem pedida`,
          itensDoLote.map((item) => item.unitId),
          entradas,
        );
        entradas.forEach((id, i) =>
          v.igual(
            `${chave}: lote = rota de uma unidade (${id ?? 'rede'})`,
            itensDoLote[i]?.roles ?? null,
            itens(avulsas[i]!),
          ),
        );
      }
      // Controles explícitos (como na rota de uma unidade).
      const gerente = papeisDoLote(await m.nav.gerente.get(`/lookups/assignable-roles/by-unit?unitIds=${lista}`));
      v.igual('lote do gerente: rede vazia', gerente[0]?.roles ?? null, []);
      v.igual('lote do gerente: SSA (não gerencia) vazia', gerente[3]?.roles ?? null, []);
      v.verdade(
        'controle: lote do gerente concede caixa na MCZ',
        (gerente[1]?.roles ?? []).some((r) => r.id === m.papel.cashier),
      );
    },
  },
  'GET /lookups/users': {
    acesso: permissao(['admin.users.manage', 'admin.audit.read']),
    inocua: () => ({ caminho: '/lookups/users', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(m, v, 'GET /lookups/users', await atk.admin.get('/lookups/users?limit=50'), atk, vic, 'users');
      vazia(
        v,
        'busca pelo nome de usuário de outro tenant',
        await atk.admin.get(`/lookups/users?q=${encodeURIComponent(vic.adminNome)}`),
      );
    },
    soRede: async (m, v) => {
      // admin.audit.read num vínculo de UNIDADE não amplia a busca para a rede inteira.
      vazia(
        v,
        'admin.audit.read de unidade não acha usuário fora do alcance',
        await m.nav.turbinadoGestor.get(`/lookups/users?q=${encodeURIComponent(m.nomeAlvoRede)}`),
      );
      const visiveis = await usuariosComVinculoEm(m.owner, m.A.tenantId, [m.un.MCZ]);
      const res = await m.nav.turbinadoGestor.get('/lookups/users?limit=50');
      if (v.status('lookups/users por gestor de unidade', res, 200)) {
        for (const id of idsDaLista(res)) v.verdade('lookups/users só traz quem ele gerencia', visiveis.has(id), id);
      }
    },
    contencao: async (m, v) => {
      vazia(
        v,
        'gerente busca usuário só de rede',
        await m.nav.gerente.get(`/lookups/users?q=${encodeURIComponent(m.nomeAlvoRede)}`),
      );
      const visiveis = await usuariosComVinculoEm(m.owner, m.A.tenantId, [m.un.MCZ, m.un.REC]);
      const res = await m.nav.gerente.get('/lookups/users?limit=50');
      if (v.status('gerente lista opções de usuários', res, 200)) {
        for (const id of idsDaLista(res)) v.verdade('gerente só vê quem gerencia', visiveis.has(id), id);
      }
      const auditor = await m.nav.soAuditoria.get(`/lookups/users?q=${encodeURIComponent(m.nomeAlvoRede)}`);
      if (v.status('controle: auditoria (rede) busca na rede inteira', auditor, 200)) {
        v.igual('controle: auditoria acha o usuário só de rede', idsDaLista(auditor), [m.alvo.rede]);
      }
    },
  },

  // ---------------------------------------------------------------- auditoria e configurações
  'GET /audit-events': {
    acesso: permissao('admin.audit.read', 'network'),
    inocua: () => ({ caminho: '/audit-events', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /audit-events',
        await atk.admin.get('/audit-events?limit=100'),
        atk,
        vic,
        'audit_events',
      );
      for (const [filtro, id] of [
        ['actorUserId', vic.adminId],
        ['unitId', vic.unitId],
        ['entityId', vic.userId],
      ] as const) {
        vazia(
          v,
          `auditoria filtrada por ${filtro} de outro tenant`,
          await comoInexistente(
            v,
            `auditoria filtrada por ${filtro} de outro tenant`,
            (x) => atk.admin.get(`/audit-events?${filtro}=${x}`),
            id,
          ),
        );
      }
      const cursor = Buffer.from(JSON.stringify(['audit', '2099-01-01T00:00:00.000000Z', vic.auditEventId])).toString(
        'base64url',
      );
      await soDoProprio(
        m,
        v,
        'auditoria com cursor apontando para evento de outro tenant',
        await atk.admin.get(`/audit-events?cursor=${cursor}&limit=100`),
        atk,
        vic,
        'audit_events',
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /settings/security': {
    acesso: permissao('admin.settings.manage', 'network'),
    inocua: () => ({ caminho: '/settings/security', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const ler = async (lado: Lado): Promise<SecuritySettings> => {
        const valores = await m.owner.tenant.findFirstOrThrow({
          where: { id: lado.tenantId },
          select: {
            sessionIdleMinutes: true,
            sessionMaxHours: true,
            mfaReauthIdleHours: true,
            mfaRequiredForAll: true,
            patientSearchesPerHour: true,
            patientIdentifierMissesPerDay: true,
            patientViewsPerDay: true,
            identifierRevealsPerHour: true,
            identifierRevealsPerDay: true,
            documentAiReadsPerMonth: true,
          },
        });
        return valores;
      };
      const res = await atk.admin.get('/settings/security');
      if (!v.status('GET /settings/security', res, 200)) return;
      const [proprias, alheias] = await Promise.all([ler(atk), ler(vic)]);
      v.verdade(
        'pré-condição: as redes têm configurações diferentes',
        JSON.stringify(proprias) !== JSON.stringify(alheias),
      );
      v.igual('GET /settings/security devolve as configurações da própria rede', res.body, proprias);
    },
    contencao: na(SEM_ALVO),
  },
  'PATCH /settings/security': {
    acesso: permissao('admin.settings.manage', 'network'),
    inocua: () => ({ caminho: '/settings/security', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk) => {
      const atual = (await atk.admin.get('/settings/security')).body as SecuritySettings;
      const outro = atual.mfaReauthIdleHours >= 24 ? 23 : atual.mfaReauthIdleHours + 1;
      v.status(
        'PATCH /settings/security (própria rede)',
        await atk.admin.patch('/settings/security', { mfaReauthIdleHours: outro }),
        200,
      );
      v.status(
        'PATCH /settings/security (restaura)',
        await atk.admin.patch('/settings/security', { mfaReauthIdleHours: atual.mfaReauthIdleHours }),
        200,
      );
    },
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- exportação da rede (M15, ADR-0027)
  'GET /tenant-exports': {
    acesso: permissao('admin.data.export', 'network'),
    inocua: () => ({ caminho: '/tenant-exports', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      const res = await atk.admin.get('/tenant-exports');
      if (!v.status('GET /tenant-exports', res, 200)) return;
      const ids = (res.body as TenantExportList).items.map((item) => item.id);
      v.verdade('GET /tenant-exports traz a exportação da própria rede', ids.includes(atk.exportacaoId));
      v.verdade('GET /tenant-exports não traz a da outra rede', !ids.includes(vic.exportacaoId));
    },
    contencao: na(SEM_ALVO),
  },
  'POST /tenant-exports': {
    acesso: permissao('admin.data.export', 'network'),
    inocua: () => ({ caminho: '/tenant-exports', corpo: {}, status: [400] }),
    tenant: na('O pedido não leva id nem dado: a rede é sempre a da sessão (a exportação é da rede inteira).'),
    contencao: na(SEM_ALVO),
  },
  'GET /tenant-exports/{id}/file': {
    acesso: permissao('admin.data.export', 'network'),
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/tenant-exports/${rnd()}/file`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /tenant-exports/:id/file',
        atk.admin,
        'get',
        (id) => `/tenant-exports/${id}/file`,
        vic.exportacaoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /tenant-exports/{id}/cancel': {
    acesso: permissao('admin.data.export', 'network'),
    inocua: () => ({ caminho: `/tenant-exports/${rnd()}/cancel`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /tenant-exports/:id/cancel',
        atk.admin,
        'post',
        (id) => `/tenant-exports/${id}/cancel`,
        vic.exportacaoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /tenant-exports/{id}/confirm': {
    acesso: permissao('admin.data.export', 'network'),
    inocua: () => ({ caminho: `/tenant-exports/${rnd()}/confirm`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /tenant-exports/:id/confirm',
        atk.admin,
        'post',
        (id) => `/tenant-exports/${id}/confirm`,
        vic.exportacaoId,
      ),
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- importação de planilhas (ADR-0033)
  'GET /imports': {
    acesso: permissao('admin.data.import', 'network'),
    inocua: () => ({ caminho: '/imports', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      const res = await atk.admin.get('/imports');
      if (!v.status('GET /imports', res, 200)) return;
      const ids = (res.body as DataImportList).items.map((item) => item.id);
      v.verdade('GET /imports traz a importação da própria rede', ids.includes(atk.importacaoId));
      v.verdade('GET /imports não traz a da outra rede', !ids.includes(vic.importacaoId));
    },
    contencao: na(SEM_ALVO),
  },
  'POST /imports/{kind}': {
    acesso: permissao('admin.data.import', 'network'),
    // Sem o arquivo no corpo (JSON vazio): recusado antes de ler qualquer coisa, sem criar a importação.
    inocua: () => ({ caminho: '/imports/suppliers', corpo: {}, status: [422] }),
    tenant: na('Sem alvo: a importação é sempre da rede e da pessoa da sessão; o envio não leva id de outra rede.'),
    contencao: na(SEM_ALVO),
  },
  'GET /imports/{id}': {
    acesso: permissao('admin.data.import', 'network'),
    inocua: () => ({ caminho: `/imports/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'GET /imports/:id', atk.admin, 'get', (id) => `/imports/${id}`, vic.importacaoId),
    contencao: na(SEM_ALVO),
  },
  'POST /imports/{id}/confirm': {
    acesso: permissao('admin.data.import', 'network'),
    inocua: () => ({ caminho: `/imports/${rnd()}/confirm`, status: [404], idempotente: true }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /imports/:id/confirm',
        atk.admin,
        'post',
        (id) => `/imports/${id}/confirm`,
        vic.importacaoId,
        undefined,
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /imports/{id}/cancel': {
    acesso: permissao('admin.data.import', 'network'),
    inocua: () => ({ caminho: `/imports/${rnd()}/cancel`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'POST /imports/:id/cancel', atk.admin, 'post', (id) => `/imports/${id}/cancel`, vic.importacaoId),
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- limites da rede (M15e, ADR-0031)
  'GET /settings/limits': {
    acesso: permissao(['admin.users.manage', 'admin.units.manage', 'admin.settings.manage']),
    inocua: () => ({ caminho: '/settings/limits', status: [200] }),
    tenant: async (m, v, atk) => {
      const res = await atk.admin.get('/settings/limits');
      if (!v.status('GET /settings/limits', res, 200)) return;
      const body = res.body as TenantLimits;
      // As contagens são exatamente as da própria rede (unidades e usuários ativos).
      const ativos = async (tabela: 'units' | 'users') =>
        (
          await runInTenantTransaction(m.owner, { tenantId: atk.tenantId }, (tx) =>
            tx.$queryRawUnsafe<{ n: number }[]>(
              `SELECT count(*)::int AS n FROM ${tabela} WHERE tenant_id = $1::uuid AND status = 'active'`,
              atk.tenantId,
            ),
          )
        )[0]?.n;
      v.igual('GET /settings/limits: unidades ativas da própria rede', body.units.active, await ativos('units'));
      v.igual('GET /settings/limits: usuários ativos da própria rede', body.activeUsers.active, await ativos('users'));
    },
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- marca da rede (M15d, ADR-0029)
  'GET /settings/brand': {
    acesso: permissao('admin.settings.manage', 'network'),
    inocua: () => ({ caminho: '/settings/brand', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      const res = await atk.admin.get('/settings/brand');
      if (!v.status('GET /settings/brand', res, 200)) return;
      const body = res.body as BrandSettings;
      v.igual('GET /settings/brand: o nome de exibição é o da própria rede', body.displayName, atk.marca.nome);
      v.igual('GET /settings/brand: os endereços são os da própria rede', body.domains, [atk.marca.dominio]);
      v.igual('GET /settings/brand: o logotipo é o da própria rede', body.logo?.sha256, atk.marca.logoSha256);
      v.verdade('GET /settings/brand: nada da outra rede', !JSON.stringify(body).includes(vic.marca.dominio));
    },
    contencao: na(SEM_ALVO),
  },
  'PATCH /settings/brand': {
    acesso: permissao('admin.settings.manage', 'network'),
    inocua: () => ({ caminho: '/settings/brand', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk) => {
      v.status(
        'PATCH /settings/brand (própria rede)',
        await atk.admin.patch('/settings/brand', { displayName: `${atk.marca.nome} Provisória` }),
        200,
      );
      v.status(
        'PATCH /settings/brand (restaura)',
        await atk.admin.patch('/settings/brand', { displayName: atk.marca.nome }),
        200,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'PUT /settings/brand/logo': {
    acesso: permissao('admin.settings.manage', 'network'),
    // Sem imagem no corpo: recusado antes de gravar qualquer coisa.
    inocua: () => ({ caminho: '/settings/brand/logo', corpo: {}, status: [422] }),
    tenant: na('Sem alvo: a rede é a da sessão; o envio só troca o logotipo da própria rede.'),
    contencao: na(SEM_ALVO),
  },
  'DELETE /settings/brand/logo': {
    acesso: permissao('admin.settings.manage', 'network'),
    // Com um SHA-256 que não é o do logotipo atual: nada muda (como um If-Match).
    inocua: () => ({ caminho: `/settings/brand/logo?sha256=${'0'.repeat(64)}`, status: [404] }),
    // O SHA-256 do logotipo da outra rede não tira o desta, e responde igual a um SHA-256 qualquer.
    tenant: async (_m, v, atk, vic) => {
      const alvo = await atk.admin.delete(`/settings/brand/logo?sha256=${vic.marca.logoSha256}`);
      const qualquer = await atk.admin.delete(`/settings/brand/logo?sha256=${randomBytes(32).toString('hex')}`);
      v.indistinguivel('DELETE /settings/brand/logo com o SHA-256 da outra rede', alvo, qualquer);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /brand/logo': {
    acesso: { tipo: 'sessao' },
    inocua: () => ({ caminho: '/brand/logo', status: [200, 404] }),
    tenant: async (_m, v, atk) => {
      const res = await atk.admin.get('/brand/logo');
      if (!v.status('GET /brand/logo', res, 200)) return;
      v.igual('GET /brand/logo: o logotipo é o da rede da sessão', res.headers.etag, `"${atk.marca.logoSha256}"`);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /public/brand': {
    acesso: { tipo: 'publica' },
    inocua: () => ({ caminho: '/public/brand?host=ninguem.exemplo.test', status: [200] }),
    tenant: async (m, v, _atk, vic) => {
      // Pública por natureza: o endereço da outra rede mostra só o nome e o logotipo dela, nunca a rede.
      const res = await new Navegador(m.t).get(`/public/brand?host=${vic.marca.dominio}`);
      if (!v.status('GET /public/brand (endereço da outra rede)', res, 200)) return;
      const body = res.body as PublicBrand;
      v.igual('GET /public/brand: o nome do endereço', body.tenant?.name, vic.marca.nome);
      v.verdade('GET /public/brand: nunca o id da rede', !JSON.stringify(body).includes(vic.tenantId));
    },
    contencao: na(SEM_ALVO),
  },
  'GET /public/brand/logo': {
    acesso: { tipo: 'publica' },
    inocua: () => ({ caminho: '/public/brand/logo?host=ninguem.exemplo.test', status: [404] }),
    tenant: na('Pública por natureza: o logotipo do endereço, o mesmo que a tela de login daquele domínio mostra.'),
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- pacientes (M02)
  'POST /patients/search': {
    acesso: PACIENTES_LER,
    inocua: () => ({ caminho: '/patients/search', corpo: {}, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      // O nome comum às duas famílias ("Isolamento") só traz cadastros da própria rede.
      const nome = await atk.admin.post('/patients/search', { query: 'Isolamento' });
      await soDoProprio(m, v, 'POST /patients/search (nome)', nome, atk, vic, 'patients');
      // O CPF da mãe da outra rede não existe aqui (o índice cego inclui o tenant).
      const cpf = await atk.admin.post('/patients/search', { query: vic.familia.maeCpf });
      await soDoProprio(m, v, 'POST /patients/search (CPF da outra rede)', cpf, atk, vic, 'patients', {
        podeSerVazia: true,
      });
    },
    contencao: na(SEM_ALVO),
  },
  // ADR-0036: a lista completa (só com `patients.list`).
  'GET /patients': {
    acesso: permissao('patients.list'),
    csrfNaLeitura: true,
    inocua: () => ({ caminho: '/patients', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /patients',
        await atk.admin.get('/patients?status=all&pageSize=100'),
        atk,
        vic,
        'patients',
      );
      // A unidade da outra rede no filtro: recusada igual a uma inexistente.
      const alvo = await comoInexistente(
        v,
        'GET /patients com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/patients?registeredUnitId=${unitId}`),
        vic.unitId,
      );
      v.problema('GET /patients com a unidade de outro tenant', alvo, 'validation_failed', 'registeredUnitId');
    },
    contencao: na(SEM_ALVO),
  },
  // ADR-0073: a lista com a busca junto (pelo nome, CPF ou telefone, também do responsável).
  'POST /patients/directory': {
    acesso: PACIENTES_LER,
    inocua: () => ({ caminho: '/patients/directory', corpo: { pageSize: 1 }, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      const rota = 'POST /patients/directory';
      const tudo = { status: 'all', pageSize: 100 };
      await soDoProprio(m, v, rota, await atk.admin.post('/patients/directory', tudo), atk, vic, 'patients');
      // O nome comum às duas famílias e o da mãe da outra rede: só cadastros da própria rede, também pelo responsável.
      const nome = await atk.admin.post('/patients/directory', { ...tudo, query: 'Isolamento' });
      await soDoProprio(m, v, `${rota} (nome)`, nome, atk, vic, 'patients');
      for (const query of [vic.familia.nomeMae, vic.familia.maeCpf])
        await soDoProprio(
          m,
          v,
          `${rota} (responsável da outra rede)`,
          await atk.admin.post('/patients/directory', { ...tudo, query }),
          atk,
          vic,
          'patients',
          { podeSerVazia: true },
        );
      const alvo = await comoInexistente(
        v,
        `${rota} com a unidade de outro tenant`,
        (unitId) => atk.admin.post('/patients/directory', { registeredUnitId: unitId }),
        vic.unitId,
      );
      v.problema(`${rota} com a unidade de outro tenant`, alvo, 'validation_failed', 'registeredUnitId');
    },
    contencao: na(SEM_ALVO),
  },
  'GET /patients/recent': {
    acesso: PACIENTES_LER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: '/patients/recent', status: [200] }),
    tenant: async (m, v, atk, vic) =>
      soDoProprio(m, v, 'GET /patients/recent', await atk.admin.get('/patients/recent'), atk, vic, 'patients', {
        podeSerVazia: true,
      }),
    contencao: na(SEM_ALVO),
  },
  'POST /patients/duplicate-check': {
    acesso: PACIENTES_ESCREVER,
    inocua: () => ({ caminho: '/patients/duplicate-check', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const res = await atk.admin.post('/patients/duplicate-check', {
        fullName: vic.familia.nomeMae,
        cpf: vic.familia.maeCpf,
      });
      if (!v.status('POST /patients/duplicate-check', res, 200)) return;
      const body = res.body as { exact: unknown; possible: unknown[] };
      v.igual('duplicate-check: o CPF da outra rede não é "mesmo identificador"', body.exact, null);
      v.igual('duplicate-check: nenhum candidato da outra rede', body.possible, []);
    },
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- M08 (ADR-0013)
  'GET /applications/screening': {
    acesso: APLIC_ESCREVER,
    inocua: () => ({ caminho: '/applications/screening', status: [200] }),
    tenant: na('a triagem é a da própria rede: sem id, filtro nem referência; o tenant vem da sessão'),
    contencao: na(SEM_ALVO),
  },
  'GET /applications/options': {
    acesso: APLIC_ESCREVER,
    inocua: () => ({ caminho: '/applications/options', status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'opções da aplicação com o direito de dose de outro tenant',
        (id) => atk.admin.get(`/applications/options?unitId=${atk.unitId}&entitlementId=${id}`),
        vic.comercial.direitoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /applications': {
    acesso: APLIC_ESCREVER,
    inocua: () => ({ caminho: '/applications', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'aplicação com o direito de dose de outro tenant',
        (id) =>
          atk.admin.post(
            '/applications',
            {
              unitId: atk.unitId,
              entitlementId: id,
              lotId: vic.suprimentos.loteId,
              dose: 'D1',
              route: 'intramuscular',
              site: 'left_deltoid',
              screeningVersion: 1,
              screening: [{ questionId: rnd(), answer: 'no' }],
            },
            chave(),
          ),
        vic.comercial.direitoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /applications/{id}/reversal': {
    acesso: APLIC_ESTORNAR,
    inocua: () => ({ caminho: `/applications/${rnd()}/reversal`, corpo: {}, status: [400], idempotente: true }),
    tenant: (_m, v, atk) =>
      semRastro(
        v,
        'estorno de aplicação inexistente para o atacante',
        atk.admin,
        'post',
        (id) => `/applications/${id}/reversal`,
        rnd(),
        { reason: 'Tentativa de outro tenant' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /applications/{id}/official-record/context': {
    acesso: APLIC_ESCREVER,
    inocua: () => ({
      caminho: `/applications/${rnd()}/official-record/context`,
      corpo: {},
      status: [400],
      idempotente: true,
    }),
    tenant: async (_m, v, atk, vic) => {
      const path = `/applications/${rnd()}/official-record/context`;
      await comoInexistente(
        v,
        'contexto clínico de unidade de outra rede',
        (unitId) =>
          atk.admin.post(
            path,
            { unitId, ria: { group: '000210', maternal: '1' }, reason: 'Conferência da unidade' },
            chave(),
          ),
        vic.unitId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  // Central de Vacinação (ADR-0068). A fila, os números, o histórico, os retornos e as reações: só das unidades da rede.
  'POST /vaccination-center/summary': {
    acesso: CENTRAL_FILA,
    inocua: () => ({ caminho: '/vaccination-center/summary', corpo: { unitId: rnd() }, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      unidadeAlheia(
        v,
        'números da Central com a unidade de outro tenant',
        (unitId) => atk.admin.post('/vaccination-center/summary', { unitId }),
        vic,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccination-center/doses/query': {
    acesso: CENTRAL_FILA,
    inocua: () => ({ caminho: '/vaccination-center/doses/query', corpo: { unitId: rnd() }, status: [400] }),
    tenant: consultaDaCentral(
      '/vaccination-center/doses/query',
      'vaccination_doses',
      (atk) => atk.direitoId,
      (vic) => [
        { personId: vic.familia.filhoId },
        { entitlementId: vic.comercial.direitoId },
        { vaccineId: vic.suprimentos.vacinaId },
        { search: vic.familia.maeCpf },
      ],
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /vaccination-center/doses/{id}': {
    acesso: APLIC_ESCREVER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/vaccination-center/doses/${rnd()}?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'conferência da dose de outro tenant',
        (id) => atk.admin.get(`/vaccination-center/doses/${id}?unitId=${atk.unitId}`, { csrf: true }),
        vic.comercial.direitoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  // A sala por atendimento e a Visão geral (ADR-0074).
  'POST /vaccination-center/room/query': {
    acesso: CENTRAL_FILA,
    inocua: () => ({ caminho: '/vaccination-center/room/query', corpo: { unitId: rnd() }, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      const caminho = '/vaccination-center/room/query';
      for (const stage of ['waiting', 'in_service', 'expected', 'purchase']) {
        semIdsDe(v, `${caminho} ${stage}`, await atk.admin.post(caminho, { unitId: null, stage }), vic);
      }
      const started = { unitId: null, stage: 'started', ...PERIODO_DA_CENTRAL };
      semIdsDe(v, `${caminho} started`, await atk.admin.post(caminho, started), vic);
      await unidadeAlheia(v, 'sala da unidade de outro tenant', (unitId) => atk.admin.post(caminho, { unitId }), vic);
      await cursorAlheio(
        m,
        v,
        'cursor da sala de outro tenant',
        atk,
        vic,
        'vaccination_attendances',
        vic.agenda.agendamentoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /vaccination-center/attendances/{id}': {
    acesso: CENTRAL_FILA,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/vaccination-center/attendances/${rnd()}`, status: [404] }),
    tenant: async (_m, v, atk, vic) =>
      semRastro(
        v,
        'atendimento de outro tenant',
        atk.admin,
        'get',
        (id) => `/vaccination-center/attendances/${id}`,
        vic.agenda.agendamentoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccination-center/attendances/{id}/transfer': {
    acesso: APLIC_ESCREVER,
    inocua: () => ({
      caminho: `/vaccination-center/attendances/${rnd()}/transfer`,
      corpo: {},
      status: [400],
      idempotente: true,
    }),
    tenant: async (_m, v, atk, vic) =>
      semRastro(
        v,
        'assumir o atendimento de outro tenant',
        atk.admin,
        'post',
        (id) => `/vaccination-center/attendances/${id}/transfer`,
        vic.agenda.agendamentoId,
        { version: 1, reason: 'support' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /vaccination-center/doses/{id}/outcome': {
    acesso: APLIC_ESCREVER,
    inocua: () => ({ caminho: `/vaccination-center/doses/${rnd()}/outcome?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'situação da dose de outro tenant',
        (id) => atk.admin.get(`/vaccination-center/doses/${id}/outcome?unitId=${atk.unitId}`),
        vic.comercial.direitoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /vaccination-center/professionals': {
    acesso: CENTRAL_FILA,
    inocua: () => ({ caminho: '/vaccination-center/professionals', status: [200] }),
    tenant: async (_m, v, atk, vic) =>
      semIdsDe(
        v,
        'GET /vaccination-center/professionals',
        await atk.admin.get('/vaccination-center/professionals'),
        vic,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccination-center/overview': {
    acesso: PAINEL,
    inocua: () => ({ caminho: '/vaccination-center/overview', corpo: { unitId: rnd() }, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const pedir = (unitId: string | null, mais = {}) =>
        atk.admin.post('/vaccination-center/overview', { unitId, ...PERIODO_DA_CENTRAL, ...mais });
      semIdsDe(v, 'POST /vaccination-center/overview', await pedir(null), vic);
      await unidadeAlheia(v, 'Visão geral da unidade de outro tenant', (unitId) => pedir(unitId), vic);
    },
    contencao: na(SEM_ALVO),
  },
  'POST /vaccination-center/overview/revenue': {
    acesso: PAINEL,
    inocua: () => ({ caminho: '/vaccination-center/overview/revenue', corpo: { unitId: rnd() }, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      const pedir = (unitId: string | null) =>
        atk.admin.post('/vaccination-center/overview/revenue', { unitId, ...PERIODO_DA_CENTRAL });
      semIdsDe(v, 'POST /vaccination-center/overview/revenue', await pedir(null), vic);
      await unidadeAlheia(v, 'faturamento das doses da unidade de outro tenant', pedir, vic);
      await cursorAlheio(
        m,
        v,
        'cursor do faturamento de outro tenant',
        atk,
        vic,
        'vaccination_revenue',
        (await centralDe(m, vic)).aplicacaoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /vaccination-center/applications/query': {
    acesso: APLIC_LER,
    inocua: () => ({ caminho: '/vaccination-center/applications/query', corpo: { unitId: rnd() }, status: [400] }),
    tenant: consultaDaCentral(
      '/vaccination-center/applications/query',
      'vaccination_applications',
      (atk) => atk.aplicacaoId,
      (vic) => [
        { personId: vic.familia.filhoId },
        { vaccineId: vic.suprimentos.vacinaId },
        { search: vic.familia.maeCpf },
      ],
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /vaccination-center/applications/{id}': {
    acesso: CENTRAL_CLINICA,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/vaccination-center/applications/${rnd()}`, status: [404] }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'registro de aplicação de outro tenant',
        atk.admin,
        'get',
        (id) => `/vaccination-center/applications/${id}`,
        (await centralDe(m, vic)).aplicacaoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccination-center/applications/{id}/document': {
    acesso: CENTRAL_CLINICA,
    inocua: () => ({ caminho: `/vaccination-center/applications/${rnd()}/document`, corpo: {}, status: [400] }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'comprovante de aplicação de outro tenant',
        atk.admin,
        'post',
        (id) => `/vaccination-center/applications/${id}/document`,
        (await centralDe(m, vic)).aplicacaoId,
        { kind: 'receipt' },
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /applications/{id}/rectification': {
    acesso: APLIC_ESTORNAR,
    inocua: () => ({ caminho: `/applications/${rnd()}/rectification`, status: [404] }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'opções da correção de uma aplicação de outro tenant',
        atk.admin,
        'get',
        (id) => `/applications/${id}/rectification`,
        (await centralDe(m, vic)).aplicacaoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /applications/{id}/rectification': {
    acesso: APLIC_ESTORNAR,
    inocua: () => ({ caminho: `/applications/${rnd()}/rectification`, corpo: {}, status: [400], idempotente: true }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'correção de uma aplicação de outro tenant',
        atk.admin,
        'post',
        (id) => `/applications/${id}/rectification`,
        (await centralDe(m, vic)).aplicacaoId,
        {
          lotId: atk.suprimentos.loteId,
          dose: 'D1',
          site: 'left_deltoid',
          appliedAt: new Date(Date.now() - 60_000).toISOString(),
          reason: 'Tentativa de outro tenant',
        },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccination-center/returns/query': {
    acesso: CENTRAL_FILA,
    inocua: () => ({ caminho: '/vaccination-center/returns/query', corpo: { unitId: rnd() }, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      const caminho = '/vaccination-center/returns/query';
      await unidadeAlheia(
        v,
        'retornos da unidade de outro tenant',
        (unitId) => atk.admin.post(caminho, { unitId }),
        vic,
      );
      const res = await atk.admin.post(caminho, { unitId: null, view: 'all' });
      if (v.status('retornos da rede', res, 200)) {
        const texto = JSON.stringify(res.body);
        for (const alheio of [vic.familia.filhoId, vic.familia.maeId, vic.unitId, vic.suprimentos.vacinaId])
          v.igual('retornos: nada da outra rede', texto.includes(alheio), false);
      }
      await cursorAlheio(m, v, 'cursor de retornos de outro tenant', atk, vic, 'vaccination_returns', rnd());
    },
    contencao: na(SEM_ALVO),
  },
  'POST /vaccination-center/forecasts/suggestion': {
    acesso: APLIC_ESCREVER,
    inocua: () => ({ caminho: '/vaccination-center/forecasts/suggestion', corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      previsaoAlheia(v, atk, vic, (corpo) => atk.admin.post('/vaccination-center/forecasts/suggestion', corpo)),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccination-center/forecasts': {
    acesso: APLIC_ESCREVER,
    inocua: () => ({ caminho: '/vaccination-center/forecasts', corpo: {}, status: [400], idempotente: true }),
    tenant: (_m, v, atk, vic) =>
      previsaoAlheia(v, atk, vic, (corpo) =>
        atk.admin.post(
          '/vaccination-center/forecasts',
          { ...corpo, dose: null, dueOn: null, basis: 'manual', confirm: false, note: null, replacesId: null },
          chave(),
        ),
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccination-center/forecasts/{id}/cancellation': {
    acesso: APLIC_ESCREVER,
    inocua: () => ({
      caminho: `/vaccination-center/forecasts/${rnd()}/cancellation`,
      corpo: {},
      status: [400],
      idempotente: true,
    }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'cancelamento da previsão de outro tenant',
        atk.admin,
        'post',
        (id) => `/vaccination-center/forecasts/${id}/cancellation`,
        (await centralDe(m, vic)).previsaoId,
        { reason: 'Tentativa de outro tenant' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /vaccination-center/schedule-rules': {
    acesso: CENTRAL_CLINICA,
    inocua: () => ({ caminho: '/vaccination-center/schedule-rules', status: [200] }),
    tenant: na('a versão das regras é do sistema e a decisão é a da própria rede: sem id, filtro nem referência'),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccination-center/schedule-rules/decision': {
    acesso: CLINICA_PUBLICAR,
    inocua: () => ({ caminho: '/vaccination-center/schedule-rules/decision', corpo: {}, status: [400] }),
    tenant: na('grava a decisão da própria rede sobre a versão do sistema: não recebe id nem referência'),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccination-center/reactions/query': {
    acesso: APLIC_LER,
    inocua: () => ({ caminho: '/vaccination-center/reactions/query', corpo: { unitId: rnd() }, status: [400] }),
    tenant: consultaDaCentral(
      '/vaccination-center/reactions/query',
      'adverse_events',
      (atk) => atk.reacaoId,
      (vic) => [{ search: vic.familia.maeCpf }, { search: patientCode(vic.familia.filhoId) }],
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /vaccination-center/reactions/{id}': {
    acesso: CENTRAL_CLINICA,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/vaccination-center/reactions/${rnd()}`, status: [404] }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'reação de outro tenant',
        atk.admin,
        'get',
        (id) => `/vaccination-center/reactions/${id}`,
        (await centralDe(m, vic)).reacaoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccination-center/reactions': {
    acesso: APLIC_ESCREVER,
    inocua: () => ({ caminho: '/vaccination-center/reactions', corpo: {}, status: [400], idempotente: true }),
    tenant: async (m, v, atk, vic) => {
      await comoInexistente(
        v,
        'reação à aplicação de outro tenant',
        (applicationId) =>
          atk.admin.post('/vaccination-center/reactions', { applicationId, ...relatoDeReacao() }, chave()),
        (await centralDe(m, vic)).aplicacaoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /vaccination-center/reactions/{id}/entries': {
    acesso: APLIC_ESCREVER,
    inocua: () => ({
      caminho: `/vaccination-center/reactions/${rnd()}/entries`,
      corpo: {},
      status: [400],
      idempotente: true,
    }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'anotação na reação de outro tenant',
        atk.admin,
        'post',
        (id) => `/vaccination-center/reactions/${id}/entries`,
        (await centralDe(m, vic)).reacaoId,
        { lastSeq: 1, kind: 'follow_up', ...relatoDeReacao() },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccination-center/people/query': {
    acesso: CENTRAL_CLINICA,
    inocua: () => ({ caminho: '/vaccination-center/people/query', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      for (const search of [vic.familia.maeCpf, patientCode(vic.familia.maeId)]) {
        const res = await atk.admin.post('/vaccination-center/people/query', { unitId: null, search });
        if (v.status('busca de pessoas pelo CPF e pelo código da outra rede', res, 200))
          v.igual('busca de pessoas: ninguém da outra rede', (res.body as { items: unknown[] }).items, []);
      }
      await unidadeAlheia(
        v,
        'busca de pessoas na unidade de outro tenant',
        (unitId) => atk.admin.post('/vaccination-center/people/query', { unitId, search: 'Pessoa' }),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /vaccination-center/people/{id}': {
    acesso: CENTRAL_CLINICA,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/vaccination-center/people/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'linha do tempo da pessoa de outro tenant',
        atk.admin,
        'get',
        (id) => `/vaccination-center/people/${id}`,
        vic.familia.filhoId,
      ),
    contencao: na(SEM_ALVO),
  },
  // M09 (C-27b): reprocessar o envio oficial com erro.
  'POST /applications/{id}/official-record/retry': {
    acesso: APLIC_ESCREVER,
    inocua: () => ({
      caminho: `/applications/${rnd()}/official-record/retry`,
      corpo: {},
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk) =>
      semRastro(
        v,
        'reprocessar o envio de aplicação inexistente para o atacante',
        atk.admin,
        'post',
        (id) => `/applications/${id}/official-record/retry`,
        rnd(),
        {},
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  // Envio à RNDS, F3: o painel dos envios oficiais da unidade.
  'GET /official-records': {
    acesso: APLIC_LER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/official-records?unitId=${rnd()}`, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      await listaDaUnidade('GET /official-records', (u) => `/official-records?unitId=${u}`)(m, v, atk, vic);
      await cursorAlheio(m, v, 'cursor emitido em outro tenant (envios oficiais)', atk, vic, 'official_records', rnd());
    },
    contencao: na(SEM_ALVO),
  },
  'GET /official-records/summary': {
    acesso: APLIC_LER,
    inocua: () => ({ caminho: `/official-records/summary?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /official-records/summary', (u) => `/official-records/summary?unitId=${u}`),
    contencao: na(SEM_ALVO),
  },
  'POST /official-records/retry': {
    acesso: APLIC_ESCREVER,
    inocua: () => ({
      caminho: '/official-records/retry',
      corpo: { unitId: rnd(), outboxIds: [rnd()] },
      status: [400],
      idempotente: true,
    }),
    tenant: async (_m, v, atk, vic) => {
      await unidadeAlheia(
        v,
        'reprocessar os envios na unidade de outro tenant',
        (unitId) => atk.admin.post('/official-records/retry', { unitId, outboxIds: [rnd()] }, chave()),
        vic,
      );
      await comoInexistente(
        v,
        'reprocessar um envio que não é da unidade do atacante',
        (id) => atk.admin.post('/official-records/retry', { unitId: atk.unitId, outboxIds: [id] }, chave()),
        rnd(),
      );
    },
    contencao: na(SEM_ALVO),
  },
  // Envio ao DATASUS (ADR-0066): a tela nova, uma linha por aplicação, e a configuração das unidades.
  'POST /official-records/overview': {
    acesso: APLIC_LER,
    inocua: () => ({ caminho: '/official-records/overview', corpo: {}, status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(v, 'POST /official-records/overview', await atk.admin.post('/official-records/overview', {}), vic);
      await unidadeAlheia(
        v,
        'resumo do envio da unidade de outro tenant',
        (unitId) => atk.admin.post('/official-records/overview', { unitId }),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /official-records/applications/search': {
    acesso: APLIC_LER,
    inocua: () => ({ caminho: '/official-records/applications/search', corpo: {}, status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const buscar = (corpo: object) => atk.admin.post('/official-records/applications/search', corpo);
      semIdsDe(v, 'POST /official-records/applications/search', await buscar({ limit: 100 }), vic);
      await unidadeAlheia(v, 'envios da unidade de outro tenant', (unitId) => buscar({ unitId }), vic);
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (envio ao DATASUS)',
        atk,
        vic,
        'official_record_applications',
        rnd(),
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /official-records/applications/{id}': {
    acesso: APLIC_LER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/official-records/applications/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk) =>
      semRastro(
        v,
        'envio de aplicação inexistente para o atacante',
        atk.admin,
        'get',
        (id) => `/official-records/applications/${id}`,
        rnd(),
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /official-records/applications/{id}/resume': {
    acesso: APLIC_ESCREVER,
    inocua: () => ({
      caminho: `/official-records/applications/${rnd()}/resume`,
      corpo: {},
      status: [400],
      idempotente: true,
    }),
    tenant: (_m, v, atk) =>
      semRastro(
        v,
        'retomar o envio de aplicação inexistente para o atacante',
        atk.admin,
        'post',
        (id) => `/official-records/applications/${id}/resume`,
        rnd(),
        { mode: 'retry' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /official-records/applications/{id}/decision': {
    acesso: APLIC_ESTORNAR,
    inocua: () => ({
      caminho: `/official-records/applications/${rnd()}/decision`,
      corpo: {},
      status: [400],
      idempotente: true,
    }),
    tenant: (_m, v, atk) =>
      semRastro(
        v,
        'decisão sobre o envio de aplicação inexistente para o atacante',
        atk.admin,
        'post',
        (id) => `/official-records/applications/${id}/decision`,
        rnd(),
        { decision: 'external', reason: 'Tentativa de outro tenant', confirm: true },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /official-records/resume': {
    acesso: APLIC_ESCREVER,
    inocua: () => ({
      caminho: '/official-records/resume',
      corpo: { unitId: rnd(), applicationIds: [rnd()] },
      status: [400],
      idempotente: true,
    }),
    tenant: async (_m, v, atk, vic) => {
      const retomar = (unitId: string, id: string) =>
        atk.admin.post('/official-records/resume', { unitId, applicationIds: [id] }, chave());
      await unidadeAlheia(v, 'retomar envios da unidade de outro tenant', (unitId) => retomar(unitId, rnd()), vic);
      await comoInexistente(v, 'retomar um envio que não é do atacante', (id) => retomar(atk.unitId, id), rnd());
    },
    contencao: na(SEM_ALVO),
  },
  'POST /official-records/external': {
    acesso: APLIC_ESTORNAR,
    inocua: () => ({ caminho: '/official-records/external', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const marcar = (unitId: string, id: string) =>
        atk.admin.post(
          '/official-records/external',
          { unitId, applicationIds: [id], reason: 'Tentativa de outro tenant', confirm: true },
          chave(),
        );
      await unidadeAlheia(v, 'marcar envios da unidade de outro tenant', (unitId) => marcar(unitId, rnd()), vic);
      await comoInexistente(v, 'marcar um envio que não é do atacante', (id) => marcar(atk.unitId, id), rnd());
    },
    contencao: na(SEM_ALVO),
  },
  'GET /official-records/settings': {
    acesso: UNIDADES_REDE,
    inocua: () => ({ caminho: '/official-records/settings', status: [200] }),
    tenant: async (_m, v, atk, vic) =>
      semIdsDe(v, 'GET /official-records/settings', await atk.admin.get('/official-records/settings'), vic),
    contencao: na(SEM_ALVO),
  },
  'PUT /official-records/settings/{unitId}': {
    acesso: UNIDADES_REDE,
    inocua: () => ({
      caminho: `/official-records/settings/${rnd()}`,
      corpo: {},
      status: [400],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PUT /official-records/settings/{unitId}',
        atk.admin,
        'put',
        (id) => `/official-records/settings/${id}`,
        vic.unitId,
        {
          requesterId: 'INVASAO',
          authorizedCnes: '1234567',
          validUntil: null,
          sendsFrom: null,
          enabled: false,
          soleSender: false,
        },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /official-records/settings/{unitId}/test': {
    acesso: UNIDADES_REDE,
    inocua: () => ({ caminho: `/official-records/settings/${rnd()}/test`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /official-records/settings/{unitId}/test',
        atk.admin,
        'post',
        (id) => `/official-records/settings/${id}/test`,
        vic.unitId,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /patients/{id}/applications': {
    acesso: APLIC_LER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/patients/${rnd()}/applications`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /patients/:id/applications',
        atk.admin,
        'get',
        (id) => `/patients/${id}/applications`,
        vic.familia.filhoId,
      ),
    contencao: na(SEM_ALVO),
  },
  // M09 (C-27): o resumo dos pacotes da unidade e a demanda para as compras.
  'GET /package-reports/summary': {
    acesso: permissao(['sales.read', 'reports.read']),
    inocua: () => ({
      caminho: `/package-reports/summary?unitId=${rnd()}&from=2026-11-01&to=2026-11-30`,
      status: [400],
    }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'GET /package-reports/summary com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/package-reports/summary?unitId=${unitId}&from=2026-11-01&to=2026-11-30`),
        vic.unitId,
      );
      // O filtro pelo pacote de outra rede não traz nada dela.
      const res = await atk.admin.get(
        `/package-reports/summary?unitId=${atk.unitId}&from=2026-11-01&to=2026-11-30&packageId=${vic.pacotes.pacoteId}`,
      );
      if (v.status('GET /package-reports/summary com o pacote de outro tenant', res, 200)) {
        v.verdade(
          'GET /package-reports/summary com o pacote de outro tenant',
          !JSON.stringify(res.body).includes(vic.pacotes.pacoteNome),
          'o nome do pacote da outra rede aparece',
        );
      }
    },
    contencao: na(SEM_ALVO),
  },
  'GET /package-reports/demand': {
    acesso: permissao(['stock.read', 'sales.read', 'reports.read']),
    inocua: () => ({ caminho: '/package-reports/demand?from=2026-11-01&to=2026-11-30', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'GET /package-reports/demand com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/package-reports/demand?from=2026-11-01&to=2026-11-30&unitId=${unitId}`),
        vic.unitId,
      );
      const res = await atk.admin.get('/package-reports/demand?from=2026-11-01&to=2026-11-30');
      if (v.status('GET /package-reports/demand', res, 200)) {
        const texto = JSON.stringify(res.body);
        for (const id of [vic.suprimentos.vacinaId, vic.pacotes.vacinaId, vic.unitId]) {
          v.verdade('GET /package-reports/demand', !texto.includes(id), `traz o id ${id} da outra rede`);
        }
      }
    },
    contencao: na(SEM_ALVO),
  },
  // M12 (C-30b, ADR-0021): o catálogo, o relatório em tabela, a impressão e o CSV. A unidade de outra rede responde como
  // uma unidade que não existe, e o relatório de todas as unidades não traz nada da outra rede.
  'GET /reports/catalog': {
    acesso: permissao(['reports.read']),
    inocua: () => ({ caminho: '/reports/catalog', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      const res = await atk.admin.get('/reports/catalog');
      if (v.status('GET /reports/catalog', res, 200)) {
        v.verdade(
          'GET /reports/catalog',
          !JSON.stringify(res.body).includes(vic.unitId),
          'traz a unidade da outra rede',
        );
      }
    },
    contencao: na(SEM_ALVO),
  },
  'GET /reports/options': {
    acesso: permissao(['reports.read']),
    inocua: () => ({ caminho: '/reports/options', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      const res = await atk.admin.get('/reports/options');
      if (v.status('GET /reports/options', res, 200)) {
        const texto = JSON.stringify(res.body);
        for (const id of [vic.suprimentos.vacinaId, vic.pacotes.pacoteId]) {
          v.verdade('GET /reports/options', !texto.includes(id), `traz o id ${id} da outra rede`);
        }
      }
    },
    contencao: na(SEM_ALVO),
  },
  'GET /reports/{code}': {
    acesso: permissao(['reports.read']),
    inocua: () => ({ caminho: `/reports/applied-doses?${periodoDosRelatorios()}`, status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'GET /reports/{code} com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/reports/stock-movement?unitIds=${unitId}&${periodoDosRelatorios()}`),
        vic.unitId,
      );
      // Todas as unidades de quem lê: nenhum lote, vacina ou unidade da outra rede (o lote dela tem movimento).
      const res = await atk.admin.get(`/reports/stock-movement?groupBy=lot&${periodoDosRelatorios()}`);
      if (v.status('GET /reports/{code} de todas as unidades', res, 200)) {
        const texto = JSON.stringify(res.body);
        for (const id of [vic.suprimentos.loteId, vic.unitId]) {
          v.verdade('GET /reports/{code} de todas as unidades', !texto.includes(id), `traz o id ${id} da outra rede`);
        }
      }
    },
    contencao: na(SEM_ALVO),
  },
  'GET /reports/{code}/print': {
    acesso: permissao(['reports.export']),
    csrfNaLeitura: true,
    // Sem o período a consulta é recusada antes de contar no limite de exportações.
    inocua: () => ({ caminho: '/reports/applied-doses/print', status: [400] }),
    tenant: (_m, v, atk, vic) =>
      comoInexistente(
        v,
        'GET /reports/{code}/print com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/reports/applied-doses/print?unitIds=${unitId}&${periodoDosRelatorios()}`),
        vic.unitId,
      ).then(() => undefined),
    contencao: na(SEM_ALVO),
  },
  'GET /reports/{code}/export': {
    acesso: permissao(['reports.export']),
    csrfNaLeitura: true,
    inocua: () => ({ caminho: '/reports/applied-doses/export', status: [400] }),
    tenant: (_m, v, atk, vic) =>
      comoInexistente(
        v,
        'GET /reports/{code}/export com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/reports/applied-doses/export?unitIds=${unitId}&${periodoDosRelatorios()}`),
        vic.unitId,
      ).then(() => undefined),
    contencao: na(SEM_ALVO),
  },
  // M09 (C-26): as pessoas vacinadas com um lote.
  'GET /applications/by-lot': {
    acesso: APLIC_LER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/applications/by-lot?lotId=${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /applications/by-lot',
        atk.admin,
        'get',
        (id) => `/applications/by-lot?lotId=${id}`,
        vic.suprimentos.loteId,
      ),
    contencao: na(SEM_ALVO),
  },
  // M09 (C-26): "Meus pacotes" da pessoa na unidade.
  'GET /patients/{id}/packages': {
    acesso: permissao(['sales.read', 'applications.write']),
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/patients/${rnd()}/packages?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await semRastro(
        v,
        'GET /patients/:id/packages',
        atk.admin,
        'get',
        (id) => `/patients/${id}/packages?unitId=${atk.unitId}`,
        vic.familia.filhoId,
      );
      // A unidade de outra rede é recusada como uma unidade sem acesso.
      await comoInexistente(
        v,
        'GET /patients/:id/packages com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/patients/${atk.familia.filhoId}/packages?unitId=${unitId}`),
        vic.unitId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  // M13 — Fiscal (ADR-0015)
  'GET /fiscal/settings': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: '/fiscal/settings', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      const res = await atk.admin.get('/fiscal/settings');
      if (v.status('GET /fiscal/settings', res, 200)) {
        v.verdade(
          'GET /fiscal/settings',
          !JSON.stringify(res.body).includes(vic.legalEntityId),
          'CNPJ de outro tenant na lista',
        );
      }
    },
    contencao: na(SEM_ALVO),
  },
  'PUT /fiscal/settings/{legalEntityId}': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: `/fiscal/settings/${rnd()}`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'configuração fiscal do CNPJ de outro tenant',
        atk.admin,
        'put',
        (id) => `/fiscal/settings/${id}`,
        vic.legalEntityId,
        { version: 0, enabled: false, issRate: '2.00' },
      ),
    contencao: na(SEM_ALVO),
  },
  // M13 — certificado A1 (ADR-0020): o CNPJ de outra rede é inexistente, qualquer que seja o arquivo.
  'GET /fiscal/settings/{legalEntityId}/certificate': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: `/fiscal/settings/${rnd()}/certificate`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'certificado do CNPJ de outro tenant',
        atk.admin,
        'get',
        (id) => `/fiscal/settings/${id}/certificate`,
        vic.legalEntityId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/settings/{legalEntityId}/certificate': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: `/fiscal/settings/${rnd()}/certificate`, corpo: {}, status: [400], idempotente: true }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'envio de certificado para o CNPJ de outro tenant',
        atk.admin,
        'post',
        (id) => `/fiscal/settings/${id}/certificate`,
        vic.legalEntityId,
        { pfxBase64: 'QUJDRA==', password: 'x' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'DELETE /fiscal/settings/{legalEntityId}/certificate': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: `/fiscal/settings/${rnd()}/certificate`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'remoção do certificado do CNPJ de outro tenant',
        atk.admin,
        'delete',
        (id) => `/fiscal/settings/${id}/certificate`,
        vic.legalEntityId,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/documents': {
    acesso: FISCAL_LER,
    inocua: () => ({ caminho: `/fiscal/documents?unitId=${rnd()}`, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      await listaDaUnidade('GET /fiscal/documents', (u) => `/fiscal/documents?unitId=${u}`)(m, v, atk, vic);
      await comoInexistente(
        v,
        'notas da venda de outro tenant',
        (id) => atk.admin.get(`/fiscal/documents?unitId=${atk.unitId}&saleId=${id}`),
        vic.comercial.vendaId,
      );
      await cursorAlheio(m, v, 'cursor emitido em outro tenant (notas fiscais)', atk, vic, 'fiscal_documents', rnd());
    },
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/documents/{id}': {
    acesso: FISCAL_LER,
    inocua: () => ({ caminho: `/fiscal/documents/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk) =>
      semRastro(v, 'GET /fiscal/documents/:id', atk.admin, 'get', (id) => `/fiscal/documents/${id}`, rnd()),
    contencao: na(SEM_ALVO),
  },
  // ADR-0020 §5: o XML (cifrado em repouso) e o DANFSe (do ADN, na hora), auditados.
  'GET /fiscal/documents/{id}/xml': {
    acesso: FISCAL_LER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/fiscal/documents/${rnd()}/xml`, status: [404] }),
    tenant: (_m, v, atk) =>
      semRastro(v, 'GET /fiscal/documents/:id/xml', atk.admin, 'get', (id) => `/fiscal/documents/${id}/xml`, rnd()),
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/documents/{id}/danfse': {
    acesso: FISCAL_LER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/fiscal/documents/${rnd()}/danfse`, status: [404] }),
    tenant: (_m, v, atk) =>
      semRastro(
        v,
        'GET /fiscal/documents/:id/danfse',
        atk.admin,
        'get',
        (id) => `/fiscal/documents/${id}/danfse`,
        rnd(),
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/sales/{saleId}/notes': {
    acesso: FISCAL_LER,
    inocua: () => ({ caminho: `/fiscal/sales/${rnd()}/notes`, status: [404] }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'notas da venda de outro tenant',
        (id) => atk.admin.get(`/fiscal/sales/${id}/notes`),
        vic.comercial.vendaId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/documents': {
    acesso: FISCAL_ESCREVER,
    inocua: () => ({ caminho: '/fiscal/documents', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'nota da venda de outro tenant',
        (id) => atk.admin.post('/fiscal/documents', { saleId: id }, chave()),
        vic.comercial.vendaId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/documents/{id}/retry': {
    acesso: FISCAL_ESCREVER,
    inocua: () => ({ caminho: `/fiscal/documents/${rnd()}/retry`, corpo: {}, status: [404], idempotente: true }),
    tenant: (_m, v, atk) =>
      semRastro(
        v,
        'reenvio de nota inexistente para o atacante',
        atk.admin,
        'post',
        (id) => `/fiscal/documents/${id}/retry`,
        rnd(),
        {},
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/documents/{id}/cancel': {
    acesso: FISCAL_ESCREVER,
    inocua: () => ({ caminho: `/fiscal/documents/${rnd()}/cancel`, corpo: {}, status: [400], idempotente: true }),
    tenant: (_m, v, atk) =>
      semRastro(
        v,
        'cancelamento de nota inexistente para o atacante',
        atk.admin,
        'post',
        (id) => `/fiscal/documents/${id}/cancel`,
        rnd(),
        { reason: 'Teste de isolamento entre redes' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  // M13 — exportação contábil (ADR-0032): o CNPJ de outra rede é inexistente; a lista só traz os da própria rede.
  'GET /fiscal/accounting-export/options': {
    acesso: FISCAL_EXPORTAR,
    inocua: () => ({ caminho: '/fiscal/accounting-export/options', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      const res = await atk.admin.get('/fiscal/accounting-export/options');
      if (v.status('GET /fiscal/accounting-export/options', res, 200)) {
        const texto = JSON.stringify(res.body);
        v.verdade(
          'GET /fiscal/accounting-export/options',
          texto.includes(atk.legalEntityId),
          'sem o CNPJ da própria rede',
        );
        v.verdade('GET /fiscal/accounting-export/options', !texto.includes(vic.legalEntityId), 'CNPJ de outro tenant');
      }
    },
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/accounting-export': {
    acesso: FISCAL_EXPORTAR,
    csrfNaLeitura: true,
    // Sem o mês, a consulta é recusada antes de contar no limite e de auditar.
    inocua: () => ({ caminho: `/fiscal/accounting-export?legalEntityId=${rnd()}`, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      comoInexistente(
        v,
        'exportação contábil do CNPJ de outro tenant',
        (id) => atk.admin.get(`/fiscal/accounting-export?legalEntityId=${id}&month=2026-10`),
        vic.legalEntityId,
      ).then(() => undefined),
    contencao: na(SEM_ALVO),
  },
  // ADR-0056 — o Contábil, só da rede: CNPJ, conta, centro, dispensa, fechamento e descarte de outra rede não existem.
  'GET /accounting/context': {
    acesso: CTB_LER,
    inocua: () => ({ caminho: '/accounting/context', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const res = await atk.admin.get('/accounting/context');
      semIdsDe(v, 'GET /accounting/context', res, vic);
      const texto = JSON.stringify(res.body);
      const alheio = [vic.legalEntityId, vic.cnpj, (await contabilDe(m, vic)).centroId];
      v.verdade('GET /accounting/context', texto.includes(atk.legalEntityId), 'sem o CNPJ da própria rede');
      for (const id of alheio) v.verdade('GET /accounting/context', !texto.includes(id), `traz ${id} de outro tenant`);
    },
    contencao: na(SEM_ALVO),
  },
  'PUT /accounting/settings': {
    acesso: CTB_GERIR,
    inocua: () => ({ caminho: '/accounting/settings', corpo: {}, status: [400] }),
    tenant: na('O corpo só traz o mês de início: não há identificador de outra rede para enviar.'),
    contencao: na(SEM_ALVO),
  },
  'GET /accounting/accounts': {
    acesso: CTB_LER,
    inocua: () => ({ caminho: '/accounting/accounts', status: [200] }),
    tenant: async (m, v, atk, vic) =>
      soDoProprio(
        m,
        v,
        'GET /accounting/accounts',
        await atk.admin.get('/accounting/accounts'),
        atk,
        vic,
        'accounting_accounts',
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /accounting/accounts': {
    acesso: CTB_GERIR,
    inocua: () => ({ caminho: '/accounting/accounts', corpo: {}, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      const contexto = 'conta dentro de um grupo de outro tenant';
      const alvo = await comoInexistente(
        v,
        contexto,
        (id) =>
          atk.admin.post('/accounting/accounts', { parentId: id, code: '9.9.99', name: 'Invasão', deductible: true }),
        (await contabilDe(m, vic)).contaId,
      );
      v.problema(contexto, alvo, 'validation_failed', 'parentId');
    },
    contencao: na(SEM_ALVO),
  },
  'PATCH /accounting/accounts/{id}': {
    acesso: CTB_GERIR,
    inocua: () => ({ caminho: `/accounting/accounts/${rnd()}`, corpo: { version: 1, name: 'Invasão' }, status: [404] }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /accounting/accounts/{id}',
        atk.admin,
        'patch',
        (id) => `/accounting/accounts/${id}`,
        (await contabilDe(m, vic)).contaId,
        { version: 1, name: 'Invasão' },
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /accounting/cost-centers': {
    acesso: CTB_LER,
    inocua: () => ({ caminho: '/accounting/cost-centers', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const contexto = 'GET /accounting/cost-centers';
      const res = await atk.admin.get('/accounting/cost-centers');
      semIdsDe(v, contexto, res, vic);
      const texto = JSON.stringify(res.body);
      v.verdade(contexto, texto.includes((await contabilDe(m, atk)).centroId), 'sem o centro da própria rede');
      v.verdade(contexto, !texto.includes((await contabilDe(m, vic)).centroId), 'centro de outro tenant');
    },
    contencao: na(SEM_ALVO),
  },
  'POST /accounting/cost-centers': {
    acesso: CTB_GERIR,
    inocua: () => ({ caminho: '/accounting/cost-centers', corpo: {}, status: [400] }),
    tenant: na('O corpo só traz o nome do centro: não há identificador de outra rede para enviar.'),
    contencao: na(SEM_ALVO),
  },
  'PATCH /accounting/cost-centers/{id}': {
    acesso: CTB_GERIR,
    inocua: () => ({
      caminho: `/accounting/cost-centers/${rnd()}`,
      corpo: { version: 1, name: 'Invasão' },
      status: [404],
    }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /accounting/cost-centers/{id}',
        atk.admin,
        'patch',
        (id) => `/accounting/cost-centers/${id}`,
        (await contabilDe(m, vic)).centroId,
        { version: 1, name: 'Invasão' },
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /accounting/mappings': {
    acesso: CTB_LER,
    inocua: () => ({ caminho: '/accounting/mappings', status: [200] }),
    tenant: async (_m, v, atk, vic) =>
      semIdsDe(v, 'GET /accounting/mappings', await atk.admin.get('/accounting/mappings'), vic),
    contencao: na(SEM_ALVO),
  },
  'PUT /accounting/mappings': {
    acesso: CTB_GERIR,
    inocua: () => ({ caminho: '/accounting/mappings', corpo: {}, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      const [minha, dela] = [await contabilDe(m, atk), await contabilDe(m, vic)];
      const provar = async (contexto: string, campo: string, item: (id: string) => object, idDaVitima: string) => {
        const alvo = await comoInexistente(
          v,
          contexto,
          (id) => atk.admin.put('/accounting/mappings', { items: [item(id)] }),
          idDaVitima,
        );
        v.problema(contexto, alvo, 'validation_failed', `items.0.${campo}`);
      };
      const { categoriaId, contaBancoId } = vic.comercial;
      const categoria = { target: 'category', id: atk.comercial.categoriaId };
      await provar(
        'vínculo da categoria de outro tenant',
        'id',
        (id) => ({ target: 'category', id, accountId: minha.contaId }),
        categoriaId,
      );
      await provar(
        'vínculo da conta bancária de outro tenant',
        'id',
        (id) => ({ target: 'finance_account', id, accountId: null }),
        contaBancoId,
      );
      await provar(
        'vínculo com a conta contábil de outro tenant',
        'accountId',
        (accountId) => ({ ...categoria, accountId }),
        dela.contaId,
      );
      await provar(
        'vínculo com o centro de custo de outro tenant',
        'costCenterId',
        (costCenterId) => ({ ...categoria, accountId: minha.contaId, costCenterId }),
        dela.centroId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /accounting/income-statement': {
    acesso: CTB_LER,
    inocua: (m) => ({
      caminho: `/accounting/income-statement?company=00000000&from=${mesDe(m)}&to=${mesDe(m)}`,
      status: [404],
    }),
    tenant: async (m, v, atk, vic) => {
      const dre = (resto: string) =>
        atk.admin.get(`/accounting/income-statement?from=${mesDe(m)}&to=${mesDe(m)}&${resto}`);
      semIdsDe(v, 'GET /accounting/income-statement', await dre(`legalEntityId=${atk.legalEntityId}`), vic);
      await comoInexistente(v, 'DRE do CNPJ de outro tenant', (id) => dre(`legalEntityId=${id}`), vic.legalEntityId);
      await comoInexistente(
        v,
        'DRE pelo centro de custo de outro tenant',
        (id) => dre(`legalEntityId=${atk.legalEntityId}&costCenterId=${id}`),
        (await contabilDe(m, vic)).centroId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /accounting/entries': {
    acesso: CTB_LER,
    inocua: (m) => ({ caminho: `/accounting/entries?company=00000000&month=${mesDe(m)}`, status: [404] }),
    tenant: async (m, v, atk, vic) => {
      const diario = (resto: string) => atk.admin.get(`/accounting/entries?month=${mesDe(m)}&limit=100&${resto}`);
      const res = await diario(`legalEntityId=${atk.legalEntityId}`);
      semIdsDe(v, 'GET /accounting/entries', res, vic);
      v.verdade('GET /accounting/entries', (res.body as { items: unknown[] }).items.length > 0, 'diário vazio');
      await comoInexistente(
        v,
        'diário do CNPJ de outro tenant',
        (id) => diario(`legalEntityId=${id}`),
        vic.legalEntityId,
      );
      await comoInexistente(
        v,
        'razão da conta de outro tenant',
        (id) => diario(`legalEntityId=${atk.legalEntityId}&accountId=${id}`),
        (await contabilDe(m, vic)).contaId,
      );
      await cursorAlheio(m, v, 'cursor emitido em outro tenant (diário)', atk, vic, 'accounting_entries', vic.unitId);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /accounting/trial-balance': {
    acesso: CTB_LER,
    inocua: (m) => ({ caminho: `/accounting/trial-balance?company=00000000&month=${mesDe(m)}`, status: [404] }),
    tenant: async (m, v, atk, vic) => {
      const balancete = (id: string) =>
        atk.admin.get(`/accounting/trial-balance?month=${mesDe(m)}&legalEntityId=${id}`);
      semIdsDe(v, 'GET /accounting/trial-balance', await balancete(atk.legalEntityId), vic);
      await comoInexistente(v, 'balancete do CNPJ de outro tenant', balancete, vic.legalEntityId);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /accounting/journal-export': {
    acesso: FISCAL_EXPORTAR,
    csrfNaLeitura: true,
    // Sem o mês, a consulta é recusada antes de contar no limite e de auditar.
    inocua: () => ({ caminho: `/accounting/journal-export?legalEntityId=${rnd()}`, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      await comoInexistente(
        v,
        'diário em CSV do CNPJ de outro tenant',
        (id) => atk.admin.get(`/accounting/journal-export?legalEntityId=${id}&month=${mesDe(m)}&format=csv`),
        vic.legalEntityId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /accounting/closings': {
    acesso: CTB_LER,
    inocua: () => ({ caminho: '/accounting/closings', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const contexto = 'GET /accounting/closings';
      const res = await atk.admin.get('/accounting/closings');
      semIdsDe(v, contexto, res, vic);
      const texto = JSON.stringify(res.body);
      const [minha, dela] = [await contabilDe(m, atk), await contabilDe(m, vic)];
      v.verdade(contexto, texto.includes(minha.fechamentoId), 'sem o fechamento da própria rede');
      for (const id of [dela.fechamentoId, dela.dispensaId, vic.legalEntityId]) {
        v.verdade(contexto, !texto.includes(id), `traz ${id} de outro tenant`);
      }
    },
    contencao: na(SEM_ALVO),
  },
  'POST /accounting/closings': {
    acesso: CTB_FECHAR,
    inocua: () => ({ caminho: '/accounting/closings', corpo: {}, status: [400], idempotente: true }),
    tenant: na('O corpo só traz o mês e os avisos aceitos: não há identificador de outra rede para enviar.'),
    contencao: na(SEM_ALVO),
  },
  'POST /accounting/closings/{id}/reopen': {
    acesso: CTB_FECHAR,
    inocua: () => ({
      caminho: `/accounting/closings/${rnd()}/reopen`,
      corpo: { reason: 'Invasão' },
      status: [404],
      idempotente: true,
    }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'POST /accounting/closings/{id}/reopen',
        atk.admin,
        'post',
        (id) => `/accounting/closings/${id}/reopen`,
        (await contabilDe(m, vic)).fechamentoId,
        { reason: 'Invasão' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /accounting/document-waivers': {
    acesso: CTB_GERIR,
    inocua: () => ({
      caminho: '/accounting/document-waivers',
      corpo: { titleId: rnd(), reason: 'Invasão' },
      status: [404],
      idempotente: true,
    }),
    tenant: async (_m, v, atk, vic) => {
      const contexto = 'dispensa do título de outro tenant';
      const alvo = await comoInexistente(
        v,
        contexto,
        (titleId) => atk.admin.post('/accounting/document-waivers', { titleId, reason: 'Invasão' }, chave()),
        vic.comercial.tituloId,
      );
      v.problema(contexto, alvo, 'resource.not_found');
    },
    contencao: na(SEM_ALVO),
  },
  'POST /accounting/document-waivers/{id}/revoke': {
    acesso: CTB_GERIR,
    inocua: () => ({
      caminho: `/accounting/document-waivers/${rnd()}/revoke`,
      corpo: {},
      status: [404],
      idempotente: true,
    }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'POST /accounting/document-waivers/{id}/revoke',
        atk.admin,
        'post',
        (id) => `/accounting/document-waivers/${id}/revoke`,
        (await contabilDe(m, vic)).dispensaId,
        {},
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /accounting/losses': {
    acesso: CTB_LER,
    inocua: () => ({ caminho: '/accounting/losses?company=00000000', status: [404] }),
    tenant: async (m, v, atk, vic) => {
      const perdas = (id: string) => atk.admin.get(`/accounting/losses?legalEntityId=${id}`);
      semIdsDe(v, 'GET /accounting/losses', await perdas(atk.legalEntityId), vic);
      await comoInexistente(v, 'perdas do CNPJ de outro tenant', perdas, vic.legalEntityId);
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (perdas)',
        atk,
        vic,
        'accounting_losses',
        vic.sanitario.perdaMovimentoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /accounting/losses/disposals/{id}/review': {
    acesso: CTB_GERIR,
    inocua: () => ({
      caminho: `/accounting/losses/disposals/${rnd()}/review`,
      corpo: { decision: 'nondeductible', note: 'Invasão' },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /accounting/losses/disposals/{id}/review',
        atk.admin,
        'post',
        (id) => `/accounting/losses/disposals/${id}/review`,
        vic.sanitario.descarteId,
        { decision: 'nondeductible', note: 'Invasão' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  // ADR-0058: o imobilizado; o bem, a unidade e o equipamento de outra rede são inexistentes.
  'GET /accounting/fixed-assets': {
    acesso: CTB_LER,
    inocua: (m) => ({ caminho: `/accounting/fixed-assets?company=00000000&month=${mesDe(m)}`, status: [404] }),
    tenant: async (m, v, atk, vic) => {
      const bens = (id: string) => atk.admin.get(`/accounting/fixed-assets?legalEntityId=${id}&month=${mesDe(m)}`);
      const res = await bens(atk.legalEntityId);
      semIdsDe(v, 'GET /accounting/fixed-assets', res, vic);
      const texto = JSON.stringify(res.body);
      v.verdade('GET /accounting/fixed-assets', texto.includes(await bemDe(m, atk)), 'sem o bem da própria rede');
      v.verdade('GET /accounting/fixed-assets', !texto.includes(await bemDe(m, vic)), 'bem de outro tenant');
      await comoInexistente(v, 'bens do CNPJ de outro tenant', bens, vic.legalEntityId);
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (imobilizado)',
        atk,
        vic,
        'accounting_fixed_assets',
        await bemDe(m, vic),
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /accounting/fixed-assets/options': {
    acesso: CTB_LER,
    inocua: () => ({ caminho: '/accounting/fixed-assets/options', status: [200] }),
    tenant: async (_m, v, atk, vic) =>
      semIdsDe(v, 'GET /accounting/fixed-assets/options', await atk.admin.get('/accounting/fixed-assets/options'), vic),
    contencao: na(SEM_ALVO),
  },
  'GET /accounting/fixed-assets/export': {
    acesso: FISCAL_EXPORTAR,
    csrfNaLeitura: true,
    // O CNPJ inexistente é recusado antes de contar no limite e de auditar.
    inocua: (m) => ({
      caminho: `/accounting/fixed-assets/export?legalEntityId=${rnd()}&month=${mesDe(m)}&format=csv`,
      status: [404],
    }),
    tenant: async (m, v, atk, vic) => {
      await comoInexistente(
        v,
        'mapa do imobilizado do CNPJ de outro tenant',
        (id) => atk.admin.get(`/accounting/fixed-assets/export?legalEntityId=${id}&month=${mesDe(m)}&format=csv`),
        vic.legalEntityId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /accounting/fixed-assets/{id}': {
    acesso: CTB_LER,
    inocua: () => ({ caminho: `/accounting/fixed-assets/${rnd()}`, status: [404] }),
    tenant: async (m, v, atk, vic) => {
      await comoInexistente(
        v,
        'bem de outro tenant',
        (id) => atk.admin.get(`/accounting/fixed-assets/${id}`),
        await bemDe(m, vic),
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /accounting/fixed-assets': {
    acesso: CTB_GERIR,
    inocua: () => ({ caminho: '/accounting/fixed-assets', corpo: {}, status: [400], idempotente: true }),
    tenant: async (m, v, atk, vic) => {
      const criar = (resto: object) =>
        atk.admin.post(
          '/accounting/fixed-assets',
          { ...FICHA_DO_BEM, source: 'prior', unitId: atk.unitId, ...resto },
          chave(),
        );
      await comoInexistente(v, 'bem na unidade de outro tenant', (id) => criar({ unitId: id }), vic.unitId);
      await comoInexistente(
        v,
        'bem com o equipamento de outro tenant',
        (id) => criar({ equipmentId: id }),
        vic.suprimentos.equipamentoId,
      );
      const titulo = await runInTenantTransaction(m.owner, { tenantId: vic.tenantId }, (tx) =>
        tx.financeTitle.findFirstOrThrow({ where: { direction: 'payable' }, select: { id: true } }),
      );
      await comoInexistente(
        v,
        'bem da compra de outro tenant',
        (id) => criar({ source: 'purchase', titleId: id }),
        titulo.id,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'PATCH /accounting/fixed-assets/{id}': {
    acesso: CTB_GERIR,
    inocua: () => ({
      caminho: `/accounting/fixed-assets/${rnd()}`,
      corpo: { ...FICHA_DO_BEM, version: 1 },
      status: [404],
    }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /accounting/fixed-assets/{id}',
        atk.admin,
        'patch',
        (id) => `/accounting/fixed-assets/${id}`,
        await bemDe(m, vic),
        { ...FICHA_DO_BEM, version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /accounting/fixed-assets/{id}/moves': {
    acesso: CTB_GERIR,
    inocua: () => ({
      caminho: `/accounting/fixed-assets/${rnd()}/moves`,
      corpo: { unitId: rnd(), movedOn: '2026-02-01', reason: 'Invasão', version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: async (m, v, atk, vic) => {
      const corpo = { unitId: atk.unitId, movedOn: '2026-02-01', reason: 'Invasão', version: 1 };
      await semRastro(
        v,
        'POST /accounting/fixed-assets/{id}/moves',
        atk.admin,
        'post',
        (id) => `/accounting/fixed-assets/${id}/moves`,
        await bemDe(m, vic),
        corpo,
        true,
      );
      const meu = await bemDe(m, atk);
      await comoInexistente(
        v,
        'mudança para a unidade de outro tenant',
        (id) => atk.admin.post(`/accounting/fixed-assets/${meu}/moves`, { ...corpo, unitId: id }, chave()),
        vic.unitId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  ...Object.fromEntries(
    (
      [
        ['disposal', { kind: 'lost', disposedOn: '2026-02-01', reason: 'Invasão', version: 1 }],
        ['disposal/undo', { reason: 'Invasão', version: 1 }],
        ['cancel', { reason: 'Invasão', version: 1 }],
      ] as const
    ).map(([acao, corpo]): [string, Rota] => [
      `POST /accounting/fixed-assets/{id}/${acao}`,
      {
        acesso: CTB_GERIR,
        inocua: () => ({
          caminho: `/accounting/fixed-assets/${rnd()}/${acao}`,
          corpo,
          status: [404],
          idempotente: true,
        }),
        tenant: async (m, v, atk, vic) =>
          semRastro(
            v,
            `POST /accounting/fixed-assets/{id}/${acao}`,
            atk.admin,
            'post',
            (id) => `/accounting/fixed-assets/${id}/${acao}`,
            await bemDe(m, vic),
            corpo,
            true,
          ),
        contencao: na(SEM_ALVO),
      },
    ]),
  ),
  // M13 — notas emitidas e recebidas no Ambiente Nacional (ADR-0050): o CNPJ e a nota de outra rede são inexistentes.
  'GET /fiscal/distribution': {
    acesso: FISCAL_LER_REDE,
    inocua: () => ({ caminho: '/fiscal/distribution', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      const res = await atk.admin.get('/fiscal/distribution');
      if (!v.status('GET /fiscal/distribution', res, 200)) return;
      const texto = JSON.stringify(res.body);
      v.verdade('GET /fiscal/distribution', texto.includes(atk.legalEntityId), 'a lista não trouxe o próprio CNPJ');
      v.verdade('GET /fiscal/distribution', !texto.includes(vic.legalEntityId), 'CNPJ de outro tenant');
      v.verdade('GET /fiscal/distribution', !texto.includes(vic.cnpj), 'número do CNPJ de outro tenant');
    },
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/distribution/summary': {
    acesso: FISCAL_LER_REDE,
    inocua: () => ({ caminho: `/fiscal/distribution/summary?legalEntityId=${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      comoInexistente(
        v,
        'totais das notas do CNPJ de outro tenant',
        (id) => atk.admin.get(`/fiscal/distribution/summary?legalEntityId=${id}`),
        vic.legalEntityId,
      ).then(() => undefined),
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/distribution/notes': {
    acesso: FISCAL_LER_REDE,
    inocua: () => ({ caminho: `/fiscal/distribution/notes?legalEntityId=${rnd()}`, status: [404] }),
    tenant: async (m, v, atk, vic) => {
      await comoInexistente(
        v,
        'notas do CNPJ de outro tenant',
        (id) => atk.admin.get(`/fiscal/distribution/notes?legalEntityId=${id}`),
        vic.legalEntityId,
      );
      const contexto = 'cursor emitido em outro tenant (notas do Ambiente Nacional)';
      await cursorAlheio(m, v, contexto, atk, vic, 'fiscal_distribution_notes', rnd());
    },
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/distribution/notes/{id}': {
    acesso: FISCAL_LER_REDE,
    inocua: () => ({ caminho: `/fiscal/distribution/notes/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk) =>
      semRastro(
        v,
        'GET /fiscal/distribution/notes/:id',
        atk.admin,
        'get',
        (id) => `/fiscal/distribution/notes/${id}`,
        rnd(),
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/distribution/notes/{id}/xml': {
    acesso: FISCAL_LER_REDE,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/fiscal/distribution/notes/${rnd()}/xml`, status: [404] }),
    tenant: (_m, v, atk) =>
      semRastro(
        v,
        'GET /fiscal/distribution/notes/:id/xml',
        atk.admin,
        'get',
        (id) => `/fiscal/distribution/notes/${id}/xml`,
        rnd(),
      ),
    contencao: na(SEM_ALVO),
  },
  // M13 — notas de entrada em XML (ADR-0054): a nota de outra rede é inexistente, e o XML dela não entra aqui.
  'GET /fiscal/nfe-documents': {
    acesso: FISCAL_LER,
    inocua: () => ({ caminho: '/fiscal/nfe-documents', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const contexto = 'GET /fiscal/nfe-documents';
      await soDoProprio(m, v, contexto, await atk.admin.get('/fiscal/nfe-documents'), atk, vic, 'nfe_documents');
      await comoInexistente(
        v,
        'notas de entrada da unidade de outro tenant',
        (id) => atk.admin.get(`/fiscal/nfe-documents?unitId=${id}`),
        vic.unitId,
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (notas de entrada)',
        atk,
        vic,
        'nfe_documents',
        vic.notaId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/nfe-documents/pending': {
    acesso: FISCAL_LER,
    inocua: () => ({ caminho: '/fiscal/nfe-documents/pending', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      const contexto = 'GET /fiscal/nfe-documents/pending';
      const res = await atk.admin.get('/fiscal/nfe-documents/pending');
      if (!v.status(contexto, res, 200)) return;
      const texto = JSON.stringify(res.body);
      v.verdade(contexto, texto.includes(atk.suprimentos.recebimentoId), 'não trouxe o próprio recebimento sem XML');
      v.verdade(contexto, !texto.includes(vic.suprimentos.recebimentoId), 'recebimento de outro tenant');
      await comoInexistente(
        v,
        'pendências das notas da unidade de outro tenant',
        (id) => atk.admin.get(`/fiscal/nfe-documents/pending?unitId=${id}`),
        vic.unitId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/nfe-documents': {
    acesso: NOTA_ENVIAR,
    inocua: () => ({ caminho: `/fiscal/nfe-documents?unitId=${rnd()}`, corpo: {}, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      const enviar = (unitId: string, recipient: string) =>
        atk.admin.send(
          'post',
          `/fiscal/nfe-documents?unitId=${unitId}`,
          Buffer.from(nfeXml({ issuer: atk.suprimentos.fornecedorCnpj, recipient, number: 778 }), 'utf8'),
          { headers: { 'Content-Type': 'application/xml' } },
        );
      await comoInexistente(v, 'nota na unidade de outro tenant', (id) => enviar(id, vic.cnpj), vic.unitId);
      // O CNPJ de outra rede é um destinatário qualquer, como o de um desconhecido.
      const contexto = 'nota destinada ao CNPJ de outro tenant';
      const alvo = await enviar(atk.unitId, vic.cnpj);
      v.mesmaResposta(contexto, alvo, await enviar(atk.unitId, cnpjFrom('998887770001')));
      v.problema(contexto, alvo, 'fiscal.nfe_other_recipient');
      const gravadas = await runInTenantTransaction(m.owner, { tenantId: vic.tenantId }, (tx) =>
        tx.nfeDocument.count({ where: { number: 778 } }),
      );
      v.verdade(contexto, gravadas === 0, 'a nota foi gravada na rede da vítima');
    },
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/nfe-documents/{id}': {
    acesso: FISCAL_LER,
    inocua: () => ({ caminho: `/fiscal/nfe-documents/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /fiscal/nfe-documents/:id',
        atk.admin,
        'get',
        (id) => `/fiscal/nfe-documents/${id}`,
        vic.notaId,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/nfe-documents/{id}/xml': {
    acesso: FISCAL_LER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/fiscal/nfe-documents/${rnd()}/xml`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /fiscal/nfe-documents/:id/xml',
        atk.admin,
        'get',
        (id) => `/fiscal/nfe-documents/${id}/xml`,
        vic.notaId,
      ),
    contencao: na(SEM_ALVO),
  },
  // ADR-0054 §13: a conta a pagar da nota recebida; a nota de outra rede é inexistente.
  'POST /fiscal/nfe-documents/{id}/payable': {
    acesso: FIN_ESCREVER,
    inocua: () => ({
      caminho: `/fiscal/nfe-documents/${rnd()}/payable`,
      corpo: {},
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /fiscal/nfe-documents/:id/payable',
        atk.admin,
        'post',
        (id) => `/fiscal/nfe-documents/${id}/payable`,
        vic.notaId,
        {},
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/distribution/notes/{id}/payable': {
    acesso: FIN_ESCREVER_REDE,
    inocua: () => ({
      caminho: `/fiscal/distribution/notes/${rnd()}/payable`,
      corpo: {},
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk) =>
      semRastro(
        v,
        'POST /fiscal/distribution/notes/:id/payable',
        atk.admin,
        'post',
        (id) => `/fiscal/distribution/notes/${id}/payable`,
        rnd(),
        {},
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  // ADR-0055 §3: a antecipação de CBS e IBS dos CNPJs que o usuário acompanha.
  'GET /fiscal/advance-taxes': {
    acesso: FISCAL_LER,
    inocua: (m) => ({ caminho: `/fiscal/advance-taxes?month=${mesDe(m)}`, status: [200] }),
    tenant: async (m, v, atk, vic) => {
      semIdsDe(v, 'GET /fiscal/advance-taxes', await atk.admin.get(`/fiscal/advance-taxes?month=${mesDe(m)}`), vic);
      await unidadeAlheia(
        v,
        'antecipação de CBS e IBS da unidade de outro tenant',
        (unitId) => atk.admin.get(`/fiscal/advance-taxes?month=${mesDe(m)}&unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/advance-taxes/sales': {
    acesso: FISCAL_LER,
    inocua: (m) => ({ caminho: `/fiscal/advance-taxes/sales?month=${mesDe(m)}`, status: [200] }),
    tenant: async (m, v, atk, vic) => {
      semIdsDe(
        v,
        'GET /fiscal/advance-taxes/sales',
        await atk.admin.get(`/fiscal/advance-taxes/sales?month=${mesDe(m)}`),
        vic,
      );
      await unidadeAlheia(
        v,
        'vendas com antecipação da unidade de outro tenant',
        (unitId) => atk.admin.get(`/fiscal/advance-taxes/sales?month=${mesDe(m)}&unitId=${unitId}`),
        vic,
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (vendas com antecipação)',
        atk,
        vic,
        'fiscal_advance_taxes',
        vic.unitId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  // ADR-0057: a apuração da empresa e as retenções das unidades; a empresa de outra rede é inexistente.
  'GET /fiscal/assessments': {
    acesso: APURACAO_LER,
    inocua: () => ({ caminho: '/fiscal/assessments', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const contexto = 'GET /fiscal/assessments';
      semIdsDe(v, contexto, await atk.admin.get('/fiscal/assessments'), vic);
      const [minha, dela] = [await apuracaoDe(m, atk), await apuracaoDe(m, vic)];
      const res = await atk.admin.get(`/fiscal/assessments?company=${minha.empresa}`);
      semIdsDe(v, contexto, res, vic);
      const texto = JSON.stringify(res.body);
      v.verdade(contexto, texto.includes(minha.fechamentoId), 'sem o fechamento da própria rede');
      for (const id of [dela.fechamentoId, vic.legalEntityId, vic.cnpj]) {
        v.verdade(contexto, !texto.includes(id), `traz ${id} de outro tenant`);
      }
      const alvo = await atk.admin.get(`/fiscal/assessments?company=${dela.empresa}`);
      v.problema(contexto, alvo, 'resource.not_found');
    },
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/assessments/split': {
    acesso: APURACAO_LER,
    inocua: (m) => ({
      caminho: `/fiscal/assessments/split?company=00000000&month=${mesDe(m)}&applicationFee=10.00`,
      status: [404],
    }),
    tenant: async (m, v, atk, vic) => {
      const { empresa } = await apuracaoDe(m, vic);
      const alvo = await atk.admin.get(
        `/fiscal/assessments/split?company=${empresa}&month=${mesDe(m)}&applicationFee=10.00`,
      );
      v.problema('GET /fiscal/assessments/split', alvo, 'resource.not_found');
    },
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/assessments/closings': {
    acesso: APURACAO_GERIR,
    inocua: () => ({ caminho: '/fiscal/assessments/closings', corpo: {}, status: [400], idempotente: true }),
    tenant: async (m, v, atk, vic) => {
      const { empresa } = await apuracaoDe(m, vic);
      const corpo = { company: empresa, month: '2026-01', expected: { cbs: '0.00', ibs: '0.00' } };
      const alvo = await atk.admin.post('/fiscal/assessments/closings', corpo, chave());
      v.problema('POST /fiscal/assessments/closings', alvo, 'resource.not_found');
    },
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/assessments/closings/{id}/reopen': {
    acesso: APURACAO_GERIR,
    inocua: () => ({
      caminho: `/fiscal/assessments/closings/${rnd()}/reopen`,
      corpo: { reason: 'Invasão' },
      status: [404],
      idempotente: true,
    }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'POST /fiscal/assessments/closings/{id}/reopen',
        atk.admin,
        'post',
        (id) => `/fiscal/assessments/closings/${id}/reopen`,
        (await apuracaoDe(m, vic)).fechamentoId,
        { reason: 'Invasão' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/assessments/adjustments': {
    acesso: APURACAO_GERIR,
    inocua: () => ({ caminho: '/fiscal/assessments/adjustments', corpo: {}, status: [400], idempotente: true }),
    tenant: na('A empresa vai pela raiz do CNPJ, e o ano de teste recusa antes; o banco recusa a empresa inexistente.'),
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/assessments/adjustments/{id}/revoke': {
    acesso: APURACAO_GERIR,
    inocua: () => ({
      caminho: `/fiscal/assessments/adjustments/${rnd()}/revoke`,
      corpo: { reason: 'Invasão' },
      status: [404],
      idempotente: true,
    }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'POST /fiscal/assessments/adjustments/{id}/revoke',
        atk.admin,
        'post',
        (id) => `/fiscal/assessments/adjustments/${id}/revoke`,
        (await apuracaoDe(m, vic)).ajusteId,
        { reason: 'Invasão' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'PUT /fiscal/assessments/official': {
    acesso: APURACAO_GERIR,
    inocua: () => ({ caminho: '/fiscal/assessments/official', corpo: {}, status: [400] }),
    tenant: na('A empresa vai pela raiz do CNPJ, e o ano de teste recusa antes; a empresa inexistente é recusada.'),
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/withholdings': {
    acesso: FISCAL_LER,
    inocua: (m) => ({ caminho: `/fiscal/withholdings?month=${mesDe(m)}`, status: [200] }),
    tenant: async (m, v, atk, vic) => {
      semIdsDe(v, 'GET /fiscal/withholdings', await atk.admin.get(`/fiscal/withholdings?month=${mesDe(m)}`), vic);
      await unidadeAlheia(
        v,
        'retenções da unidade de outro tenant',
        (unitId) => atk.admin.get(`/fiscal/withholdings?month=${mesDe(m)}&unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/withholdings/export': {
    acesso: FISCAL_EXPORTAR,
    csrfNaLeitura: true,
    // Sem o mês, a consulta é recusada antes de contar no limite e de auditar.
    inocua: () => ({ caminho: '/fiscal/withholdings/export', status: [400] }),
    tenant: async (m, v, atk, vic) => {
      await comoInexistente(
        v,
        'exportação das retenções da unidade de outro tenant',
        (id) => atk.admin.get(`/fiscal/withholdings/export?month=${mesDe(m)}&side=made&format=csv&unitId=${id}`),
        vic.unitId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  // ADR-0054 §14: os créditos de CBS e IBS das compras; o de outra rede é inexistente.
  'GET /fiscal/credits': {
    acesso: FISCAL_LER,
    inocua: () => ({ caminho: '/fiscal/credits', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const contexto = 'GET /fiscal/credits';
      await soDoProprio(m, v, contexto, await atk.admin.get('/fiscal/credits'), atk, vic, 'fiscal_credits');
      await comoInexistente(
        v,
        'créditos da unidade de outro tenant',
        (id) => atk.admin.get(`/fiscal/credits?unitId=${id}`),
        vic.unitId,
      );
      await cursorAlheio(m, v, 'cursor emitido em outro tenant (créditos)', atk, vic, 'fiscal_credits', vic.creditoId);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/credits/summary': {
    acesso: FISCAL_LER,
    inocua: () => ({ caminho: '/fiscal/credits/summary', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'resumo dos créditos da unidade de outro tenant',
        (id) => atk.admin.get(`/fiscal/credits/summary?unitId=${id}`),
        vic.unitId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/credits/losses': {
    acesso: FISCAL_LER,
    inocua: () => ({ caminho: '/fiscal/credits/losses', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'perdas com crédito da unidade de outro tenant',
        (id) => atk.admin.get(`/fiscal/credits/losses?unitId=${id}`),
        vic.unitId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/credits/{id}': {
    acesso: FISCAL_LER,
    inocua: () => ({ caminho: `/fiscal/credits/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'GET /fiscal/credits/:id', atk.admin, 'get', (id) => `/fiscal/credits/${id}`, vic.creditoId),
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/credits/confirm': {
    acesso: FIN_ESCREVER,
    inocua: () => ({
      caminho: '/fiscal/credits/confirm',
      corpo: { credits: [{ id: rnd(), version: 1 }] },
      status: [404],
      idempotente: true,
    }),
    tenant: async (_m, v, atk, vic) => {
      const contexto = 'crédito de outro tenant na confirmação em lote';
      const alvo = await comoInexistente(
        v,
        contexto,
        (id) => atk.admin.post('/fiscal/credits/confirm', { credits: [{ id, version: 1 }] }, chave()),
        vic.creditoId,
      );
      v.problema(contexto, alvo, 'resource.not_found');
    },
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/credits/{id}/confirm': {
    acesso: FIN_ESCREVER,
    inocua: () => ({
      caminho: `/fiscal/credits/${rnd()}/confirm`,
      corpo: { cbs: '0.90', ibs: '0.10', version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /fiscal/credits/:id/confirm',
        atk.admin,
        'post',
        (id) => `/fiscal/credits/${id}/confirm`,
        vic.creditoId,
        { cbs: '0.90', ibs: '0.10', version: 1 },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/credits/{id}/refuse': {
    acesso: FIN_ESCREVER,
    inocua: () => ({
      caminho: `/fiscal/credits/${rnd()}/refuse`,
      corpo: { note: 'Uso pessoal', version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /fiscal/credits/:id/refuse',
        atk.admin,
        'post',
        (id) => `/fiscal/credits/${id}/refuse`,
        vic.creditoId,
        { note: 'Uso pessoal', version: 1 },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/credits/{id}/reverse': {
    acesso: FIN_ESCREVER,
    inocua: () => ({
      caminho: `/fiscal/credits/${rnd()}/reverse`,
      corpo: { cbs: '0.90', ibs: '0.10', reason: 'returned', note: 'Devolvido', version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /fiscal/credits/:id/reverse',
        atk.admin,
        'post',
        (id) => `/fiscal/credits/${id}/reverse`,
        vic.creditoId,
        { cbs: '0.90', ibs: '0.10', reason: 'returned', note: 'Devolvido', version: 1 },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/credits/losses/{source}/{id}/review': {
    acesso: FIN_ESCREVER,
    inocua: () => ({
      caminho: `/fiscal/credits/losses/stock/${rnd()}/review`,
      corpo: { outcome: 'kept', note: 'Sem crédito' },
      status: [409],
      idempotente: true,
    }),
    tenant: async (_m, v, atk, vic) => {
      const contexto = 'perda de insumo de outro tenant';
      const alvo = await comoInexistente(
        v,
        contexto,
        (id) =>
          atk.admin.post(
            `/fiscal/credits/losses/stock/${id}/review`,
            { outcome: 'kept', note: 'Sem crédito' },
            chave(),
          ),
        vic.insumos.movimentoId,
      );
      v.problema(contexto, alvo, 'fiscal.credit_loss_changed');
    },
    contencao: na(SEM_ALVO),
  },
  'PUT /fiscal/distribution/{legalEntityId}': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: `/fiscal/distribution/${rnd()}`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'busca das notas do CNPJ de outro tenant',
        atk.admin,
        'put',
        (id) => `/fiscal/distribution/${id}`,
        vic.legalEntityId,
        { enabled: false, version: 0 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/distribution/{legalEntityId}/run': {
    acesso: FISCAL_LER_REDE,
    inocua: () => ({ caminho: `/fiscal/distribution/${rnd()}/run`, corpo: {}, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'busca na hora das notas do CNPJ de outro tenant',
        atk.admin,
        'post',
        (id) => `/fiscal/distribution/${id}/run`,
        vic.legalEntityId,
        {},
      ),
    contencao: na(SEM_ALVO),
  },
  // M13 — descrição automática, numeração da DPS, IBS/CBS por vigência, prévia e diagnóstico (ADR-0049): o CNPJ, a
  // venda, a nota e a regra de outra rede são inexistentes; as listas e o diagnóstico só trazem os da própria rede.
  'GET /fiscal/settings/{legalEntityId}/description': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: `/fiscal/settings/${rnd()}/description`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'descrição automática do CNPJ de outro tenant',
        atk.admin,
        'get',
        (id) => `/fiscal/settings/${id}/description`,
        vic.legalEntityId,
      ),
    contencao: na(SEM_ALVO),
  },
  'PUT /fiscal/settings/{legalEntityId}/description': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: `/fiscal/settings/${rnd()}/description`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'descrição automática do CNPJ de outro tenant (alteração)',
        atk.admin,
        'put',
        (id) => `/fiscal/settings/${id}/description`,
        vic.legalEntityId,
        {
          version: 0,
          noteTemplate: '{{descricao_servico}}\n{{vacinas}}',
          itemTemplate: '{{numero_item}} – {{nome_vacina}}',
          fields: ['service_description', 'vaccine_name'],
        },
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/settings/{legalEntityId}/dps': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: `/fiscal/settings/${rnd()}/dps`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'numeração da DPS do CNPJ de outro tenant',
        atk.admin,
        'get',
        (id) => `/fiscal/settings/${id}/dps`,
        vic.legalEntityId,
      ),
    contencao: na(SEM_ALVO),
  },
  // Etapa 2: tributos aproximados (IBPT). O CNPJ de outra rede é inexistente antes de qualquer consulta externa.
  'GET /fiscal/settings/{legalEntityId}/ibpt': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: `/fiscal/settings/${rnd()}/ibpt`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'IBPT do CNPJ de outro tenant',
        atk.admin,
        'get',
        (id) => `/fiscal/settings/${id}/ibpt`,
        vic.legalEntityId,
      ),
    contencao: na(SEM_ALVO),
  },
  'PUT /fiscal/settings/{legalEntityId}/ibpt': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: `/fiscal/settings/${rnd()}/ibpt`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'IBPT do CNPJ de outro tenant (alteração)',
        atk.admin,
        'put',
        (id) => `/fiscal/settings/${id}/ibpt`,
        vic.legalEntityId,
        { version: 0, enabled: true, token: 'token-ficticio-do-teste' },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/settings/{legalEntityId}/ibpt/sync': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: `/fiscal/settings/${rnd()}/ibpt/sync`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'consulta ao IBPT pelo CNPJ de outro tenant',
        atk.admin,
        'post',
        (id) => `/fiscal/settings/${id}/ibpt/sync`,
        vic.legalEntityId,
        { mode: 'sync' },
      ),
    contencao: na(SEM_ALVO),
  },
  // ADR-0049 §4.11: a DPS de teste na Produção Restrita. O CNPJ de outra rede responde como inexistente, sem envio.
  'POST /fiscal/settings/{legalEntityId}/national-test': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: `/fiscal/settings/${rnd()}/national-test`, corpo: {}, status: [404], idempotente: true }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'DPS de teste no CNPJ de outro tenant',
        atk.admin,
        'post',
        (id) => `/fiscal/settings/${id}/national-test`,
        vic.legalEntityId,
        {},
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/settings/{legalEntityId}/ibpt/import': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: `/fiscal/settings/${rnd()}/ibpt/import`, corpo: {}, status: [422] }),
    tenant: (_m, v, atk, vic) =>
      comoInexistente(
        v,
        'tabela CSV do IBPT no CNPJ de outro tenant',
        (id) =>
          atk.admin.post(`/fiscal/settings/${id}/ibpt/import`, Buffer.from('codigo;tipo\n123019900;1'), {
            headers: { 'Content-Type': 'text/csv', 'X-File-Name': 'TabelaIBPTaxAL26.2.D.csv' },
          }),
        vic.legalEntityId,
      ).then((res) => void v.status('tabela CSV do IBPT no CNPJ de outro tenant', res, 404)),
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/settings/{legalEntityId}/ibpt/rates': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({
      caminho: `/fiscal/settings/${rnd()}/ibpt/rates`,
      corpo: {},
      status: [400],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'preenchimento manual do IBPT no CNPJ de outro tenant',
        atk.admin,
        'post',
        (id) => `/fiscal/settings/${id}/ibpt/rates`,
        vic.legalEntityId,
        {
          federal: '11.11',
          state: '0.00',
          municipal: '2.22',
          validFrom: '2026-01-01',
          validTo: '2099-12-31',
          tableVersion: 'TESTE.1',
          reason: 'Teste de isolamento entre redes',
        },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/settings/{legalEntityId}/ibpt/restore': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({
      caminho: `/fiscal/settings/${rnd()}/ibpt/restore`,
      corpo: {},
      status: [400],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'volta à tabela automática do IBPT no CNPJ de outro tenant',
        atk.admin,
        'post',
        (id) => `/fiscal/settings/${id}/ibpt/restore`,
        vic.legalEntityId,
        { reason: 'Teste de isolamento entre redes' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/tax-rules': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: '/fiscal/tax-rules', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const res = await atk.admin.get('/fiscal/tax-rules');
      if (!v.status('GET /fiscal/tax-rules', res, 200)) return;
      const texto = JSON.stringify(res.body);
      const alheios = [
        ...(await idsDe(m.owner, vic.tenantId, 'fiscal_tax_rates')),
        ...(await idsDe(m.owner, vic.tenantId, 'fiscal_tax_classifications')),
      ];
      for (const id of alheios) v.verdade('GET /fiscal/tax-rules', !texto.includes(id), `regra ${id} de outro tenant`);
    },
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/tax-rates': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: '/fiscal/tax-rates', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk) => {
      // A vigência é conferida POR tenant: a alíquota de outra rede no mesmo período não bloqueia (nem se revela).
      const res = await atk.admin.post(
        '/fiscal/tax-rates',
        {
          validFrom: '2031-01-01',
          validTo: '2031-12-31',
          cbsRate: '0.90',
          ibsStateRate: '0.10',
          ibsMunicipalRate: '0.00',
          legalBasis: 'Teste de isolamento entre redes',
        },
        chave(),
      );
      v.status('alíquota no mesmo período de outro tenant', res, 201);
    },
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/tax-rates/{id}/revoke': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: `/fiscal/tax-rates/${rnd()}/revoke`, corpo: {}, status: [400], idempotente: true }),
    tenant: async (m, v, atk, vic) => {
      const [alvo] = [...(await idsDe(m.owner, vic.tenantId, 'fiscal_tax_rates'))];
      await semRastro(
        v,
        'revogação da alíquota de outro tenant',
        atk.admin,
        'post',
        (id) => `/fiscal/tax-rates/${id}/revoke`,
        alvo ?? rnd(),
        { reason: 'Teste de isolamento entre redes' },
        true,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/tax-classifications': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: '/fiscal/tax-classifications', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk) => {
      const res = await atk.admin.post(
        '/fiscal/tax-classifications',
        {
          cst: '200',
          classCode: '200029',
          description: 'Teste de isolamento',
          cbsReduction: '60.00',
          ibsStateReduction: '60.00',
          ibsMunicipalReduction: '60.00',
          validFrom: '2031-01-01',
          validTo: '2031-12-31',
          legalBasis: 'Teste de isolamento entre redes',
        },
        chave(),
      );
      v.status('classificação no mesmo período de outro tenant', res, 201);
    },
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/tax-classifications/{id}/revoke': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({
      caminho: `/fiscal/tax-classifications/${rnd()}/revoke`,
      corpo: {},
      status: [400],
      idempotente: true,
    }),
    tenant: async (m, v, atk, vic) => {
      const [alvo] = [...(await idsDe(m.owner, vic.tenantId, 'fiscal_tax_classifications'))];
      await semRastro(
        v,
        'revogação da classificação de outro tenant',
        atk.admin,
        'post',
        (id) => `/fiscal/tax-classifications/${id}/revoke`,
        alvo ?? rnd(),
        { reason: 'Teste de isolamento entre redes' },
        true,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /fiscal/previews': {
    acesso: FISCAL_LER,
    inocua: () => ({ caminho: '/fiscal/previews', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'prévia da nota da venda de outro tenant',
        (id) => atk.admin.post('/fiscal/previews', { saleId: id }),
        vic.comercial.vendaId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/documents/{id}/content': {
    acesso: FISCAL_LER,
    inocua: () => ({ caminho: `/fiscal/documents/${rnd()}/content`, status: [404] }),
    tenant: async (m, v, atk, vic) => {
      const [alvo] = [...(await idsDe(m.owner, vic.tenantId, 'fiscal_documents'))];
      await semRastro(
        v,
        'conteúdo da nota de outro tenant',
        atk.admin,
        'get',
        (id) => `/fiscal/documents/${id}/content`,
        alvo ?? rnd(),
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /fiscal/diagnostics': {
    acesso: FISCAL_CONFIG,
    inocua: () => ({ caminho: '/fiscal/diagnostics', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      const res = await atk.admin.get('/fiscal/diagnostics');
      if (v.status('GET /fiscal/diagnostics', res, 200)) {
        const texto = JSON.stringify(res.body);
        v.verdade('GET /fiscal/diagnostics', texto.includes(atk.legalEntityId), 'sem o CNPJ da própria rede');
        v.verdade('GET /fiscal/diagnostics', !texto.includes(vic.legalEntityId), 'CNPJ de outro tenant');
      }
    },
    contencao: na(SEM_ALVO),
  },
  // M11 modo A — lista de contatos do CRM (ADR-0017)
  'GET /crm/contact-list': {
    acesso: CRM_LER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/crm/contact-list?unitId=${rnd()}&list=offers`, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      for (const list of ['purchased', 'offers']) {
        await listaDaUnidade(`GET /crm/contact-list (${list})`, (u) => `/crm/contact-list?unitId=${u}&list=${list}`)(
          m,
          v,
          atk,
          vic,
        );
      }
      await cursorAlheio(m, v, 'cursor emitido em outro tenant (lista do CRM)', atk, vic, 'crm_contact_list', rnd());
    },
    contencao: na(SEM_ALVO),
  },
  'POST /crm/contacts': {
    acesso: CRM_CONTATAR,
    inocua: () => ({ caminho: '/crm/contacts', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'contato do CRM com a pessoa de outro tenant',
        (id) =>
          atk.admin.post(
            '/crm/contacts',
            {
              unitId: atk.unitId,
              personId: id,
              list: 'offers',
              channel: 'phone_call',
              outcome: 'no_answer',
              groups: ['influenza'],
            },
            chave(),
          ),
        vic.familia.filhoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /crm/contacts/{id}/void': {
    acesso: CRM_CONTATAR,
    inocua: () => ({ caminho: `/crm/contacts/${rnd()}/void`, corpo: { reason: 'duplicate' }, status: [404] }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'anular contato do CRM com um id de outro tenant',
        (id) => atk.admin.post(`/crm/contacts/${id}/void`, { reason: 'duplicate' }, chave()),
        vic.familia.filhoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /crm/contacts': {
    acesso: CRM_LER,
    inocua: () => ({ caminho: `/crm/contacts?unitId=${rnd()}`, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      await listaDaUnidade('GET /crm/contacts', (u) => `/crm/contacts?unitId=${u}`)(m, v, atk, vic);
      await comoInexistente(
        v,
        'contatos da pessoa de outro tenant',
        (id) => atk.admin.get(`/crm/contacts?unitId=${atk.unitId}&personId=${id}`),
        vic.familia.filhoId,
      );
      await cursorAlheio(m, v, 'cursor emitido em outro tenant (contatos do CRM)', atk, vic, 'crm_contacts', rnd());
    },
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- M09 — pacotes (ADR-0016, C-18)
  'GET /vaccine-packages': {
    acesso: PACOTES_LER,
    inocua: () => ({ caminho: '/vaccine-packages', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /vaccine-packages',
        await atk.admin.get('/vaccine-packages'),
        atk,
        vic,
        'vaccine_packages',
      );
      const res = await atk.admin.get(`/vaccine-packages?q=${encodeURIComponent(vic.pacotes.pacoteNome)}`);
      if (v.status('busca pelo nome do pacote de outro tenant', res, 200)) {
        const texto = JSON.stringify(res.body);
        for (const id of [vic.pacotes.pacoteId, vic.pacotes.versaoId, vic.pacotes.vacinaId]) {
          if (texto.includes(id)) v.falha('busca pelo nome do pacote de outro tenant', `traz o id ${id} da outra rede`);
        }
      }
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (pacotes)',
        atk,
        vic,
        'vaccine_packages',
        vic.pacotes.pacoteId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /vaccine-packages': {
    acesso: PACOTES_GERIR,
    inocua: () => ({ caminho: '/vaccine-packages', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      // A vacina de outra rede é recusada como inexistente.
      const alheia = await atk.admin.post(
        '/vaccine-packages',
        { name: 'Pacote invasor', items: [{ vaccineId: vic.pacotes.vacinaId, doses: 1 }] },
        chave(),
      );
      v.problema('pacote com a vacina de outro tenant', alheia, 'validation_failed', 'items.0.vaccineId');
      // O nome é único POR tenant: o de outra rede não aparece como duplicado (não revela a existência).
      const res = await atk.admin.post(
        '/vaccine-packages',
        { name: vic.pacotes.pacoteNome, items: [{ vaccineId: atk.pacotes.vacinaId, doses: 1 }] },
        chave(),
      );
      v.status('pacote com o nome de outro tenant', res, 201);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /vaccine-packages/{id}': {
    acesso: PACOTES_LER,
    inocua: () => ({ caminho: `/vaccine-packages/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /vaccine-packages/{id}',
        atk.admin,
        'get',
        (id) => `/vaccine-packages/${id}`,
        vic.pacotes.pacoteId,
      ),
    contencao: na(SEM_ALVO),
  },
  'PATCH /vaccine-packages/{id}': {
    acesso: PACOTES_GERIR,
    inocua: () => ({ caminho: `/vaccine-packages/${rnd()}`, corpo: { version: 1, name: 'Invasão' }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /vaccine-packages/{id}',
        atk.admin,
        'patch',
        (id) => `/vaccine-packages/${id}`,
        vic.pacotes.pacoteId,
        { version: 1, name: 'Invasão' },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccine-packages/{id}/versions': {
    acesso: PACOTES_GERIR,
    inocua: () => ({
      caminho: `/vaccine-packages/${rnd()}/versions`,
      corpo: { version: 1, items: [{ vaccineId: rnd(), doses: 1 }] },
      status: [404],
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /vaccine-packages/{id}/versions',
        atk.admin,
        'post',
        (id) => `/vaccine-packages/${id}/versions`,
        vic.pacotes.pacoteId,
        { version: 1, items: [{ vaccineId: atk.pacotes.vacinaId, doses: 1 }] },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccine-packages/{id}/deactivate': {
    acesso: PACOTES_GERIR,
    inocua: () => ({ caminho: `/vaccine-packages/${rnd()}/deactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /vaccine-packages/{id}/deactivate',
        atk.admin,
        'post',
        (id) => `/vaccine-packages/${id}/deactivate`,
        vic.pacotes.pacoteId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /vaccine-packages/{id}/reactivate': {
    acesso: PACOTES_GERIR,
    inocua: () => ({ caminho: `/vaccine-packages/${rnd()}/reactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /vaccine-packages/{id}/reactivate',
        atk.admin,
        'post',
        (id) => `/vaccine-packages/${id}/reactivate`,
        vic.pacotes.pacoteId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  // M09 (C-25, Q1/Q2): o resumo comercial na unidade e a duplicação do modelo.
  'GET /vaccine-packages/offers': {
    acesso: PACOTES_LER,
    inocua: (m) => ({ caminho: `/vaccine-packages/offers?unitId=${m.un.MCZ}`, status: [200, 400] }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'ofertas da unidade alheia',
        (unitId) => atk.admin.get(`/vaccine-packages/offers?unitId=${unitId}`),
        vic.unitId,
      );
      const res = await atk.admin.get(`/vaccine-packages/offers?unitId=${atk.unitId}`);
      if (v.status('ofertas do próprio tenant', res, 200)) {
        for (const key of [vic.pacotes.pacoteId, vic.pacotes.vacinaId, vic.unitId]) {
          if (JSON.stringify(res.body).includes(key)) v.falha('ofertas', 'inclui dados da outra rede');
        }
      }
    },
    contencao: na(SEM_ALVO),
  },
  'GET /vaccine-packages/{id}/pricing': {
    acesso: PACOTES_LER,
    inocua: (m) => ({ caminho: `/vaccine-packages/${rnd()}/pricing?unitId=${m.un.MCZ}`, status: [400, 404] }),
    tenant: async (_m, v, atk, vic) => {
      await semRastro(
        v,
        'GET /vaccine-packages/{id}/pricing',
        atk.admin,
        'get',
        (id) => `/vaccine-packages/${id}/pricing?unitId=${atk.unitId}`,
        vic.pacotes.pacoteId,
      );
      // A unidade de outra rede é recusada como uma unidade sem acesso.
      await comoInexistente(
        v,
        'GET /vaccine-packages/{id}/pricing com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/vaccine-packages/${atk.pacotes.pacoteId}/pricing?unitId=${unitId}`),
        vic.unitId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /vaccine-packages/{id}/duplicate': {
    acesso: PACOTES_GERIR,
    inocua: () => ({
      caminho: `/vaccine-packages/${rnd()}/duplicate`,
      corpo: { name: 'Cópia de isolamento' },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /vaccine-packages/{id}/duplicate',
        atk.admin,
        'post',
        (id) => `/vaccine-packages/${id}/duplicate`,
        vic.pacotes.pacoteId,
        { name: 'Cópia invasora' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  // ADR-0065: o termo de cada pacote e quem contrata. A venda e o item vão juntos no caminho.
  'GET /sales/{id}/items/{itemId}/term': {
    acesso: VENDAS_LER,
    inocua: () => ({ caminho: `/sales/${rnd()}/items/${rnd()}/term`, status: [404] }),
    tenant: async (_m, v, atk, vic) => {
      await semRastro(
        v,
        'GET /sales/{id}/items/{itemId}/term',
        atk.admin,
        'get',
        (id) => `/sales/${id}/items/${vic.orcamento.itemId}/term`,
        vic.orcamento.vendaId,
      );
      await semRastro(
        v,
        'termo de um item de outro tenant pela própria venda',
        atk.admin,
        'get',
        (id) => `/sales/${atk.orcamento.vendaId}/items/${id}/term`,
        vic.orcamento.itemId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'PUT /sales/{id}/items/{itemId}/parties': {
    acesso: VENDAS_ESCREVER,
    inocua: (m) => ({
      caminho: `/sales/${rnd()}/items/${rnd()}/parties`,
      corpo: { parties: { contractorPersonId: m.A.familia.maeId }, version: 0 },
      status: [404],
    }),
    tenant: async (_m, v, atk, vic) => {
      await semRastro(
        v,
        'PUT /sales/{id}/items/{itemId}/parties',
        atk.admin,
        'put',
        (id) => `/sales/${id}/items/${vic.orcamento.itemId}/parties`,
        vic.orcamento.vendaId,
        { parties: { contractorPersonId: atk.familia.maeId }, version: 0 },
      );
      // Uma pessoa de outra rede em cada papel é recusada como quem não existe.
      for (const papel of ['contractorPersonId', 'legalRepresentativePersonId', 'debtAssumedByPersonId'] as const) {
        const res = await comoInexistente(
          v,
          `escolher uma pessoa de outro tenant em ${papel}`,
          (id) =>
            atk.admin.put(`/sales/${atk.orcamento.vendaId}/items/${atk.orcamento.itemId}/parties`, {
              parties: { [papel]: id },
              version: 0,
            }),
          vic.familia.maeId,
        );
        v.problema(`pessoa de outro tenant em ${papel}`, res, 'validation_failed', `parties.${papel}`);
      }
    },
    contencao: na(SEM_ALVO),
  },
  'POST /sales/{id}/items/{itemId}/term/print': {
    acesso: VENDAS_ESCREVER,
    inocua: () => ({ caminho: `/sales/${rnd()}/items/${rnd()}/term/print`, corpo: {}, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /sales/{id}/items/{itemId}/term/print',
        atk.admin,
        'post',
        (id) => `/sales/${id}/items/${vic.orcamento.itemId}/term/print`,
        vic.orcamento.vendaId,
        {},
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /sales/{id}/items/{itemId}/term/send': {
    acesso: VENDAS_ESCREVER,
    inocua: () => ({
      caminho: `/sales/${rnd()}/items/${rnd()}/term/send`,
      corpo: { fingerprint: 'isolamento' },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /sales/{id}/items/{itemId}/term/send',
        atk.admin,
        'post',
        (id) => `/sales/${id}/items/${vic.orcamento.itemId}/term/send`,
        vic.orcamento.vendaId,
        { fingerprint: 'isolamento' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /sales/{id}/items/{itemId}/term/cancel': {
    acesso: VENDAS_ESCREVER,
    inocua: () => ({
      caminho: `/sales/${rnd()}/items/${rnd()}/term/cancel`,
      corpo: { documentId: rnd(), reason: ISOLAMENTO },
      status: [404],
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /sales/{id}/items/{itemId}/term/cancel',
        atk.admin,
        'post',
        (id) => `/sales/${id}/items/${vic.orcamento.itemId}/term/cancel`,
        vic.orcamento.vendaId,
        { documentId: rnd(), reason: ISOLAMENTO },
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /patients/{id}/package-contracts': {
    acesso: VENDAS_LER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/patients/${rnd()}/package-contracts`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /patients/{id}/package-contracts',
        atk.admin,
        'get',
        (id) => `/patients/${id}/package-contracts`,
        vic.familia.filhoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /package-term-settings': {
    acesso: PACOTES_GERIR,
    inocua: () => ({ caminho: '/package-term-settings', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      const res = await atk.admin.get('/package-term-settings');
      if (v.status('GET /package-term-settings', res, 200)) {
        const texto = JSON.stringify(res.body);
        v.verdade('GET /package-term-settings', texto.includes(atk.unitId), 'a própria unidade não veio na lista');
        v.verdade(
          'GET /package-term-settings',
          ![vic.unitId, vic.cnpj, vic.adminId, vic.userId].some((x) => texto.includes(x)),
          'unidade, CNPJ ou pessoa de outro tenant nos dados do termo',
        );
      }
    },
    contencao: na(SEM_ALVO),
  },
  'PUT /package-term-settings/{unitId}': {
    acesso: PACOTES_GERIR,
    inocua: () => ({
      caminho: `/package-term-settings/${rnd()}`,
      corpo: {
        representativeUserId: null,
        representativeRole: null,
        contactPhone: null,
        contactEmail: null,
        version: 0,
      },
      status: [404],
    }),
    tenant: async (_m, v, atk, vic) => {
      const corpo = {
        representativeUserId: null,
        representativeRole: null,
        contactPhone: null,
        contactEmail: 'invasao@exemplo.test',
        version: 0,
      };
      await semRastro(
        v,
        'PUT /package-term-settings/{unitId}',
        atk.admin,
        'put',
        (id) => `/package-term-settings/${id}`,
        vic.unitId,
        corpo,
      );
      const res = await comoInexistente(
        v,
        'representante da clínica de outro tenant',
        (id) =>
          atk.admin.put(`/package-term-settings/${atk.unitId}`, {
            ...corpo,
            representativeUserId: id,
            representativeRole: 'Administração',
          }),
        vic.adminId,
      );
      v.problema('representante de outro tenant', res, 'validation_failed', 'representativeUserId');
    },
    contencao: na(SEM_ALVO),
  },
  'GET /package-terms': {
    acesso: PACOTES_LER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: '/package-terms', status: [200] }),
    tenant: async (m, v, atk, vic) =>
      soDoProprio(m, v, 'GET /package-terms', await atk.admin.get('/package-terms'), atk, vic, 'package_terms'),
    contencao: na(SEM_ALVO),
  },
  'POST /package-terms': {
    acesso: PACOTES_GERIR,
    inocua: () => ({ caminho: '/package-terms', corpo: {}, status: [400] }),
    tenant: na(
      'o corpo não referencia registro algum (só o texto): o rascunho nasce na rede da sessão, com a próxima versão ' +
        'contada só entre os termos dela (RLS)',
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /package-terms/{id}/publish': {
    acesso: PACOTES_GERIR,
    inocua: () => ({ caminho: `/package-terms/${rnd()}/publish`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /package-terms/:id/publish',
        atk.admin,
        'post',
        (id) => `/package-terms/${id}/publish`,
        vic.pacotes.termoId,
      ),
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- M07a — agenda (ADR-0018) e WhatsApp (ADR-0019)
  'GET /appointment-schedules/{unitId}': {
    acesso: AG_LER,
    inocua: () => ({ caminho: `/appointment-schedules/${rnd()}`, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      unidadeAlheia(v, 'grade da unidade de outro tenant', (u) => atk.admin.get(`/appointment-schedules/${u}`), vic),
    contencao: na(SEM_ALVO),
  },
  'PUT /appointment-schedules/{unitId}': {
    acesso: AG_CONFIG,
    inocua: () => ({ caminho: `/appointment-schedules/${rnd()}`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      unidadeAlheia(
        v,
        'gravar a grade da unidade de outro tenant',
        (u) =>
          atk.admin.put(`/appointment-schedules/${u}`, {
            version: 0,
            slotMinutes: 30,
            capacityPerSlot: 1,
            minNoticeMinutes: 0,
            maxAdvanceDays: 30,
            hours: [],
          }),
        vic,
      ),
    contencao: na(SEM_ALVO),
  },
  // M07c (ADR-0044): voltar ao padrão da rede.
  'POST /appointment-schedules/{unitId}/reset': {
    acesso: AG_CONFIG,
    inocua: () => ({ caminho: `/appointment-schedules/${rnd()}/reset`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      unidadeAlheia(
        v,
        'voltar ao padrão a grade da unidade de outro tenant',
        (u) => atk.admin.post(`/appointment-schedules/${u}/reset`, { version: 1 }),
        vic,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /appointment-schedules/{unitId}/exceptions': {
    acesso: AG_LER,
    inocua: () => ({
      caminho: `/appointment-schedules/${rnd()}/exceptions?from=2026-01-01&to=2026-01-31`,
      status: [400],
    }),
    tenant: (_m, v, atk, vic) =>
      unidadeAlheia(
        v,
        'exceções da grade de outro tenant',
        (u) => atk.admin.get(`/appointment-schedules/${u}/exceptions?from=2026-01-01&to=2026-12-31`),
        vic,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /appointment-schedules/{unitId}/exceptions': {
    acesso: AG_CONFIG,
    inocua: () => ({
      caminho: `/appointment-schedules/${rnd()}/exceptions`,
      corpo: {},
      status: [400],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      unidadeAlheia(
        v,
        'exceção na grade de outro tenant',
        (u) =>
          atk.admin.post(
            `/appointment-schedules/${u}/exceptions`,
            { date: '2099-11-20', kind: 'closed', reason: ISOLAMENTO },
            chave(),
          ),
        vic,
      ),
    contencao: na(SEM_ALVO),
  },
  'DELETE /appointment-schedules/{unitId}/exceptions/{id}': {
    acesso: AG_CONFIG,
    inocua: () => ({ caminho: `/appointment-schedules/${rnd()}/exceptions/${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await unidadeAlheia(
        v,
        'remover exceção da unidade de outro tenant',
        (u) => atk.admin.delete(`/appointment-schedules/${u}/exceptions/${vic.agenda.excecaoId}`),
        vic,
      );
      await semRastro(
        v,
        'DELETE /appointment-schedules/:unitId/exceptions/:id (exceção de outro tenant na própria unidade)',
        atk.admin,
        'delete',
        (id) => `/appointment-schedules/${atk.unitId}/exceptions/${id}`,
        vic.agenda.excecaoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /appointments': {
    acesso: AG_LER,
    inocua: () => ({ caminho: `/appointments?unitId=${rnd()}&from=2026-01-01&to=2026-01-31`, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      const de = new Date(m.t.clock.now().getTime() - 86_400_000).toISOString().slice(0, 10);
      const ate = new Date(m.t.clock.now().getTime() + 20 * 86_400_000).toISOString().slice(0, 10);
      const res = await atk.admin.get(`/appointments?unitId=${atk.unitId}&from=${de}&to=${ate}`);
      semIdsDe(v, 'GET /appointments', res, vic);
      v.verdade(
        'GET /appointments: o próprio agendamento aparece',
        JSON.stringify(res.body).includes(atk.agenda.agendamentoId),
        'lista sem o agendamento da rede',
      );
      if (JSON.stringify(res.body).includes(vic.agenda.agendamentoId))
        v.falha('GET /appointments', 'traz o agendamento da outra rede');
      await unidadeAlheia(
        v,
        'agenda da unidade de outro tenant',
        (u) => atk.admin.get(`/appointments?unitId=${u}&from=${de}&to=${ate}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /appointments/availability': {
    acesso: AG_LER,
    inocua: () => ({ caminho: `/appointments/availability?unitId=${rnd()}&date=2026-01-01`, status: [400] }),
    tenant: listaDaUnidade(
      'GET /appointments/availability',
      (u) => `/appointments/availability?unitId=${u}&date=2099-01-05`,
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /appointments/calendar': {
    acesso: AG_LER,
    inocua: () => ({
      caminho: `/appointments/calendar?unitId=${rnd()}&from=2026-01-01&to=2026-01-31`,
      status: [400],
    }),
    tenant: listaDaUnidade(
      'GET /appointments/calendar',
      (u) => `/appointments/calendar?unitId=${u}&from=2099-01-01&to=2099-01-31`,
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /calendar-feeds': {
    acesso: AG_LER,
    inocua: () => ({ caminho: '/calendar-feeds', status: [200] }),
    tenant: na('lista só os links do próprio usuário da sessão (filtro pelo userId, sob a RLS do tenant)'),
    contencao: na(SEM_ALVO),
  },
  'POST /calendar-feeds': {
    acesso: AG_LER,
    inocua: () => ({ caminho: '/calendar-feeds', corpo: { unitId: rnd() }, status: [400], idempotente: true }),
    tenant: (_m, v, atk, vic) =>
      unidadeAlheia(
        v,
        'gerar o link da agenda com a unidade de outro tenant',
        (unitId) => atk.admin.post('/calendar-feeds', { unitId }, chave()),
        vic,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /calendar-feeds/{id}/renew': {
    acesso: AG_LER,
    inocua: () => ({ caminho: `/calendar-feeds/${rnd()}/renew`, corpo: {}, status: [404], idempotente: true }),
    tenant: porId(
      'POST /calendar-feeds/:id/renew',
      'post',
      (id) => `/calendar-feeds/${id}/renew`,
      (vic) => vic.agenda.linkId,
      () => ({}),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /calendar-feeds/{id}/revoke': {
    acesso: AG_LER,
    inocua: () => ({ caminho: `/calendar-feeds/${rnd()}/revoke`, corpo: {}, status: [404], idempotente: true }),
    tenant: porId(
      'POST /calendar-feeds/:id/revoke',
      'post',
      (id) => `/calendar-feeds/${id}/revoke`,
      (vic) => vic.agenda.linkId,
      () => ({}),
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /calendar-feeds/network': {
    acesso: permissao('admin.users.manage'),
    inocua: () => ({ caminho: '/calendar-feeds/network', status: [200] }),
    tenant: na('lista só os links das unidades do administrador, sob a RLS do tenant da sessão'),
    contencao: na(SEM_ALVO),
  },
  'POST /calendar-feeds/network/{id}/revoke': {
    acesso: permissao('admin.users.manage'),
    inocua: () => ({ caminho: `/calendar-feeds/network/${rnd()}/revoke`, corpo: {}, status: [404], idempotente: true }),
    tenant: porId(
      'POST /calendar-feeds/network/:id/revoke',
      'post',
      (id) => `/calendar-feeds/network/${id}/revoke`,
      (vic) => vic.agenda.linkId,
      () => ({}),
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /calendar-feeds/{file}': {
    acesso: { tipo: 'publica' },
    inocua: () => ({ caminho: `/calendar-feeds/${'a'.repeat(43)}.ics`, status: [404] }),
    tenant: na(
      'pública: a rede vem do hash do token (função SECURITY DEFINER), nunca da requisição; link de outra rede, revogado ou vencido responde como inexistente',
    ),
    contencao: na(SEM_ALVO),
  },
  // M07c (ADR-0044): a agenda automática, a fila e o próximo horário; sem unidade, só as unidades da própria rede.
  'GET /appointments/agenda': {
    acesso: AG_LER,
    inocua: () => ({ caminho: `/appointments/agenda?unitId=${rnd()}&from=2026-01-05&to=2026-01-11`, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      await listaDaUnidade(
        'GET /appointments/agenda',
        (u) => `/appointments/agenda?unitId=${u}&from=2099-01-05&to=2099-01-11`,
      )(m, v, atk, vic);
      semIdsDe(
        v,
        'GET /appointments/agenda (todas as unidades)',
        await atk.admin.get('/appointments/agenda?from=2099-01-05&to=2099-01-11'),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /appointments/queue': {
    acesso: AG_LER,
    inocua: () => ({ caminho: `/appointments/queue?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /appointments/queue', (u) => `/appointments/queue?unitId=${u}`),
    contencao: na(SEM_ALVO),
  },
  'GET /appointments/next-available': {
    acesso: AG_LER,
    inocua: () => ({ caminho: `/appointments/next-available?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /appointments/next-available', (u) => `/appointments/next-available?unitId=${u}`),
    contencao: na(SEM_ALVO),
  },
  'POST /appointments/fit-in': {
    acesso: AG_GERIR,
    inocua: () => ({ caminho: '/appointments/fit-in', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      // A pessoa e a vacina de outro tenant valem o mesmo que um id inexistente; a unidade, recusada.
      await comoInexistente(
        v,
        'encaixar a pessoa de outro tenant',
        (id) =>
          atk.admin.post(
            '/appointments/fit-in',
            { unitId: atk.unitId, patientId: id, mode: 'walk_in', items: [{ vaccineId: atk.suprimentos.vacinaId }] },
            chave(),
          ),
        vic.familia.filhoId,
      );
      await comoInexistente(
        v,
        'encaixar com a vacina de outro tenant',
        (id) =>
          atk.admin.post(
            '/appointments/fit-in',
            { unitId: atk.unitId, patientId: atk.familia.filhoId, mode: 'walk_in', items: [{ vaccineId: id }] },
            chave(),
          ),
        vic.suprimentos.vacinaId,
      );
      await unidadeAlheia(
        v,
        'encaixar na unidade de outro tenant',
        (unitId) =>
          atk.admin.post(
            '/appointments/fit-in',
            {
              unitId,
              patientId: atk.familia.filhoId,
              mode: 'walk_in',
              items: [{ vaccineId: atk.suprimentos.vacinaId }],
            },
            chave(),
          ),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /appointments/follow-up': {
    acesso: AG_LER,
    inocua: () => ({ caminho: `/appointments/follow-up?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /appointments/follow-up', (u) => `/appointments/follow-up?unitId=${u}`),
    contencao: na(SEM_ALVO),
  },
  'GET /appointments/next-doses': {
    acesso: AG_GERIR,
    inocua: () => ({ caminho: `/appointments/next-doses?unitId=${rnd()}&patientId=${rnd()}`, status: [400] }),
    // A pessoa da outra rede responde como uma inexistente, sem rastro; a unidade da outra rede é recusada.
    tenant: async (_m, v, atk, vic) => {
      await semRastro(
        v,
        'GET /appointments/next-doses',
        atk.admin,
        'get',
        (id) => `/appointments/next-doses?unitId=${atk.unitId}&patientId=${id}`,
        vic.familia.filhoId,
      );
      await unidadeAlheia(
        v,
        'GET /appointments/next-doses com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/appointments/next-doses?unitId=${unitId}&patientId=${vic.familia.filhoId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  // (0.52.0) As vacinas para agendar: o catálogo e os preços da própria rede, nunca os da outra.
  'GET /appointments/vaccine-options': {
    acesso: AG_GERIR,
    inocua: () => ({ caminho: `/appointments/vaccine-options?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /appointments/vaccine-options', (u) => `/appointments/vaccine-options?unitId=${u}`),
    contencao: na(SEM_ALVO),
  },
  // (0.46.0, A5) As faltas da pessoa: como as próximas doses, a pessoa da outra rede responde como inexistente.
  'GET /appointments/attendance': {
    acesso: AG_GERIR,
    inocua: () => ({ caminho: `/appointments/attendance?unitId=${rnd()}&patientId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await semRastro(
        v,
        'GET /appointments/attendance',
        atk.admin,
        'get',
        (id) => `/appointments/attendance?unitId=${atk.unitId}&patientId=${id}`,
        vic.familia.filhoId,
      );
      await unidadeAlheia(
        v,
        'GET /appointments/attendance com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/appointments/attendance?unitId=${unitId}&patientId=${vic.familia.filhoId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  // (0.46.0, A5) A ocupação da grade: só contagens da unidade.
  'GET /appointments/occupancy': {
    acesso: AG_LER,
    inocua: () => ({
      caminho: `/appointments/occupancy?unitId=${rnd()}&from=2026-01-01&to=2026-01-07`,
      status: [400],
    }),
    tenant: listaDaUnidade(
      'GET /appointments/occupancy',
      (u) => `/appointments/occupancy?unitId=${u}&from=2099-01-05&to=2099-01-11`,
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /appointments/{id}': {
    acesso: AG_LER,
    inocua: () => ({ caminho: `/appointments/${rnd()}`, status: [404] }),
    tenant: porId(
      'GET /appointments/:id',
      'get',
      (id) => `/appointments/${id}`,
      (vic) => vic.agenda.agendamentoId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /appointments': {
    acesso: AG_GERIR,
    inocua: () => ({ caminho: '/appointments', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      // A pessoa e a vacina de outro tenant valem o mesmo que um id inexistente (nada é criado).
      await comoInexistente(
        v,
        'agendar a pessoa de outro tenant',
        (id) =>
          atk.admin.post(
            '/appointments',
            {
              unitId: atk.unitId,
              patientId: id,
              startsAt: atk.agenda.horario,
              items: [{ vaccineId: atk.suprimentos.vacinaId }],
            },
            chave(),
          ),
        vic.familia.filhoId,
      );
      await comoInexistente(
        v,
        'agendar a vacina de outro tenant',
        (id) =>
          atk.admin.post(
            '/appointments',
            {
              unitId: atk.unitId,
              patientId: atk.familia.filhoId,
              startsAt: atk.agenda.horario,
              items: [{ vaccineId: id }],
            },
            chave(),
          ),
        vic.suprimentos.vacinaId,
      );
      await comoInexistente(
        v,
        'agendar a dose vendida em outro tenant',
        (id) =>
          atk.admin.post(
            '/appointments',
            {
              unitId: atk.unitId,
              patientId: atk.familia.filhoId,
              startsAt: atk.agenda.horario,
              items: [{ entitlementId: id }],
            },
            chave(),
          ),
        vic.comercial.direitoId,
      );
      await unidadeAlheia(
        v,
        'agendar na unidade de outro tenant',
        (u) =>
          atk.admin.post(
            '/appointments',
            {
              unitId: u,
              patientId: atk.familia.filhoId,
              startsAt: atk.agenda.horario,
              items: [{ vaccineId: atk.suprimentos.vacinaId }],
            },
            chave(),
          ),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  // (0.47.0, A2) A proposta do esquema e o agendamento de todas as doses: pelo agendamento, como as outras ações.
  'GET /appointments/{id}/series': {
    acesso: AG_GERIR,
    inocua: () => ({ caminho: `/appointments/${rnd()}/series`, status: [404] }),
    tenant: porId(
      'GET /appointments/:id/series',
      'get',
      (id) => `/appointments/${id}/series`,
      (vic) => vic.agenda.agendamentoId,
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /appointments/{id}/series': {
    acesso: AG_GERIR,
    inocua: () => ({ caminho: `/appointments/${rnd()}/series`, corpo: {}, status: [400], idempotente: true }),
    tenant: porId(
      'POST /appointments/:id/series',
      'post',
      (id) => `/appointments/${id}/series`,
      (vic) => vic.agenda.agendamentoId,
      (atk) => ({ appointments: [{ startsAt: atk.agenda.horario, items: [{ vaccineId: atk.suprimentos.vacinaId }] }] }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /appointments/{id}/reschedule': {
    acesso: AG_GERIR,
    inocua: () => ({ caminho: `/appointments/${rnd()}/reschedule`, corpo: {}, status: [400], idempotente: true }),
    tenant: porId(
      'POST /appointments/:id/reschedule',
      'post',
      (id) => `/appointments/${id}/reschedule`,
      (vic) => vic.agenda.agendamentoId,
      (atk) => ({ version: 1, startsAt: atk.agenda.horario }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /appointments/{id}/cancel': {
    acesso: AG_GERIR,
    inocua: () => ({ caminho: `/appointments/${rnd()}/cancel`, corpo: {}, status: [400], idempotente: true }),
    tenant: porId(
      'POST /appointments/:id/cancel',
      'post',
      (id) => `/appointments/${id}/cancel`,
      (vic) => vic.agenda.agendamentoId,
      () => ({ version: 1, reason: 'other' }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /appointments/{id}/check-in': {
    acesso: AG_GERIR,
    inocua: () => ({ caminho: `/appointments/${rnd()}/check-in`, corpo: {}, status: [400], idempotente: true }),
    tenant: porId(
      'POST /appointments/:id/check-in',
      'post',
      (id) => `/appointments/${id}/check-in`,
      (vic) => vic.agenda.agendamentoId,
      () => ({ version: 1 }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /appointments/{id}/start': {
    acesso: AG_ATENDER,
    inocua: () => ({ caminho: `/appointments/${rnd()}/start`, corpo: {}, status: [400], idempotente: true }),
    tenant: porId(
      'POST /appointments/:id/start',
      'post',
      (id) => `/appointments/${id}/start`,
      (vic) => vic.agenda.agendamentoId,
      () => ({ version: 1 }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /appointments/{id}/complete': {
    acesso: AG_ATENDER,
    inocua: () => ({ caminho: `/appointments/${rnd()}/complete`, corpo: {}, status: [400], idempotente: true }),
    tenant: porId(
      'POST /appointments/:id/complete',
      'post',
      (id) => `/appointments/${id}/complete`,
      (vic) => vic.agenda.agendamentoId,
      () => ({ version: 1 }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /appointments/{id}/leave': {
    acesso: AG_ATENDER,
    inocua: () => ({ caminho: `/appointments/${rnd()}/leave`, corpo: {}, status: [400], idempotente: true }),
    tenant: porId(
      'POST /appointments/:id/leave',
      'post',
      (id) => `/appointments/${id}/leave`,
      (vic) => vic.agenda.agendamentoId,
      () => ({ version: 1 }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /appointments/{id}/no-show': {
    acesso: AG_GERIR,
    inocua: () => ({ caminho: `/appointments/${rnd()}/no-show`, corpo: {}, status: [400], idempotente: true }),
    tenant: porId(
      'POST /appointments/:id/no-show',
      'post',
      (id) => `/appointments/${id}/no-show`,
      (vic) => vic.agenda.agendamentoId,
      () => ({ version: 1 }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /appointments/{id}/contacts': {
    acesso: AG_GERIR,
    inocua: () => ({ caminho: `/appointments/${rnd()}/contacts`, corpo: {}, status: [400], idempotente: true }),
    tenant: porId(
      'POST /appointments/:id/contacts',
      'post',
      (id) => `/appointments/${id}/contacts`,
      (vic) => vic.agenda.agendamentoId,
      () => ({ channel: 'phone_call', outcome: 'no_answer' }),
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /webhooks/whatsapp': {
    acesso: { tipo: 'publica' },
    inocua: () => ({ caminho: '/webhooks/whatsapp?hub.mode=subscribe', status: [404] }),
    tenant: na('pública e só no modo real: não lê nem recebe dado de tenant (devolve só o desafio da inscrição)'),
    contencao: na(SEM_ALVO),
  },
  'POST /webhooks/whatsapp': {
    acesso: { tipo: 'publica' },
    inocua: () => ({ caminho: '/webhooks/whatsapp', corpo: {}, status: [404] }),
    tenant: na(
      'pública e só no modo real: o tenant vem do envio (id do provedor ou número da resposta), nunca do corpo, e só depois da assinatura conferida',
    ),
    semCsrf:
      'webhook da Meta, de servidor a servidor, sem cookie nem navegador: a assinatura HMAC do corpo cru substitui a proteção CSRF',
    contencao: na(SEM_ALVO),
  },
  // Cartão de vacinas (ADR-0014)
  'GET /patients/{id}/vaccination-record': {
    acesso: APLIC_LER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/patients/${rnd()}/vaccination-record`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /patients/:id/vaccination-record',
        atk.admin,
        'get',
        (id) => `/patients/${id}/vaccination-record`,
        vic.familia.filhoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /patients/{id}/external-doses': {
    acesso: APLIC_ESCREVER,
    inocua: () => ({ caminho: `/patients/${rnd()}/external-doses`, corpo: {}, status: [400], idempotente: true }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'dose de outro local na pessoa de outro tenant',
        atk.admin,
        'post',
        (id) => `/patients/${id}/external-doses`,
        vic.familia.filhoId,
        {
          vaccineName: 'BCG',
          cardGroup: 'bcg',
          dose: 'DU',
          appliedOn: '2020-01-10',
          place: 'public_network',
          source: 'vaccination_card',
        },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /external-doses/{id}/void': {
    acesso: APLIC_ESCREVER,
    inocua: () => ({ caminho: `/external-doses/${rnd()}/void`, corpo: {}, status: [400], idempotente: true }),
    tenant: (_m, v, atk) =>
      semRastro(
        v,
        'anulação de dose de outro local inexistente para o atacante',
        atk.admin,
        'post',
        (id) => `/external-doses/${id}/void`,
        rnd(),
        { reason: 'Tentativa de outro tenant' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /users/{id}/professional-registry': {
    acesso: USUARIOS,
    inocua: () => ({ caminho: `/users/${rnd()}/professional-registry`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /users/:id/professional-registry',
        atk.admin,
        'get',
        (id) => `/users/${id}/professional-registry`,
        vic.userId,
      ),
    contencao: async (m, v) => {
      await semRastro(
        v,
        'gerente lê o registro profissional de usuário de rede',
        m.nav.gerente,
        'get',
        (id) => `/users/${id}/professional-registry`,
        m.alvo.rede,
      );
      v.status(
        'controle: gerente lê o registro do caixa da MCZ',
        await m.nav.gerente.get(`/users/${m.alvo.livre}/professional-registry`),
        200,
      );
    },
  },
  'PUT /users/{id}/professional-registry': {
    acesso: USUARIOS,
    inocua: () => ({ caminho: `/users/${rnd()}/professional-registry`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PUT /users/:id/professional-registry',
        atk.admin,
        'put',
        (id) => `/users/${id}/professional-registry`,
        vic.userId,
        { registry: null },
      ),
    contencao: async (m, v) => {
      await semRastro(
        v,
        'gerente altera o registro profissional de usuário de rede',
        m.nav.gerente,
        'put',
        (id) => `/users/${id}/professional-registry`,
        m.alvo.rede,
        { registry: null },
      );
    },
  },
  'POST /patients/cpf-lookup': {
    acesso: PACIENTES_ESCREVER,
    inocua: () => ({ caminho: '/patients/cpf-lookup', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      // ADR-0012/ADR-0046: a consulta (só o CPF) vai ao fornecedor (simulado no teste) e nunca lê o cadastro de outra rede.
      const res = await atk.admin.post('/patients/cpf-lookup', { cpf: vic.familia.maeCpf });
      if (!v.status('POST /patients/cpf-lookup', res, 200)) return;
      const body = res.body as { fullName: string | null; source: string };
      v.igual('cpf-lookup: a resposta vem do fornecedor', body.source, 'simulated');
      v.igual('cpf-lookup: o nome não é o do cadastro da outra rede', body.fullName === vic.familia.nomeMae, false);
    },
    contencao: na(SEM_ALVO),
  },
  'POST /addresses/cep-lookup': {
    // ADR-0039: quem cadastra endereço — o do paciente (`patients.write`) ou o da unidade (`admin.units.manage`).
    acesso: permissao(['patients.write', 'admin.units.manage']),
    inocua: () => ({ caminho: '/addresses/cep-lookup', corpo: {}, status: [400] }),
    tenant: na(
      'o corpo só leva o CEP e a resposta é o endereço público do CEP (do provedor ou do cache em memória, igual para ' +
        'qualquer rede); nada é lido nem gravado no banco (provado em test/addresses/cep-lookup.e2e.test.ts)',
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /patients': {
    acesso: PACIENTES_ESCREVER,
    inocua: () => ({ caminho: '/patients', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const cpf = cpfValido();
      await comoInexistente(
        v,
        'POST /patients com responsável da outra rede',
        (id) =>
          atk.admin.post(
            '/patients',
            {
              fullName: 'Pessoa Tentativa de Vínculo',
              cpf,
              phones: [{ number: '82 98111-2233' }],
              isPatient: false,
              guardians: [{ guardianId: id, relationship: 'other', isLegal: false, isFinancial: true }],
            },
            chave(),
          ),
        vic.familia.maeId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /patients/{id}': {
    acesso: PACIENTES_LER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/patients/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'GET /patients/:id', atk.admin, 'get', (id) => `/patients/${id}`, vic.familia.filhoId),
    contencao: na(SEM_ALVO),
  },
  'PATCH /patients/{id}': {
    acesso: PACIENTES_ESCREVER,
    inocua: () => ({ caminho: `/patients/${rnd()}`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(v, 'PATCH /patients/:id', atk.admin, 'patch', (id) => `/patients/${id}`, vic.familia.maeId, {
        socialName: 'Invasão',
        version: 1,
      }),
    contencao: na(SEM_ALVO),
  },
  'POST /patients/{id}/reveal-identifiers': {
    acesso: permissao('patients.identifiers.reveal'),
    inocua: () => ({ caminho: `/patients/${rnd()}/reveal-identifiers`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /patients/:id/reveal-identifiers',
        atk.admin,
        'post',
        (id) => `/patients/${id}/reveal-identifiers`,
        vic.familia.maeId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /patients/{id}/inactivate': {
    acesso: PACIENTES_ESCREVER,
    inocua: () => ({ caminho: `/patients/${rnd()}/inactivate`, corpo: {}, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      await semRastro(
        v,
        'POST /patients/:id/inactivate',
        atk.admin,
        'post',
        (id) => `/patients/${id}/inactivate`,
        vic.familia.maeId,
        { reason: 'titular_request', version: 1 },
      );
      // "Duplicado de" um cadastro da outra rede ≡ cadastro inexistente (nada muda aqui).
      const versao = await versaoAtual(m, atk, atk.familia.maeId);
      await comoInexistente(
        v,
        'POST /patients/:id/inactivate (duplicado de cadastro da outra rede)',
        (id) =>
          atk.admin.post(`/patients/${atk.familia.maeId}/inactivate`, {
            reason: 'duplicate',
            duplicateOfId: id,
            version: versao,
          }),
        vic.familia.maeId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /patients/{id}/reactivate': {
    acesso: PACIENTES_ESCREVER,
    inocua: () => ({ caminho: `/patients/${rnd()}/reactivate`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /patients/:id/reactivate',
        atk.admin,
        'post',
        (id) => `/patients/${id}/reactivate`,
        vic.familia.maeId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  // ADR-0040: as mães já cadastradas como responsáveis legais dos menores sem responsável (só contagens).
  'GET /patients/mother-links/preview': {
    acesso: permissao('admin.data.import', 'network'),
    csrfNaLeitura: true,
    inocua: () => ({ caminho: '/patients/mother-links/preview', status: [200] }),
    tenant: na(
      'sem id, filtro nem referência: a procura roda na transação do tenant da sessão (RLS em patients e ' +
        'patient_guardians) e devolve só contagens; o menor da outra rede é provado fora da fotografia',
    ),
    tenantForaDaFotografia: (m, v, atk, vic) => maesDeOutraRede(m, v, atk, vic, false),
    contencao: na(SEM_ALVO),
  },
  'POST /patients/mother-links': {
    acesso: permissao('admin.data.import', 'network'),
    inocua: () => ({ caminho: '/patients/mother-links', corpo: {}, status: [400], idempotente: true }),
    tenant: na(
      'o corpo só leva o número da prévia; a procura e a gravação rodam na transação do tenant da sessão (RLS) e o ' +
        'menor da outra rede é provado fora da fotografia (a ligação que o contaria é recusada)',
    ),
    tenantForaDaFotografia: (m, v, atk, vic) => maesDeOutraRede(m, v, atk, vic, true),
    contencao: na(SEM_ALVO),
  },
  // ADR-0069: o sexo que falta, deduzido do primeiro nome (só contagens).
  'GET /patients/sex-backfill/preview': {
    acesso: permissao('admin.data.import', 'network'),
    csrfNaLeitura: true,
    inocua: () => ({ caminho: '/patients/sex-backfill/preview', status: [200] }),
    tenant: na(
      'sem id, filtro nem referência: a procura roda na transação do tenant da sessão (RLS em patients) e devolve ' +
        'só contagens; o paciente sem sexo da outra rede é provado fora da fotografia',
    ),
    tenantForaDaFotografia: (m, v, atk, vic) => sexoDeOutraRede(m, v, atk, vic, false),
    contencao: na(SEM_ALVO),
  },
  'POST /patients/sex-backfill': {
    acesso: permissao('admin.data.import', 'network'),
    inocua: () => ({ caminho: '/patients/sex-backfill', corpo: {}, status: [400], idempotente: true }),
    tenant: na(
      'o corpo só leva o número da prévia; a procura e a gravação rodam na transação do tenant da sessão (RLS) e o ' +
        'paciente da outra rede é provado fora da fotografia (a gravação que o contaria é recusada)',
    ),
    tenantForaDaFotografia: (m, v, atk, vic) => sexoDeOutraRede(m, v, atk, vic, true),
    contencao: na(SEM_ALVO),
  },
  'POST /patients/{id}/guardians': {
    acesso: PACIENTES_ESCREVER,
    inocua: () => ({ caminho: `/patients/${rnd()}/guardians`, corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const vinculo = { relationship: 'other', isLegal: false, isFinancial: true };
      const alvo = await atk.admin.post(
        `/patients/${vic.familia.filhoId}/guardians`,
        { ...vinculo, guardianId: atk.familia.maeId },
        chave(),
      );
      const inexistente = await atk.admin.post(
        `/patients/${rnd()}/guardians`,
        { ...vinculo, guardianId: atk.familia.maeId },
        chave(),
      );
      v.indistinguivel('POST /patients/:id/guardians (dependente da outra rede)', alvo, inexistente);
      await comoInexistente(
        v,
        'POST /patients/:id/guardians (responsável da outra rede)',
        (id) => atk.admin.post(`/patients/${atk.familia.maeId}/guardians`, { ...vinculo, guardianId: id }, chave()),
        vic.familia.maeId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'PATCH /patients/{id}/guardians/{linkId}': {
    acesso: PACIENTES_ESCREVER,
    inocua: () => ({ caminho: `/patients/${rnd()}/guardians/${rnd()}`, corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const corpo = { isFinancial: false };
      await semRastro(
        v,
        'PATCH /patients/:id/guardians/:linkId',
        atk.admin,
        'patch',
        (id) => `/patients/${vic.familia.filhoId}/guardians/${id}`,
        vic.familia.vinculoId,
        corpo,
      );
      await semRastro(
        v,
        'PATCH /patients/:id/guardians/:linkId (vínculo da outra rede na pessoa daqui)',
        atk.admin,
        'patch',
        (id) => `/patients/${atk.familia.filhoId}/guardians/${id}`,
        vic.familia.vinculoId,
        corpo,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /patients/{id}/guardians/{linkId}/end': {
    acesso: PACIENTES_ESCREVER,
    inocua: () => ({ caminho: `/patients/${rnd()}/guardians/${rnd()}/end`, corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const corpo = { reason: 'Tentativa de outra rede' };
      await semRastro(
        v,
        'POST /patients/:id/guardians/:linkId/end',
        atk.admin,
        'post',
        (id) => `/patients/${vic.familia.filhoId}/guardians/${id}/end`,
        vic.familia.vinculoId,
        corpo,
      );
      await semRastro(
        v,
        'POST /patients/:id/guardians/:linkId/end (vínculo da outra rede na pessoa daqui)',
        atk.admin,
        'post',
        (id) => `/patients/${atk.familia.filhoId}/guardians/${id}/end`,
        vic.familia.vinculoId,
        corpo,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /patients/{id}/consents': {
    acesso: PACIENTES_LER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/patients/${rnd()}/consents`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /patients/:id/consents',
        atk.admin,
        'get',
        (id) => `/patients/${id}/consents`,
        vic.familia.filhoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /patients/{id}/consents': {
    acesso: PACIENTES_ESCREVER,
    inocua: () => ({ caminho: `/patients/${rnd()}/consents`, corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const revogar = { purpose: 'vaccination_reminders', channels: [], givenBy: 'self', method: 'verbal_in_person' };
      const alvo = await atk.admin.post(`/patients/${vic.familia.maeId}/consents`, revogar, chave());
      const inexistente = await atk.admin.post(`/patients/${rnd()}/consents`, revogar, chave());
      v.indistinguivel('POST /patients/:id/consents (pessoa da outra rede)', alvo, inexistente);
      await comoInexistente(
        v,
        'POST /patients/:id/consents (termo da outra rede)',
        (id) =>
          atk.admin.post(
            `/patients/${atk.familia.maeId}/consents`,
            { ...revogar, channels: ['sms'], termId: id },
            chave(),
          ),
        vic.familia.termoId,
      );
      await comoInexistente(
        v,
        'POST /patients/:id/consents (responsável da outra rede)',
        (id) =>
          atk.admin.post(
            `/patients/${atk.familia.filhoId}/consents`,
            {
              ...revogar,
              channels: ['sms'],
              termId: atk.familia.termoId,
              givenBy: 'guardian',
              givenByGuardianId: id,
            },
            chave(),
          ),
        vic.familia.maeId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /consent-terms': {
    acesso: PACIENTES_LER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: '/consent-terms', status: [200] }),
    tenant: async (m, v, atk, vic) =>
      soDoProprio(m, v, 'GET /consent-terms', await atk.admin.get('/consent-terms'), atk, vic, 'consent_terms'),
    contencao: na(SEM_ALVO),
  },
  'POST /consent-terms': {
    acesso: permissao('admin.settings.manage', 'network'),
    inocua: () => ({ caminho: '/consent-terms', corpo: {}, status: [400] }),
    tenant: na(
      'o corpo não referencia registro algum (finalidade e texto): o rascunho nasce na rede da sessão, com a ' +
        'próxima versão contada só entre os termos dela (RLS)',
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /consent-terms/{id}/publish': {
    acesso: permissao('admin.settings.manage', 'network'),
    inocua: () => ({ caminho: `/consent-terms/${rnd()}/publish`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /consent-terms/:id/publish',
        atk.admin,
        'post',
        (id) => `/consent-terms/${id}/publish`,
        vic.familia.termoId,
      ),
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- Etapa 4a: financeiro
  'GET /finance/accounts': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: `/finance/accounts?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(v, 'GET /finance/accounts', await atk.admin.get('/finance/accounts'), vic);
      await unidadeAlheia(
        v,
        'GET /finance/accounts com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/finance/accounts?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /finance/accounts': {
    acesso: FIN_CONFIG,
    inocua: () => ({ caminho: '/finance/accounts', corpo: {}, status: [400], idempotente: true }),
    tenant: (_m, v, atk, vic) =>
      unidadeAlheia(
        v,
        'cofre na unidade de outro tenant',
        (unitId) => atk.admin.post('/finance/accounts', { kind: 'safe', name: 'Cofre intruso', unitId }, chave()),
        vic,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /finance/accounts/{id}': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: `/finance/accounts/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /finance/accounts/{id}',
        atk.admin,
        'get',
        (id) => `/finance/accounts/${id}`,
        vic.comercial.contaBancoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'PATCH /finance/accounts/{id}': {
    acesso: FIN_CONFIG,
    inocua: () => ({
      caminho: `/finance/accounts/${rnd()}`,
      corpo: { version: 1, name: 'Invasão', bankCode: '001', branch: '1', accountNumber: '1' },
      status: [404],
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /finance/accounts/{id}',
        atk.admin,
        'patch',
        (id) => `/finance/accounts/${id}`,
        vic.comercial.contaBancoId,
        { version: 1, name: 'Invasão', bankCode: '001', branch: '1', accountNumber: '1' },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/accounts/{id}/deactivate': {
    acesso: FIN_CONFIG,
    inocua: () => ({ caminho: `/finance/accounts/${rnd()}/deactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/accounts/{id}/deactivate',
        atk.admin,
        'post',
        (id) => `/finance/accounts/${id}/deactivate`,
        vic.comercial.contaBancoId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/accounts/{id}/reactivate': {
    acesso: FIN_CONFIG,
    inocua: () => ({ caminho: `/finance/accounts/${rnd()}/reactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/accounts/{id}/reactivate',
        atk.admin,
        'post',
        (id) => `/finance/accounts/${id}/reactivate`,
        vic.comercial.contaBancoId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /finance/openings': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: `/finance/openings?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(v, 'GET /finance/openings', await atk.admin.get('/finance/openings'), vic);
      await unidadeAlheia(
        v,
        'GET /finance/openings com a unidade de outro tenant',
        (unitId) => atk.admin.get(`/finance/openings?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /finance/openings': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: '/finance/openings', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const contexto = 'saldo inicial numa conta de outro tenant';
      const alvo = await comoInexistente(
        v,
        contexto,
        (id) => atk.admin.post('/finance/openings', { accountId: id, amount: '1.00' }, chave()),
        vic.comercial.cofreId,
      );
      v.problema(contexto, alvo, 'validation_failed', 'accountId');
    },
    contencao: na(SEM_ALVO),
  },
  'POST /finance/openings/{id}/approve': {
    acesso: FIN_APROVAR,
    inocua: () => ({ caminho: `/finance/openings/${rnd()}/approve`, status: [404], idempotente: true }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/openings/{id}/approve',
        atk.admin,
        'post',
        (id) => `/finance/openings/${id}/approve`,
        vic.comercial.saldoInicialId,
        undefined,
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/openings/{id}/reject': {
    acesso: FIN_APROVAR,
    inocua: () => ({
      caminho: `/finance/openings/${rnd()}/reject`,
      corpo: { reason: 'Teste de isolamento' },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/openings/{id}/reject',
        atk.admin,
        'post',
        (id) => `/finance/openings/${id}/reject`,
        vic.comercial.saldoInicialId,
        { reason: 'Teste de isolamento' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /finance/unit-settings/{unitId}': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: `/finance/unit-settings/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /finance/unit-settings/:unitId',
        atk.admin,
        'get',
        (id) => `/finance/unit-settings/${id}`,
        vic.unitId,
      ),
    contencao: na(SEM_ALVO),
  },
  'PUT /finance/unit-settings/{unitId}': {
    acesso: FIN_CONFIG,
    inocua: () => ({
      caminho: `/finance/unit-settings/${rnd()}`,
      corpo: { receivingAccountId: null, cashTolerance: '1.00', cashExpenseLimit: '100.00', version: 1 },
      status: [404],
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PUT /finance/unit-settings/:unitId',
        atk.admin,
        'put',
        (id) => `/finance/unit-settings/${id}`,
        vic.unitId,
        {
          receivingAccountId: null,
          cashTolerance: '1.00',
          cashExpenseLimit: '100.00',
          version: 1,
        },
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /finance/acquirers': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: '/finance/acquirers', status: [200] }),
    tenant: async (_m, v, atk, vic) =>
      semIdsDe(v, 'GET /finance/acquirers', await atk.admin.get('/finance/acquirers'), vic),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/acquirers': {
    acesso: FIN_CONFIG,
    inocua: () => ({ caminho: '/finance/acquirers', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const contexto = 'adquirente com a conta de outro tenant';
      const alvo = await comoInexistente(
        v,
        contexto,
        (id) => atk.admin.post('/finance/acquirers', { name: 'Intrusa', settlementAccountId: id }, chave()),
        vic.comercial.contaBancoId,
      );
      v.problema(contexto, alvo, 'validation_failed', 'settlementAccountId');
    },
    contencao: na(SEM_ALVO),
  },
  'PATCH /finance/acquirers/{id}': {
    acesso: FIN_CONFIG,
    inocua: () => ({
      caminho: `/finance/acquirers/${rnd()}`,
      corpo: { version: 1, name: 'Invasão', settlementAccountId: rnd() },
      status: [404],
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /finance/acquirers/{id}',
        atk.admin,
        'patch',
        (id) => `/finance/acquirers/${id}`,
        vic.comercial.adquirenteId,
        { version: 1, name: 'Invasão', settlementAccountId: rnd() },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/acquirers/{id}/deactivate': {
    acesso: FIN_CONFIG,
    inocua: () => ({ caminho: `/finance/acquirers/${rnd()}/deactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/acquirers/{id}/deactivate',
        atk.admin,
        'post',
        (id) => `/finance/acquirers/${id}/deactivate`,
        vic.comercial.adquirenteId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/acquirers/{id}/reactivate': {
    acesso: FIN_CONFIG,
    inocua: () => ({ caminho: `/finance/acquirers/${rnd()}/reactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/acquirers/{id}/reactivate',
        atk.admin,
        'post',
        (id) => `/finance/acquirers/${id}/reactivate`,
        vic.comercial.adquirenteId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/acquirers/{id}/fee-rules': {
    acesso: FIN_CONFIG,
    inocua: () => ({
      caminho: `/finance/acquirers/${rnd()}/fee-rules`,
      corpo: {
        mode: 'debit',
        installmentsFrom: 1,
        installmentsTo: 1,
        feePercent: '1.00',
        firstSettlementDays: 1,
        intervalDays: 0,
      },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/acquirers/{id}/fee-rules',
        atk.admin,
        'post',
        (id) => `/finance/acquirers/${id}/fee-rules`,
        vic.comercial.adquirenteId,
        {
          mode: 'debit',
          installmentsFrom: 1,
          installmentsTo: 1,
          feePercent: '1.00',
          firstSettlementDays: 1,
          intervalDays: 0,
        },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /finance/categories': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: '/finance/categories', status: [200] }),
    tenant: async (_m, v, atk, vic) =>
      semIdsDe(v, 'GET /finance/categories', await atk.admin.get('/finance/categories'), vic),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/categories': {
    acesso: FIN_CONFIG,
    inocua: () => ({ caminho: '/finance/categories', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const contexto = 'categoria filha de uma categoria de outro tenant';
      const alvo = await comoInexistente(
        v,
        contexto,
        (id) =>
          atk.admin.post(
            '/finance/categories',
            { direction: 'expense', name: `Filha ${rnd()}`, parentId: id },
            chave(),
          ),
        vic.comercial.categoriaId,
      );
      v.problema(contexto, alvo, 'validation_failed', 'parentId');
    },
    contencao: na(SEM_ALVO),
  },
  'PATCH /finance/categories/{id}': {
    acesso: FIN_CONFIG,
    inocua: () => ({ caminho: `/finance/categories/${rnd()}`, corpo: { version: 1, name: 'Invasão' }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /finance/categories/{id}',
        atk.admin,
        'patch',
        (id) => `/finance/categories/${id}`,
        vic.comercial.categoriaId,
        { version: 1, name: 'Invasão' },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/categories/{id}/deactivate': {
    acesso: FIN_CONFIG,
    inocua: () => ({ caminho: `/finance/categories/${rnd()}/deactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/categories/{id}/deactivate',
        atk.admin,
        'post',
        (id) => `/finance/categories/${id}/deactivate`,
        vic.comercial.categoriaId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/categories/{id}/reactivate': {
    acesso: FIN_CONFIG,
    inocua: () => ({ caminho: `/finance/categories/${rnd()}/reactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/categories/{id}/reactivate',
        atk.admin,
        'post',
        (id) => `/finance/categories/${id}/reactivate`,
        vic.comercial.categoriaId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- Etapa 4a: vendas
  'GET /sale-services': {
    acesso: VENDAS_LER,
    inocua: () => ({ caminho: '/sale-services', status: [200] }),
    tenant: async (_m, v, atk, vic) => semIdsDe(v, 'GET /sale-services', await atk.admin.get('/sale-services'), vic),
    contencao: na(SEM_ALVO),
  },
  'POST /sale-services': {
    acesso: PRECOS_GERIR,
    inocua: () => ({ caminho: '/sale-services', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      // O nome é único POR tenant: o de outra rede não aparece como duplicado (não revela a existência).
      const res = await atk.admin.post('/sale-services', { name: vic.comercial.servicoNome }, chave());
      v.status('serviço com o nome de outro tenant', res, 201);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /sale-services/{id}': {
    acesso: VENDAS_LER,
    inocua: () => ({ caminho: `/sale-services/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /sale-services/{id}',
        atk.admin,
        'get',
        (id) => `/sale-services/${id}`,
        vic.comercial.servicoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'PATCH /sale-services/{id}': {
    acesso: PRECOS_GERIR,
    inocua: () => ({ caminho: `/sale-services/${rnd()}`, corpo: { version: 1, name: 'Invasão' }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /sale-services/{id}',
        atk.admin,
        'patch',
        (id) => `/sale-services/${id}`,
        vic.comercial.servicoId,
        { version: 1, name: 'Invasão' },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /sale-services/{id}/deactivate': {
    acesso: PRECOS_GERIR,
    inocua: () => ({ caminho: `/sale-services/${rnd()}/deactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /sale-services/{id}/deactivate',
        atk.admin,
        'post',
        (id) => `/sale-services/${id}/deactivate`,
        vic.comercial.servicoId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /sale-services/{id}/reactivate': {
    acesso: PRECOS_GERIR,
    inocua: () => ({ caminho: `/sale-services/${rnd()}/reactivate`, corpo: { version: 1 }, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /sale-services/{id}/reactivate',
        atk.admin,
        'post',
        (id) => `/sale-services/${id}/reactivate`,
        vic.comercial.servicoId,
        { version: 1 },
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /sale-prices/current': {
    acesso: VENDAS_LER,
    inocua: () => ({ caminho: `/sale-prices/current?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(
        v,
        'GET /sale-prices/current (própria unidade)',
        await atk.admin.get(`/sale-prices/current?unitId=${atk.unitId}`),
        vic,
      );
      await unidadeAlheia(
        v,
        'preços da unidade de outro tenant',
        (unitId) => atk.admin.get(`/sale-prices/current?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /sale-prices/table': {
    acesso: VENDAS_LER,
    inocua: () => ({ caminho: `/sale-prices/table?unitId=${rnd()}`, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(
        v,
        'GET /sale-prices/table (própria unidade)',
        await atk.admin.get(`/sale-prices/table?unitId=${atk.unitId}`),
        vic,
      );
      await unidadeAlheia(
        v,
        'tabela de preços da unidade de outro tenant',
        (unitId) => atk.admin.get(`/sale-prices/table?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /sale-prices/history': {
    acesso: VENDAS_LER,
    inocua: () => ({ caminho: `/sale-prices/history?itemKind=vaccine&itemId=${rnd()}`, status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'histórico de preço da vacina de outro tenant',
        (id) => atk.admin.get(`/sale-prices/history?itemKind=vaccine&itemId=${id}`),
        vic.suprimentos.vacinaId,
      );
      await unidadeAlheia(
        v,
        'histórico de preço na unidade de outro tenant',
        (unitId) =>
          atk.admin.get(`/sale-prices/history?itemKind=vaccine&itemId=${atk.suprimentos.vacinaId}&unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /sale-prices': {
    acesso: PRECOS_GERIR,
    inocua: () => ({ caminho: '/sale-prices', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const contexto = 'preço para a vacina de outro tenant';
      const alvo = await comoInexistente(
        v,
        contexto,
        (id) =>
          atk.admin.post('/sale-prices', { itemKind: 'vaccine', itemId: id, unitId: null, price: '1.00' }, chave()),
        vic.suprimentos.vacinaId,
      );
      v.problema(contexto, alvo, 'validation_failed', 'itemId');
      await unidadeAlheia(
        v,
        'preço na unidade de outro tenant',
        (unitId) =>
          atk.admin.post(
            '/sale-prices',
            { itemKind: 'vaccine', itemId: atk.suprimentos.vacinaId, unitId, price: '1.00' },
            chave(),
          ),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /sale-prices/{id}/cancel': {
    acesso: PRECOS_GERIR,
    inocua: () => ({ caminho: `/sale-prices/${rnd()}/cancel`, corpo: {}, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /sale-prices/{id}/cancel',
        atk.admin,
        'post',
        (id) => `/sale-prices/${id}/cancel`,
        vic.comercial.precoId,
        {},
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /settings/sale-discount-limits': {
    acesso: ALCADAS,
    inocua: () => ({ caminho: '/settings/sale-discount-limits', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const res = await atk.admin.get('/settings/sale-discount-limits');
      if (!v.status('GET /settings/sale-discount-limits', res, 200)) return;
      const [proprios, alheios] = await Promise.all([
        idsDe(m.owner, atk.tenantId, 'roles'),
        idsDe(m.owner, vic.tenantId, 'roles'),
      ]);
      const ids = (res.body as { items: { roleId: string }[] }).items.map((i) => i.roleId);
      v.verdade(
        'alçadas de desconto: lista com os papéis da rede',
        ids.length > 0,
        'lista vazia: a prova não exercitou nada',
      );
      for (const id of ids) {
        if (!proprios.has(id)) v.falha('alçadas de desconto', `papel ${id} não pertence ao tenant ${atk.nome}`);
        if (alheios.has(id)) v.falha('alçadas de desconto', `papel ${id} é do tenant ${vic.nome}`);
      }
    },
    contencao: na(SEM_ALVO),
  },
  'PUT /settings/sale-discount-limits': {
    acesso: ALCADAS,
    inocua: () => ({ caminho: '/settings/sale-discount-limits', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const contexto = 'alçada de desconto para o papel de outro tenant';
      const alvo = await comoInexistente(
        v,
        contexto,
        (id) => atk.admin.put('/settings/sale-discount-limits', { limits: [{ roleId: id, maxPercent: '1' }] }),
        vic.papeis.cashier,
      );
      v.problema(contexto, alvo, 'validation_failed', 'limits.0.roleId');
    },
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- Etapa 4a (C-13): caixa
  'GET /cash/options': {
    acesso: CAIXA_OPCOES,
    inocua: () => ({ caminho: `/cash/options?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /cash/options', (u) => `/cash/options?unitId=${u}`),
    contencao: na(SEM_ALVO),
  },
  'GET /cash/sessions/current': {
    acesso: CAIXA_OPERAR,
    inocua: () => ({ caminho: `/cash/sessions/current?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /cash/sessions/current', (u) => `/cash/sessions/current?unitId=${u}`),
    contencao: na(SEM_ALVO),
  },
  'POST /cash/sessions': {
    acesso: CAIXA_OPERAR,
    inocua: () => ({ caminho: '/cash/sessions', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      await unidadeAlheia(
        v,
        'abrir caixa na unidade de outro tenant',
        (unitId) =>
          atk.admin.post(
            '/cash/sessions',
            { unitId, registerId: atk.comercial.caixaId, countedAmount: '0.00' },
            chave(),
          ),
        vic,
      );
      await comoInexistente(
        v,
        'abrir o caixa de outro tenant',
        (registerId) =>
          atk.admin.post('/cash/sessions', { unitId: atk.unitId, registerId, countedAmount: '0.00' }, chave()),
        vic.comercial.caixaId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /cash/sessions/{id}/withdrawals': {
    acesso: CAIXA_OPERAR,
    inocua: () => ({
      caminho: `/cash/sessions/${rnd()}/withdrawals`,
      corpo: { amount: '1.00', note: 'Nota sintética' },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /cash/sessions/{id}/withdrawals',
      'post',
      (id) => `/cash/sessions/${id}/withdrawals`,
      (vic) => vic.comercial.sessaoId,
      () => ({ amount: '1.00', note: 'Nota sintética' }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /cash/sessions/{id}/supplies': {
    acesso: CAIXA_OPERAR,
    inocua: () => ({
      caminho: `/cash/sessions/${rnd()}/supplies`,
      corpo: { amount: '1.00', note: 'Nota sintética' },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /cash/sessions/{id}/supplies',
      'post',
      (id) => `/cash/sessions/${id}/supplies`,
      (vic) => vic.comercial.sessaoId,
      () => ({ amount: '1.00', note: 'Nota sintética' }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /cash/sessions/{id}/expenses': {
    acesso: CAIXA_OPERAR,
    inocua: (m) => ({
      caminho: `/cash/sessions/${rnd()}/expenses`,
      corpo: { amount: '1.00', categoryId: m.A.comercial.categoriaId, description: ISOLAMENTO, documentNumber: '1' },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /cash/sessions/{id}/expenses',
      'post',
      (id) => `/cash/sessions/${id}/expenses`,
      (vic) => vic.comercial.sessaoId,
      (atk) => ({
        amount: '1.00',
        categoryId: atk.comercial.categoriaId,
        description: ISOLAMENTO,
        documentNumber: '1',
      }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /cash/sessions/{id}/submit': {
    acesso: CAIXA_OPERAR,
    inocua: () => ({
      caminho: `/cash/sessions/${rnd()}/submit`,
      corpo: { countedAmount: '0.00', version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /cash/sessions/{id}/submit',
      'post',
      (id) => `/cash/sessions/${id}/submit`,
      (vic) => vic.comercial.sessaoId,
      () => ({ countedAmount: '0.00', version: 1 }),
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /cash/sessions': {
    acesso: CAIXA_CONFERIR,
    inocua: () => ({ caminho: `/cash/sessions?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /cash/sessions', (u) => `/cash/sessions?unitId=${u}`),
    contencao: na(SEM_ALVO),
  },
  'GET /cash/sessions/{id}': {
    acesso: CAIXA_CONFERIR,
    inocua: () => ({ caminho: `/cash/sessions/${rnd()}`, status: [404] }),
    tenant: porId(
      'GET /cash/sessions/{id}',
      'get',
      (id) => `/cash/sessions/${id}`,
      (vic) => vic.comercial.sessaoId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /cash/sessions/{id}/report': {
    acesso: CAIXA_CONFERIR,
    inocua: () => ({ caminho: `/cash/sessions/${rnd()}/report`, status: [404] }),
    tenant: porId(
      'GET /cash/sessions/{id}/report',
      'get',
      (id) => `/cash/sessions/${id}/report`,
      (vic) => vic.comercial.sessaoId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /cash/sessions/{id}/opening-review': {
    acesso: VENDAS_APROVAR,
    inocua: () => ({
      caminho: `/cash/sessions/${rnd()}/opening-review`,
      corpo: { countedAmount: '0.00', note: ISOLAMENTO, version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /cash/sessions/{id}/opening-review',
      'post',
      (id) => `/cash/sessions/${id}/opening-review`,
      (vic) => vic.comercial.sessaoId,
      () => ({ countedAmount: '0.00', note: ISOLAMENTO, version: 1 }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /cash/sessions/{id}/confirm': {
    acesso: VENDAS_APROVAR,
    inocua: () => ({
      caminho: `/cash/sessions/${rnd()}/confirm`,
      corpo: { note: ISOLAMENTO, version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /cash/sessions/{id}/confirm',
      'post',
      (id) => `/cash/sessions/${id}/confirm`,
      (vic) => vic.comercial.sessaoId,
      () => ({ note: ISOLAMENTO, version: 1 }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /cash/sessions/{id}/recount': {
    acesso: VENDAS_APROVAR,
    inocua: () => ({
      caminho: `/cash/sessions/${rnd()}/recount`,
      corpo: { note: ISOLAMENTO, version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /cash/sessions/{id}/recount',
      'post',
      (id) => `/cash/sessions/${id}/recount`,
      (vic) => vic.comercial.sessaoId,
      () => ({ note: ISOLAMENTO, version: 1 }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /cash/sessions/{id}/force-close': {
    acesso: VENDAS_APROVAR,
    inocua: () => ({
      caminho: `/cash/sessions/${rnd()}/force-close`,
      corpo: { countedAmount: '0.00', note: ISOLAMENTO, version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /cash/sessions/{id}/force-close',
      'post',
      (id) => `/cash/sessions/${id}/force-close`,
      (vic) => vic.comercial.sessaoId,
      () => ({ countedAmount: '0.00', note: ISOLAMENTO, version: 1 }),
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /cash/transfers': {
    acesso: SANGRIA_RECEBER,
    inocua: () => ({ caminho: `/cash/transfers?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /cash/transfers', (u) => `/cash/transfers?unitId=${u}`),
    contencao: na(SEM_ALVO),
  },
  'POST /cash/transfers/{id}/receive': {
    acesso: SANGRIA_RECEBER,
    inocua: () => ({
      caminho: `/cash/transfers/${rnd()}/receive`,
      corpo: { receivedAmount: '10.00' },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /cash/transfers/{id}/receive',
      'post',
      (id) => `/cash/transfers/${id}/receive`,
      (vic) => vic.comercial.sangriaId,
      () => ({ receivedAmount: '10.00' }),
    ),
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- 0.16.0 (decisões 35 e 36): caixa
  'POST /cash/sessions/{id}/incomes': {
    acesso: CAIXA_OPERAR,
    inocua: () => ({
      caminho: `/cash/sessions/${rnd()}/incomes`,
      corpo: { amount: '1.00', categoryId: rnd(), description: ISOLAMENTO, documentNumber: '1' },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /cash/sessions/{id}/incomes',
      'post',
      (id) => `/cash/sessions/${id}/incomes`,
      (vic) => vic.comercial.sessaoId,
      () => ({ amount: '1.00', categoryId: rnd(), description: ISOLAMENTO, documentNumber: '1' }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /cash/sessions/{id}/reversal-requests': {
    acesso: CAIXA_OPERAR,
    inocua: () => ({
      caminho: `/cash/sessions/${rnd()}/reversal-requests`,
      corpo: { target: 'expense', targetId: rnd(), reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /cash/sessions/{id}/reversal-requests',
      'post',
      (id) => `/cash/sessions/${id}/reversal-requests`,
      (vic) => vic.comercial.sessaoId,
      (atk) => ({ target: 'withdrawal', targetId: atk.comercial.sangriaId, reason: ISOLAMENTO }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /cash/transfers/{id}/cancel': {
    acesso: CAIXA_OPERAR,
    inocua: () => ({ caminho: `/cash/transfers/${rnd()}/cancel`, corpo: {}, status: [404], idempotente: true }),
    tenant: porId(
      'POST /cash/transfers/{id}/cancel',
      'post',
      (id) => `/cash/transfers/${id}/cancel`,
      (vic) => vic.comercial.sangriaId,
      () => ({}),
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /cash/reversal-requests': {
    acesso: VENDAS_APROVAR,
    inocua: () => ({ caminho: `/cash/reversal-requests?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /cash/reversal-requests', (u) => `/cash/reversal-requests?unitId=${u}`),
    contencao: na(SEM_ALVO),
  },
  'GET /cash/reversal-requests/{id}': {
    acesso: ESTORNO_CAIXA_LER,
    inocua: () => ({ caminho: `/cash/reversal-requests/${rnd()}`, status: [404] }),
    tenant: porId(
      'GET /cash/reversal-requests/{id}',
      'get',
      (id) => `/cash/reversal-requests/${id}`,
      (vic) => vic.comercial.estornoCaixaId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /cash/reversal-requests/{id}/approve': {
    acesso: VENDAS_APROVAR,
    inocua: () => ({
      caminho: `/cash/reversal-requests/${rnd()}/approve`,
      corpo: {},
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /cash/reversal-requests/{id}/approve',
      'post',
      (id) => `/cash/reversal-requests/${id}/approve`,
      (vic) => vic.comercial.estornoCaixaId,
      () => ({}),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /cash/reversal-requests/{id}/reject': {
    acesso: VENDAS_APROVAR,
    inocua: () => ({
      caminho: `/cash/reversal-requests/${rnd()}/reject`,
      corpo: { note: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /cash/reversal-requests/{id}/reject',
      'post',
      (id) => `/cash/reversal-requests/${id}/reject`,
      (vic) => vic.comercial.estornoCaixaId,
      () => ({ note: ISOLAMENTO }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /cash/reversal-requests/{id}/withdraw': {
    acesso: CAIXA_OPERAR,
    inocua: () => ({
      caminho: `/cash/reversal-requests/${rnd()}/withdraw`,
      corpo: {},
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /cash/reversal-requests/{id}/withdraw',
      'post',
      (id) => `/cash/reversal-requests/${id}/withdraw`,
      (vic) => vic.comercial.estornoCaixaId,
      () => ({}),
    ),
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- Etapa 4a (C-13): vendas
  // M10b (decisão M10-3): o caixa acha a venda de outra unidade do mesmo CNPJ.
  'POST /sales-desk/counter': {
    acesso: CAIXA_OPERAR,
    inocua: () => ({ caminho: '/sales-desk/counter', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'consulta protegida do caixa por pessoa de outra rede',
        (personId) => atk.admin.post('/sales-desk/counter', { unitId: atk.unitId, number: 1, personId }),
        vic.familia.maeId,
      );
      await comoInexistente(
        v,
        'consulta protegida do caixa em unidade de outra rede',
        (unitId) => atk.admin.post('/sales-desk/counter', { unitId, number: 1, personId: atk.familia.maeId }),
        vic.unitId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /sales/other-units': {
    acesso: CAIXA_OPERAR,
    inocua: () => ({ caminho: '/sales/other-units', status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'venda de outra unidade pela pessoa de outro tenant',
        (id) => atk.admin.get(`/sales/other-units?unitId=${atk.unitId}&number=1&personId=${id}`),
        vic.familia.maeId,
      );
      await comoInexistente(
        v,
        'venda de outra unidade com o caixa numa unidade de outro tenant',
        (id) => atk.admin.get(`/sales/other-units?unitId=${id}&number=1&personId=${atk.familia.maeId}`),
        vic.unitId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /sales': {
    acesso: VENDAS_LER,
    inocua: () => ({ caminho: `/sales?unitId=${rnd()}`, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      await listaDaUnidade('GET /sales', (u) => `/sales?unitId=${u}`)(m, v, atk, vic);
      // (4b) Vendas filtradas pela empresa de outro tenant: como uma empresa inexistente.
      const porEmpresa = await comoInexistente(
        v,
        'vendas filtradas pela empresa de outro tenant',
        (id) => atk.admin.get(`/sales?unitId=${atk.unitId}&companyId=${id}`),
        vic.comercial.empresaId,
      );
      vazia(v, 'vendas filtradas pela empresa de outro tenant', porEmpresa);
    },
    contencao: na(SEM_ALVO),
  },
  'POST /package-journeys/query': {
    acesso: VENDAS_LER,
    inocua: () => ({ caminho: '/package-journeys/query', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'pacotes vendidos em unidade de outro tenant',
        (unitId) => atk.admin.post('/package-journeys/query', { unitId }),
        vic.unitId,
      );
      await comoInexistente(
        v,
        'ficha de pacote de outro tenant',
        (saleItemId) => atk.admin.post('/package-journeys/query', { unitId: atk.unitId, saleItemId }),
        vic.familia.filhoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /sales/context': {
    acesso: VENDAS_ESCREVER,
    inocua: () => ({ caminho: '/sales/context', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await unidadeAlheia(
        v,
        'contexto de venda em unidade de outro tenant',
        (unitId) => atk.admin.post('/sales/context', { unitId }),
        vic,
      );
      await comoInexistente(
        v,
        'contexto de venda de pessoa de outro tenant',
        (personId) => atk.admin.post('/sales/context', { unitId: atk.unitId, personId }),
        vic.familia.maeId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /sales-desk/query': {
    acesso: VENDAS_LER,
    inocua: () => ({ caminho: '/sales-desk/query', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'fila de vendas de unidade de outro tenant',
        (unitId) => atk.admin.post('/sales-desk/query', { unitId }),
        vic.unitId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /sales': {
    acesso: VENDAS_ESCREVER,
    inocua: () => ({ caminho: '/sales', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const corpo = (unitId: string, payerPersonId: string, itemId: string) => ({
        unitId,
        payerPersonId,
        items: [{ ...itemDe(atk), itemId }],
      });
      await unidadeAlheia(
        v,
        'venda na unidade de outro tenant',
        (unitId) => atk.admin.post('/sales', corpo(unitId, atk.familia.maeId, atk.suprimentos.vacinaId), chave()),
        vic,
      );
      await comoInexistente(
        v,
        'venda com o pagador de outro tenant',
        (id) => atk.admin.post('/sales', corpo(atk.unitId, id, atk.suprimentos.vacinaId), chave()),
        vic.familia.maeId,
      );
      await comoInexistente(
        v,
        'venda da vacina de outro tenant',
        (id) => atk.admin.post('/sales', corpo(atk.unitId, atk.familia.maeId, id), chave()),
        vic.suprimentos.vacinaId,
      );
      // (4b) Venda à empresa pelo contrato de outro tenant: como um contrato inexistente.
      const contrato = await comoInexistente(
        v,
        'venda pelo contrato de outro tenant',
        (id) =>
          atk.admin.post(
            '/sales',
            {
              unitId: atk.unitId,
              customerKind: 'company',
              contractId: id,
              items: [{ itemKind: 'service', itemId: atk.comercial.servicoId, quantity: 1 }],
            },
            chave(),
          ),
        vic.comercial.contratoId,
      );
      v.problema('venda pelo contrato de outro tenant', contrato, 'validation_failed', 'contractId');
    },
    contencao: na(SEM_ALVO),
  },
  'GET /sales/summary': {
    acesso: VENDAS_LER,
    inocua: () => ({
      caminho: `/sales/summary?unitId=${rnd()}&from=2026-11-01&to=2026-11-14&groupBy=day`,
      status: [400],
    }),
    tenant: listaDaUnidade(
      'GET /sales/summary',
      (u) => `/sales/summary?unitId=${u}&from=2026-01-01&to=2026-12-31&groupBy=item`,
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /sales/alerts': {
    acesso: VENDAS_LER,
    inocua: () => ({ caminho: `/sales/alerts?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /sales/alerts', (u) => `/sales/alerts?unitId=${u}`),
    contencao: na(SEM_ALVO),
  },
  'GET /sales/{id}': {
    acesso: VENDAS_LER,
    inocua: () => ({ caminho: `/sales/${rnd()}`, status: [404] }),
    tenant: porId(
      'GET /sales/{id}',
      'get',
      (id) => `/sales/${id}`,
      (vic) => vic.comercial.vendaId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'PATCH /sales/{id}': {
    acesso: VENDAS_ESCREVER,
    inocua: (m) => ({
      caminho: `/sales/${rnd()}`,
      corpo: { payerPersonId: m.A.familia.maeId, items: [itemDe(m.A)], version: 1 },
      status: [404],
    }),
    tenant: porId(
      'PATCH /sales/{id}',
      'patch',
      (id) => `/sales/${id}`,
      (vic) => vic.comercial.vendaId,
      (atk) => ({ payerPersonId: atk.familia.maeId, items: [itemDe(atk)], version: 1 }),
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /sales/{id}/confirm': {
    acesso: VENDAS_ESCREVER,
    inocua: () => ({ caminho: `/sales/${rnd()}/confirm`, corpo: { version: 1 }, status: [404], idempotente: true }),
    tenant: porId(
      'POST /sales/{id}/confirm',
      'post',
      (id) => `/sales/${id}/confirm`,
      (vic) => vic.comercial.vendaId,
      () => ({ version: 1 }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /sales/{id}/discard': {
    acesso: VENDAS_ESCREVER,
    inocua: () => ({ caminho: `/sales/${rnd()}/discard`, corpo: { version: 1 }, status: [404], idempotente: true }),
    tenant: porId(
      'POST /sales/{id}/discard',
      'post',
      (id) => `/sales/${id}/discard`,
      (vic) => vic.comercial.vendaId,
      () => ({ version: 1 }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /sales/{id}/cancel': {
    acesso: VENDAS_ESCREVER,
    inocua: () => ({
      caminho: `/sales/${rnd()}/cancel`,
      corpo: { version: 1, reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /sales/{id}/cancel',
      'post',
      (id) => `/sales/${id}/cancel`,
      (vic) => vic.comercial.vendaId,
      () => ({ version: 1, reason: ISOLAMENTO }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /sales/{id}/payments': {
    acesso: VENDAS_ESCREVER,
    inocua: () => ({
      caminho: `/sales/${rnd()}/payments`,
      corpo: { method: 'cash', amount: '1.00', tendered: '1.00' },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /sales/{id}/payments',
      'post',
      (id) => `/sales/${id}/payments`,
      (vic) => vic.comercial.vendaId,
      () => ({ method: 'cash', amount: '1.00', tendered: '1.00' }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /sales/{id}/exchanges': {
    acesso: VENDAS_ESCREVER,
    inocua: (m) => ({
      caminho: `/sales/${rnd()}/exchanges`,
      corpo: { version: 1, cancel: [{ itemId: rnd(), quantity: 1 }], add: [itemDe(m.A)], reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /sales/{id}/exchanges',
      'post',
      (id) => `/sales/${id}/exchanges`,
      (vic) => vic.comercial.vendaId,
      (atk) => ({ version: 1, cancel: [{ itemId: rnd(), quantity: 1 }], add: [itemDe(atk)], reason: ISOLAMENTO }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /sales/{id}/requests': {
    acesso: VENDAS_ESCREVER,
    inocua: () => ({
      caminho: `/sales/${rnd()}/requests`,
      corpo: { kind: 'payment_correction', version: 1, paymentId: rnd(), reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /sales/{id}/requests',
      'post',
      (id) => `/sales/${id}/requests`,
      (vic) => vic.comercial.vendaId,
      () => ({ kind: 'payment_correction', version: 1, paymentId: rnd(), reason: ISOLAMENTO }),
    ),
    contencao: na(SEM_ALVO),
  },
  // M09 (P6, 0.14.3): as vacinas da troca, pela dose do pacote.
  'GET /dose-entitlements/{id}/package-swap-options': {
    acesso: VENDAS_ESCREVER,
    inocua: () => ({ caminho: `/dose-entitlements/${rnd()}/package-swap-options`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /dose-entitlements/{id}/package-swap-options',
        atk.admin,
        'get',
        (id) => `/dose-entitlements/${id}/package-swap-options`,
        vic.comercial.direitoId,
      ),
    contencao: na(SEM_ALVO),
  },
  // M09 (C-19b, P6): a troca de vacina da dose do pacote.
  'POST /sales/{id}/package-swap': {
    acesso: VENDAS_ESCREVER,
    inocua: () => ({
      caminho: `/sales/${rnd()}/package-swap`,
      corpo: { version: 1, entitlementId: rnd(), vaccineId: rnd(), reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /sales/{id}/package-swap',
      'post',
      (id) => `/sales/${id}/package-swap`,
      (vic) => vic.comercial.vendaId,
      () => ({ version: 1, entitlementId: rnd(), vaccineId: rnd(), reason: ISOLAMENTO }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /sales/{id}/receipts/{paymentId}/print': {
    acesso: VENDAS_ESCREVER,
    inocua: () => ({ caminho: `/sales/${rnd()}/receipts/${rnd()}/print`, status: [404] }),
    tenant: async (_m, v, atk, vic) => {
      await semRastro(
        v,
        'recibo do pagamento de outro tenant',
        atk.admin,
        'post',
        (id) => `/sales/${id}/receipts/${vic.comercial.pagamentoId}/print`,
        vic.comercial.vendaId,
      );
      await semRastro(
        v,
        'recibo de outro tenant pela venda do atacante',
        atk.admin,
        'post',
        (id) => `/sales/${atk.comercial.vendaId}/receipts/${id}/print`,
        vic.comercial.pagamentoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /sale-requests': {
    acesso: VENDAS_LER,
    inocua: () => ({ caminho: `/sale-requests?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /sale-requests', (u) => `/sale-requests?unitId=${u}`),
    contencao: na(SEM_ALVO),
  },
  'POST /sale-requests/{id}/approve': {
    acesso: VENDAS_APROVAR,
    inocua: () => ({
      caminho: `/sale-requests/${rnd()}/approve`,
      corpo: { saleVersion: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /sale-requests/{id}/approve',
      'post',
      (id) => `/sale-requests/${id}/approve`,
      (vic) => vic.comercial.pedidoId,
      () => ({ saleVersion: 1 }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /sale-requests/{id}/reject': {
    acesso: VENDAS_APROVAR,
    inocua: () => ({
      caminho: `/sale-requests/${rnd()}/reject`,
      corpo: { reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /sale-requests/{id}/reject',
      'post',
      (id) => `/sale-requests/${id}/reject`,
      (vic) => vic.comercial.pedidoId,
      () => ({ reason: ISOLAMENTO }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /sale-requests/{id}/withdraw': {
    acesso: VENDAS_ESCREVER,
    inocua: () => ({ caminho: `/sale-requests/${rnd()}/withdraw`, corpo: {}, status: [404], idempotente: true }),
    tenant: porId(
      'POST /sale-requests/{id}/withdraw',
      'post',
      (id) => `/sale-requests/${id}/withdraw`,
      (vic) => vic.comercial.pedidoId,
      () => ({}),
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /sale-refunds': {
    acesso: VENDAS_LER,
    inocua: () => ({ caminho: `/sale-refunds?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /sale-refunds', (u) => `/sale-refunds?unitId=${u}`),
    contencao: na(SEM_ALVO),
  },
  'POST /sale-refunds/{id}/execute': {
    acesso: VENDAS_ESCREVER,
    inocua: () => ({ caminho: `/sale-refunds/${rnd()}/execute`, corpo: {}, status: [404], idempotente: true }),
    tenant: porId(
      'POST /sale-refunds/{id}/execute',
      'post',
      (id) => `/sale-refunds/${id}/execute`,
      (vic) => vic.comercial.devolucaoId,
      () => ({}),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /sale-refunds/{id}/reroute': {
    acesso: VENDAS_APROVAR,
    inocua: () => ({
      caminho: `/sale-refunds/${rnd()}/reroute`,
      corpo: { method: 'pix', pixKey: 'chave@exemplo.test', reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /sale-refunds/{id}/reroute',
      'post',
      (id) => `/sale-refunds/${id}/reroute`,
      (vic) => vic.comercial.devolucaoId,
      () => ({ method: 'pix', pixKey: 'chave@exemplo.test', reason: ISOLAMENTO }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /sale-refunds/{id}/receipt/print': {
    acesso: VENDAS_ESCREVER,
    inocua: () => ({ caminho: `/sale-refunds/${rnd()}/receipt/print`, status: [404] }),
    tenant: porId(
      'POST /sale-refunds/{id}/receipt/print',
      'post',
      (id) => `/sale-refunds/${id}/receipt/print`,
      (vic) => vic.comercial.devolucaoId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /dose-entitlements': {
    acesso: permissao(['sales.read', 'applications.write']),
    inocua: () => ({ caminho: `/dose-entitlements?unitId=${rnd()}`, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      await listaDaUnidade('GET /dose-entitlements', (u) => `/dose-entitlements?unitId=${u}`)(m, v, atk, vic);
      await comoInexistente(
        v,
        'doses da pessoa de outro tenant',
        (id) => atk.admin.get(`/dose-entitlements?unitId=${atk.unitId}&personId=${id}`),
        vic.familia.filhoId,
      );
      await comoInexistente(
        v,
        'doses da venda de outro tenant',
        (id) => atk.admin.get(`/dose-entitlements?unitId=${atk.unitId}&saleId=${id}`),
        vic.comercial.vendaId,
      );
      // (0.37.0) A dose pelo id: a de outro tenant é como a inexistente (página vazia).
      await comoInexistente(
        v,
        'dose de outro tenant pelo entitlementId',
        (id) => atk.admin.get(`/dose-entitlements?unitId=${atk.unitId}&entitlementId=${id}`),
        vic.comercial.direitoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /dose-entitlements/{id}/beneficiary': {
    acesso: VENDAS_ESCREVER,
    inocua: (m) => ({
      caminho: `/dose-entitlements/${rnd()}/beneficiary`,
      corpo: { beneficiaryPersonId: m.A.familia.filhoId, reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /dose-entitlements/{id}/beneficiary',
      'post',
      (id) => `/dose-entitlements/${id}/beneficiary`,
      (vic) => vic.comercial.direitoId,
      (atk) => ({ beneficiaryPersonId: atk.familia.filhoId, reason: ISOLAMENTO }),
    ),
    contencao: na(SEM_ALVO),
  },

  // ================================================================ Etapa 4b: empresas e contratos
  'GET /client-companies': {
    acesso: EMPRESAS_LER,
    inocua: () => ({ caminho: '/client-companies', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /client-companies',
        await atk.admin.get('/client-companies?limit=100'),
        atk,
        vic,
        'client_companies',
      );

      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (client_companies)',
        atk,
        vic,
        'client_companies',
        vic.comercial.empresaId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /client-companies/search': {
    acesso: EMPRESAS_LER,
    inocua: () => ({ caminho: '/client-companies/search', corpo: {}, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      vazia(
        v,
        'busca pela razão social de empresa de outro tenant',
        await atk.admin.post('/client-companies/search', { q: vic.comercial.empresaNome }),
      );
      // O CNPJ da massa é o mesmo nas duas redes: a busca só traz a empresa da própria.
      await soDoProprio(
        m,
        v,
        'POST /client-companies/search (CNPJ)',
        await atk.admin.post('/client-companies/search', { q: vic.comercial.empresaCnpj }),
        atk,
        vic,
        'client_companies',
        { podeSerVazia: true },
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /client-companies': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({ caminho: '/client-companies', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      // O CNPJ da empresa é único POR tenant.
      const res = await atk.admin.post(
        '/client-companies',
        { cnpj: vic.comercial.empresaCnpj, corporateName: `Cruzada ${atk.nome} Ltda` },
        chave(),
      );
      v.status('cadastro de empresa com o CNPJ de outro tenant', res, 201);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /client-companies/{id}': {
    acesso: EMPRESAS_LER,
    inocua: () => ({ caminho: `/client-companies/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /client-companies/:id',
        atk.admin,
        'get',
        (id) => `/client-companies/${id}`,
        vic.comercial.empresaId,
      ),
    contencao: na(SEM_ALVO),
  },
  'PATCH /client-companies/{id}': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({ caminho: `/client-companies/${rnd()}`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /client-companies/:id',
        atk.admin,
        'patch',
        (id) => `/client-companies/${id}`,
        vic.comercial.empresaId,
        { version: 1, corporateName: 'Invasão Ltda' },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /client-companies/{id}/deactivate': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({
      caminho: `/client-companies/${rnd()}/deactivate`,
      corpo: { version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /client-companies/:id/deactivate',
        atk.admin,
        'post',
        (id) => `/client-companies/${id}/deactivate`,
        vic.comercial.empresaId,
        { version: 1 },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /client-companies/{id}/reactivate': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({
      caminho: `/client-companies/${rnd()}/reactivate`,
      corpo: { version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /client-companies/:id/reactivate',
        atk.admin,
        'post',
        (id) => `/client-companies/${id}/reactivate`,
        vic.comercial.empresaId,
        { version: 1 },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /company-contracts': {
    acesso: EMPRESAS_LER,
    inocua: () => ({ caminho: '/company-contracts', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /company-contracts',
        await atk.admin.get('/company-contracts?limit=100'),
        atk,
        vic,
        'company_contracts',
      );
      const porEmpresa = await comoInexistente(
        v,
        'contratos filtrados pela empresa de outro tenant',
        (id) => atk.admin.get(`/company-contracts?companyId=${id}`),
        vic.comercial.empresaId,
      );
      vazia(v, 'contratos filtrados pela empresa de outro tenant', porEmpresa);
      const porUnidade = await comoInexistente(
        v,
        'contratos filtrados pela unidade de outro tenant',
        (id) => atk.admin.get(`/company-contracts?unitId=${id}`),
        vic.unitId,
      );
      vazia(v, 'contratos filtrados pela unidade de outro tenant', porUnidade);
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (company_contracts)',
        atk,
        vic,
        'company_contracts',
        vic.comercial.contratoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /company-contracts': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({ caminho: '/company-contracts', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const corpo = (companyId: string, unitId: string, vacinaId: string) => ({
        companyId,
        unitId,
        startsOn: '2026-01-01',
        paymentTermDays: 30,
        prices: [{ itemKind: 'vaccine', itemId: vacinaId, price: '100.00' }],
      });
      const criar = (body: object) => atk.admin.post('/company-contracts', body, chave());
      const empresa = await comoInexistente(
        v,
        'contrato com a empresa de outro tenant',
        (id) => criar(corpo(id, atk.unitId, atk.suprimentos.vacinaId)),
        vic.comercial.empresaId,
      );
      v.problema('contrato com a empresa de outro tenant', empresa, 'validation_failed', 'companyId');
      const unidade = await comoInexistente(
        v,
        'contrato com a unidade de outro tenant',
        (id) => criar(corpo(atk.comercial.empresaId, id, atk.suprimentos.vacinaId)),
        vic.unitId,
      );
      v.problema('contrato com a unidade de outro tenant', unidade, 'validation_failed', 'unitId');
      const vacina = await comoInexistente(
        v,
        'contrato com a vacina de outro tenant',
        (id) => criar(corpo(atk.comercial.empresaId, atk.unitId, id)),
        vic.suprimentos.vacinaId,
      );
      v.problema('contrato com a vacina de outro tenant', vacina, 'validation_failed', 'prices.0.itemId');
    },
    contencao: na(SEM_ALVO),
  },
  'GET /company-contracts/{id}': {
    acesso: EMPRESAS_LER,
    inocua: () => ({ caminho: `/company-contracts/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /company-contracts/:id',
        atk.admin,
        'get',
        (id) => `/company-contracts/${id}`,
        vic.comercial.contratoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'PATCH /company-contracts/{id}': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({ caminho: `/company-contracts/${rnd()}`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /company-contracts/:id',
        atk.admin,
        'patch',
        (id) => `/company-contracts/${id}`,
        vic.comercial.contratoId,
        { version: 1, paymentTermDays: 10 },
      ),
    contencao: na(SEM_ALVO),
  },
  'PUT /company-contracts/{id}/withholding': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({ caminho: `/company-contracts/${rnd()}/withholding`, corpo: SEM_RETENCAO, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PUT /company-contracts/:id/withholding',
        atk.admin,
        'put',
        (id) => `/company-contracts/${id}/withholding`,
        vic.comercial.contratoId,
        SEM_RETENCAO,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /company-contracts/{id}/activate': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({
      caminho: `/company-contracts/${rnd()}/activate`,
      corpo: { version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /company-contracts/:id/activate',
        atk.admin,
        'post',
        (id) => `/company-contracts/${id}/activate`,
        vic.comercial.contratoId,
        { version: 1 },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /company-contracts/{id}/end': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({
      caminho: `/company-contracts/${rnd()}/end`,
      corpo: { version: 1, reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /company-contracts/:id/end',
        atk.admin,
        'post',
        (id) => `/company-contracts/${id}/end`,
        vic.comercial.contratoId,
        { version: 1, reason: ISOLAMENTO },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /company-contracts/{id}/cancel': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({
      caminho: `/company-contracts/${rnd()}/cancel`,
      corpo: { version: 1, reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /company-contracts/:id/cancel',
        atk.admin,
        'post',
        (id) => `/company-contracts/${id}/cancel`,
        vic.comercial.contratoId,
        { version: 1, reason: ISOLAMENTO },
        true,
      ),
    contencao: na(SEM_ALVO),
  },

  // ================================================================ 0.89.0 (ADR-0067): importação, aditivos e documentos
  'GET /client-companies/{id}/history': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({ caminho: `/client-companies/${rnd()}/history`, status: [404] }),
    tenant: porId(
      'GET /client-companies/{id}/history',
      'get',
      (id) => `/client-companies/${id}/history`,
      (vic) => vic.comercial.empresaId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /client-companies/{id}/documents': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({ caminho: `/client-companies/${rnd()}/documents`, status: [404] }),
    tenant: porId(
      'GET /client-companies/{id}/documents',
      'get',
      (id) => `/client-companies/${id}/documents`,
      (vic) => vic.comercial.empresaId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /company-contracts/search': {
    acesso: EMPRESAS_LER,
    inocua: () => ({ caminho: '/company-contracts/search', corpo: {}, status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const buscar = (corpo: object) => atk.admin.post('/company-contracts/search', corpo);
      await soDoProprio(
        m,
        v,
        'POST /company-contracts/search',
        await buscar({ limit: 100 }),
        atk,
        vic,
        'company_contracts',
      );
      for (const [campo, q] of [
        ['pelo nome', vic.comercial.empresaNome],
        ['pelo CNPJ', vic.comercial.empresaCnpj],
      ])
        vazia(v, `busca de contratos ${campo!} da empresa de outro tenant`, await buscar({ q }));
      for (const [campo, id] of [
        ['companyId', vic.comercial.empresaId],
        ['unitId', vic.unitId],
      ]) {
        const res = await comoInexistente(
          v,
          `busca de contratos com ${campo!} de outro tenant`,
          (alvo) => buscar({ [campo!]: alvo }),
          id!,
        );
        vazia(v, `busca de contratos com ${campo!} de outro tenant`, res);
      }
    },
    contencao: na(SEM_ALVO),
  },
  'GET /company-contracts/summary': {
    acesso: EMPRESAS_LER,
    inocua: () => ({ caminho: '/company-contracts/summary', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      await comoInexistente(
        v,
        'números da unidade de outro tenant',
        (id) => atk.admin.get(`/company-contracts/summary?unitId=${id}`),
        vic.unitId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /company-contracts/responsibles': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({ caminho: '/company-contracts/responsibles', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      const res = await atk.admin.get('/company-contracts/responsibles');
      if (!v.status('GET /company-contracts/responsibles', res, 200)) return;
      semIdsDe(v, 'GET /company-contracts/responsibles', res, vic);
      v.verdade('as pessoas são só da própria rede', !JSON.stringify(res.body).includes(vic.adminId));
    },
    contencao: na(SEM_ALVO),
  },
  'GET /company-contracts/documents/{documentId}/file': {
    acesso: EMPRESAS_GERIR,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/company-contracts/documents/${rnd()}/file`, status: [404] }),
    tenant: porId(
      'GET /company-contracts/documents/{documentId}/file',
      'get',
      (id) => `/company-contracts/documents/${id}/file`,
      (vic) => vic.comercial.documentoContratoId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /company-contracts/{id}/history': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({ caminho: `/company-contracts/${rnd()}/history`, status: [404] }),
    tenant: porId(
      'GET /company-contracts/{id}/history',
      'get',
      (id) => `/company-contracts/${id}/history`,
      (vic) => vic.comercial.contratoId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /company-contracts/{id}/documents': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({ caminho: `/company-contracts/${rnd()}/documents`, status: [404] }),
    tenant: porId(
      'GET /company-contracts/{id}/documents',
      'get',
      (id) => `/company-contracts/${id}/documents`,
      (vic) => vic.comercial.contratoId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'PUT /company-contracts/{id}/responsible': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({
      caminho: `/company-contracts/${rnd()}/responsible`,
      corpo: { responsibleUserId: null },
      status: [404],
    }),
    tenant: porId(
      'PUT /company-contracts/{id}/responsible',
      'put',
      (id) => `/company-contracts/${id}/responsible`,
      (vic) => vic.comercial.contratoId,
      () => ({ responsibleUserId: null }),
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /company-contracts/{id}/amendments/{amendmentId}/approve': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({
      caminho: `/company-contracts/${rnd()}/amendments/${rnd()}/approve`,
      corpo: { version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: aditivoAlheio('approve'),
    contencao: na(SEM_ALVO),
  },
  'POST /company-contracts/{id}/amendments/{amendmentId}/reject': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({
      caminho: `/company-contracts/${rnd()}/amendments/${rnd()}/reject`,
      corpo: { version: 1, reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: aditivoAlheio('reject'),
    contencao: na(SEM_ALVO),
  },
  'GET /sales/agreements': {
    acesso: VENDAS_ESCREVER,
    inocua: () => ({ caminho: `/sales/agreements?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /sales/agreements', (u) => `/sales/agreements?unitId=${u}`),
    contencao: na(SEM_ALVO),
  },
  'POST /company-contract-imports/files': {
    acesso: EMPRESAS_GERIR,
    // Corpo JSON não é arquivo: recusado antes de qualquer leitura.
    inocua: () => ({ caminho: '/company-contract-imports/files', corpo: {}, status: [422] }),
    tenant: async (_m, v, atk, vic) => {
      const enviar = (query: string) =>
        atk.admin.post(
          `/company-contract-imports/files?${query}`,
          syntheticPdf({ lines: [`Documento fictício ${rnd()}`] }),
          { headers: { 'Content-Type': 'application/pdf', 'X-File-Name': 'contrato.pdf' } },
        );
      for (const [campo, id] of [
        ['importId', vic.comercial.importacaoContratoId],
        ['companyId', vic.comercial.empresaId],
        ['contractId', vic.comercial.contratoId],
      ]) {
        const res = await comoInexistente(
          v,
          `envio com ${campo!} de outro tenant`,
          (alvo) => enviar(`${campo!}=${alvo}`),
          id!,
        );
        v.verdade(`envio com ${campo!} de outro tenant é recusado`, res.status >= 400);
      }
      const troca = await comoInexistente(
        v,
        'envio no lugar de um documento de outro tenant',
        (alvo) => enviar(`importId=${atk.comercial.importacaoContratoId}&replaces=${alvo}`),
        vic.comercial.documentoContratoId,
      );
      v.verdade('trocar o documento de outro tenant é recusado', troca.status >= 400);
      // O arquivo idêntico ao da outra rede não a revela: aqui ele é novo.
      const rotulo = vic.nome;
      const igual = await atk.admin.post(
        '/company-contract-imports/files',
        syntheticPdf({ lines: [`Contrato de convênio fictício da rede ${rotulo}`] }),
        { headers: { 'Content-Type': 'application/pdf', 'X-File-Name': 'contrato.pdf' } },
      );
      if (!v.status('envio do mesmo arquivo de outro tenant', igual, 200)) return;
      const corpo = igual.body as { importId: string; duplicate: boolean };
      v.igual('o arquivo igual de outra rede não é repetido', corpo.duplicate, false);
      v.verdade('a importação é nova', corpo.importId !== vic.comercial.importacaoContratoId);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /company-contract-imports': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({ caminho: '/company-contract-imports', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      semIdsDe(v, 'GET /company-contract-imports', await atk.admin.get('/company-contract-imports?limit=100'), vic);
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (company_contract_imports)',
        atk,
        vic,
        'company_contract_imports',
        vic.comercial.importacaoContratoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /company-contract-imports/{id}': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({ caminho: `/company-contract-imports/${rnd()}`, status: [404] }),
    tenant: porId(
      'GET /company-contract-imports/{id}',
      'get',
      (id) => `/company-contract-imports/${id}`,
      (vic) => vic.comercial.importacaoContratoId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'PATCH /company-contract-imports/{id}': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({ caminho: `/company-contract-imports/${rnd()}`, corpo: { version: 1 }, status: [404] }),
    tenant: async (_m, v, atk, vic) => {
      const rota = 'PATCH /company-contract-imports/{id}';
      await semRastro(
        v,
        rota,
        atk.admin,
        'patch',
        (id) => `/company-contract-imports/${id}`,
        vic.comercial.importacaoContratoId,
        { version: 1 },
      );
      const { caminho, version } = await importacaoPropria(v, atk);
      const apontar: readonly (readonly [string, string, (id: string) => object])[] = [
        ['contrato', vic.comercial.contratoId, (contractId) => ({ kind: 'amendment', contractId })],
        ['documento', vic.comercial.documentoContratoId, (id) => ({ documentKinds: { [id]: 'other' } })],
      ];
      for (const [nome, alvo, corpo] of apontar) {
        const res = await comoInexistente(
          v,
          `${rota}: ${nome} de outro tenant na própria importação`,
          (id) => atk.admin.patch(caminho, { version, ...corpo(id) }),
          alvo,
        );
        v.verdade(`${rota}: ${nome} de outro tenant é recusado`, res.status >= 400);
      }
    },
    contencao: na(SEM_ALVO),
  },
  'POST /company-contract-imports/{id}/reread': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({ caminho: `/company-contract-imports/${rnd()}/reread`, corpo: { version: 1 }, status: [404] }),
    tenant: porId(
      'POST /company-contract-imports/{id}/reread',
      'post',
      (id) => `/company-contract-imports/${id}/reread`,
      (vic) => vic.comercial.importacaoContratoId,
      () => ({ version: 1 }),
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /company-contract-imports/{id}/documents/{documentId}/remove': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({
      caminho: `/company-contract-imports/${rnd()}/documents/${rnd()}/remove`,
      corpo: { version: 1 },
      status: [404],
    }),
    tenant: async (_m, v, atk, vic) => {
      const rota = 'POST /company-contract-imports/{id}/documents/{documentId}/remove';
      const { importacaoContratoId: dela, documentoContratoId: documento } = vic.comercial;
      await semRastro(
        v,
        rota,
        atk.admin,
        'post',
        (id) => `/company-contract-imports/${id}/documents/${documento}/remove`,
        dela,
        { version: 1 },
      );
      // Na própria importação, o documento da outra rede não existe.
      const { caminho, version } = await importacaoPropria(v, atk);
      const res = await comoInexistente(
        v,
        `${rota}: documento de outro tenant na própria importação`,
        (id) => atk.admin.post(`${caminho}/documents/${id}/remove`, { version }),
        documento,
      );
      v.igual('retirar o documento de outro tenant', res.status, 404);
    },
    contencao: na(SEM_ALVO),
  },
  'POST /company-contract-imports/{id}/discard': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({ caminho: `/company-contract-imports/${rnd()}/discard`, corpo: { version: 1 }, status: [404] }),
    tenant: porId(
      'POST /company-contract-imports/{id}/discard',
      'post',
      (id) => `/company-contract-imports/${id}/discard`,
      (vic) => vic.comercial.importacaoContratoId,
      () => ({ version: 1 }),
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /company-contract-imports/{id}/confirm': {
    acesso: EMPRESAS_GERIR,
    inocua: () => ({
      caminho: `/company-contract-imports/${rnd()}/confirm`,
      corpo: { version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /company-contract-imports/{id}/confirm',
      'post',
      (id) => `/company-contract-imports/${id}/confirm`,
      (vic) => vic.comercial.importacaoContratoId,
      () => ({ version: 1 }),
      true,
    ),
    contencao: na(SEM_ALVO),
  },

  // ================================================================ Etapa 4b: títulos
  // ---------------------------------------------------------------- acerto entre CNPJs (M10c, ADR-0030)
  'GET /finance/intercompany/settings': {
    acesso: permissao(['finance.read', 'admin.settings.manage'], 'network'),
    inocua: () => ({ caminho: '/finance/intercompany/settings', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      // As redes têm taxas diferentes (semeadas pelo mundo): o atacante vê a da própria.
      v.verdade('pré-condição: as redes têm taxas diferentes', (await taxaDe(m, atk)) !== (await taxaDe(m, vic)));
      const res = await atk.admin.get('/finance/intercompany/settings');
      if (!v.status('GET /finance/intercompany/settings', res, 200)) return;
      v.igual(
        'GET /finance/intercompany/settings devolve a taxa da própria rede',
        (res.body as { feePerDose: string }).feePerDose,
        await taxaDe(m, atk),
      );
    },
    contencao: na(SEM_ALVO),
  },
  'PATCH /finance/intercompany/settings': {
    acesso: permissao(['admin.settings.manage', 'finance.settings.manage'], 'network'),
    inocua: () => ({ caminho: '/finance/intercompany/settings', corpo: {}, status: [400] }),
    tenant: async (m, v, atk, vic) => {
      const antes = await taxaDe(m, vic);
      const atual = (await atk.admin.get('/finance/intercompany/settings')).body as {
        version: number;
        feePerDose: string;
      };
      const mudou = await atk.admin.patch('/finance/intercompany/settings', {
        version: atual.version,
        feePerDose: '1.23',
      });
      v.status('PATCH /finance/intercompany/settings (própria rede)', mudou, 200);
      v.status(
        'PATCH /finance/intercompany/settings (restaura)',
        await atk.admin.patch('/finance/intercompany/settings', {
          version: atual.version + 1,
          feePerDose: atual.feePerDose,
        }),
        200,
      );
      v.igual('PATCH /finance/intercompany/settings não muda a outra rede', await taxaDe(m, vic), antes);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/intercompany/entries': {
    acesso: ACERTO_LER,
    inocua: () => ({ caminho: '/finance/intercompany/entries', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const fechamento = await acertoDe(m, vic);
      await soDoProprio(
        m,
        v,
        'GET /finance/intercompany/entries',
        await atk.admin.get('/finance/intercompany/entries?limit=100'),
        atk,
        vic,
        'intercompany_entries',
        { podeSerVazia: true },
      );
      for (const [filtro, id] of [
        ['legalEntityId', vic.legalEntityId],
        ['closingId', fechamento],
      ] as const) {
        const res = await comoInexistente(
          v,
          `extrato do acerto filtrado por ${filtro} de outro tenant`,
          (x) => atk.admin.get(`/finance/intercompany/entries?${filtro}=${x}`),
          id,
        );
        vazia(v, `extrato do acerto filtrado por ${filtro} de outro tenant`, res);
      }
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/intercompany/balances': {
    acesso: ACERTO_LER,
    inocua: () => ({ caminho: '/finance/intercompany/balances?competence=2000-01', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await acertoDe(m, vic);
      const res = await atk.admin.get('/finance/intercompany/balances?competence=2000-01');
      if (!v.status('GET /finance/intercompany/balances', res, 200)) return;
      // O fechamento de jan/2000 da outra rede não aparece na prévia do atacante.
      const corpo = res.body as { closing: { id: string } | null; pairs: { creditor: { legalEntityId: string } }[] };
      v.igual(
        'GET /finance/intercompany/balances não mostra o fechamento da outra rede',
        corpo.closing?.id ?? null,
        (
          await runInTenantTransaction(m.owner, { tenantId: atk.tenantId }, (tx) =>
            tx.intercompanyClosing.findFirst({ where: { status: 'closed', number: 1 }, select: { id: true } }),
          )
        )?.id ?? null,
      );
      v.verdade(
        'GET /finance/intercompany/balances sem CNPJ da outra rede',
        corpo.pairs.every((p) => p.creditor.legalEntityId !== vic.legalEntityId),
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/intercompany/closings': {
    acesso: ACERTO_LER,
    inocua: () => ({ caminho: '/finance/intercompany/closings', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await acertoDe(m, atk);
      const alvo = await acertoDe(m, vic);
      await soDoProprio(
        m,
        v,
        'GET /finance/intercompany/closings',
        await atk.admin.get('/finance/intercompany/closings?limit=100'),
        atk,
        vic,
        'intercompany_closings',
      );
      await cursorAlheio(m, v, 'GET /finance/intercompany/closings', atk, vic, 'intercompany_closings', alvo);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/intercompany/closings/{id}': {
    acesso: ACERTO_LER,
    inocua: () => ({ caminho: `/finance/intercompany/closings/${rnd()}`, status: [404] }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'GET /finance/intercompany/closings/:id',
        atk.admin,
        'get',
        (id) => `/finance/intercompany/closings/${id}`,
        await acertoDe(m, vic),
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/intercompany/closings': {
    acesso: permissao('finance.intercompany.close', 'network'),
    inocua: () => ({ caminho: '/finance/intercompany/closings', corpo: {}, status: [400], idempotente: true }),
    tenant: async (m, v, atk, vic) => {
      await acertoDe(m, vic);
      // O atacante não tem linhas em aberto: o fechamento de um mês passado não acha nada (nem as da outra rede).
      const res = await atk.admin.post(
        '/finance/intercompany/closings',
        { competence: '2000-02', dueOn: '2099-12-31' },
        chave(),
      );
      v.problema('fechamento na própria rede sem linhas', res, 'intercompany.nothing_to_close');
    },
    contencao: na(SEM_ALVO),
  },
  // ADR-0064: quem deve a quem, e o acerto pago e recebido numa operação só.
  'GET /finance/intercompany/position': {
    acesso: ACERTO_LER,
    inocua: () => ({ caminho: '/finance/intercompany/position', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await acertoDe(m, vic);
      semIdsDe(v, 'GET /finance/intercompany/position', await atk.admin.get('/finance/intercompany/position'), vic);
    },
    contencao: na(SEM_ALVO),
  },
  'POST /finance/intercompany/closings/{id}/settlements': {
    acesso: FIN_ESCREVER_REDE,
    inocua: () => ({
      caminho: `/finance/intercompany/closings/${rnd()}/settlements`,
      corpo: {},
      status: [400],
      idempotente: true,
    }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/intercompany/closings/:id/settlements',
        atk.admin,
        'post',
        (id) => `/finance/intercompany/closings/${id}/settlements`,
        await acertoDe(m, vic),
        {
          creditorLegalEntityId: atk.legalEntityId,
          debtorLegalEntityId: rnd(),
          amount: '1.00',
          settledOn: '2026-12-01',
          debtorAccountId: atk.comercial.contaBancoId,
          creditorAccountId: atk.comercial.contaBancoId,
        },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/intercompany/closings/{id}/reverse': {
    acesso: FIN_APROVAR,
    inocua: () => ({
      caminho: `/finance/intercompany/closings/${rnd()}/reverse`,
      corpo: { version: 1, reason: 'Teste de isolamento' },
      status: [404],
      idempotente: true,
    }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/intercompany/closings/:id/reverse',
        atk.admin,
        'post',
        (id) => `/finance/intercompany/closings/${id}/reverse`,
        await acertoDe(m, vic),
        { version: 1, reason: 'Teste de isolamento' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /finance/titles': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: '/finance/titles', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /finance/titles',
        await atk.admin.get('/finance/titles?limit=100'),
        atk,
        vic,
        'finance_titles',
      );
      for (const [filtro, id] of [
        ['companyId', vic.comercial.empresaId],
        ['supplierId', vic.suprimentos.fornecedorId],
        ['acquirerId', vic.comercial.adquirenteId],
        ['saleId', vic.comercial.vendaId],
        ['unitId', vic.unitId],
      ] as const) {
        const res = await comoInexistente(
          v,
          `títulos filtrados por ${filtro} de outro tenant`,
          (x) => atk.admin.get(`/finance/titles?${filtro}=${x}`),
          id,
        );
        vazia(v, `títulos filtrados por ${filtro} de outro tenant`, res);
      }
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (finance_titles)',
        atk,
        vic,
        'finance_titles',
        vic.comercial.tituloId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  // ADR-0064: a lista e o resumo da tela nova.
  'GET /finance/titles/summary': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: '/finance/titles/summary?direction=payable', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      await unidadeAlheia(
        v,
        'resumo dos títulos da unidade de outro tenant',
        (unitId) => atk.admin.get(`/finance/titles/summary?direction=payable&unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /finance/titles/search': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: '/finance/titles/search', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const buscar = (corpo: object) => atk.admin.post('/finance/titles/search', { direction: 'payable', ...corpo });
      semIdsDe(v, 'POST /finance/titles/search', await buscar({ limit: 100 }), vic);
      await unidadeAlheia(v, 'busca de títulos na unidade de outro tenant', (unitId) => buscar({ unitId }), vic);
      for (const [filtro, id] of [
        ['companyId', vic.comercial.empresaId],
        ['supplierId', vic.suprimentos.fornecedorId],
        ['acquirerId', vic.comercial.adquirenteId],
        ['recurringPayableId', vic.comercial.despesaFixaId],
      ] as const) {
        const contexto = `busca de títulos por ${filtro} de outro tenant`;
        vazia(v, contexto, await comoInexistente(v, contexto, (x) => buscar({ [filtro]: x }), id));
      }
    },
    contencao: na(SEM_ALVO),
  },
  'POST /finance/titles': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: '/finance/titles', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const corpo = (patch: object) => ({
        direction: 'payable',
        unitId: atk.unitId,
        counterparty: { kind: 'other', name: 'Cruzada' },
        categoryId: atk.comercial.categoriaId,
        description: 'Teste de isolamento',
        dueOn: '2026-12-31',
        amount: '10.00',
        ...patch,
      });
      const criar = (body: object) => atk.admin.post('/finance/titles', body, chave());
      await unidadeAlheia(v, 'título na unidade de outro tenant', (unitId) => criar(corpo({ unitId })), vic);
      const alvos: readonly [string, (x: string) => object, string][] = [
        ['categoryId', (x) => ({ categoryId: x }), vic.comercial.categoriaId],
        [
          'counterparty.supplierId',
          (x) => ({ counterparty: { kind: 'supplier', supplierId: x } }),
          vic.suprimentos.fornecedorId,
        ],
        [
          'counterparty.companyId',
          (x) => ({ counterparty: { kind: 'company', companyId: x } }),
          vic.comercial.empresaId,
        ],
        ['expectedAccountId', (x) => ({ expectedAccountId: x }), vic.comercial.contaBancoId],
      ];
      for (const [campo, montar, id] of alvos) {
        const res = await comoInexistente(v, `título com ${campo} de outro tenant`, (x) => criar(corpo(montar(x))), id);
        v.problema(`título com ${campo} de outro tenant`, res, 'validation_failed', campo);
      }
    },
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- 0.39.0 (ADR-0037): a leitura do documento
  'POST /finance/titles/read-document': {
    acesso: FIN_ESCREVER,
    // Corpo JSON não é arquivo: recusado antes de qualquer leitura.
    inocua: () => ({ caminho: '/finance/titles/read-document', corpo: {}, status: [422] }),
    tenant: async (_m, v, atk, vic) => {
      // A conta traz o CNPJ do fornecedor da vítima: o rascunho não aponta o cadastro de outro tenant.
      const cnpj = vic.suprimentos.fornecedorCnpj;
      if (cnpj === atk.suprimentos.fornecedorCnpj) return;
      const code = parsePaymentCode(boletoBarcode('2026-12-28', 4590), '2026-12-03');
      if (!code.ok) throw new Error('boleto sintético inválido');
      const mask = `${cnpj.slice(0, 2)}.${cnpj.slice(2, 5)}.${cnpj.slice(5, 8)}/${cnpj.slice(8, 12)}-${cnpj.slice(12)}`;
      const pdf = syntheticPdf({ lines: [`Fornecedor CNPJ ${mask}`, formatDigitableLine(code.digitableLine)] });
      const res = await atk.admin.post('/finance/titles/read-document', pdf, {
        headers: { 'Content-Type': 'application/pdf', [UNIT_HEADER]: atk.unitId },
      });
      if (!v.status('leitura de conta com o CNPJ de fornecedor de outro tenant', res, 200)) return;
      const draft = res.body as { supplier: { supplierId: string | null } | null; categoryId: string | null };
      v.verdade(
        'o rascunho não aponta o fornecedor de outro tenant',
        draft.supplier?.supplierId !== vic.suprimentos.fornecedorId,
        `supplierId ${String(draft.supplier?.supplierId)}`,
      );
      v.verdade(
        'o rascunho não sugere a categoria de outro tenant',
        draft.categoryId !== vic.comercial.categoriaId,
        `categoryId ${String(draft.categoryId)}`,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/titles/read-document/status': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: '/finance/titles/read-document/status', status: [200] }),
    tenant: na('o limite e a contagem do mês são da rede da sessão (RLS): não recebe id, filtro nem referência'),
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- 0.85.0 (ADR-0064): o documento e a conta que já existe
  'POST /finance/titles/document-matches': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: '/finance/titles/document-matches', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const buscar = (corpo: object) => atk.admin.post('/finance/titles/document-matches', corpo);
      await unidadeAlheia(v, 'busca da conta na unidade de outro tenant', (unitId) => buscar({ unitId }), vic);
      const res = await comoInexistente(
        v,
        'busca da conta com o fornecedor de outro tenant',
        (supplierId) => buscar({ unitId: atk.unitId, supplierId, amount: '10.00' }),
        vic.suprimentos.fornecedorId,
      );
      vazia(v, 'busca da conta com o fornecedor de outro tenant', res);
    },
    contencao: na(SEM_ALVO),
  },
  'POST /finance/titles/link-document': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: '/finance/titles/link-document', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const res = await comoInexistente(
        v,
        'vínculo do documento à conta de outro tenant',
        (titleId) =>
          atk.admin.post(
            '/finance/titles/link-document',
            { titles: [{ titleId, version: 1, parcels: [{ dueOn: '2026-12-31', amount: '10.00' }] }] },
            chave(),
          ),
        vic.comercial.tituloId,
      );
      v.problema('vínculo do documento à conta de outro tenant', res, 'resource.not_found');
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/titles/{id}/attachments': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: `/finance/titles/${rnd()}/attachments`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /finance/titles/:id/attachments',
        atk.admin,
        'get',
        (id) => `/finance/titles/${id}/attachments`,
        vic.comercial.tituloId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/titles/{id}/attachments': {
    acesso: FIN_ESCREVER,
    // Sem o nome do arquivo no cabeçalho: recusado antes de procurar a conta.
    inocua: () => ({ caminho: `/finance/titles/${rnd()}/attachments`, corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const res = await comoInexistente(
        v,
        'arquivo na conta de outro tenant',
        (id) =>
          atk.admin.send('post', `/finance/titles/${id}/attachments`, PDF_SINTETICO, {
            headers: { 'Content-Type': 'application/pdf', 'X-File-Name': 'conta.pdf', ...chave().headers },
          }),
        vic.comercial.tituloId,
      );
      v.problema('arquivo na conta de outro tenant', res, 'resource.not_found');
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/titles/attachments/{id}/file': {
    acesso: FIN_LER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/finance/titles/attachments/${rnd()}/file`, status: [404] }),
    tenant: porId(
      'GET /finance/titles/attachments/:id/file',
      'get',
      (id) => `/finance/titles/attachments/${id}/file`,
      (vic) => vic.comercial.arquivoDaContaId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- 0.94.0 (ADR-0071): os boletos vinculados à nota
  'GET /finance/boleto-drafts': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: `/finance/boleto-drafts?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /finance/boleto-drafts', (unitId) => `/finance/boleto-drafts?unitId=${unitId}`),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/boleto-drafts': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: '/finance/boleto-drafts', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const abrir = (corpo: object) => atk.admin.post('/finance/boleto-drafts', corpo, chave());
      await unidadeAlheia(v, 'conferência na unidade de outro tenant', (unitId) => abrir({ unitId }), vic);
      const res = await comoInexistente(
        v,
        'conferência para a conta de outro tenant',
        (targetId) => abrir({ unitId: atk.unitId, targetId }),
        vic.comercial.tituloId,
      );
      v.problema('conferência para a conta de outro tenant', res, 'resource.not_found');
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/boleto-drafts/{id}': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: `/finance/boleto-drafts/${rnd()}`, status: [404] }),
    tenant: porId(
      'GET /finance/boleto-drafts/:id',
      'get',
      (id) => `/finance/boleto-drafts/${id}`,
      (vic) => vic.comercial.conferenciaId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'PUT /finance/boleto-drafts/{id}': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: `/finance/boleto-drafts/${rnd()}`, corpo: { version: 1, rows: [] }, status: [404] }),
    tenant: async (_m, v, atk, vic) => {
      await semRastro(
        v,
        'PUT /finance/boleto-drafts/:id',
        atk.admin,
        'put',
        (id) => `/finance/boleto-drafts/${id}`,
        vic.comercial.conferenciaId,
        { version: 1, rows: [] },
      );
      // Na própria conferência, a conta de outro tenant como destino é a que não existe.
      const minha = await atk.admin.get(`/finance/boleto-drafts/${atk.comercial.conferenciaId}`);
      const { version } = minha.body as { version: number };
      const res = await comoInexistente(
        v,
        'destino da conferência na conta de outro tenant',
        (targetId) =>
          atk.admin.put(`/finance/boleto-drafts/${atk.comercial.conferenciaId}`, { version, targetId, rows: [] }),
        vic.comercial.tituloId,
      );
      v.problema('destino da conferência na conta de outro tenant', res, 'resource.not_found');
    },
    contencao: na(SEM_ALVO),
  },
  'POST /finance/boleto-drafts/{id}/files': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: `/finance/boleto-drafts/${rnd()}/files`, corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const res = await comoInexistente(
        v,
        'arquivo na conferência de outro tenant',
        (id) =>
          atk.admin.send('post', `/finance/boleto-drafts/${id}/files`, PDF_SINTETICO, {
            headers: { 'Content-Type': 'application/pdf', 'X-File-Name': 'boletos.pdf', ...chave().headers },
          }),
        vic.comercial.conferenciaId,
      );
      v.problema('arquivo na conferência de outro tenant', res, 'resource.not_found');
    },
    contencao: na(SEM_ALVO),
  },
  'DELETE /finance/boleto-drafts/{id}/files/{fileId}': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: `/finance/boleto-drafts/${rnd()}/files/${rnd()}?version=1`, status: [404] }),
    tenant: porId(
      'DELETE /finance/boleto-drafts/:id/files/:fileId',
      'delete',
      (id) => `/finance/boleto-drafts/${id}/files/${rnd()}?version=1`,
      (vic) => vic.comercial.conferenciaId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /finance/boleto-drafts/{id}/files/{fileId}/file': {
    acesso: FIN_ESCREVER,
    csrfNaLeitura: true,
    inocua: () => ({ caminho: `/finance/boleto-drafts/${rnd()}/files/${rnd()}/file`, status: [404] }),
    tenant: async (_m, v, atk, vic) => {
      // O arquivo da outra rede, pela conferência dela e pela própria.
      for (const conferencia of [vic.comercial.conferenciaId, atk.comercial.conferenciaId]) {
        const res = await comoInexistente(
          v,
          'arquivo da conferência de outro tenant',
          (fileId) => atk.admin.get(`/finance/boleto-drafts/${conferencia}/files/${fileId}/file`),
          vic.comercial.arquivoDaConferenciaId,
        );
        v.problema('arquivo da conferência de outro tenant', res, 'resource.not_found');
      }
    },
    contencao: na(SEM_ALVO),
  },
  'POST /finance/boleto-drafts/{id}/discard': {
    acesso: FIN_ESCREVER,
    inocua: () => ({
      caminho: `/finance/boleto-drafts/${rnd()}/discard`,
      corpo: { version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /finance/boleto-drafts/:id/discard',
      'post',
      (id) => `/finance/boleto-drafts/${id}/discard`,
      (vic) => vic.comercial.conferenciaId,
      () => ({ version: 1 }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/boleto-drafts/{id}/confirm': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: `/finance/boleto-drafts/${rnd()}/confirm`, corpo: {}, status: [400], idempotente: true }),
    tenant: porId(
      'POST /finance/boleto-drafts/:id/confirm',
      'post',
      (id) => `/finance/boleto-drafts/${id}/confirm`,
      (vic) => vic.comercial.conferenciaId,
      (atk) => ({ version: 1, planKey: '0'.repeat(64), targetIds: [atk.comercial.tituloId] }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/boleto-targets': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: '/finance/boleto-targets', corpo: {}, status: [400] }),
    tenant: async (_m, v, atk, vic) => {
      const buscar = (corpo: object) => atk.admin.post('/finance/boleto-targets', corpo);
      await unidadeAlheia(
        v,
        'busca de conta na unidade de outro tenant',
        (unitId) => buscar({ unitId, search: 'compra com boleto' }),
        vic,
      );
      // A mesma busca acha a conta da própria rede e não a da outra.
      const res = await buscar({ unitId: atk.unitId, search: 'compra com boleto' });
      semIdsDe(v, 'POST /finance/boleto-targets', res, vic);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/titles/{id}/obligation': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: `/finance/titles/${rnd()}/obligation`, status: [404] }),
    tenant: porId(
      'GET /finance/titles/:id/obligation',
      'get',
      (id) => `/finance/titles/${id}/obligation`,
      (vic) => vic.comercial.tituloId,
      undefined,
      false,
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/titles/{id}/schedule': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: `/finance/titles/${rnd()}/schedule`, corpo: {}, status: [400], idempotente: true }),
    tenant: porId(
      'POST /finance/titles/:id/schedule',
      'post',
      (id) => `/finance/titles/${id}/schedule`,
      (vic) => vic.comercial.tituloId,
      (atk) => ({
        versions: [{ titleId: atk.comercial.tituloId, version: 1 }],
        parcels: [
          { dueOn: '2027-01-10', amount: '25.00' },
          { dueOn: '2027-02-10', amount: '25.00' },
        ],
      }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/title-operations/{id}/undo': {
    acesso: FIN_ESCREVER,
    inocua: () => ({
      caminho: `/finance/title-operations/${rnd()}/undo`,
      corpo: { reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /finance/title-operations/:id/undo',
      'post',
      (id) => `/finance/title-operations/${id}/undo`,
      (vic) => vic.comercial.mudancaId,
      () => ({ reason: ISOLAMENTO }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/boletos/{id}/removal': {
    acesso: FIN_ESCREVER,
    inocua: () => ({
      caminho: `/finance/boletos/${rnd()}/removal`,
      corpo: { version: 1, reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /finance/boletos/:id/removal',
      'post',
      (id) => `/finance/boletos/${id}/removal`,
      (vic) => vic.comercial.boletoId,
      () => ({ version: 1, reason: ISOLAMENTO }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/boletos/{id}/replacement': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: `/finance/boletos/${rnd()}/replacement`, corpo: {}, status: [400], idempotente: true }),
    tenant: porId(
      'POST /finance/boletos/:id/replacement',
      'post',
      (id) => `/finance/boletos/${id}/replacement`,
      (vic) => vic.comercial.boletoId,
      () => ({
        version: 1,
        reason: ISOLAMENTO,
        paymentCode: boletoLine('2027-01-15', 8_000, freeDigits(770_001)),
        dueOn: '2027-01-15',
      }),
    ),
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- 0.41.0 (ADR-0037, etapa 2): a DANFE do recebimento
  'POST /stock/receipts/read-document': {
    acesso: EST_RECEBER,
    // Corpo JSON não é arquivo: recusado antes de qualquer leitura.
    inocua: () => ({ caminho: '/stock/receipts/read-document', corpo: {}, status: [422] }),
    tenant: async (_m, v, atk, vic) => {
      // A DANFE é do fornecedor da vítima e traz o GTIN e o nome do produto dela: o rascunho não usa o cadastro de
      // outro tenant (nem o nome do fornecedor, nem a sugestão do produto).
      const cnpj = vic.suprimentos.fornecedorCnpj;
      if (cnpj === atk.suprimentos.fornecedorCnpj) return;
      const first43 = `272611${cnpj}55001${String(31).padStart(9, '0')}112345678`;
      const key = first43 + String(nfeAccessKeyCheckDigit(first43));
      const pdf = syntheticPdf({
        lines: ['CHAVE DE ACESSO', key.replace(/(\d{4})(?=\d)/g, '$1 ')],
        ai: {
          kind: 'nfe',
          items: [
            {
              description: vic.suprimentos.apresentacaoNome,
              gtin: vic.suprimentos.gtin,
              quantity: '1',
              lots: [{ lotNumber: 'ISO1', expiresOn: '2099-01-31' }],
            },
          ],
        },
      });
      const res = await atk.admin.post('/stock/receipts/read-document', pdf, {
        headers: { 'Content-Type': 'application/pdf', [UNIT_HEADER]: atk.unitId },
      });
      if (!v.status('leitura da DANFE de um fornecedor de outro tenant', res, 200)) return;
      const draft = res.body as {
        nfe: { accessKey: string; issuerName: string };
        productSuggestions: { productId: string | null }[];
        reading: { warnings: string[] };
      };
      v.verdade('a chave é lida de graça (a leitura funciona)', draft.nfe.accessKey === key, draft.nfe.accessKey);
      v.verdade(
        'o rascunho não traz o nome do fornecedor de outro tenant',
        draft.nfe.issuerName !== vic.suprimentos.fornecedorNome,
        draft.nfe.issuerName,
      );
      v.verdade(
        'o fornecedor de outro tenant é "não cadastrado"',
        draft.reading.warnings.includes('supplier_not_registered'),
        draft.reading.warnings.join(','),
      );
      v.verdade(
        'o rascunho não sugere o produto de outro tenant',
        draft.productSuggestions.every((p) => p.productId !== vic.suprimentos.apresentacaoId),
        JSON.stringify(draft.productSuggestions),
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /stock/receipts/read-document/status': {
    acesso: EST_RECEBER,
    inocua: () => ({ caminho: '/stock/receipts/read-document/status', status: [200] }),
    tenant: na('o limite e a contagem do mês são da rede da sessão (RLS): não recebe id, filtro nem referência'),
    contencao: na(SEM_ALVO),
  },
  // ---------------------------------------------------------------- 0.16.1 (decisões 36 e 37)
  'POST /finance/titles/received': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: '/finance/titles/received', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const criar = (body: object) => atk.admin.post('/finance/titles/received', body, chave());
      const corpo = (patch: object) => ({
        unitId: atk.unitId,
        counterparty: { kind: 'other', name: 'Cruzada' },
        categoryId: rnd(),
        description: 'Teste de isolamento',
        amount: '10.00',
        accountId: atk.comercial.contaBancoId,
        settledOn: '2026-01-02',
        ...patch,
      });
      await unidadeAlheia(v, 'receita recebida na unidade de outro tenant', (unitId) => criar(corpo({ unitId })), vic);
      const res = await comoInexistente(
        v,
        'receita recebida com a categoria de outro tenant',
        (x) => criar(corpo({ categoryId: x })),
        vic.comercial.categoriaId,
      );
      v.problema('receita recebida com a categoria de outro tenant', res, 'validation_failed', 'categoryId');
    },
    contencao: na(SEM_ALVO),
  },
  'POST /finance/titles/paid': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: '/finance/titles/paid', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const criar = (body: object) => atk.admin.post('/finance/titles/paid', body, chave());
      const corpo = (patch: object) => ({
        unitId: atk.unitId,
        counterparty: { kind: 'other', name: 'Cruzada' },
        categoryId: atk.comercial.categoriaId,
        description: 'Teste de isolamento',
        amount: '10.00',
        accountId: atk.comercial.contaBancoId,
        settledOn: '2026-01-02',
        ...patch,
      });
      await unidadeAlheia(v, 'despesa já paga na unidade de outro tenant', (unitId) => criar(corpo({ unitId })), vic);
      const alvos: readonly [string, (x: string) => object, string][] = [
        ['categoryId', (x) => ({ categoryId: x }), vic.comercial.categoriaId],
        ['accountId', (x) => ({ accountId: x }), vic.comercial.contaBancoId],
        [
          'counterparty.supplierId',
          (x) => ({ counterparty: { kind: 'supplier', supplierId: x } }),
          vic.suprimentos.fornecedorId,
        ],
      ];
      for (const [campo, montar, id] of alvos) {
        const res = await comoInexistente(
          v,
          `despesa já paga com ${campo} de outro tenant`,
          (x) => criar(corpo(montar(x))),
          id,
        );
        v.problema(`despesa já paga com ${campo} de outro tenant`, res, 'validation_failed', campo);
      }
    },
    contencao: na(SEM_ALVO),
  },
  'POST /finance/titles/{id}/post-review': {
    acesso: FIN_APROVAR,
    inocua: () => ({
      caminho: `/finance/titles/${rnd()}/post-review`,
      corpo: { version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/titles/:id/post-review',
        atk.admin,
        'post',
        (id) => `/finance/titles/${id}/post-review`,
        vic.comercial.tituloId,
        { version: 1 },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /finance/recurring-payables': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: `/finance/recurring-payables?unitId=${rnd()}`, status: [400] }),
    tenant: listaDaUnidade('GET /finance/recurring-payables', (u) => `/finance/recurring-payables?unitId=${u}`),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/recurring-payables': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: '/finance/recurring-payables', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const criar = (body: object) => atk.admin.post('/finance/recurring-payables', body, chave());
      const corpo = (patch: object) => ({
        unitId: atk.unitId,
        counterparty: { kind: 'other', name: 'Cruzada' },
        categoryId: atk.comercial.categoriaId,
        description: 'Teste de isolamento',
        amount: '10.00',
        firstDueOn: '2026-12-10',
        ...patch,
      });
      await unidadeAlheia(v, 'despesa fixa na unidade de outro tenant', (unitId) => criar(corpo({ unitId })), vic);
      const alvos: readonly [string, (x: string) => object, string][] = [
        ['categoryId', (x) => ({ categoryId: x }), vic.comercial.categoriaId],
        ['expectedAccountId', (x) => ({ expectedAccountId: x }), vic.comercial.contaBancoId],
        [
          'counterparty.companyId',
          (x) => ({ counterparty: { kind: 'company', companyId: x } }),
          vic.comercial.empresaId,
        ],
      ];
      for (const [campo, montar, id] of alvos) {
        const res = await comoInexistente(
          v,
          `despesa fixa com ${campo} de outro tenant`,
          (x) => criar(corpo(montar(x))),
          id,
        );
        v.problema(`despesa fixa com ${campo} de outro tenant`, res, 'validation_failed', campo);
      }
    },
    contencao: na(SEM_ALVO),
  },
  'PATCH /finance/recurring-payables/{id}': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: `/finance/recurring-payables/${rnd()}`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /finance/recurring-payables/:id',
        atk.admin,
        'patch',
        (id) => `/finance/recurring-payables/${id}`,
        vic.comercial.despesaFixaId,
        { version: 1, description: 'Invasão' },
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /finance/recurring-payables/{id}': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: `/finance/recurring-payables/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /finance/recurring-payables/:id',
        atk.admin,
        'get',
        (id) => `/finance/recurring-payables/${id}`,
        vic.comercial.despesaFixaId,
        undefined,
        false,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/recurring-payables/{id}/submit': {
    acesso: FIN_ESCREVER,
    inocua: () => ({
      caminho: `/finance/recurring-payables/${rnd()}/submit`,
      corpo: { version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/recurring-payables/:id/submit',
        atk.admin,
        'post',
        (id) => `/finance/recurring-payables/${id}/submit`,
        vic.comercial.despesaFixaId,
        { version: 1 },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/recurring-payables/{id}/approve': {
    acesso: FIN_APROVAR,
    inocua: () => ({
      caminho: `/finance/recurring-payables/${rnd()}/approve`,
      corpo: { version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/recurring-payables/:id/approve',
        atk.admin,
        'post',
        (id) => `/finance/recurring-payables/${id}/approve`,
        vic.comercial.despesaFixaId,
        { version: 1 },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/recurring-payables/{id}/reject': {
    acesso: FIN_APROVAR,
    inocua: () => ({
      caminho: `/finance/recurring-payables/${rnd()}/reject`,
      corpo: { version: 1, reason: 'Invasão' },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/recurring-payables/:id/reject',
        atk.admin,
        'post',
        (id) => `/finance/recurring-payables/${id}/reject`,
        vic.comercial.despesaFixaId,
        { version: 1, reason: 'Invasão' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  ...Object.fromEntries(
    (
      [
        ['pause', { version: 1, reason: 'Invasão' }],
        ['resume', { version: 1 }],
      ] as const
    ).map(([passo, corpo]): [string, Rota] => [
      `POST /finance/recurring-payables/{id}/${passo}`,
      {
        acesso: FIN_ESCREVER,
        inocua: () => ({
          caminho: `/finance/recurring-payables/${rnd()}/${passo}`,
          corpo,
          status: [404],
          idempotente: true,
        }),
        tenant: (_m, v, atk, vic) =>
          semRastro(
            v,
            `POST /finance/recurring-payables/:id/${passo}`,
            atk.admin,
            'post',
            (id) => `/finance/recurring-payables/${id}/${passo}`,
            vic.comercial.despesaFixaId,
            corpo,
            true,
          ),
        contencao: na(SEM_ALVO),
      },
    ]),
  ),
  'POST /finance/recurring-payables/{id}/end': {
    acesso: FIN_ESCREVER,
    inocua: () => ({
      caminho: `/finance/recurring-payables/${rnd()}/end`,
      corpo: { version: 1, reason: 'Invasão' },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/recurring-payables/:id/end',
        atk.admin,
        'post',
        (id) => `/finance/recurring-payables/${id}/end`,
        vic.comercial.despesaFixaId,
        { version: 1, reason: 'Invasão' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/recurring-payables/{id}/cancel': {
    acesso: FIN_ESCREVER,
    inocua: () => ({
      caminho: `/finance/recurring-payables/${rnd()}/cancel`,
      corpo: { version: 1, reason: 'Invasão' },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/recurring-payables/:id/cancel',
        atk.admin,
        'post',
        (id) => `/finance/recurring-payables/${id}/cancel`,
        vic.comercial.despesaFixaId,
        { version: 1, reason: 'Invasão' },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /finance/titles/{id}': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: `/finance/titles/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /finance/titles/:id',
        atk.admin,
        'get',
        (id) => `/finance/titles/${id}`,
        vic.comercial.tituloId,
      ),
    contencao: na(SEM_ALVO),
  },
  'PATCH /finance/titles/{id}': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: `/finance/titles/${rnd()}`, corpo: {}, status: [400] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'PATCH /finance/titles/:id',
        atk.admin,
        'patch',
        (id) => `/finance/titles/${id}`,
        vic.comercial.tituloId,
        { version: 1, description: 'Invasão' },
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/titles/{id}/review': {
    acesso: FIN_ESCREVER,
    inocua: () => ({
      caminho: `/finance/titles/${rnd()}/review`,
      corpo: { version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/titles/:id/review',
        atk.admin,
        'post',
        (id) => `/finance/titles/${id}/review`,
        vic.comercial.tituloId,
        { version: 1 },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/titles/{id}/approve': {
    acesso: FIN_APROVAR,
    inocua: () => ({
      caminho: `/finance/titles/${rnd()}/approve`,
      corpo: { version: 1 },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/titles/:id/approve',
        atk.admin,
        'post',
        (id) => `/finance/titles/${id}/approve`,
        vic.comercial.tituloId,
        { version: 1 },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/titles/{id}/cancel': {
    acesso: FIN_APROVAR,
    inocua: () => ({
      caminho: `/finance/titles/${rnd()}/cancel`,
      corpo: { version: 1, reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/titles/:id/cancel',
        atk.admin,
        'post',
        (id) => `/finance/titles/${id}/cancel`,
        vic.comercial.tituloId,
        { version: 1, reason: ISOLAMENTO },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/titles/{id}/not-received': {
    acesso: FIN_APROVAR,
    inocua: () => ({
      caminho: `/finance/titles/${rnd()}/not-received`,
      corpo: { version: 1, reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/titles/:id/not-received',
        atk.admin,
        'post',
        (id) => `/finance/titles/${id}/not-received`,
        vic.comercial.tituloId,
        { version: 1, reason: ISOLAMENTO },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/titles/{id}/write-off': {
    acesso: FIN_APROVAR,
    inocua: () => ({
      caminho: `/finance/titles/${rnd()}/write-off`,
      corpo: { version: 1, reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/titles/:id/write-off',
        atk.admin,
        'post',
        (id) => `/finance/titles/${id}/write-off`,
        vic.comercial.tituloId,
        { version: 1, reason: ISOLAMENTO },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/titles/{id}/charges-authorization': {
    acesso: FIN_APROVAR,
    inocua: () => ({
      caminho: `/finance/titles/${rnd()}/charges-authorization`,
      corpo: { version: 1, amount: '1.00', reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/titles/:id/charges-authorization',
        atk.admin,
        'post',
        (id) => `/finance/titles/${id}/charges-authorization`,
        vic.comercial.tituloId,
        { version: 1, amount: '1.00', reason: ISOLAMENTO },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/titles/{id}/payment-key': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: `/finance/titles/${rnd()}/payment-key`, corpo: {}, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/titles/:id/payment-key',
        atk.admin,
        'post',
        (id) => `/finance/titles/${id}/payment-key`,
        vic.comercial.tituloId,
        {},
      ),
    contencao: na(SEM_ALVO),
  },

  // ================================================================ Etapa 4b: baixas, transferências e extrato
  'POST /finance/settlement-batches': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: '/finance/settlement-batches', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const corpo = (accountId: string, titleId: string) => ({
        accountId,
        settledOn: '2026-01-02',
        lines: [{ titleId, principal: '1.00' }],
      });
      const criar = (body: object) => atk.admin.post('/finance/settlement-batches', body, chave());
      const conta = await comoInexistente(
        v,
        'baixa na conta de outro tenant',
        (x) => criar(corpo(x, atk.comercial.tituloId)),
        vic.comercial.contaBancoId,
      );
      v.problema('baixa na conta de outro tenant', conta, 'validation_failed', 'accountId');
      const titulo = await comoInexistente(
        v,
        'baixa do título de outro tenant',
        (x) => criar(corpo(atk.comercial.contaBancoId, x)),
        vic.comercial.tituloId,
      );
      v.problema('baixa do título de outro tenant', titulo, 'validation_failed', 'lines.0.titleId');
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/settlement-batches/{id}': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: `/finance/settlement-batches/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /finance/settlement-batches/:id',
        atk.admin,
        'get',
        (id) => `/finance/settlement-batches/${id}`,
        vic.comercial.baixaId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/settlements/{id}/reversal': {
    acesso: FIN_APROVAR,
    inocua: () => ({
      caminho: `/finance/settlements/${rnd()}/reversal`,
      corpo: { reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /finance/settlements/{id}/reversal',
      'post',
      (id) => `/finance/settlements/${id}/reversal`,
      (vic) => vic.comercial.linhaBaixaId,
      () => ({ reason: ISOLAMENTO }),
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /finance/transfers': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: '/finance/transfers', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      await soDoProprio(
        m,
        v,
        'GET /finance/transfers',
        await atk.admin.get('/finance/transfers?limit=100'),
        atk,
        vic,
        'finance_transfers',
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (finance_transfers)',
        atk,
        vic,
        'finance_transfers',
        vic.comercial.transferenciaId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'POST /finance/transfers': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: '/finance/transfers', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const corpo = (fromAccountId: string, toAccountId: string) => ({
        kind: 'transfer',
        fromAccountId,
        toAccountId,
        amount: '1.00',
      });
      const criar = (body: object) => atk.admin.post('/finance/transfers', body, chave());
      const origem = await comoInexistente(
        v,
        'transferência da conta de outro tenant',
        (x) => criar(corpo(x, atk.comercial.cofreId)),
        vic.comercial.contaBancoId,
      );
      v.problema('transferência da conta de outro tenant', origem, 'validation_failed', 'fromAccountId');
      const destino = await comoInexistente(
        v,
        'transferência para a conta de outro tenant',
        (x) => criar(corpo(atk.comercial.contaBancoId, x)),
        vic.comercial.cofreId,
      );
      v.problema('transferência para a conta de outro tenant', destino, 'validation_failed', 'toAccountId');
    },
    contencao: na(SEM_ALVO),
  },
  'POST /finance/transfers/{id}/confirm': {
    acesso: FIN_ESCREVER,
    inocua: () => ({
      caminho: `/finance/transfers/${rnd()}/confirm`,
      corpo: { receivedAmount: '1.00' },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /finance/transfers/{id}/confirm',
      'post',
      (id) => `/finance/transfers/${id}/confirm`,
      (vic) => vic.comercial.transferenciaId,
      () => ({ receivedAmount: '1.00' }),
    ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/transfers/{id}/reversal': {
    acesso: FIN_APROVAR,
    inocua: () => ({
      caminho: `/finance/transfers/${rnd()}/reversal`,
      corpo: { reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: porId(
      'POST /finance/transfers/{id}/reversal',
      'post',
      (id) => `/finance/transfers/${id}/reversal`,
      (vic) => vic.comercial.transferenciaId,
      () => ({ reason: ISOLAMENTO }),
    ),
    contencao: na(SEM_ALVO),
  },
  'GET /finance/accounts/{id}/movements': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: `/finance/accounts/${rnd()}/movements`, status: [404] }),
    tenant: async (m, v, atk, vic) => {
      await semRastro(
        v,
        'GET /finance/accounts/:id/movements',
        atk.admin,
        'get',
        (id) => `/finance/accounts/${id}/movements`,
        vic.comercial.contaBancoId,
      );
      semIdsDe(
        v,
        'extrato da própria conta',
        await atk.admin.get(`/finance/accounts/${atk.comercial.contaBancoId}/movements`),
        vic,
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (finance_movements)',
        atk,
        vic,
        'finance_movements',
        vic.comercial.baixaId,
      );
    },
    contencao: na(SEM_ALVO),
  },

  // ================================================================ ADR-0059: conciliação bancária e de cartões
  'GET /finance/bank-reconciliation/accounts': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: '/finance/bank-reconciliation/accounts', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      const rota = 'GET /finance/bank-reconciliation/accounts';
      const res = await atk.admin.get('/finance/bank-reconciliation/accounts');
      if (!v.status(rota, res, 200)) return;
      const texto = JSON.stringify(res.body);
      v.verdade(rota, texto.includes(atk.comercial.contaBancoId), 'sem a conta da própria rede');
      v.verdade(rota, !texto.includes(vic.comercial.contaBancoId), 'conta de outro tenant');
      semIdsDe(v, rota, res, vic);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/bank-reconciliation/statements': listaDaConta('statements', 'bank_statements'),
  'GET /finance/bank-reconciliation/lines': listaDaConta('lines', 'bank_lines'),
  'GET /finance/bank-reconciliation/movements': listaDaConta('movements', 'bank_movements'),
  'POST /finance/bank-reconciliation/statements': {
    acesso: FIN_ESCREVER,
    // O corpo que não é um extrato é recusado antes de tudo.
    inocua: () => ({
      caminho: `/finance/bank-reconciliation/statements?accountId=${rnd()}`,
      corpo: {},
      status: [422],
    }),
    tenant: async (_m, v, atk, vic) => {
      const arquivo = Buffer.from(
        '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><BANKID>001<ACCTID>1</BANKACCTFROM>' +
          '<BANKTRANLIST><DTSTART>20260101<DTEND>20260131</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
      );
      await comoInexistente(
        v,
        'extrato na conta de outro tenant',
        (id) =>
          atk.admin.send('post', `/finance/bank-reconciliation/statements?accountId=${id}`, arquivo, {
            headers: { 'Content-Type': BANK_STATEMENT_FILE_TYPE },
          }),
        vic.comercial.contaBancoId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/bank-reconciliation/lines/{id}/options': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: `/finance/bank-reconciliation/lines/${rnd()}/options`, status: [404] }),
    tenant: async (m, v, atk, vic) => {
      const rota = 'GET /finance/bank-reconciliation/lines/{id}/options';
      const caminho = (id: string) => `/finance/bank-reconciliation/lines/${id}/options`;
      const dela = await extratoDe(m, vic);
      await semRastro(v, rota, atk.admin, 'get', caminho, dela.linhaId);
      const minhas = await atk.admin.get(caminho((await extratoDe(m, atk)).linhaId));
      v.status(rota, minhas, 200);
      semIdsDe(v, rota, minhas, vic);
      v.verdade(rota, !JSON.stringify(minhas.body).includes(dela.movimentoId), 'movimento de outro tenant');
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/bank-reconciliation/suggestions': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: `/finance/bank-reconciliation/suggestions?accountId=${rnd()}`, status: [404] }),
    tenant: async (_m, v, atk, vic) => {
      const pedir = (id: string) => atk.admin.get(`/finance/bank-reconciliation/suggestions?accountId=${id}`);
      await comoInexistente(v, 'sugestões da conta de outro tenant', pedir, vic.comercial.contaBancoId);
      semIdsDe(v, 'GET /finance/bank-reconciliation/suggestions', await pedir(atk.comercial.contaBancoId), vic);
    },
    contencao: na(SEM_ALVO),
  },
  'POST /finance/bank-reconciliation/reconciliations': {
    acesso: FIN_ESCREVER,
    inocua: () => ({
      caminho: '/finance/bank-reconciliation/reconciliations',
      corpo: {},
      status: [400],
      idempotente: true,
    }),
    tenant: async (m, v, atk, vic) => {
      const [minha, dela] = [await extratoDe(m, atk), await extratoDe(m, vic)];
      const conciliar = (resolution: object, lineIds = [minha.linhaId], accountId = atk.comercial.contaBancoId) =>
        atk.admin.post(
          '/finance/bank-reconciliation/reconciliations',
          { accountId, items: [{ lineIds, resolution }] },
          chave(),
        );
      const ignorar = { kind: 'ignored', reason: 'duplicate' };
      const novo = (
        unitId: string,
        categoryId: string,
        counterparty: object = { kind: 'other', name: ISOLAMENTO },
      ) => ({
        kind: 'entry',
        unitId,
        categoryId,
        counterparty,
        description: ISOLAMENTO,
      });
      const provas: [string, (id: string) => Promise<Resposta>, string][] = [
        ['conta', (id) => conciliar(ignorar, undefined, id), vic.comercial.contaBancoId],
        ['lançamento do banco', (id) => conciliar(ignorar, [id]), dela.linhaId],
        ['movimento', (id) => conciliar({ kind: 'match', movementIds: [id] }), dela.movimentoId],
        [
          'título',
          (id) => conciliar({ kind: 'settlement', titles: [{ titleId: id, principal: '10.00' }] }),
          vic.comercial.tituloId,
        ],
        ['depósito', (id) => conciliar({ kind: 'deposit', transferId: id }), vic.comercial.transferenciaId],
        ['conta da transferência', (id) => conciliar({ kind: 'transfer', accountId: id }), vic.comercial.cofreId],
        ['unidade do lançamento novo', (id) => conciliar(novo(id, atk.comercial.categoriaId)), vic.unitId],
        ['categoria do lançamento novo', (id) => conciliar(novo(atk.unitId, id)), vic.comercial.categoriaId],
        [
          'fornecedor do lançamento novo',
          (id) => conciliar(novo(atk.unitId, atk.comercial.categoriaId, { kind: 'supplier', supplierId: id })),
          vic.suprimentos.fornecedorId,
        ],
      ];
      for (const [nome, enviar, id] of provas)
        await comoInexistente(v, `conciliação com ${nome} de outro tenant`, enviar, id);
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/bank-reconciliation/reconciliations/{id}': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: `/finance/bank-reconciliation/reconciliations/${rnd()}`, status: [404] }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'GET /finance/bank-reconciliation/reconciliations/{id}',
        atk.admin,
        'get',
        (id) => `/finance/bank-reconciliation/reconciliations/${id}`,
        (await extratoDe(m, vic)).conciliacaoId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/bank-reconciliation/reconciliations/{id}/undo': {
    acesso: FIN_ESCREVER,
    inocua: () => ({
      caminho: `/finance/bank-reconciliation/reconciliations/${rnd()}/undo`,
      corpo: { reason: ISOLAMENTO },
      status: [404],
      idempotente: true,
    }),
    tenant: async (m, v, atk, vic) =>
      semRastro(
        v,
        'POST /finance/bank-reconciliation/reconciliations/{id}/undo',
        atk.admin,
        'post',
        (id) => `/finance/bank-reconciliation/reconciliations/${id}/undo`,
        (await extratoDe(m, vic)).conciliacaoId,
        { reason: ISOLAMENTO },
        true,
      ),
    contencao: na(SEM_ALVO),
  },
  'GET /finance/card-receivables': {
    acesso: FIN_LER,
    inocua: (m) => ({ caminho: `/finance/card-receivables?month=${mesDe(m)}`, status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const pedir = (resto = '') => atk.admin.get(`/finance/card-receivables?month=${mesDe(m)}${resto}`);
      semIdsDe(v, 'GET /finance/card-receivables', await pedir(), vic);
      await comoInexistente(
        v,
        'cartões do CNPJ de outro tenant',
        (id) => pedir(`&legalEntityId=${id}`),
        vic.legalEntityId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/missing-documents': {
    acesso: FIN_LER,
    inocua: (m) => ({ caminho: `/finance/missing-documents?month=${mesDe(m)}`, status: [200] }),
    tenant: async (m, v, atk, vic) => {
      semIdsDe(
        v,
        'GET /finance/missing-documents',
        await atk.admin.get(`/finance/missing-documents?month=${mesDe(m)}`),
        vic,
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (missing_documents)',
        atk,
        vic,
        'missing_documents',
        vic.comercial.tituloId,
      );
    },
    contencao: na(SEM_ALVO),
  },

  'GET /dashboard/management': {
    acesso: PAINEL,
    inocua: () => ({ caminho: '/dashboard/management?from=2026-01-01&to=2026-01-31', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(
        v,
        'GET /dashboard/management',
        await atk.admin.get('/dashboard/management?from=2026-01-01&to=2026-12-31'),
        vic,
      );
      await unidadeAlheia(
        v,
        'painel gerencial da unidade de outro tenant',
        (unitId) => atk.admin.get(`/dashboard/management?unitId=${unitId}&from=2026-01-01&to=2026-12-31`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /dashboard/management/breakdown': {
    acesso: PAINEL,
    inocua: () => ({
      caminho: '/dashboard/management/breakdown?from=2026-01-01&to=2026-01-31&indicator=net_revenue&dimension=unit',
      status: [200],
    }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(
        v,
        'GET /dashboard/management/breakdown',
        await atk.admin.get(
          '/dashboard/management/breakdown?from=2026-01-01&to=2026-12-31&indicator=expenses&dimension=category',
        ),
        vic,
      );
      await unidadeAlheia(
        v,
        'detalhamento do painel da unidade de outro tenant',
        (unitId) =>
          atk.admin.get(
            `/dashboard/management/breakdown?unitId=${unitId}&from=2026-01-01&to=2026-12-31&indicator=net_revenue&dimension=unit`,
          ),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/cash-flow': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: '/finance/cash-flow?from=2026-01-01&to=2026-01-31', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(
        v,
        'GET /finance/cash-flow',
        await atk.admin.get('/finance/cash-flow?from=2026-01-01&to=2026-12-31'),
        vic,
      );
      await unidadeAlheia(
        v,
        'fluxo de caixa da unidade de outro tenant',
        (unitId) => atk.admin.get(`/finance/cash-flow?unitId=${unitId}&from=2026-01-01&to=2026-12-31`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  // ADR-0055: o adiantamento de clientes, sem pessoa; a unidade de outra rede é recusada.
  'GET /finance/customer-advances': {
    acesso: FIN_LER,
    inocua: (m) => ({ caminho: `/finance/customer-advances?month=${mesDe(m)}`, status: [200] }),
    tenant: async (m, v, atk, vic) => {
      semIdsDe(
        v,
        'GET /finance/customer-advances',
        await atk.admin.get(`/finance/customer-advances?month=${mesDe(m)}`),
        vic,
      );
      await unidadeAlheia(
        v,
        'adiantamento de clientes da unidade de outro tenant',
        (unitId) => atk.admin.get(`/finance/customer-advances?month=${mesDe(m)}&unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/customer-advances/sales': {
    acesso: FIN_LER,
    inocua: (m) => ({ caminho: `/finance/customer-advances/sales?month=${mesDe(m)}`, status: [200] }),
    tenant: async (m, v, atk, vic) => {
      semIdsDe(
        v,
        'GET /finance/customer-advances/sales',
        await atk.admin.get(`/finance/customer-advances/sales?month=${mesDe(m)}`),
        vic,
      );
      await unidadeAlheia(
        v,
        'vendas com adiantamento da unidade de outro tenant',
        (unitId) => atk.admin.get(`/finance/customer-advances/sales?month=${mesDe(m)}&unitId=${unitId}`),
        vic,
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (vendas com adiantamento)',
        atk,
        vic,
        'customer_advances',
        vic.unitId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  // ADR-0064: por cliente, o extrato dele e o encontro de contas da empresa.
  'POST /finance/customer-advances/customers/search': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: '/finance/customer-advances/customers/search', corpo: {}, status: [200] }),
    tenant: async (m, v, atk, vic) => {
      const buscar = (corpo: object) => atk.admin.post('/finance/customer-advances/customers/search', corpo);
      semIdsDe(v, 'POST /finance/customer-advances/customers/search', await buscar({ limit: 100 }), vic);
      await unidadeAlheia(
        v,
        'clientes com adiantamento da unidade de outro tenant',
        (unitId) => buscar({ unitId }),
        vic,
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (clientes com adiantamento)',
        atk,
        vic,
        'customer_advance_customers',
        vic.unitId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/customer-advances/customers/{kind}/{id}': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: `/finance/customer-advances/customers/company/${rnd()}`, status: [404] }),
    tenant: (_m, v, atk, vic) =>
      semRastro(
        v,
        'GET /finance/customer-advances/customers/:kind/:id',
        atk.admin,
        'get',
        (id) => `/finance/customer-advances/customers/company/${id}`,
        vic.comercial.empresaId,
      ),
    contencao: na(SEM_ALVO),
  },
  'POST /finance/customer-advances/offsets': {
    acesso: FIN_ESCREVER,
    inocua: () => ({ caminho: '/finance/customer-advances/offsets', corpo: {}, status: [400], idempotente: true }),
    tenant: async (_m, v, atk, vic) => {
      const corpo = { creditTitleId: rnd(), invoiceTitleId: rnd(), amount: '10.00' };
      for (const campo of ['creditTitleId', 'invoiceTitleId'] as const) {
        const contexto = `encontro de contas com ${campo} de outro tenant`;
        const res = await comoInexistente(
          v,
          contexto,
          (id) => atk.admin.post('/finance/customer-advances/offsets', { ...corpo, [campo]: id }, chave()),
          vic.comercial.tituloId,
        );
        v.problema(contexto, res, 'validation_failed', 'creditTitleId');
      }
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/movements': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: '/finance/movements?from=2026-01-01&to=2026-01-31', status: [200] }),
    tenant: async (m, v, atk, vic) => {
      semIdsDe(
        v,
        'GET /finance/movements',
        await atk.admin.get('/finance/movements?from=2026-01-01&to=2026-12-31&limit=100'),
        vic,
      );
      await unidadeAlheia(
        v,
        'lançamentos da unidade de outro tenant',
        (unitId) => atk.admin.get(`/finance/movements?unitId=${unitId}&from=2026-01-01&to=2026-12-31`),
        vic,
      );
      await cursorAlheio(
        m,
        v,
        'cursor emitido em outro tenant (lançamentos do fluxo)',
        atk,
        vic,
        'finance_cash_movements',
        vic.unitId,
      );
    },
    contencao: na(SEM_ALVO),
  },
  'GET /finance/alerts': {
    acesso: FIN_LER,
    inocua: () => ({ caminho: '/finance/alerts', status: [200] }),
    tenant: async (_m, v, atk, vic) => {
      semIdsDe(v, 'GET /finance/alerts', await atk.admin.get('/finance/alerts'), vic);
      await unidadeAlheia(
        v,
        'alertas da unidade de outro tenant',
        (unitId) => atk.admin.get(`/finance/alerts?unitId=${unitId}`),
        vic,
      );
    },
    contencao: na(SEM_ALVO),
  },
};

// ================================================================== regra esperada (M01 3.6.1)

/**
 * Persona das checagens de permissão: o usuário e, se for de unidade, a unidade enviada em
 * `X-Unit-Id`. As permissões vêm do BANCO (o que foi concedido) e a expectativa sai da regra do
 * M01 3.6.1 — não do código da API.
 */
export interface Persona {
  readonly nome: string;
  readonly chave: PersonaChave;
  readonly unidade?: string;
}

/** (vínculos da unidade SEM as `networkOnly`) ∪ (vínculos de rede); `network` = só de rede. */
export function concedePelaRegra(
  vinculos: { rede: readonly string[]; porUnidade: ReadonlyMap<string, readonly string[]> },
  unidade: string | undefined,
  acesso: Extract<Acesso, { tipo: 'permissao' }>,
): boolean {
  const efetivas = new Set<string>(vinculos.rede);
  if (acesso.escopo === 'unit' && unidade !== undefined) {
    for (const code of vinculos.porUnidade.get(unidade) ?? []) if (!isNetworkOnlyPermission(code)) efetivas.add(code);
  }
  return acesso.codigos.some((code) => efetivas.has(code));
}

/** Passos pendentes (sessão pré-auth) e o código que as rotas fora do passo devolvem. */
export const PASSOS: readonly {
  readonly passo: PassoPendente;
  readonly code: 'auth.mfa_required' | 'auth.password_change_required' | 'auth.mfa_enrollment_required';
}[] = [
  { passo: 'password_change_required', code: 'auth.password_change_required' },
  { passo: 'mfa_enrollment_required', code: 'auth.mfa_enrollment_required' },
  { passo: 'mfa_required', code: 'auth.mfa_required' },
];
