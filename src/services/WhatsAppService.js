// src/services/WhatsAppService.js
const axios = require('axios');
const BotRepository = require('../repositories/BotRepository');

class WhatsAppService {
  /**
   * Resuelve las credenciales de WhatsApp Cloud API para un bot o empresa específica.
   * Si el bot tiene configuración propia en `bot.channels.whatsapp`, se utiliza esa;
   * de lo contrario, recurre a las variables de entorno globales.
   */
  static getWhatsAppCredentials(bot = null) {
    const channelConfig = bot?.channels?.whatsapp || {};
    
    const phoneNumberId = channelConfig.phoneNumberId || process.env.WHATSAPP_PHONE_NUMBER_ID || '';
    const wabaId = channelConfig.wabaId || process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '';
    const accessToken = channelConfig.accessToken || process.env.WHATSAPP_ACCESS_TOKEN || '';
    const verifyToken = channelConfig.verifyToken || process.env.WHATSAPP_VERIFY_TOKEN || 'scraperlabs_whatsapp_verify_token';
    const apiVersion = channelConfig.apiVersion || process.env.WHATSAPP_API_VERSION || 'v21.0';

    return {
      phoneNumberId,
      wabaId,
      accessToken,
      verifyToken,
      apiVersion,
      isEnabled: channelConfig.enabled !== false
    };
  }

  /**
   * Convierte negritas Markdown (**texto**) al formato nativo de WhatsApp (*texto*)
   * para evitar que se muestren dobles asteriscos en el teléfono del cliente.
   */
  static formatForWhatsApp(text = '') {
    if (!text) return '';
    return String(text)
      .replace(/^(\s*)\*\s+/gm, '$1• ')
      .replace(/\*{2,}([^*\n]+?)\*{2,}/g, '*$1*')
      .replace(/^#{1,4}\s+(.+)$/gm, '*$1*')
      .trim();
  }

  /**
   * Envía un mensaje de texto a través de WhatsApp Cloud API (Meta Graph API)
   * @param {Object} params
   * @param {string} params.to - Número de destino o user_id de WhatsApp
   * @param {string} params.text - Mensaje a enviar
   * @param {string} [params.contextMessageId] - ID del mensaje recibido al cual se responde (wamid)
   * @param {Object} [params.bot] - Instancia del bot con credenciales personalizadas
   * @param {string} [params.previewUrl] - Booleano para activar vista previa de URLs
   */
  static async sendTextMessage({ to, text, contextMessageId = null, bot = null, previewUrl = false }) {
    if (!to || !text) {
      throw new Error('Parámetros "to" y "text" son obligatorios para enviar mensaje por WhatsApp');
    }

    const formattedText = this.formatForWhatsApp(text);

    // Si es un user_id de WhatsApp (ej: "CO.1664368808670870"), se envía tal cual.
    // Si es un número telefónico tradicional, dejamos únicamente los dígitos.
    const isUserId = typeof to === 'string' && to.includes('.');
    const cleanTo = isUserId ? to.trim() : String(to).replace(/\D/g, '');
    const credentials = this.getWhatsAppCredentials(bot);

    if (!credentials.phoneNumberId || !credentials.accessToken) {
      console.warn(`[WhatsAppService] No se enviará mensaje a ${cleanTo}: Faltan WHATSAPP_PHONE_NUMBER_ID o WHATSAPP_ACCESS_TOKEN`);
      return {
        success: false,
        error: 'Credenciales de WhatsApp Cloud API no configuradas (phoneNumberId o accessToken)'
      };
    }

    const url = `https://graph.facebook.com/${credentials.apiVersion}/${credentials.phoneNumberId}/messages`;

    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: cleanTo,
      type: 'text',
      text: {
        preview_url: Boolean(previewUrl),
        body: formattedText
      }
    };

    // Para usuarios con WhatsApp Username / user_id, vincular el contextMessageId
    // garantiza que Meta entregue el mensaje directamente en el hilo de conversación correspondiente
    if (contextMessageId) {
      payload.context = {
        message_id: contextMessageId
      };
    }

    try {
      console.log(`[WhatsAppService] Enviando mensaje a ${cleanTo} usando PhoneID: ${credentials.phoneNumberId}`);
      const response = await axios.post(url, payload, {
        headers: {
          'Authorization': `Bearer ${credentials.accessToken}`,
          'Content-Type': 'application/json'
        },
        timeout: 20000
      });

      return {
        success: true,
        messageId: response.data?.messages?.[0]?.id,
        data: response.data
      };
    } catch (error) {
      const status = error.response?.status;
      const errorData = error.response?.data || error.message;
      console.error(`[WhatsAppService] Error enviando mensaje a ${cleanTo} (${status}):`, JSON.stringify(errorData));
      return {
        success: false,
        status,
        error: errorData
      };
    }
  }

