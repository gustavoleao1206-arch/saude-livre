import { createHmac } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { AeadBox, type Bytes, deriveSubkey, toBytes } from './secret-box.js';

/**
 * Identificadores pessoais cifrados (ADR-0009). Cada campo tem o próprio índice cego e os
 * próprios dados associados; o valor entra já normalizado (CPF e CNS só com dígitos; documento
 * estrangeiro como `tipo:país:número`).
 */
export type PiiField = 'cpf' | 'cns' | 'foreign_document';

/** M08 (ADR-0013): textos livres da aplicação (motivos), abertos só na pessoa da aplicação. */
export type PiiNoteField = 'application_note' | 'external_dose_note' | 'dose_forecast_note' | 'adverse_event_note';

/** Registro dono do identificador: o texto cifrado só abre nesta pessoa deste tenant. */
export interface PiiOwner {
  readonly tenantId: string;
  readonly patientId: string;
}

/** Finalidade HKDF da subchave dos dados pessoais (separada da do TOTP e da dos cursores). */
export const PII_HKDF_INFO = 'sl:pii:v1';

const aadOf = (owner: PiiOwner, field: PiiField): string => `patient:${owner.tenantId}:${owner.patientId}:${field}`;

/**
 * AES-256-GCM com subchave própria (HKDF da `DATA_ENCRYPTION_KEY`, finalidade `pii`) e dados
 * associados `patient:<tenant>:<id>:<campo>`. O id do paciente é gerado na API antes de cifrar.
 * Na unificação de duplicados, o valor é decifrado e cifrado de novo para o cadastro correto.
 */
@Injectable()
export class PiiCipher {
  private readonly box: AeadBox;

  constructor(@Inject(APP_ENV) env: Pick<Env, 'DATA_ENCRYPTION_KEY'>) {
    this.box = new AeadBox(deriveSubkey(env.DATA_ENCRYPTION_KEY, PII_HKDF_INFO));
  }

  seal(owner: PiiOwner, field: PiiField, value: string): Bytes {
    return this.box.seal(Buffer.from(value, 'utf8'), aadOf(owner, field));
  }

  open(owner: PiiOwner, field: PiiField, sealed: Uint8Array): string {
    return this.box.open(sealed, aadOf(owner, field)).toString('utf8');
  }

  /** Texto livre de saúde ligado à pessoa (mesma subchave e o mesmo formato de dados associados). */
  sealNote(owner: PiiOwner, field: PiiNoteField, value: string): Bytes {
    return this.box.seal(Buffer.from(value, 'utf8'), `patient:${owner.tenantId}:${owner.patientId}:${field}`);
  }

  openNote(owner: PiiOwner, field: PiiNoteField, sealed: Uint8Array): string {
    return this.box.open(sealed, `patient:${owner.tenantId}:${owner.patientId}:${field}`).toString('utf8');
  }

  /**
   * Envio à RNDS (0.22.0): o CNS do vacinador, preso ao usuário do registro profissional. A aplicação guarda a
   * cópia deste texto cifrado, que abre com o mesmo dono (quem aplicou).
   */
  sealProfessionalCns(owner: ProfessionalOwner, cns: string): Bytes {
    return this.box.seal(Buffer.from(cns, 'utf8'), professionalAadOf(owner));
  }

  openProfessionalCns(owner: ProfessionalOwner, sealed: Uint8Array): string {
    return this.box.open(sealed, professionalAadOf(owner)).toString('utf8');
  }
}

/** Dono do CNS do vacinador: o usuário do registro profissional neste tenant. */
export interface ProfessionalOwner {
  readonly tenantId: string;
  readonly userId: string;
}

const professionalAadOf = (owner: ProfessionalOwner): string => `professional:${owner.tenantId}:${owner.userId}:cns`;

/** Valor do documento estrangeiro para cifrar e indexar: `tipo:país:número` (já normalizados). */
export const foreignDocumentValue = (doc: { type: string; country: string; number: string }): string =>
  `${doc.type}:${doc.country}:${doc.number}`;

/** Desfaz `foreignDocumentValue` (o número pode ter só letras e dígitos, sem `:`). */
export function parseForeignDocumentValue(value: string): { type: string; country: string; number: string } {
  const [type = '', country = '', number = ''] = value.split(':');
  return { type, country, number };
}

/**
 * Índice cego: `HMAC-SHA256(BLIND_INDEX_KEY, "<campo>:<tenant>:<valor>")`. Permite busca exata e
 * unicidade (índice único parcial por tenant) sem guardar o número. Com o tenant na entrada, o
 * mesmo CPF em duas redes gera índices diferentes. A chave é separada da de cifragem: trocar uma
 * não obriga a mexer na outra, e o vazamento de uma não entrega a outra.
 */
@Injectable()
export class BlindIndex {
  private readonly key: Buffer;

  constructor(@Inject(APP_ENV) env: Pick<Env, 'BLIND_INDEX_KEY'>) {
    this.key = Buffer.from(env.BLIND_INDEX_KEY, 'base64');
    if (this.key.length !== 32) throw new Error('BLIND_INDEX_KEY precisa de 32 bytes');
  }

  of(field: PiiField, tenantId: string, value: string): Bytes {
    return toBytes(createHmac('sha256', this.key).update(`${field}:${tenantId}:${value}`).digest());
  }

  /**
   * (ADR-0019) Número de WhatsApp que recebeu uma mensagem, sem o tenant: o "SAIR" digitado chega pelo webhook sem
   * rede nem sessão, e só o número liga a resposta ao envio. Só os dígitos (sem o "+").
   */
  whatsappPhone(e164: string): Bytes {
    return toBytes(
      createHmac('sha256', this.key)
        .update(`whatsapp_phone:${e164.replace(/\D/g, '')}`)
        .digest(),
    );
  }
}
