# Estándares Específicos: ScraperLabs Backend (@sb)
- Ámbito: `/Users/ldreyes/Documents/Proyectos/github/scraperlabs-backend` (Tags: `@sb`, `scraper back`, `scraperlabs backend`).
- **Enfoque Dual-Web (Obligatorio):** Todo nuevo desarrollo de producto (endpoints, flujos, configuraciones, canales/branding, CORS, webhooks o integraciones) debe diseñarse y soportarse pensando en **las dos webs**: `scraperlabs-web` (`scraperlabs.com.co`, `:3001`) y `agentylabs-web` (`/Users/ldreyes/Documents/Proyectos/github/agentylabs-web`, `agentylabs.com.co`, `:3006`), sin romper la operación actual de `scraperlabs.com.co`, `oferty.com.co` ni `influenty.com`.
- Node.js >= 22 (ES6+), Express / AWS Lambda.
- Flujo en Capas:
  - `src/handlers/`: Controladores HTTP, validación y respuestas estándar (`src/utils/response.js`).
  - `src/services/`: Lógica de negocio y orquestación modular:
    - `PipelineService.js`: Orquestador puro del grafo de nodos (~300 líneas; sin lógica de negocio ni `if (pipelineId === ...)`).
    - `src/services/pipeline/`: `TemplateEngine.js`, `PipelineCache.js`, `NodeRegistry.js` y handlers aislados en `nodes/` (`aiPromptNode`, `apiRequestNode`, `conditionNode`, `scrapeNode`, `basicNodes`, `notificationNode`).
    - `src/services/hunter/`: `HunterService.js` y `MarketplaceConfigResolver.js` (resuelve tiendas y conectores `algolia`/`vtex`/`homecenter`/`scraper` desde `DomainConfigService` en DynamoDB).
    - `AgentOrchestratorService.js`: Orquestador puro multi-agente (~150 líneas; **cero** `if (botId === ...)` ni lógica de dominio).
    - `src/services/orchestrator/`:
      - `BotConfigResolver.js`: Resuelve configuración declarativa desde DynamoDB (`ScraperLab-Bots`) + plantillas (`src/config/botTemplates.js`).
      - `AgentAIClient.js`: Adaptador único del módulo IA (`bot.aiConfig`: modo `off|hybrid|full`, proveedor/modelo, fallback, overrides por operación, tono y guardrails). **Nunca** hardcodear nombres de modelos ni temperaturas fuera de `AgentAIClient`.
      - `CartStateService.js`: Fuente única de verdad del carrito unificado (`session.metadata.cartState`), moneda, `deliveryModes[]`, `paymentMethods[]` y horarios; compartido por botones deterministas (`OrderFlowService`) e IA (`catalogHandler`).
      - `FlowRegistry.js`: Registro enchufable de flujos deterministas pre-IA de 0 tokens (`order_flow`, `booking_flow`, `faq_flow`).
      - `IntentRouter.js` + `IntentRegistry.js` + `handlers/*`: Clasificación composicional por `capabilities` y despacho desacoplado por intención (`bookingHandler`, `catalogHandler`, `leadHandler`, `knowledgeHandler`, `liveCommerceHandler`, `restrictedHandler`, `whatsappHandoffHandler`, `flowOnlyHandler`).
      - `SessionLifecycle.js`: Hidratación, `Human Takeover`, persistencia y seguimiento (`FollowUpService`).
    - `src/services/events/DomainEventBus.js`: Bus de eventos de dominio ligero + despacho opcional a `callbackUrl` HTTP para desacoplar módulos transversales.
    - `PaymentService.js`: Servicio agnóstico de pagos (solo opera con `tenantId`, `referenceType`, `referenceId`, `amount`, `currency` y eventos `payment.*`).
  - `src/repositories/`: Operaciones con DynamoDB (preferir diseño Single-Table con prefijos claros sobre tablas existentes como `ScraperLab-BotRecords` cuando no se justifique una tabla nueva, manteniendo override por env var).
  - `src/strategies/`: Patrón **Strategy + Factory** obligatorio para toda integración con proveedores externos:
    - Scraping (`ScraperAPIStrategy`, `OxylabsStrategy`, `ScraperLabsApiStrategy`) y dominios (`BaseDomainStrategy`, `Falabella`, `Exito`, `MercadoLibre`).
    - IA (`strategies/ai/`: `GeminiAIStrategy`, `OpenAIStrategy`, `AnthropicStrategy`, `BedrockStrategy` + `AIStrategyFactory`).
    - Correo (`strategies/email/`: `SesEmailStrategy`, `ResendEmailStrategy` + `EmailStrategyFactory`).
    - Pagos (`strategies/payment/`: `BasePaymentStrategy`, `ManualTransferStrategy`, `WompiStrategy`, `BoldStrategy` + `PaymentStrategyFactory`).
  - `src/middleware/`: Manejo global (`errorHandler.js`), CORS, `auth.js`, `tenant.js`.
  - `src/utils/`: Helpers reutilizables (`HomologyMatcher.js`, `PriceOutlierFilter.js`, `ProductClusterMatcher.js`, `vtex.js`, `promptCompressor.js`, `response.js`, `time.js`).

