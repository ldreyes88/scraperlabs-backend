// src/services/AIService.js
const { GoogleGenerativeAI } = require('@google/generative-ai');
const AIUsageService = require('./AIUsageService');

class AIService {
  constructor() {
    this.apiKey = process.env.GEMINI_API_KEY;
    if (!this.apiKey) {
      console.warn('GEMINI_API_KEY no configurado en variables de entorno');
    }
    // Usamos v1 para mayor estabilidad con modelos 1.5
    this.genAI = this.apiKey ? new GoogleGenerativeAI(this.apiKey, { apiVersion: 'v1' }) : null;
  }

  getGenAI() {
    const currentKey = process.env.GEMINI_API_KEY;
    if (!currentKey) {
      throw new Error('Google Generative AI no inicializado - Falta API Key');
    }
    if (!this.genAI || this.apiKey !== currentKey) {
      this.apiKey = currentKey;
      this.genAI = new GoogleGenerativeAI(this.apiKey, { apiVersion: 'v1' });
    }
    return this.genAI;
  }

  async generateContent(prompt, modelName = 'gemini-flash-lite-latest', config = {}, telemetryContext = null) {
    const genAI = this.getGenAI();

    // Limpieza de nombre y migración automática para evitar 503 (High Demand)
    let cleanModelName = modelName?.trim() || 'gemini-flash-lite-latest';

    // Si se solicita un modelo de alta demanda o una versión antigua, redirigimos a Flash Lite para estabilidad
    if (cleanModelName.includes('2.5-flash') || cleanModelName.includes('1.5-flash')) {
      cleanModelName = 'gemini-flash-lite-latest';
    }

    const telemetry = telemetryContext || config?.telemetry || null;

    try {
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
        model: cleanModelName,
        generationConfig
      };
      if (config.systemInstruction && String(config.systemInstruction).trim().length > 0) {
        modelParams.systemInstruction = String(config.systemInstruction).trim();
      }

      const model = genAI.getGenerativeModel(modelParams);

      const result = await model.generateContent(prompt);
      const response = await result.response;

      // Captura exacta de tokens reportados por Gemini (incluyendo cachedContentTokenCount)
      const usage = response?.usageMetadata || {};
      const promptTokens = Number(usage.promptTokenCount || 0);
      const cachedTokens = Number(usage.cachedContentTokenCount || 0);
      const candidatesTokens = Number(usage.candidatesTokenCount || 0);
      const totalTokens = Number(usage.totalTokenCount || (promptTokens + candidatesTokens));

      if (totalTokens > 0 || promptTokens > 0 || candidatesTokens > 0) {
        await AIUsageService.recordUsage({
          clientId: telemetry?.clientId || 'scraperlabs',
          userId: telemetry?.userId || 'system',
          userEmail: telemetry?.userEmail || '',
          resourceType: telemetry?.resourceType || 'bot',
          resourceId: telemetry?.resourceId || 'general',
          resourceName: telemetry?.resourceName || telemetry?.resourceId || 'General',
          operation: telemetry?.operation || 'generate_content',
          model: cleanModelName,
          promptTokens,
          cachedTokens,
          candidatesTokens,
          totalTokens
        }).catch(() => {});
      }

      return response.text();
    } catch (error) {
      console.error('Error calling Gemini API:', error);
      throw error;
    }
  }

  async generateJSON(prompt, modelName = 'gemini-flash-lite-latest', config = {}, telemetryContext = null) {
    // Forzamos modo JSON nativo y una temperatura más baja para mayor precisión técnica
    const jsonConfig = {
      temperature: 0.4,
      ...config,
      responseMimeType: 'application/json'
    };
    const response = await this.generateContent(prompt, modelName, jsonConfig, telemetryContext);

    try {
      // Limpiar Markdown si existe (fallback por si acaso)
      const cleaned = response.replace(/```(json)?|```/gi, '').trim();
      return JSON.parse(cleaned);
    } catch (error) {
      console.error('Error parsing JSON from Gemini:', response);
      throw new Error('La respuesta de la IA no es un JSON válido');
    }
  }
}

module.exports = new AIService();
