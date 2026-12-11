// src/strategies/ai/BedrockStrategy.js
const { BedrockRuntimeClient, ConverseCommand } = require('@aws-sdk/client-bedrock-runtime');
const BaseAIStrategy = require('./BaseAIStrategy');

/**
 * Estrategia para AWS Bedrock (Amazon Ergo-1.0, Amazon Nova Micro/Lite/Pro, Claude en Bedrock, Llama).
 * Usa Converse API + credenciales IAM nativas de AWS Lambda (sin API keys estáticas).
 * Soporta cachePoint en systemInstruction para ahorro de hasta 90% en tokens repetitivos.
 */
class BedrockStrategy extends BaseAIStrategy {
  constructor() {
    super('bedrock');
    this.client = null;
    this.region = null;
  }

  isConfigured() {
    // En AWS Lambda usa el IAM Role; en local usa AWS_ACCESS_KEY_ID o AWS_PROFILE
    return Boolean(
      process.env.AWS_LAMBDA_FUNCTION_NAME ||
      process.env.AWS_ACCESS_KEY_ID ||
      process.env.AWS_PROFILE ||
      process.env.BEDROCK_ENABLED === 'true'
    );
  }

  supportsModel(modelName = '') {
    const m = String(modelName || '').toLowerCase();
    return (
      m.startsWith('us.amazon.') ||
      m.startsWith('amazon.') ||
      m.startsWith('ergo') ||
      m.startsWith('aws-ergo') ||
      m.startsWith('us.anthropic.') ||
      m.startsWith('anthropic.claude') ||
      m.startsWith('meta.llama') ||
      m.startsWith('bedrock/')
    );
  }

  normalizeModelName(modelName) {
    const raw = String(modelName || '').trim();
    const lower = raw.toLowerCase();
    if (!raw || lower === 'ergo' || lower === 'aws-ergo' || lower === 'amazon-ergo') {
      return process.env.BEDROCK_MODEL_ID || 'us.amazon.ergo-1.0';
    }
    return raw.replace(/^bedrock\//i, '');
  }

  getClient() {
    const targetRegion = process.env.BEDROCK_REGION || process.env.AWS_REGION || 'us-east-1';
    if (!this.client || this.region !== targetRegion) {
      this.region = targetRegion;
      this.client = new BedrockRuntimeClient({ region: targetRegion });
    }
    return this.client;
  }

  async invoke({ prompt, systemInstruction = '', model = 'us.amazon.ergo-1.0', config = {} }) {
    const client = this.getClient();
    const cleanModel = this.normalizeModelName(model);

    const buildCommandInput = (withCachePoint = true) => {
      const input = {
        modelId: cleanModel,
        messages: [
          {
            role: 'user',
            content: [{ text: String(prompt || '') }]
          }
        ],
        inferenceConfig: {
          maxTokens: config.max_output_tokens ?? config.maxOutputTokens ?? 2048,
          temperature: config.temperature ?? 0.7
        }
      };

      if (config.topP !== undefined) {
        input.inferenceConfig.topP = config.topP;
      }

      if (systemInstruction && String(systemInstruction).trim().length > 0) {
        const sysBlocks = [{ text: String(systemInstruction).trim() }];
        if (withCachePoint && config.enablePromptCache !== false) {
          sysBlocks.push({ cachePoint: { type: 'default' } });
        }
        input.system = sysBlocks;
      }

      return input;
    };

    let response;
    try {
      response = await client.send(new ConverseCommand(buildCommandInput(true)));
    } catch (err) {
      // Fallback automático si un modelo específico de Bedrock no soporta cachePoint
      const msg = String(err?.message || '').toLowerCase();
      if (systemInstruction && (msg.includes('cachepoint') || msg.includes('cache point') || err?.name === 'ValidationException')) {
        response = await client.send(new ConverseCommand(buildCommandInput(false)));
      } else {
        throw err;
      }
    }

    const contentBlocks = response?.output?.message?.content || [];
    const text = contentBlocks
      .filter((b) => typeof b.text === 'string')
      .map((b) => b.text)
      .join('');

    const usage = response?.usage || {};
    const baseInput = Number(usage.inputTokens || 0);
    const cacheRead = Number(usage.cacheReadInputTokens || 0);
    const cacheWrite = Number(usage.cacheWriteInputTokens || 0);
    const promptTokens = baseInput + cacheRead + cacheWrite;
    const candidatesTokens = Number(usage.outputTokens || 0);
    const totalTokens = Number(usage.totalTokens || (promptTokens + candidatesTokens));

    return {
      text,
      provider: this.providerName,
      model: cleanModel,
      usage: {
        promptTokens,
        cachedTokens: cacheRead,
        candidatesTokens,
        totalTokens
      }
    };
  }
}

module.exports = new BedrockStrategy();
