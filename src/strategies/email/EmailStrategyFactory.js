// src/strategies/email/EmailStrategyFactory.js
const SesEmailStrategy = require('./SesEmailStrategy');
const ResendEmailStrategy = require('./ResendEmailStrategy');

const STRATEGIES_BY_NAME = {
  ses: SesEmailStrategy,
  aws: SesEmailStrategy,
  'aws-ses': SesEmailStrategy,
  resend: ResendEmailStrategy
};

class EmailStrategyFactory {
  /**
   * Resuelve el proveedor de correo según:
   * 1. Proveedor explícito (providerOverride)
   * 2. Variable de entorno DEFAULT_EMAIL_PROVIDER
   * 3. Fallback por defecto a AWS SES
   */
  static resolve(providerOverride = null) {
    const requested = String(
      providerOverride || process.env.DEFAULT_EMAIL_PROVIDER || 'ses'
    )
      .trim()
      .toLowerCase();

    return STRATEGIES_BY_NAME[requested] || SesEmailStrategy;
  }

  static listProviders() {
    return [
      {
        provider: 'ses',
        name: 'AWS SES v2',
        configured: SesEmailStrategy.isConfigured(),
        region: process.env.SES_REGION || process.env.AWS_REGION || 'us-east-1',
        estimatedCostPer1k: '$0.10 USD'
      },
      {
        provider: 'resend',
        name: 'Resend API',
        configured: ResendEmailStrategy.isConfigured(),
        estimatedCostPer1k: 'Free 3k/mes, luego ~$0.40 USD'
      }
    ];
  }
}

module.exports = EmailStrategyFactory;
