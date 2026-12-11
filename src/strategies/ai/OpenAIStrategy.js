// src/strategies/ai/OpenAIStrategy.js
const axios = require('axios');
const BaseAIStrategy = require('./BaseAIStrategy');

/**
 * Estrategia para OpenAI (GPT-4o, GPT-4o-mini, GPT-4.1, o3-mini, etc.)
 * y cualquier endpoint compatible con OpenAI Chat Completions (DeepSeek, Groq) vía OPENAI_BASE_URL.
 * Activa prompt caching automático manteniendo systemInstruction como primer mensaje 'system'.
 */
class OpenAIStrategy extends BaseAIStrategy {
  constructor() {
    super('openai');
  }

  isConfigured() {
    return Boolean(process.env.OPENAI_API_KEY);
  }

  supportsModel(modelName = '') {
    const m = String(modelName || '').toLowerCase();
    return (
      m.startsWith('gpt-') ||
      m.startsWith('o1') ||
      m.startsWith('o3') ||
      m.startsWith('o4') ||
      m.startsWith('openai/') ||
      m.startsWith('deepseek')
    );
  }

  normalizeModelName(modelName) {
    return String(modelName || 'gpt-4o-mini').trim().replace(/^openai\//i, '');
  }

  async invoke({ prompt, systemInstruction = '', model = 'gpt-4o-mini', config = {} }) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error('OpenAI no inicializado - Falta OPENAI_API_KEY');
    }

    const cleanModel = this.normalizeModelName(model);
    const baseUrl = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');

    const messages = [];
    if (systemInstruction && String(systemInstruction).trim().length > 0) {
      messages.push({ role: 'system', content: String(systemInstruction).trim() });
    }
    messages.push({ role: 'user', content: String(prompt || '') });

    const payload = {
      model: cleanModel,
      messages,
      temperature: config.temperature ?? 0.7,
      max_tokens: config.max_output_tokens ?? config.maxOutputTokens ?? 2048
    };

    if (config.topP !== undefined) {
      payload.top_p = config.topP;
    }

    if (config.responseMimeType === 'application/json') {
      payload.response_format = { type: 'json_object' };
    }

    const res = await axios.post(`${baseUrl}/chat/completions`, payload, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      timeout: config.timeoutMs || 60000
    });

    const data = res.data || {};
    const text = data.choices?.[0]?.message?.content || '';
    const usage = data.usage || {};
    const promptTokens = Number(usage.prompt_tokens || 0);
    const cachedTokens = Number(usage.prompt_tokens_details?.cached_tokens || 0);
    const candidatesTokens = Number(usage.completion_tokens || 0);
    const totalTokens = Number(usage.total_tokens || (promptTokens + candidatesTokens));

    return {
      text,
      provider: this.providerName,
      model: cleanModel,
      usage: {
        promptTokens,
        cachedTokens,
        candidatesTokens,
        totalTokens
      }
    };
  }
}

module.exports = new OpenAIStrategy();
