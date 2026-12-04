/**
 * Seed & Configuración: Empresa "Caribe Partes" (caribe-partes), Bot "caribe-partes" y su Pipeline
 */
require('dotenv').config();
const ClientRepository = require('../src/repositories/ClientRepository');
const BotRepository = require('../src/repositories/BotRepository');
const BotKnowledgeRepository = require('../src/repositories/BotKnowledgeRepository');
const PipelineRepository = require('../src/repositories/PipelineRepository');
const UserRepository = require('../src/repositories/UserRepository');

async function seedCaribePartes() {
  console.log('🚀 Iniciando configuración de Empresa, Bot y Pipeline para Caribe Partes...');

  try {
    // ==========================================
    // 1. CREAR / ACTUALIZAR EMPRESA "caribe-partes"
    // ==========================================
    const clientId = 'caribe-partes';
    const clientData = {
      clientId,
      name: 'Caribe Partes',
      clientName: 'CARIBE PARTES S.A.S.',
      clientType: 'pipeline_bots',
      type: 'ENTERPRISE_BOT',
      allowedUsers: [
        'caribepartes@gmail.com',
        'admin@caribepartes.com',
        'ventas@caribepartes.com',
        'influentycol@gmail.com',
        'ldreyes88@gmail.com'
      ],
      isActive: true,
      metadata: {
        legalName: 'CARIBE PARTES S.A.S.',
        email: 'caribepartes@gmail.com',
        address: 'Cra 18 # 24 - 50 CL Del Comercio, Sincelejo, Sucre',
        description: 'Comercializadora de autopartes, repuestos mecánicos, eléctricos y suspensión.'
      },
      settings: {
        defaultChannel: 'whatsapp',
        primaryPhone: '573219662703',
        email: 'caribepartes@gmail.com',
        address: 'Cra 18 # 24 - 50 CL Del Comercio, Sincelejo, Sucre'
      }
    };

    const existingClient = await ClientRepository.getClientById(clientId);
    if (!existingClient) {
      await ClientRepository.createClient(clientData);
      console.log('✅ Empresa "Caribe Partes" (caribe-partes) creada en DynamoDB.');
    } else {
      const { clientId: _ignore, ...updates } = clientData;
      await ClientRepository.updateClient(clientId, updates);
      console.log('✅ Empresa "Caribe Partes" (caribe-partes) actualizada en DynamoDB.');
    }

    // ==========================================
    // 2. CREAR / ACTUALIZAR BOT "caribe-partes" CON WHATSAPP ACTIVO (+57 321 966 2703)
    // ==========================================
    const whatsappPhoneId = '1372470465958598';
    const whatsappNumber = '573219662703';

    // Desactivar canal WhatsApp en lubricantes-caribe para evitar colisión en +57 321 966 2703
    const legacyBot = await BotRepository.getById('lubricantes-caribe');
    if (legacyBot && legacyBot.channels?.whatsapp?.enabled) {
      await BotRepository.update('lubricantes-caribe', {
        channels: {
          ...legacyBot.channels,
          whatsapp: {
            ...legacyBot.channels.whatsapp,
            enabled: false
          }
        }
      });
      console.log('ℹ️  Canal WhatsApp desactivado en "lubricantes-caribe" para ceder +57 321 966 2703 a "caribe-partes".');
    }

    const legacyPipeline = await PipelineRepository.getById('pipeline-whatsapp-lubricantes-caribe');
    if (legacyPipeline && legacyPipeline.enabled) {
      await PipelineRepository.update('pipeline-whatsapp-lubricantes-caribe', { enabled: false });
      console.log('ℹ️  Pipeline "pipeline-whatsapp-lubricantes-caribe" pausado.');
    }

    const botId = 'caribe-partes';
    const botData = {
      botId,
      name: 'Caribe Partes',
      clientId: 'caribe-partes',
      status: 'active',
      enabled: true,
      hideArchitecture: true,
      restrictOffTopic: true,
      restrictedReply: '',
      address: 'Cra 18 # 24 - 50 CL Del Comercio, Sincelejo, Sucre',
      avatarUrl: '/images/caribe-partes.png',
      channels: {
        web: { enabled: true, allowedDomains: ['*'] },
        whatsapp: {
          enabled: true,
          phoneNumber: whatsappNumber,
          phoneNumberId: whatsappPhoneId
        }
      },
      branding: {
        primaryColor: '#e11d48',
        secondaryColor: '#0f172a',
        welcomeMessage: '¡Hola! Bienvenido a Caribe Partes 🚗🔧 - Garantía Total. ¿Qué repuesto, referencia o autoparte estás buscando hoy?',
        quickSuggestions: [
          'Pastillas de freno Renault Duster',
          'Amortiguadores Chevrolet Aveo',
          'Kit de tiempos Toyota Hilux',
          'Hablar con un asesor'
        ]
      },
      systemPrompt: `Eres el asesor comercial oficial de Caribe Partes (CARIBE PARTES S.A.S.) - Garantía Total.
Atiendes cotizaciones de autopartes y repuestos por WhatsApp y Web en Colombia desde nuestro almacén principal en Cra 18 # 24 - 50 CL Del Comercio, Sincelejo, Sucre.

REGLAS DE FORMATO PARA WHATSAPP (OBLIGATORIAS):
- Usa SIEMPRE UN SOLO asterisco para negritas (*Código:*, *Producto:*, *Marca:*, *Precio:*, *Disponibilidad:*). NUNCA uses doble asterisco (**texto**).
- Mantén un diseño limpio, ordenado y fácil de leer en celular.

INSTRUCCIÓN CLAVE DE INVENTARIO:
Cuando en el contexto se te provean RESULTADOS DETERMINISTAS DE INVENTARIO con repuestos compatibles para el vehículo o código consultado:
1. DA DE INMEDIATO LAS OPCIONES Y SUS PRECIOS EXACTOS (tal como vienen en la tabla, sin inventar).
2. Menciona siempre el código, la referencia OEM (si aparece), el nombre limpio del producto, la marca y el precio exacto en COP.
3. Si el stock físico es mayor a 0 indica que está disponible para entrega inmediata; si es 0 indica disponible bajo pedido.
4. CIERRE OBLIGATORIO: Cierra siempre con esta pregunta de llamado a la acción:
"¿Deseas que apartemos alguna de estas referencias para retiro en nuestro almacén (Cra 18 # 24 - 50 CL Del Comercio, Sincelejo) o para envío a domicilio? 🚗💨"

REGLA DE ENVÍO A DOMICILIO Y MEDIOS DE PAGO:
- Cuando el cliente seleccione *envío a domicilio*, pregúntale siempre si prefiere *pago contra entrega* o *transferencia Nequi al mismo número 321 966 2703*, y solicítale su dirección exacta de entrega y nombre de quien recibe.
- Si el cliente elige pasar por el almacén, acéptale inmediatamente el día y la hora que prefiera sin restricciones.`
    };

    const existingBot = await BotRepository.getById(botId);
    if (existingBot) {
      await BotRepository.update(botId, botData);
      console.log('✅ Bot "caribe-partes" actualizado en DynamoDB.');
    } else {
      await BotRepository.create(botData);
      console.log('✅ Bot "caribe-partes" creado en DynamoDB.');
    }

    // ==========================================
    // 3. BASE DE CONOCIMIENTO INSTITUCIONAL (RAG)
    // ==========================================
    await BotKnowledgeRepository.deleteByBotId(botId);
    await BotKnowledgeRepository.create({
      botId,
      sourceUrl: 'https://caribepartes.com/catalogo',
      title: 'Información Comercial Oficial - Caribe Partes',
      summary: 'Almacén especializado en autopartes, suspensión, frenos, motor, eléctricos, refrigeración y kits de distribución con precios directos y garantía.',
      services: [
        'Suspensión y Dirección: Amortiguadores, tijeras, brazos axiales, terminales, rótulas, muñecos estabilizadores y bujes.',
        'Frenos y Rodamientos: Pastillas de freno, bandas, discos, campanas, cilindros, rodamientos y bocines.',
        'Motor y Distribución: Kits de tiempos, correas, poleas tensoras, soportes de motor, bombas de agua/aceite y empaquetaduras.',
        'Eléctricos y Refrigeración: Bobinas, sensores, válvulas, radiadores, motoventiladores y termostatos.'
      ],
      faqs: [
        {
          question: '¿Hacen envíos a domicilio y qué medios de pago manejan?',
          answer: 'Sí, realizamos envíos a domicilio y despachos nacionales. Para envío a domicilio puedes elegir pago contra entrega o transferencia por Nequi al mismo número 321 966 2703.'
        },
        {
          question: '¿Dónde están ubicados?',
          answer: 'Nuestro almacén principal está ubicado en Cra 18 # 24 - 50 CL Del Comercio, Sincelejo, Sucre, con atención de Lunes a Sábado de 8:00 AM a 6:00 PM.'
        },
        {
          question: '¿Qué garantía tienen los repuestos?',
          answer: 'Todos nuestros repuestos cuentan con respaldo por defectos de fabricación según la marca y línea.'
        }
      ],
      contactInfo: {
        razonSocial: 'CARIBE PARTES S.A.S.',
        telefono: '+57 321 966 2703',
        whatsapp: '+57 321 966 2703',
        correo: 'caribepartes@gmail.com',
        direccion: 'Cra 18 # 24 - 50 CL Del Comercio, Sincelejo, Sucre',
        atencion: 'Lunes a Sábado 8:00 AM a 6:00 PM'
      }
    });
    console.log('✅ Base de conocimiento institucional de "caribe-partes" creada.');

    // ==========================================
    // 4. PIPELINE DE CARIBE PARTES
    // ==========================================
    const pipelineId = 'pipeline-whatsapp-caribe-partes';
    const pipelineData = {
      pipelineId,
      name: 'Pipeline WhatsApp Caribe Partes',
      description: 'Orquestación conversacional de WhatsApp/Web hacia el bot Caribe Partes con consulta determinista de inventario y memoria en DynamoDB.',
      clientId: 'caribe-partes',
      enabled: true,
      nodes: [
        {
          id: 'whatsapp-trigger',
          type: 'TRIGGER',
          config: {
            botId: 'caribe-partes',
            channel: 'whatsapp',
            phoneNumber: whatsappNumber,
            phoneNumberId: whatsappPhoneId
          },
          next: 'orchestrator-caribe-partes'
        },
        {
          id: 'orchestrator-caribe-partes',
          type: 'AI_PROMPT',
          config: {
            botId: 'caribe-partes',
            service: 'AgentOrchestratorService',
            sessionPrefix: 'wa_caribe-partes',
            enableMemory: true,
            memoryLimit: 10
          },
          next: 'whatsapp-response'
        },
        {
          id: 'whatsapp-response',
          type: 'API_REQUEST',
          nodeRef: 'whatsapp-notice',
          configOverride: {
            url: `https://graph.facebook.com/v21.0/${whatsappPhoneId}/messages`,
            bodyTemplate: {
              messaging_product: 'whatsapp',
              recipient_type: 'individual',
              to: '{{input.fromNumber}}',
              type: 'text',
              text: {
                body: '{{nodes.orchestrator-caribe-partes.reply}}',
                preview_url: false
              }
            }
          },
          next: null
        }
      ]
    };

    const existingPipeline = await PipelineRepository.getById(pipelineId);
    if (existingPipeline) {
      const { pipelineId: _ignore, ...pipelineUpdates } = pipelineData;
      await PipelineRepository.update(pipelineId, pipelineUpdates);
      console.log('✅ Pipeline "pipeline-whatsapp-caribe-partes" actualizado en DynamoDB.');
    } else {
      await PipelineRepository.create(pipelineData);
      console.log('✅ Pipeline "pipeline-whatsapp-caribe-partes" creado en DynamoDB.');
    }

    // ==========================================
    // 5. VINCULAR USUARIOS EMPRESARIALES A "caribe-partes"
    // ==========================================
    const userRepo = new UserRepository();
    for (const email of clientData.allowedUsers) {
      const user = await userRepo.getUserByEmail(email);
      if (user) {
        const currentIds = Array.isArray(user.clientIds) ? user.clientIds : [];
        if (!currentIds.includes(clientId)) {
          await userRepo.updateUser(user.userId, {
            clientIds: [...currentIds, clientId]
          });
          console.log(`✅ Usuario ${email} vinculado a "${clientId}".`);
        }
      }
    }

    console.log('\n✨ ¡Empresa, Bot y Pipeline de Caribe Partes listos!');
  } catch (error) {
    console.error('❌ Error configurando Caribe Partes:', error);
    process.exit(1);
  }
}

seedCaribePartes();
