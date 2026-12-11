// src/strategies/ai/AnthropicStrategy.js
const axios = require('axios');
const BaseAIStrategy = require('./BaseAIStrategy');

/**
 * Estrategia para Anthropic Claude (Haiku, Sonnet, Opus).
 * Activa Prompt Caching efímero (hasta 90% de descuento en cache_read_input_tokens)
 * enviando systemInstruction con cache_control: { type: 'ephemeral' }.
 */
class AnthropicStrategy extends BaseAIStrategy {
  constructor() {
    super('anthropic');
  }

  isConfigured() {
    return Boolean(process.env.ANTHROPIC_API_KEY);
  }

  supportsModel(modelName = '') {
    const m = String(modelName || '').toLowerCase();
    return m.startsWith('claude-') || m.startsWith('anthropic/');
  }

  normalizeModelName(modelName) {
    return String(modelName || 'claude-3-5-haiku-latest').trim().replace(/^anthropic\//i, '');
  }

  async invoke({ prompt, systemInstruction = '', model = 'claude-3-5-haiku-latest', config = {} }) {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      throw new Error('Anthropic no inicializado - Falta ANTHROPIC_API_KEY');
    }

    const cleanModel = this.normalizeModelName(model);
    const payload = {
      model: cleanModel,
      max_tokens: config.max_output_tokens ?? config.maxOutputTokens ?? 2048,
      temperature: config.temperature ?? 0.7,
      messages: [
        {
          role: 'user',
          content: String(prompt || '')
        }
      ]
    };

    if (systemInstruction && String(systemInstruction).trim().length > 0) {
      const sysText = String(systemInstruction).trim();
      const systemBlock = { type: 'text', text: sysText };
      // Anthropic aplica prompt caching efímero en bloques de sistema estables
      if (sysText.length >= 1024 || config.enablePromptCache !== false) {
        systemBlock.cache_control = { type: 'ephemeral' };
      }
      payload.system = [systemBlock];
    }

    const res = await axios.post('https://api.anthropic.com/v1/messages', payload, {
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      timeout: config.timeoutMs || 60000
    });

    const data = res.data || {};
    const text = Array.isArray(data.content)
      ? data.content.filter((b) => b.type === 'text').map((b) => b.text).join('')
      : '';

    const usage = data.usage || {};
    const baseInput = Number(usage.input_tokens || 0);
    const cacheRead = Number(usage.cache_read_input_tokens || 0);
    const cacheCreate = Number(usage.cache_creation_input_tokens || 0);
    const promptTokens = baseInput + cacheRead + cacheCreate;
    const candidatesTokens = Number(usage.output_tokens || 0);
    const totalTokens = promptTokens + candidatesTokens;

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

module.exports = new AnthropicStrategy();