  /**
   * Envía un mensaje interactivo nativo de WhatsApp Cloud API:
   * - <= 3 opciones: botones rápidos (type: "button")
   * - 4 a 10 opciones: menú desplegable con radio buttons (type: "list")
   * Si falla el envío interactivo, hace fallback automático a texto plano.
   */
  static async sendInteractiveMessage({ to, text, interactiveOptions, contextMessageId = null, bot = null }) {
    const items = Array.isArray(interactiveOptions?.items) ? interactiveOptions.items.filter(Boolean) : [];
    if (items.length === 0) {
      return this.sendTextMessage({ to, text, contextMessageId, bot });
    }

    const fullText = this.formatForWhatsApp(text);
    const isUserId = typeof to === 'string' && to.includes('.');
    const cleanTo = isUserId ? to.trim() : String(to).replace(/\D/g, '');
    const credentials = this.getWhatsAppCredentials(bot);

    if (!credentials.phoneNumberId || !credentials.accessToken) {
      return {
        success: false,
        error: 'Credenciales de WhatsApp Cloud API no configuradas'
      };
    }

    // Meta impone un límite de 1024 caracteres al body de mensajes interactivos.
    // Si la respuesta completa excede 1020 chars, enviamos primero el texto íntegro
    // y luego los botones/lista para evitar recortar productos o precios.
    let interactiveBodyText = fullText;
    let interactiveContextId = contextMessageId;
    let textSendResult = null;
    if (fullText.length > 1020) {
      textSendResult = await this.sendTextMessage({ to, text: fullText, contextMessageId, bot });
      interactiveBodyText = 'Selecciona una opción para continuar 👇';
      interactiveContextId = null;
    }

    const useList = interactiveOptions.type === 'list' || items.length > 3;
    const interactivePayload = useList
      ? {
          type: 'list',
          body: { text: interactiveBodyText },
          action: {
            button: String(interactiveOptions.buttonLabel || 'Ver opciones').slice(0, 20),
            sections: [
              {
                title: String(interactiveOptions.sectionTitle || 'Opciones disponibles').slice(0, 24),
                rows: items.slice(0, 10).map((item, idx) => ({
                  id: String(item.id || `opt_${idx}`).slice(0, 200),
                  title: String(item.title || item.label || '').slice(0, 24),
                  ...(item.description ? { description: String(item.description).slice(0, 72) } : {})
                }))
              }
            ]
          }
        }
      : {
          type: 'button',
          body: { text: interactiveBodyText },
          action: {
            buttons: items.slice(0, 3).map((item, idx) => ({
              type: 'reply',
              reply: {
                id: String(item.id || `btn_${idx}`).slice(0, 256),
                title: String(item.title || item.label || '').slice(0, 20)
              }
            }))
          }
        };

    const url = `https://graph.facebook.com/${credentials.apiVersion}/${credentials.phoneNumberId}/messages`;
    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: cleanTo,
      type: 'interactive',
      interactive: interactivePayload,
      ...(interactiveContextId ? { context: { message_id: interactiveContextId } } : {})
    };

