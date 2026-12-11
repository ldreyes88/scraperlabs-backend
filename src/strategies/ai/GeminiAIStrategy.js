// src/strategies/ai/GeminiAIStrategy.js
const { GoogleGenerativeAI } = require('@google/generative-ai');
const BaseAIStrategy = require('./BaseAIStrategy');

class GeminiAIStrategy extends BaseAIStrategy {
  constructor() {
    super('gemini');
    this.apiKey = process.env.GEMINI_API_KEY || '';
    this.genAI = this.apiKey ? new GoogleGenerativeAI(this.apiKey, { apiVersion: 'v1' }) : null;
  }

  isConfigured() {
    return Boolean(process.env.GEMINI_API_KEY);
  }

  supportsModel(modelName = '') {
    const m = String(modelName || '').toLowerCase();
    return m === '' || m.startsWith('gemini');
  }

  getGenAI() {
    const currentKey = process.env.GEMINI_API_KEY;
    if (!currentKey) {
      throw new Error('Google Generative AI no inicializado - Falta GEMINI_API_KEY');
    }
    if (!this.genAI || this.apiKey !== currentKey) {
      this.apiKey = currentKey;
      this.genAI = new GoogleGenerativeAI(this.apiKey, { apiVersion: 'v1' });
    }
    return this.genAI;
  }

  normalizeModelName(modelName) {
    let clean = String(modelName || '').trim() || 'gemini-flash-lite-latest';
    // Redirección de estabilidad para evitar 503 (High Demand) en versiones antiguas
    if (clean.includes('2.5-flash') || clean.includes('1.5-flash')) {
      clean = 'gemini-flash-lite-latest';
    }
    return clean;
  }

  async invoke({ prompt, systemInstruction = '', model = 'gemini-flash-lite-latest', config = {} }) {
    const genAI = this.getGenAI();
    const cleanModel = this.normalizeModelName(model);

    const generationConfig = {
      temperature: config.temperature ?? 0.7,
      topP: config.topP ?? 0.95,
      maxOutputTokens: config.max_output_tokens ?? config.maxOutputTokens ?? 2048,
      responseMimeType: config.responseMimeType || 'text/plain'
    };
    if (config.responseSchema) {
      generationConfig.responseSchema = config.responseSchema;
    }

    const modelParams = {
      model: cleanModel,
      generationConfig
    };
    if (systemInstruction && String(systemInstruction).trim().length > 0) {
      modelParams.systemInstruction = String(systemInstruction).trim();
    }

    const generativeModel = genAI.getGenerativeModel(modelParams);
    const result = await generativeModel.generateContent(prompt);
    const response = await result.response;

    const usage = response?.usageMetadata || {};
    const promptTokens = Number(usage.promptTokenCount || 0);
    const cachedTokens = Number(usage.cachedContentTokenCount || 0);
    const candidatesTokens = Number(usage.candidatesTokenCount || 0);
    const totalTokens = Number(usage.totalTokenCount || (promptTokens + candidatesTokens));

    return {
      text: response.text(),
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

module.exports = new GeminiAIStrategy();