- **Principios de Arquitectura Declarativa, Modular y Agnóstica (Obligatorios para Refactors y Nuevos Módulos):**
  1. **Orquestadores Puros (≤250–300 líneas):** Los orquestadores (`PipelineService`, `AgentOrchestratorService`) solo coordinan el ciclo de vida y delegan en registros (`NodeRegistry`, `FlowRegistry`, `IntentRegistry`). Prohibido engrosarlos con lógica de negocio o ramas por `botId`, `clientId` o `pipelineId`.
  2. **Configuración 100% Declarativa en DynamoDB:** Toda especificidad de tienda, bot, pasarela o pipeline (`hunterConnector`, `searchUrlTemplate`, `cache`, `homology`, `aiConfig`, `commerceConfig`, `bookingConfig`, `leadConfig`, `liveCommerceConfig`, `paymentConfig`, `interactiveTriggers`, prompts) debe vivir en DynamoDB (`Domains`, `Pipelines`, `Nodes`, `Bots`, `Clients`) con defaults limpios por plantilla en `src/config/botTemplates.js`, **nunca hardcodeada en el motor**. Al editar bots en `src/handlers/bots.js`, preservar siempre las configs modulares aunque un formulario envíe payloads parciales.
  3. **Estado Único entre Flujos Deterministas (0 tokens) e IA:** Cuando un módulo tenga tanto flujo guiado por botones (`OrderFlowService`, `BookingFlowService`) como handler asistido por IA (`catalogHandler`, `bookingHandler`), ambos deben leer y escribir el **mismo estado de sesión** (`CartStateService`, `pendingBooking`) para operar sin fricción en modo `hybrid` y funcionar al 100% en planes sin IA (`aiConfig.mode === 'off'`).
  4. **Construcción de Módulos Transversales Agnósticos (Pagos, Envíos, Facturación, CRM, Fidelización):**
     - Todo módulo transversal futuro debe seguir el estándar de `PaymentService`:
       1. `src/strategies/<modulo>/Base*Strategy.js` + estrategias por proveedor + `*StrategyFactory.js`.
       2. `src/repositories/<Modulo>Repository.js` con **idempotencia estricta** en webhooks/eventos (`ConditionExpression: attribute_not_exists(pk)`).
       3. `src/services/<Modulo>Service.js` **100% agnóstico al dominio**: nunca importa `CatalogService`, `BookingService`, `UserService` ni `WhatsAppService`; recibe referencias polimórficas (`tenantId`, `referenceType`, `referenceId`, `callbackUrl`, `metadata`).
       4. Reacciones de dominio aisladas en listeners sobre `DomainEventBus` (ej. `src/services/orchestrator/paymentListeners.js`) o vía `callbackUrl` para otros repos del ecosistema (`oferty-backend`, `influenty-backend`).
       5. Verificación criptográfica de firma en todo webhook público (HMAC-SHA256 / SHA-256 sobre `req.rawBody` o propiedades firmadas) con soporte multi-tenant por bot/empresa.
  5. **Extensibilidad por Registro (Open/Closed):**
     - Nuevo tipo de nodo de pipeline → crear en `src/services/pipeline/nodes/` y registrar en `NodeRegistry.js`.
     - Nuevo flujo determinista pre-IA → registrar en `src/services/orchestrator/FlowRegistry.js`.
     - Nueva intención conversacional → crear en `src/services/orchestrator/handlers/` y registrar en `IntentRegistry.js`.
     - Nueva pasarela / proveedor IA / email → crear estrategia en `src/strategies/<tipo>/` y registrar en su `*StrategyFactory.js`.
  6. **Unificación Hunter:** Mantener unificados todos los flujos de Hunter (`product-hunter`, `catalog-hunter-first`, `catalog-gemini-first`, `live-search-hunter`, y `liveCommerceHandler`) sobre `HunterService` + `HomologyMatcher` (prohibido duplicar credenciales Algolia/VTEX fuera de `DomainConfigService`).

- Calidad: Sintaxis válida (`node -c`) y pruebas funcionales E2E antes de commit. Mantener actualizados `scraperlabs-backend-structure.txt` y `scraperlabs-backend-arquitecture.txt`.
- **Procesamiento Masivo (`batch-process` / `@bp`):** Cualquier operación con >100–200 items (campañas masivas de correo, mensajería WhatsApp, scraping masivo, notificaciones o webhooks de 1k–20k+) debe delegarse a `batch-process` (`POST /batch/create` con `X-Internal-API-Key`, `taskType`: `scrape` | `email` | `whatsapp` | `notification` | `http`, `chunkSize`, `concurrency`, `taskDefaults`, `items`, `callbackUrl`). Todo queda trazado e idempotente en `ScraperLab-Process` y `ScraperLab-Process-Detail` con SQS + DLQ y Watchdog (ver contrato en `batch-process/batch-process-arquitecture.txt`).
- Despliegues & Git: Los agentes están autorizados a realizar `commit` y `push` directo a la rama productiva (`master`) tras verificar sintaxis y validaciones correspondientes. **NUNCA desplegar directamente a AWS** (prohibido correr `serverless deploy`, `sls deploy` o comandos de despliegue directo a AWS); todo despliegue a producción debe pasar exclusivamente por `git commit` + `git push` para que GitHub Actions se encargue.
