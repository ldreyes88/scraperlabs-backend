// src/services/events/DomainEventBus.js
/**
 * Bus de eventos de dominio ligero y agnóstico para desacoplar módulos transversales
 * (Pagos, Envíos, Notificaciones, Facturación, CRM) de los consumidores concretos
 * (Pedidos de bots, Citas, Upgrades de planes, Backends externos vía `callbackUrl`).
 */
class DomainEventBus {
  constructor() {
    this._listeners = new Map();
  }

  /**
   * Registra un listener para un evento (ej. `payment.approved`, `payment.declined`).
   * Admite un `id` opcional para evitar registros duplicados en hot-reload / Lambda warm starts.
   */
  on(eventName, handler, id = null) {
    if (!eventName || typeof handler !== 'function') return;
    if (!this._listeners.has(eventName)) {
      this._listeners.set(eventName, []);
    }
    const list = this._listeners.get(eventName);
    if (id && list.some((entry) => entry.id === id)) {
      return;
    }
    list.push({ id: id || `listener_${list.length + 1}`, handler });
  }

  /**
   * Emite un evento a todos los listeners locales registrados (aislando errores por listener)
   * y opcionalmente despacha un webhook HTTP si `payload.callbackUrl` está definido.
   */
  async emit(eventName, payload = {}) {
    const entries = [
      ...(this._listeners.get(eventName) || []),
      ...(this._listeners.get('*') || [])
    ];

    const results = [];
    for (const entry of entries) {
      try {
        const res = await entry.handler(payload, eventName);
        results.push({ id: entry.id, ok: true, result: res });
      } catch (err) {
        console.error(`[DomainEventBus] Error en listener "${entry.id}" para evento "${eventName}":`, err.message);
        results.push({ id: entry.id, ok: false, error: err.message });
      }
    }

    if (payload?.callbackUrl && /^https?:\/\//i.test(payload.callbackUrl)) {
      try {
        const headers = {
          'Content-Type': 'application/json',
          'X-ScraperLabs-Event': eventName
        };
        if (payload.callbackSecret) {
          headers['X-Callback-Secret'] = payload.callbackSecret;
        }
        const resp = await fetch(payload.callbackUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            event: eventName,
            timestamp: new Date().toISOString(),
            data: payload
          })
        });
        results.push({ id: 'http_callback', ok: resp.ok, status: resp.status });
      } catch (cbErr) {
        console.warn(`[DomainEventBus] Error enviando callbackUrl (${payload.callbackUrl}):`, cbErr.message);
        results.push({ id: 'http_callback', ok: false, error: cbErr.message });
      }
    }

    return results;
  }

  listListeners(eventName) {
    return (this._listeners.get(eventName) || []).map((e) => e.id);
  }
}

module.exports = new DomainEventBus();
