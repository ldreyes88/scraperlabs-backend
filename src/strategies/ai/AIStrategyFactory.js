// src/strategies/ai/AIStrategyFactory.js
const GeminiAIStrategy = require('./GeminiAIStrategy');
const OpenAIStrategy = require('./OpenAIStrategy');
const AnthropicStrategy = require('./AnthropicStrategy');
const BedrockStrategy = require('./BedrockStrategy');

const STRATEGIES_BY_NAME = {
  gemini: GeminiAIStrategy,
  google: GeminiAIStrategy,
  openai: OpenAIStrategy,
  anthropic: AnthropicStrategy,
  claude: AnthropicStrategy,
  bedrock: BedrockStrategy,
  ergo: BedrockStrategy,
  aws: BedrockStrategy
};

const ORDERED_STRATEGIES = [
  BedrockStrategy,
  AnthropicStrategy,
  OpenAIStrategy,
  GeminiAIStrategy
];

class AIStrategyFactory {
  /**
   * Resuelve la estrategia adecuada según:
   * 1. Proveedor explícito (providerOverride)
   * 2. Prefijo / patrón del nombre del modelo (gemini-*, gpt-*, claude-*, us.amazon.ergo-*, amazon.nova-*, etc.)
   * 3. Fallback a GeminiAIStrategy
   */
  static resolve(modelName = 'gemini-flash-lite-latest', providerOverride = null) {
    if (providerOverride) {
      const key = String(providerOverride).trim().toLowerCase();
      if (STRATEGIES_BY_NAME[key]) {
        return STRATEGIES_BY_NAME[key];
      }
    }

    const cleanModel = String(modelName || '').trim();
    for (const strategy of ORDERED_STRATEGIES) {
      if (strategy.supportsModel(cleanModel)) {
        return strategy;
      }
    }

    return GeminiAIStrategy;
  }

  static listProviders() {
    return [
      {
        provider: 'gemini',
        configured: GeminiAIStrategy.isConfigured(),
        defaultModel: 'gemini-flash-lite-latest'
      },
      {
        provider: 'openai',
        configured: OpenAIStrategy.isConfigured(),
        defaultModel: 'gpt-4o-mini'
      },
      {
        provider: 'anthropic',
        configured: AnthropicStrategy.isConfigured(),
        defaultModel: 'claude-3-5-haiku-latest'
      },
      {
        provider: 'bedrock',
        configured: BedrockStrategy.isConfigured(),
        defaultModel: process.env.BEDROCK_MODEL_ID || 'us.amazon.ergo-1.0'
      }
    ];
  }
}

module.exports = AIStrategyFactory;
