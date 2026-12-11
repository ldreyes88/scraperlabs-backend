const AIService = require('../services/AIService');
const CatalogRAGService = require('../services/CatalogRAGService');

/**
 * POST /api/ai/enrich-product
 * Recompone y estructura la familia y ficha técnica de un producto usando Gemini
 * y el mismo RAG de catálogo unificado (CatalogRAGService) que gemini-catalog-builder.
 */
exports.enrichProduct = async (req, res, next) => {
  try {
    const { product, marketplaces = [] } = req.body;

    if (!product || (!product.name && !product.title)) {
      return res.status(400).json({
        success: false,
        error: 'Se requiere el objeto product con al menos su nombre'
      });
    }

    const prodName = product.name || product.title;
    const prodBrand = product.brand || product.brandName || '';
    const prodCategory = product.category || 'Tecnologia';
    const prodImage = product.image || '';

    // Consultar la misma fuente RAG única (BotKnowledge + familias/productos reales de Oferty)
    const ragBundle = await CatalogRAGService.buildFullRAGContext({
      query: prodName,
      brand: prodBrand,
      category: prodCategory
    });

    // Mapeo contextual de marketplaces para que Gemini tenga precios y URLs reales
    const mpSummary = Array.isArray(marketplaces) && marketplaces.length > 0
      ? marketplaces.map(m => `${m.name || m.marketplaceName || 'Tienda'}: $${m.currentPrice || m.price || 'N/A'} (${m.url || ''})`).join(' | ')
      : 'Sin datos adicionales de marketplaces';

    const prompt = `# ROL Y OBJETIVO
Actúa como un Arquitecto de Datos e Ingeniero de Catálogo experto de Oferty.
Tu objetivo es analizar un producto existente que fue capturado preliminarmente de un marketplace o catálogo, identificar su ficha técnica real del fabricante y RECOMPONERLO / ENRIQUECERLO siguiendo estrictamente las reglas oficiales y los ejemplos reales del catálogo de Oferty.

# DATOS DEL PRODUCTO A ANALIZAR
- Nombre recibido en la tienda: "${prodName}"
- Marca informada: "${prodBrand}"
- Categoría informada: "${prodCategory}"
- Imagen/URL contexto: "${prodImage}"
- Contexto de tiendas/marketplaces: "${mpSummary}"

${ragBundle.combinedContext}

# FORMATO DE RESPUESTA
Responde ÚNICAMENTE un objeto JSON válido con la siguiente estructura:
{
  "family": {
    "familyName": "...",
    "familyId": "...",
    "brand": "...",
    "category": "...",
    "parentCategory": "...",
    "variantFields": ["storage", "color"],
    "genericSpecs": {
      "pantalla": "...",
      "sistema_operativo": "..."
    }
  },
  "product": {
    "name": "...",
    "category": "...",
    "parentCategory": "...",
    "brand": "...",
    "brandName": "...",
    "model": "...",
    "description": "...",
    "variantType": ["storage", "color"],
    "variantSpecs": {
      "storage": "512GB",
      "color": "Plata"
    },
    "specs": {
      "procesador": "...",
      "ram": "...",
      "storage": "512GB",
      "color": "Plata"
    }
  }
}`;

    const telemetry = {
      clientId: req.tenant?.defaultClientId || req.user?.clientIds?.[0] || 'oferty',
      userId: req.user?.userId || req.tenant?.userId || 'system',
      userEmail: req.user?.email || req.tenant?.email || '',
      resourceType: 'ai_enrich',
      resourceId: 'ai-enrich-product',
      resourceName: 'Enriquecedor de Catálogo IA',
      operation: 'enrich_product'
    };

    const enrichedResult = await AIService.generateJSON(prompt, 'gemini-flash-lite-latest', { temperature: 0.2 }, telemetry);
    const cleanData = CatalogRAGService.enforceCatalogStandards(enrichedResult);

    return res.json({
      success: true,
      message: 'Producto enriquecido exitosamente con Gemini (RAG unificado)',
      data: cleanData
    });

  } catch (error) {
    console.error('[AIEnrichHandler] Error enriqueciendo producto con Gemini:', error);
    next(error);
  }
};
