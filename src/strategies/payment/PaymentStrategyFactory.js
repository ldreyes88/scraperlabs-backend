// src/strategies/payment/PaymentStrategyFactory.js
/**
 * Factory agnóstica de estrategias de pago (mismo patrón que `AIStrategyFactory` y `EmailStrategyFactory`).
 * Permite registrar nuevas pasarelas (`mercadopago`, `stripe`, etc.) sin tocar `PaymentService`.
 */
const ManualTransferStrategy = require('./ManualTransferStrategy');
const WompiStrategy = require('./WompiStrategy');
const BoldStrategy = require('./BoldStrategy');

const STRATEGIES_BY_NAME = {
  manual: ManualTransferStrategy,
  transfer: ManualTransferStrategy,
  wompi: WompiStrategy,
  bold: BoldStrategy
};

class PaymentStrategyFactory {
  static registerStrategy(name, strategy) {
    if (!name || !strategy) return;
    STRATEGIES_BY_NAME[String(name).trim().toLowerCase()] = strategy;
  }

  static resolve(providerName = 'manual') {
    const key = String(providerName || 'manual').trim().toLowerCase();
    return STRATEGIES_BY_NAME[key] || ManualTransferStrategy;
  }

  static listProviders() {
    return [
      {
        provider: 'manual',
        label: 'Transferencia Manual / Contra entrega ($0 comisión)',
        configured: ManualTransferStrategy.isConfigured(),
        supportsWebhooks: false
      },
      {
        provider: 'wompi',
        label: 'Wompi (Bancolombia — Nequi, PSE, Tarjetas, Daviplata)',
        configured: WompiStrategy.isConfigured(),
        supportsWebhooks: true
      },
      {
        provider: 'bold',
        label: 'Bold (Links de pago Colombia — Tarjetas, PSE, Daviplata)',
        configured: BoldStrategy.isConfigured(),
        supportsWebhooks: true
      }
    ];
  }
}

module.exports = PaymentStrategyFactory;
