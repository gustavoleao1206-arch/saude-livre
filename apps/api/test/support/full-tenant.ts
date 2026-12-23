import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { type AccountingFixture, addAccountingRows } from './accounting.js';
import { addBankStatementRows, type BankStatementFixture } from './bank-statements.js';
import { addAssessmentRows, type AssessmentFixture } from './assessments.js';
import { addApplicationRows, type ApplicationFixture } from './applications.js';
import { addBrandRows, type BrandFixture } from './brand.js';
import { addCatalogRows, type CatalogFixture } from './catalog.js';
import { addCompanyContractRows, type CompanyContractFixture } from './company-contracts.js';
import { addConsumableRows, type ConsumableFixture } from './consumables.js';
import { addCreditRows, type CreditFixture } from './fiscal-credits.js';
import { addDocumentReadRows, type DocumentReadFixture } from './document-reads.js';
import { addFiscalContentRows, type FiscalContentFixture } from './fiscal-content.js';
import { createTenantFixture, type TenantFixture as BaseFixture } from './fixtures.js';
import { addHeldMessageRows, type HeldMessageFixture } from './held-messages.js';
import { addIntercompanyRows, type IntercompanyFixture } from './intercompany.js';
import { addNfeRows, type NfeFixture } from './nfe.js';
import { addNotificationRows, type NotificationFixture } from './notifications.js';
import { addOpenVialRows, type OpenVialFixture } from './open-vials.js';
import { addPackageContractRows, type PackageContractFixture } from './package-contracts.js';
import { addPasswordResetRows, type PasswordResetFixture } from './password-resets.js';
import { addSanitaryRows, type SanitaryFixture } from './sanitary.js';
import { addStockCostRows } from './stock-costs.js';
import { addStockManagementRows, type StockManagementFixture } from './stock-management.js';
import { addStockPendingRows, type StockPendingFixture } from './stock-pending.js';
import { addTenantExportRows, type TenantExportFixture } from './tenant-exports.js';
import { addTransferRows, type TransferFixture } from './transfers.js';
import { addVaccinationCenterRows, type VaccinationCenterFixture } from './vaccination-center.js';

/**
 * A rede de teste com linha em TODA tabela de tenant: a base (M01 a M07) e as linhas do M08 (ADR-0013), do M10a
 * (ADR-0024), do M10c (ADR-0030), do M15 (ADR-0027, 0029 e 0034), da redefinição de senha (ADR-0035), da leitura por IA (ADR-0037), do frasco aberto (ADR-0038) da gestão sanitária (ADR-0045 etapa 4), da inteligência gerencial (ADR-0045 etapa 5) e do cadastro pendente (0.57.0) do retrato fiscal (ADR-0049), do custo médio (ADR-0053) do Contábil (ADR-0056) e do catálogo (ADR-0060). Usada pela matriz de RLS e pela eliminação da rede
 * (ADR-0034).
 */
export type FullTenantFixture = BaseFixture &
  ApplicationFixture &
  TransferFixture &
  NotificationFixture &
  IntercompanyFixture &
  TenantExportFixture &
  BrandFixture &
  PasswordResetFixture &
  HeldMessageFixture &
  DocumentReadFixture &
  OpenVialFixture &
  SanitaryFixture &
  StockManagementFixture &
  StockPendingFixture &
  FiscalContentFixture &
  NfeFixture &
  ConsumableFixture &
  CatalogFixture &
  CreditFixture &
  AccountingFixture &
  BankStatementFixture &
  AssessmentFixture &
  PackageContractFixture &
  CompanyContractFixture &
  VaccinationCenterFixture;

export async function createFullTenantFixture(
  client: PrismaClient,
  owner: PrismaClient,
  label: string,
): Promise<FullTenantFixture> {
  const base = await createTenantFixture(client, label);
  const transfers = await addTransferRows(client, base);
  const applications = await addApplicationRows(client, base);
  const intercompany = await addIntercompanyRows(client, { ...base, ...transfers });
  // ADR-0054: uma nota de entrada em XML e a pendência fiscal de uma transferência.
  const nfe = await addNfeRows(client, { ...base, ...intercompany });
  // ADR-0054 §11 e §12: um insumo da nota, com a entrada no saldo, o código do fornecedor e um envio.
  const consumables = await addConsumableRows(client, { ...base, ...transfers });
  const sanitary = await addSanitaryRows(client, { ...base, ...applications });
  return {
    ...base,
    ...applications,
    ...transfers,
    ...(await addNotificationRows(client, base)),
    ...intercompany,
    ...(await addTenantExportRows(client, owner, base)),
    ...(await addBrandRows(client, owner, base)),
    ...(await addPasswordResetRows(client, base)),
    ...(await addHeldMessageRows(client, { ...base, ...applications })),
    ...(await addDocumentReadRows(client, base)),
    ...(await addOpenVialRows(client, base)),
    // ADR-0060: o nome alternativo, a foto, a bula e a ficha clínica do catálogo.
    ...(await addCatalogRows(client, base)),
    ...sanitary,
    ...(await addStockManagementRows(client, base)),
    ...(await addStockPendingRows(client, base)),
    ...(await addStockCostRows(client, base)),
    // ADR-0049: a descrição automática, a sequência da DPS, as regras do IBS/CBS e o retrato de uma nota.
    ...(await addFiscalContentRows(client, { ...base, ...applications })),
    ...nfe,
    ...consumables,
    // ADR-0054 §14: o crédito confirmado do item da nota e a perda de insumo que estornou parte dele.
    ...(await addCreditRows(client, { ...base, ...nfe, ...consumables })),
    // ADR-0056 e ADR-0058: o plano de contas, o centro de custo, o vínculo, a dispensa, a conferência da perda, um mês fechado e
    // um bem do imobilizado.
    ...(await addAccountingRows(client, owner, { ...base, ...sanitary, ...transfers })),
    // ADR-0057: a retenção do contrato, um ajuste, os valores da Receita e uma apuração fechada.
    ...(await addAssessmentRows(client, owner, base)),
    // ADR-0059: o extrato do banco, com a baixa do fixture conciliada.
    ...(await addBankStatementRows(client, base)),
    // ADR-0065: a contratação de um pacote, os dados da unidade no termo e um termo enviado.
    ...(await addPackageContractRows(client, { ...base, ...applications })),
    // ADR-0067: um contrato ativo com condições, unidade, importação, documento, aditivo e tabelas de preço.
    ...(await addCompanyContractRows(client, base)),
    // ADR-0068: as regras aprovadas, uma previsão e uma reação.
    ...(await addVaccinationCenterRows(client, { ...base, ...applications })),
  };
}
