import { Global, Module } from '@nestjs/common';
import { FiscalCertificateCipher } from './fiscal-certificate.js';
import { FiscalDocumentCipher } from './fiscal-document.js';
import { PaymentKeyCipher } from './payment-key.js';
import { BlindIndex, PiiCipher } from './pii.js';
import { SecretBox } from './secret-box.js';

/**
 * Cifragem de segredos (TOTP), de identificadores pessoais, da chave PIX de devolução (ADR-0009) e do certificado A1
 * e o XML das notas (ADR-0020), com o índice cego.
 */
@Global()
@Module({
  providers: [SecretBox, PiiCipher, BlindIndex, PaymentKeyCipher, FiscalCertificateCipher, FiscalDocumentCipher],
  exports: [SecretBox, PiiCipher, BlindIndex, PaymentKeyCipher, FiscalCertificateCipher, FiscalDocumentCipher],
})
export class CryptoModule {}