    try {
      console.log(`[WhatsAppService] Enviando mensaje interactivo (${interactivePayload.type}) a ${cleanTo}`);
      const response = await axios.post(url, payload, {
        headers: {
          'Authorization': `Bearer ${credentials.accessToken}`,
          'Content-Type': 'application/json'
        },
        timeout: 20000
      });

      return {
        success: true,
        messageId: response.data?.messages?.[0]?.id,
        data: response.data
      };
    } catch (error) {
      console.warn(
        `[WhatsAppService] Falló mensaje interactivo a ${cleanTo}, aplicando fallback a texto:`,
        JSON.stringify(error.response?.data || error.message)
      );
      if (textSendResult?.success) {
        return textSendResult;
      }
      return this.sendTextMessage({ to, text, contextMessageId, bot });
    }
  }

  /**
   * Envía una plantilla aprobada de Meta (type: "template") para mensajes proactivos
   * fuera de la ventana de 24 horas (ej. recordatorio de recompra / servicio a 30 días).
   */
  static async sendTemplateMessage({ to, templateName, languageCode = 'es_CO', bodyParams = [], bot = null }) {
    if (!to || !templateName) {
      throw new Error('Parámetros "to" y "templateName" son obligatorios para enviar plantilla');
    }

    const isUserId = typeof to === 'string' && to.includes('.');
    const cleanTo = isUserId ? to.trim() : String(to).replace(/\D/g, '');
    const credentials = this.getWhatsAppCredentials(bot);
    if (!credentials.phoneNumberId || !credentials.accessToken) {
      return {
        success: false,
        error: 'Credenciales de WhatsApp Cloud API no configuradas'
      };
    }

    const components =
      Array.isArray(bodyParams) && bodyParams.length > 0
        ? [
            {
              type: 'body',
              parameters: bodyParams.map((val) => ({
                type: 'text',
                text: String(val ?? '').slice(0, 120)
              }))
            }
          ]
        : [];

    const url = `https://graph.facebook.com/${credentials.apiVersion}/${credentials.phoneNumberId}/messages`;
    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: cleanTo,
      type: 'template',
      template: {
        name: String(templateName).trim(),
        language: { code: languageCode || 'es_CO' },
        ...(components.length > 0 ? { components } : {})
      }
    };

    try {
      console.log(`[WhatsAppService] Enviando plantilla "${templateName}" a ${cleanTo}`);
      const response = await axios.post(url, payload, {
        headers: {
          'Authorization': `Bearer ${credentials.accessToken}`,
          'Content-Type': 'application/json'
        },
        timeout: 20000
      });

      return {
        success: true,
        messageId: response.data?.messages?.[0]?.id,
        data: response.data
      };
    } catch (error) {
      const status = error.response?.status;
      const errorData = error.response?.data || error.message;
      console.error(`[WhatsAppService] Error enviando plantilla "${templateName}" a ${cleanTo} (${status}):`, JSON.stringify(errorData));
      return {
        success: false,
        status,
        error: errorData
      };
    }
  }

  /**
   * Envía una alerta inmediata por WhatsApp al asesor/administrador configurado
   * cuando un bot (ej. Scrapy) captura los datos de un lead o el usuario solicita atención humana.
   */
  static async sendLeadNotification({ bot, sessionId, channel = 'whatsapp', leadData = {}, lastMessage = '', reason = 'lead_captured' }) {
    const waConfig = bot?.channels?.whatsapp || {};
    const notifyEnabled = Boolean(waConfig.notifyLeads || waConfig.leadNotificationNumber);
    if (!notifyEnabled) {
      return { skipped: true, reason: 'notifyLeads no habilitado para este bot' };
    }

    const rawTarget =
      waConfig.leadNotificationNumber ||
      waConfig.humanSupportNumber ||
      waConfig.agentPhoneNumber ||
      '';

    const cleanTarget = String(rawTarget).replace(/\D/g, '');
    if (!cleanTarget) {
      return { skipped: true, reason: 'Sin número destino para notificación de lead' };
    }

    const normalizedTarget = cleanTarget.length === 10 ? `57${cleanTarget}` : cleanTarget;
    const channelLabel = channel === 'whatsapp' ? 'WhatsApp' : 'Chat Web';
    const header =
      reason === 'human_handoff'
        ? `🙋 *Solicitud de asesor humano (${bot?.name || 'Scrapy'})*`
        : reason === 'lead_updated'
        ? `📝 *Actualización de Lead (${bot?.name || 'Scrapy'})*`
        : `🔔 *Nuevo Lead capturado por ${bot?.name || 'Scrapy'}*`;

    const leadPhoneClean = leadData.phone ? String(leadData.phone).replace(/\D/g, '') : '';
    const lines = [
      header,
      '',
      `• *Canal:* ${channelLabel}`,
      leadData.name ? `• *Nombre:* ${leadData.name}` : null,
      leadData.company ? `• *Empresa:* ${leadData.company}` : null,
      leadPhoneClean ? `• *Teléfono/WhatsApp:* +${leadPhoneClean}` : null,
      leadData.email ? `• *Correo:* ${leadData.email}` : null,
      leadData.targetUrl ? `• *Sitio / URL objetivo:* ${leadData.targetUrl}` : null,
      leadData.projectSummary ? `• *Proyecto / Necesidad:* ${leadData.projectSummary}` : null,
      lastMessage ? `\n💬 *Último mensaje:*\n"${String(lastMessage).trim().slice(0, 400)}"` : null,
      leadPhoneClean ? `\n📲 Responder por WhatsApp: https://wa.me/${leadPhoneClean}` : null,
      sessionId ? `\n🆔 Sesión: ${sessionId}` : null
    ].filter(Boolean);

    const text = lines.join('\n');

    try {
      const result = await this.sendTextMessage({
        to: normalizedTarget,
        text,
        bot,
        previewUrl: false
      });

      if (!result.success) {
        console.warn(
          `[WhatsAppService] No se pudo entregar alerta de lead a ${normalizedTarget} (sesión ${sessionId}):`,
          JSON.stringify(result.error)
        );
      } else {
        console.log(`[WhatsAppService] Alerta de lead enviada exitosamente a ${normalizedTarget} (sesión ${sessionId})`);
      }

      return result;
    } catch (err) {
      console.error(`[WhatsAppService] Excepción enviando alerta de lead a ${normalizedTarget}:`, err.message);
      return { success: false, error: err.message };
    }
  }

  /**
   * Actualiza la foto de perfil del número de WhatsApp Business (Meta Cloud API)
   * usando Resumable Upload API + endpoint whatsapp_business_profile.
   * Meta solo acepta JPEG o PNG (máximo 5 MB).
   */
  static async updateBusinessProfilePicture({ bot = null, buffer, contentType = 'image/png', fileName = 'avatar.png' }) {
    const credentials = this.getWhatsAppCredentials(bot);
    const appId = bot?.channels?.whatsapp?.metaAppId || process.env.META_APP_ID || '2146299552648895';

    if (!credentials.isEnabled) {
      return { synced: false, skipped: true, reason: 'El canal de WhatsApp no está habilitado para este bot.' };
    }
    if (!credentials.phoneNumberId || !credentials.accessToken) {
      return {
        synced: false,
        skipped: true,
        reason: 'Faltan Phone Number ID o Access Token de WhatsApp Cloud API.'
      };
    }
    if (!appId) {
      return { synced: false, skipped: true, reason: 'Falta META_APP_ID configurado en el servidor.' };
    }

    const normalizedMime = contentType === 'image/jpg' ? 'image/jpeg' : String(contentType || '').toLowerCase();
    if (!['image/jpeg', 'image/png'].includes(normalizedMime)) {
      return {
        synced: false,
        skipped: true,
        reason: 'Meta WhatsApp solo permite fotos de perfil en formato JPG o PNG (la imagen sí quedó guardada para la web).'
      };
    }

    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      return { synced: false, error: 'Buffer de imagen vacío.' };
    }
    if (buffer.length > 5 * 1024 * 1024) {
      return { synced: false, error: 'La imagen supera el límite de 5 MB de Meta WhatsApp.' };
    }

    try {
      // Paso 1: Crear sesión de Resumable Upload API
      const createSessionUrl = `https://graph.facebook.com/${credentials.apiVersion}/${appId}/uploads`;
      const sessionRes = await axios.post(createSessionUrl, null, {
        params: {
          file_length: buffer.length,
          file_type: normalizedMime,
          file_name: fileName || (normalizedMime === 'image/png' ? 'bot-avatar.png' : 'bot-avatar.jpg')
        },
        headers: {
          Authorization: `Bearer ${credentials.accessToken}`
        },
        timeout: 20000
      });

      const uploadSessionId = sessionRes.data?.id;
      if (!uploadSessionId) {
        return {
          synced: false,
          error: 'Meta no devolvió un ID de sesión de subida (Resumable Upload).'
        };
      }

      // Paso 2: Subir bytes de la imagen para obtener el handle `h`
      const uploadUrl = `https://graph.facebook.com/${credentials.apiVersion}/${uploadSessionId}`;
      const uploadRes = await axios.post(uploadUrl, buffer, {
        headers: {
          Authorization: `OAuth ${credentials.accessToken}`,
          file_offset: 0,
          'Content-Type': normalizedMime
        },
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
        timeout: 30000
      });

      const profilePictureHandle = uploadRes.data?.h;
      if (!profilePictureHandle) {
        return {
          synced: false,
          error: 'Meta no devolvió profile_picture_handle tras subir la imagen.'
        };
      }

      // Paso 3: Aplicar el handle al perfil de WhatsApp Business
      const profileUrl = `https://graph.facebook.com/${credentials.apiVersion}/${credentials.phoneNumberId}/whatsapp_business_profile`;
      const profileRes = await axios.post(
        profileUrl,
        {
          messaging_product: 'whatsapp',
          profile_picture_handle: profilePictureHandle
        },
        {
          headers: {
            Authorization: `Bearer ${credentials.accessToken}`,
            'Content-Type': 'application/json'
          },
          timeout: 20000
        }
      );

      console.log(
        `[WhatsAppService] Foto de perfil actualizada en WhatsApp para phoneNumberId=${credentials.phoneNumberId}`
      );

      return {
        synced: true,
        phoneNumberId: credentials.phoneNumberId,
        data: profileRes.data
      };
    } catch (error) {
      const metaErr = error.response?.data?.error?.message || error.response?.data || error.message;
      console.error(
        `[WhatsAppService] Error actualizando foto de perfil en WhatsApp (${credentials.phoneNumberId}):`,
        JSON.stringify(error.response?.data || error.message)
      );
      return {
        synced: false,
        status: error.response?.status,
        error: typeof metaErr === 'string' ? metaErr : JSON.stringify(metaErr)
      };
    }
  }

  /**
   * Lista los números telefónicos registrados en una WABA de Meta.
   */
  static async listWabaPhoneNumbers({ wabaId = '', accessToken = '', apiVersion = '' } = {}) {
    const resolvedWabaId = String(wabaId || process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '').trim();
    const resolvedToken = String(accessToken || process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
    const resolvedVersion = String(apiVersion || process.env.WHATSAPP_API_VERSION || 'v21.0').trim();

    if (!resolvedWabaId) {
      return {
        success: false,
        error: 'Falta WHATSAPP_BUSINESS_ACCOUNT_ID (WABA ID). Configura el secreto en AWS/GitHub Actions o ingrésalo en Opciones avanzadas.'
      };
    }
    if (!resolvedToken) {
      return {
        success: false,
        error: 'Falta WHATSAPP_ACCESS_TOKEN de Meta. Configura el token global o ingresa uno propio en Opciones avanzadas.'
      };
    }

    const url = `https://graph.facebook.com/${resolvedVersion}/${resolvedWabaId}/phone_numbers`;
    try {
      const response = await axios.get(url, {
        params: {
          fields: 'id,display_phone_number,verified_name,quality_rating,code_verification_status,name_status,status'
        },
        headers: {
          Authorization: `Bearer ${resolvedToken}`
        },
        timeout: 20000
      });

      return {
        success: true,
        wabaId: resolvedWabaId,
        data: Array.isArray(response.data?.data) ? response.data.data : []
      };
    } catch (error) {
      const metaErr = error.response?.data?.error?.message || error.response?.data || error.message;
      return {
        success: false,
        status: error.response?.status,
        error: typeof metaErr === 'string' ? metaErr : JSON.stringify(metaErr)
      };
    }
  }

  /**
   * Crea/agrega un nuevo número telefónico en la WABA de Meta (Paso 1 del alta).
   * Retorna el `phoneNumberId` generado por Meta.
   */
  static async addPhoneNumberToWaba({
    bot = null,
    wabaId = '',
    cc = '57',
    phoneNumber = '',
    verifiedName = '',
    accessToken = ''
  }) {
    const credentials = this.getWhatsAppCredentials(bot);
    const resolvedWabaId = String(wabaId || credentials.wabaId || '').trim();
    const resolvedToken = String(accessToken || credentials.accessToken || '').trim();
    const cleanCc = String(cc || '57').replace(/\D/g, '');
    const cleanLocal = String(phoneNumber || '').replace(/\D/g, '');
    const cleanName = String(verifiedName || bot?.name || '').trim();

    if (!resolvedWabaId) {
      return {
        success: false,
        error: 'Falta WHATSAPP_BUSINESS_ACCOUNT_ID (WABA ID). Configura el secreto en AWS/GitHub Actions o ingrésalo en Opciones avanzadas.'
      };
    }
    if (!resolvedToken) {
      return {
        success: false,
        error: 'Falta WHATSAPP_ACCESS_TOKEN de Meta. Configura el token global o ingresa uno propio en Opciones avanzadas.'
      };
    }
    if (!cleanCc || !cleanLocal || cleanLocal.length < 7) {
      return {
        success: false,
        error: 'Indicativo (cc) y número telefónico local son obligatorios.'
      };
    }
    if (!cleanName || cleanName.length < 3) {
      return {
        success: false,
        error: 'El nombre visible de negocio (verified_name) debe tener al menos 3 caracteres.'
      };
    }

    const url = `https://graph.facebook.com/${credentials.apiVersion}/${resolvedWabaId}/phone_numbers`;
    try {
      const response = await axios.post(
        url,
        {
          cc: cleanCc,
          phone_number: cleanLocal,
          verified_name: cleanName,
          migrate_phone_number: false
        },
        {
          headers: {
            Authorization: `Bearer ${resolvedToken}`,
            'Content-Type': 'application/json'
          },
          timeout: 20000
        }
      );

      return {
        success: true,
        wabaId: resolvedWabaId,
        phoneNumberId: response.data?.id || '',
        fullPhoneNumber: `${cleanCc}${cleanLocal}`,
        verifiedName: cleanName,
        data: response.data
      };
    } catch (error) {
      const metaErr = error.response?.data?.error?.message || error.response?.data || error.message;
      return {
        success: false,
        status: error.response?.status,
        error: typeof metaErr === 'string' ? metaErr : JSON.stringify(metaErr)
      };
    }
  }

  /**
   * Solicita el código de verificación OTP (SMS o VOICE) a Meta (Paso 2).
   */
  static async requestVerificationCode({
    bot = null,
    phoneNumberId = '',
    codeMethod = 'SMS',
    language = 'es',
    accessToken = ''
  }) {
    const credentials = this.getWhatsAppCredentials(bot);
    const resolvedPhoneId = String(phoneNumberId || credentials.phoneNumberId || '').trim();
    const resolvedToken = String(accessToken || credentials.accessToken || '').trim();
    const method = String(codeMethod || 'SMS').toUpperCase() === 'VOICE' ? 'VOICE' : 'SMS';

    if (!resolvedPhoneId || !resolvedToken) {
      return { success: false, error: 'Falta Phone Number ID o Access Token de Meta.' };
    }

    const url = `https://graph.facebook.com/${credentials.apiVersion}/${resolvedPhoneId}/request_code`;
    try {
      const response = await axios.post(
        url,
        {
          code_method: method,
          language: language || 'es'
        },
        {
          headers: {
            Authorization: `Bearer ${resolvedToken}`,
            'Content-Type': 'application/json'
          },
          timeout: 20000
        }
      );

      return {
        success: true,
        phoneNumberId: resolvedPhoneId,
        codeMethod: method,
        data: response.data
      };
    } catch (error) {
      const metaErr = error.response?.data?.error?.message || error.response?.data || error.message;
      return {
        success: false,
        status: error.response?.status,
        error: typeof metaErr === 'string' ? metaErr : JSON.stringify(metaErr)
      };
    }
  }

  /**
   * Valida el código OTP de 6 dígitos recibido por SMS o llamada (Paso 3).
   */
  static async verifyCode({ bot = null, phoneNumberId = '', code = '', accessToken = '' }) {
    const credentials = this.getWhatsAppCredentials(bot);
    const resolvedPhoneId = String(phoneNumberId || credentials.phoneNumberId || '').trim();
    const resolvedToken = String(accessToken || credentials.accessToken || '').trim();
    const cleanCode = String(code || '').replace(/\D/g, '');

    if (!resolvedPhoneId || !resolvedToken) {
      return { success: false, error: 'Falta Phone Number ID o Access Token de Meta.' };
    }
    if (cleanCode.length !== 6) {
      return { success: false, error: 'El código de verificación debe tener exactamente 6 dígitos.' };
    }

    const url = `https://graph.facebook.com/${credentials.apiVersion}/${resolvedPhoneId}/verify_code`;
    try {
      const response = await axios.post(
        url,
        { code: cleanCode },
        {
          headers: {
            Authorization: `Bearer ${resolvedToken}`,
            'Content-Type': 'application/json'
          },
          timeout: 20000
        }
      );

      return {
        success: true,
        phoneNumberId: resolvedPhoneId,
        data: response.data
      };
    } catch (error) {
      const metaErr = error.response?.data?.error?.message || error.response?.data || error.message;
      return {
        success: false,
        status: error.response?.status,
        error: typeof metaErr === 'string' ? metaErr : JSON.stringify(metaErr)
      };
    }
  }

  /**
   * Registra/activa el número en WhatsApp Cloud API con su PIN 2FA de 6 dígitos (Paso 4).
   */
  static async registerPhoneNumber({ bot = null, phoneNumberId = '', pin = '', accessToken = '' }) {
    const credentials = this.getWhatsAppCredentials(bot);
    const resolvedPhoneId = String(phoneNumberId || credentials.phoneNumberId || '').trim();
    const resolvedToken = String(accessToken || credentials.accessToken || '').trim();
    const cleanPin = String(pin || bot?.channels?.whatsapp?.twoStepPin || '').replace(/\D/g, '');

    if (!resolvedPhoneId || !resolvedToken) {
      return { success: false, error: 'Falta Phone Number ID o Access Token de Meta.' };
    }
    if (cleanPin.length !== 6) {
      return { success: false, error: 'El PIN 2FA debe tener exactamente 6 dígitos numéricos.' };
    }

    const url = `https://graph.facebook.com/${credentials.apiVersion}/${resolvedPhoneId}/register`;
    try {
      const response = await axios.post(
        url,
        {
          messaging_product: 'whatsapp',
          pin: cleanPin
        },
        {
          headers: {
            Authorization: `Bearer ${resolvedToken}`,
            'Content-Type': 'application/json'
          },
          timeout: 20000
        }
      );

      return {
        success: true,
        phoneNumberId: resolvedPhoneId,
        data: response.data
      };
    } catch (error) {
      const metaErr = error.response?.data?.error?.message || error.response?.data || error.message;
      return {
        success: false,
        status: error.response?.status,
        error: typeof metaErr === 'string' ? metaErr : JSON.stringify(metaErr)
      };
    }
  }

  /**
   * Consulta el estado actual del número en Meta (calidad, verificación, estado del nombre).
   */
  static async getPhoneNumberStatus({ bot = null, phoneNumberId = '', accessToken = '' }) {
    const credentials = this.getWhatsAppCredentials(bot);
    const resolvedPhoneId = String(phoneNumberId || credentials.phoneNumberId || '').trim();
    const resolvedToken = String(accessToken || credentials.accessToken || '').trim();

    if (!resolvedPhoneId || !resolvedToken) {
      return { success: false, error: 'Falta Phone Number ID o Access Token de Meta.' };
    }

    const url = `https://graph.facebook.com/${credentials.apiVersion}/${resolvedPhoneId}`;
    try {
      const response = await axios.get(url, {
        params: {
          fields: 'id,display_phone_number,verified_name,quality_rating,code_verification_status,name_status,status'
        },
        headers: {
          Authorization: `Bearer ${resolvedToken}`
        },
        timeout: 20000
      });

      return {
        success: true,
        data: response.data
      };
    } catch (error) {
      const metaErr = error.response?.data?.error?.message || error.response?.data || error.message;
      return {
        success: false,
        status: error.response?.status,
        error: typeof metaErr === 'string' ? metaErr : JSON.stringify(metaErr)
      };
    }
  }

  /**
   * Actualiza los campos del perfil de WhatsApp Business (about, descripción, vertical, web, correo, dirección).
   */
  static async updateBusinessProfile({
    bot = null,
    phoneNumberId = '',
    about,
    description,
    vertical,
    email,
    address,
    websites,
    accessToken = ''
  }) {
    const credentials = this.getWhatsAppCredentials(bot);
    const resolvedPhoneId = String(phoneNumberId || credentials.phoneNumberId || '').trim();
    const resolvedToken = String(accessToken || credentials.accessToken || '').trim();

    if (!resolvedPhoneId || !resolvedToken) {
      return { success: false, error: 'Falta Phone Number ID o Access Token de Meta.' };
    }

    const payload = { messaging_product: 'whatsapp' };
    if (typeof about === 'string' && about.trim()) payload.about = about.trim().slice(0, 139);
    if (typeof description === 'string' && description.trim()) payload.description = description.trim().slice(0, 512);
    if (typeof vertical === 'string' && vertical.trim()) payload.vertical = vertical.trim().toUpperCase();
    if (typeof email === 'string' && email.trim()) payload.email = email.trim().slice(0, 128);
    if (typeof address === 'string' && address.trim()) payload.address = address.trim().slice(0, 256);
    if (Array.isArray(websites)) {
      const cleanWebsites = websites.map((w) => String(w || '').trim()).filter(Boolean).slice(0, 2);
      if (cleanWebsites.length > 0) payload.websites = cleanWebsites;
    }

    const url = `https://graph.facebook.com/${credentials.apiVersion}/${resolvedPhoneId}/whatsapp_business_profile`;
    try {
      const response = await axios.post(url, payload, {
        headers: {
          Authorization: `Bearer ${resolvedToken}`,
          'Content-Type': 'application/json'
        },
        timeout: 20000
      });

      return {
        success: true,
        phoneNumberId: resolvedPhoneId,
        data: response.data
      };
    } catch (error) {
      const metaErr = error.response?.data?.error?.message || error.response?.data || error.message;
      return {
        success: false,
        status: error.response?.status,
        error: typeof metaErr === 'string' ? metaErr : JSON.stringify(metaErr)
      };
    }
  }

  /**
   * Procesa el payload entrante de un webhook de WhatsApp Cloud API
   * y responde al usuario utilizando el AgentOrchestratorService del bot asignado.
   * @param {Object} payload - Body de la petición del webhook de Meta
   * @param {string} [defaultBotId] - Bot ID a utilizar si el webhook no especifica otro
   */
  static async handleIncomingWebhook(payload, defaultBotId = null) {
    // Validar estructura de WhatsApp Cloud API
    const entry = payload?.entry?.[0];
    const changes = entry?.changes?.[0];
    const value = changes?.value;

    if (!value || !value.messages || value.messages.length === 0) {
      // Puede ser una notificación de estado (sent, delivered, read)
      return { ignored: true, reason: 'No es un mensaje entrante de usuario' };
    }

    const messageObj = value.messages[0];
    // Meta v21+ puede enviar el número en `from` o un identificador de usuario `from_user_id` / `user_id`
    // cuando el usuario tiene configurada privacidad por Username.
    const contactObj = value.contacts?.[0] || {};
    const fromNumber = messageObj.from || contactObj.wa_id || messageObj.from_user_id || contactObj.user_id;
    const businessPhoneNumberId = value.metadata?.phone_number_id; // ID del número receptor de la empresa
    const contactName = contactObj.profile?.name || contactObj.profile?.username || '';

    // Extraer texto según tipo de mensaje
    let userText = '';
    let interactiveReplyId = '';
    if (messageObj.type === 'text') {
      userText = messageObj.text?.body || '';
    } else if (messageObj.type === 'interactive') {
      const replyObj = messageObj.interactive?.button_reply || messageObj.interactive?.list_reply || {};
      const replyId = String(replyObj.id || '').trim();
      const replyTitle = String(replyObj.title || '').trim();
      interactiveReplyId = replyId;

      if (replyId.startsWith('prod_')) {
        const sku = replyId.slice(5);
        userText = `Quiero apartar ${replyTitle || 'este producto'} (Código ${sku})`;
      } else if (replyId === 'fu_domicilio' || replyId === 'del_domicilio') {
        userText = 'Quiero continuar con envío a domicilio';
      } else if (replyId === 'fu_retiro' || replyId === 'del_retiro') {
        userText = 'Quiero continuar con retiro en almacén';
      } else if (replyId === 'fu_dismiss') {
        userText = 'Gracias, luego te escribo';
      } else if (replyId === 'fu_continue_appt') {
        userText = 'Sí, quiero continuar con mi cita';
      } else if (replyId === 'fu_continue') {
        userText = 'Sí, quiero continuar con mi solicitud';
      } else {
        userText = replyTitle;
      }
    } else {
      console.log(`[WhatsAppService] Tipo de mensaje no soportado actualmente: ${messageObj.type}`);
      return { ignored: true, reason: `Tipo ${messageObj.type} no soportado` };
    }

    if (!userText.trim()) {
      return { ignored: true, reason: 'Mensaje vacío' };
    }

    // 1. Identificar el Bot correspondiente (priorizando bots activos con canal WhatsApp habilitado)
    let targetBot = null;

    // Un bot solo puede atender el número de WhatsApp que tiene asignado (phoneNumberId).
    // El webhook de Meta es único por App, por lo que todos los números llegan a la misma URL.
    const servesThisNumber = (b) => {
      const assignedId = b?.channels?.whatsapp?.phoneNumberId;
      return !businessPhoneNumberId || !assignedId || assignedId === businessPhoneNumberId;
    };

    if (defaultBotId) {
      const candidate = await BotRepository.getById(defaultBotId);
      if (
        candidate &&
        candidate.enabled !== false &&
        candidate.channels?.whatsapp?.enabled !== false &&
        servesThisNumber(candidate)
      ) {
        targetBot = candidate;
      }
    }

    // Si no vino botId por parámetro (o ese bot deshabilitó WhatsApp), buscar qué bot activo tiene este businessPhoneNumberId
    if (!targetBot && businessPhoneNumberId) {
      const allBots = await BotRepository.getAll();
      targetBot = allBots.find(b =>
        b.enabled !== false &&
        b.channels?.whatsapp?.enabled !== false &&
        (b.channels?.whatsapp?.phoneNumberId === businessPhoneNumberId ||
         b.channels?.whatsapp?.phoneNumber === businessPhoneNumberId)
      );
    }

    // Si el número receptor es conocido pero ningún bot activo lo atiende, NO responder
    // (evita que otro bot conteste desde un número que no le corresponde).
    if (!targetBot && businessPhoneNumberId) {
      console.log(`[WhatsAppService] Ningún bot activo atiende el phone_number_id ${businessPhoneNumberId}. Mensaje ignorado.`);
      return { ignored: true, reason: `Sin bot activo para phone_number_id ${businessPhoneNumberId}` };
    }

    // Fallback legado (payload sin metadata.phone_number_id)
    if (!targetBot) {
      const allBots = await BotRepository.getAll();
      targetBot = allBots.find(b =>
        b.enabled !== false &&
        b.channels?.whatsapp?.enabled !== false &&
        (b.botId === 'caribe-partes' || b.botId === 'lubricantes-caribe' || b.botId === 'llantas' || b.botId === 'oferty' || b.botId === 'agenty')
      ) || allBots[0];
    }

    const botId = targetBot?.botId || 'agenty';
    const sessionId = `wa_${botId}_${fromNumber}`;

    // 1.5 Acción directa desde comanda de cocina/despacho (botones: Preparando / En camino / Entregado)
    if (interactiveReplyId && interactiveReplyId.startsWith('ordst|')) {
      const [, nextStatus, orderId] = interactiveReplyId.split('|');
      const senderDigits = String(fromNumber || '').replace(/\D/g, '');
      const allowedNumbers = [
        targetBot?.commerceConfig?.dispatchWhatsappNumber,
        targetBot?.channels?.whatsapp?.leadNotificationNumber,
        targetBot?.channels?.whatsapp?.humanSupportNumber,
        targetBot?.channels?.whatsapp?.agentPhoneNumber
      ]
        .map((n) => String(n || '').replace(/\D/g, ''))
        .filter(Boolean);

      const isAuthorized =
        allowedNumbers.length === 0 ||
        allowedNumbers.some((n) => n === senderDigits || senderDigits.endsWith(n) || n.endsWith(senderDigits));

      if (!isAuthorized) {
        await this.sendTextMessage({
          to: fromNumber,
          text: '⚠️ Solo el número autorizado de cocina/despacho puede actualizar el estado de este pedido.',
          contextMessageId: messageObj.id,
          bot: targetBot
        });
        return { success: false, botId, reason: 'unauthorized_order_status_update' };
      }

      const CatalogService = require('./CatalogService');
      const order = await CatalogService.findOrderByOrderId(botId, orderId);
      if (!order) {
        await this.sendTextMessage({
          to: fromNumber,
          text: `⚠️ No encontré el pedido *#${orderId}* en los registros recientes.`,
          contextMessageId: messageObj.id,
          bot: targetBot
        });
        return { success: false, botId, reason: 'order_not_found' };
      }

      const updated = await CatalogService.updateOrderStatus(botId, order.sk, nextStatus, {
        bot: targetBot,
        notifyCustomer: true
      });

      const statusLabels = {
        preparing: '👨‍🍳 En preparación',
        shipped: order.deliveryMode === 'retiro' ? '🏪 Listo para recoger' : '🛵 En camino',
        delivered: '✅ Entregado',
        cancelled: '❌ Cancelado'
      };
      const label = statusLabels[nextStatus] || nextStatus;
      const notifyInfo = updated.customerNotified
        ? 'Se notificó automáticamente al cliente por WhatsApp.'
        : 'Estado guardado en el panel.';

      const nextButtons =
        nextStatus === 'preparing'
          ? [
              {
                id: `ordst|shipped|${order.orderId}`,
                title: order.deliveryMode === 'retiro' ? '🏪 Listo recoger' : '🛵 En camino'
              },
              { id: `ordst|delivered|${order.orderId}`, title: '✅ Entregado' }
            ]
          : nextStatus === 'shipped'
          ? [{ id: `ordst|delivered|${order.orderId}`, title: '✅ Entregado' }]
          : [];

      const confirmText = `✅ *Pedido #${order.orderId}* actualizado a *${label}*.\n${notifyInfo}`;
      if (nextButtons.length > 0) {
        await this.sendInteractiveMessage({
          to: fromNumber,
          text: confirmText,
          interactiveOptions: { type: 'buttons', items: nextButtons },
          contextMessageId: messageObj.id,
          bot: targetBot
        });
      } else {
        await this.sendTextMessage({
          to: fromNumber,
          text: confirmText,
          contextMessageId: messageObj.id,
          bot: targetBot
        });
      }

      return {
        success: true,
        botId,
        action: 'ORDER_STATUS_UPDATED_FROM_WHATSAPP',
        orderId: order.orderId,
        status: nextStatus,
        customerNotified: Boolean(updated.customerNotified)
      };
    }

    console.log(`[WhatsAppService] Mensaje recibido de ${contactName} (${fromNumber}): "${userText}" -> Asignado a Bot: ${botId}`);

    // Construir perfil estructurado del contacto para Leads & Chats
    const isPhoneNumber = fromNumber && /^\d+$/.test(fromNumber);
    const userContact = {
      phone: isPhoneNumber ? fromNumber : (contactObj.wa_id || null),
      name: contactObj.profile?.name || contactName || null,
      username: contactObj.profile?.username || null,
      userId: contactObj.user_id || messageObj.from_user_id || null,
      rawIdentifier: fromNumber
    };

    // 2. Procesar a través del AgentOrchestratorService
    const AgentOrchestratorService = require('./AgentOrchestratorService');
    const orchestratorResult = await AgentOrchestratorService.processMessage({
      botId,
      sessionId,
      message: userText,
      channel: 'whatsapp',
      mode: targetBot?.defaultMode || null,
      userContact,
      metadata: {
        whatsappPhoneId: businessPhoneNumberId,
        messageId: messageObj.id,
        interactiveReplyId,
        userContact
      }
    });

    // Si la sesión está en control humano, NO enviar respuesta automática de IA por WhatsApp
    if (orchestratorResult?.silent || orchestratorResult?.humanTakeover) {
      console.log(`[WhatsAppService] Mensaje entrante procesado pero no respondido por IA debido a HUMAN TAKEOVER en sesión ${sessionId}`);
      return {
        success: true,
        silent: true,
        humanTakeover: true,
        botId,
        fromNumber,
        contactName,
        query: userText
      };
    }

    const replyText = orchestratorResult?.reply || 'Lo siento, en este momento no pude procesar tu solicitud.';
    const interactiveOptions = orchestratorResult?.interactiveOptions || null;
    const hasProductUrls = /https?:\/\//i.test(replyText);

    // 3. Enviar la respuesta de vuelta por WhatsApp (interactiva con botones/lista si aplica)
    const sendResult = interactiveOptions?.items?.length > 0
      ? await this.sendInteractiveMessage({
          to: fromNumber,
          text: replyText,
          interactiveOptions,
          contextMessageId: messageObj.id,
          bot: targetBot
        })
      : await this.sendTextMessage({
          to: fromNumber,
          text: replyText,
          contextMessageId: messageObj.id,
          bot: targetBot,
          previewUrl: hasProductUrls
        });

    return {
      success: true,
      botId,
      fromNumber,
      contactName,
      query: userText,
      reply: replyText,
      sendResult
    };
  }
}

module.exports = WhatsAppService;
