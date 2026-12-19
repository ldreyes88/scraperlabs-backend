// src/repositories/EmailSuppressionRepository.js
const { dynamoDB, TABLES } = require('../config/database');
const { GetCommand, PutCommand, ScanCommand, DeleteCommand } = require('@aws-sdk/lib-dynamodb');
const { nowColombiaISO } = require('../utils/time');

/**
 * Repositorio de lista de supresión de correos (Rebotes duros, Quejas de Spam y Desuscripciones).
 * Protege la reputación de AWS SES evitando reenvíos a direcciones inválidas o que reportaron spam.
 */
class EmailSuppressionRepository {
  static normalizeEmail(email) {
    return String(email || '').trim().toLowerCase();
  }

  static async getByEmail(email) {
    const normalized = this.normalizeEmail(email);
    if (!normalized) return null;

    try {
      const result = await dynamoDB.send(
        new GetCommand({
          TableName: TABLES.EMAIL_SUPPRESSION,
          Key: { email: normalized }
        })
      );
      return result.Item || null;
    } catch (error) {
      // Si la tabla aún no fue creada en un entorno nuevo, no romper el flujo de envío
      if (error.name === 'ResourceNotFoundException') {
        console.warn(`[EmailSuppression] Tabla ${TABLES.EMAIL_SUPPRESSION} no existe aún. Ejecuta: npm run init:email-suppression`);
        return null;
      }
      console.error('[EmailSuppression] Error consultando supresión:', error.message);
      return null;
    }
  }

  /**
   * Evalúa si un correo está suprimido globalmente (BOUNCE/COMPLAINT) o para una marca específica (UNSUBSCRIBE).
   */
  static async isSuppressed(email, brandId = 'global') {
    const record = await this.getByEmail(email);
    if (!record) return { suppressed: false, record: null };

    // Rebotes duros y quejas de spam aplican a TODAS las marcas para proteger la cuenta SES
    if (record.reason === 'BOUNCE' || record.reason === 'COMPLAINT' || record.scope === 'global') {
      return { suppressed: true, record };
    }

    // Desuscripciones pueden ser por marca (ej: se desuscribió de Oferty pero sigue usando Influenty)
    const suppressedBrands = Array.isArray(record.brands) ? record.brands : [];
    if (suppressedBrands.includes(String(brandId || '').toLowerCase())) {
      return { suppressed: true, record };
    }

    return { suppressed: false, record };
  }

  static async addSuppression({
    email,
    reason = 'MANUAL',
    brandId = 'global',
    details = ''
  }) {
    const normalized = this.normalizeEmail(email);
    if (!normalized) {
      throw new Error('Email inválido para agregar a supresión');
    }

    const now = nowColombiaISO();
    const isGlobal =
      reason === 'BOUNCE' ||
      reason === 'COMPLAINT' ||
      !brandId ||
      String(brandId).toLowerCase() === 'global';

    const existing = await this.getByEmail(normalized);
    const existingBrands = Array.isArray(existing?.brands) ? existing.brands : [];
    const nextBrands = isGlobal
      ? existingBrands
      : Array.from(new Set([...existingBrands, String(brandId).toLowerCase()]));

    const item = {
      email: normalized,
      reason,
      scope: isGlobal ? 'global' : 'brand',
      brands: nextBrands,
      details: details || existing?.details || '',
      createdAt: existing?.createdAt || now,
      updatedAt: now
    };

    await dynamoDB.send(
      new PutCommand({
        TableName: TABLES.EMAIL_SUPPRESSION,
        Item: item
      })
    );

    return item;
  }

  static async removeSuppression(email) {
    const normalized = this.normalizeEmail(email);
    if (!normalized) return false;

    await dynamoDB.send(
      new DeleteCommand({
        TableName: TABLES.EMAIL_SUPPRESSION,
        Key: { email: normalized }
      })
    );

    return true;
  }

  static async listSuppressions(limit = 100) {
    try {
      const result = await dynamoDB.send(
        new ScanCommand({
          TableName: TABLES.EMAIL_SUPPRESSION,
          Limit: Number(limit) || 100
        })
      );
      return result.Items || [];
    } catch (error) {
      if (error.name === 'ResourceNotFoundException') {
        return [];
      }
      throw error;
    }
  }
}

module.exports = EmailSuppressionRepository;
