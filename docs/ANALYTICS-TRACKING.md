# Guía de Implementación: Telemetría & Analítica Multi-Tenant

Este documento describe la arquitectura, endpoints y pasos de integración para conectar cualquier frontend o aplicación del ecosistema (ScraperLabs Web, Oferty Web, Influenty Web o clientes externos) al **Hub Central de Telemetría de ScraperLabs**.

---

## 1. Visión General de la Arquitectura

ScraperLabs actúa como el **Hub Central Único** de Telemetría:
- **Base de datos**: Single-Table Design en Amazon DynamoDB (`ScraperLab-Users`).
- **Partición Atómica**: Agregaciones instantáneas por tenant mediante claves estructuradas:
  - `AGG#<siteId>#LIFETIME`: Total histórico acumulado de por vida (LTV).
  - `AGG#<siteId>#MONTH#YYYY-MM`: Consolidado mensual (lectura en `< 15ms`).
  - `AGG#<siteId>#DAY#YYYY-MM-DD`: Consolidado diario para gráficas y embudos (TTL 90 días).
  - `DEDUP#VISITOR#<siteId>#<day>#<vid>`: Deduplicación atómica de visitantes (TTL 48h).

```
   [ scraperlabs-web ]        [ oferty-web ]        [ influenty-web ]
           │                         │                      │
           └─────────────────────────┼──────────────────────┘
                                     ▼
                     POST /api/analytics/track
                     (Hub Central de Telemetría)
                                     ▼
                         DynamoDB ScraperLab-Users
                     (Particionado atómico por siteId)
```

---

## 2. Endpoint de Ingesta de Eventos (Público)

- **Método**: `POST`
- **URL Productiva**: `https://api.scraperlabs.com.co/api/analytics/track`
- **URL Local**: `http://localhost:3000/api/analytics/track`
- **Headers**:
  - `Content-Type: application/json`
  - `X-Site-Id: "scraperlabs" | "oferty" | "influenty" | "<tenant_id>"` *(Opcional si viene en el body)*
  - `X-Api-Key: "<api-key>"` *(Opcional para sitios públicos, obligatorio para clientes SaaS privados)*

### Payload de Ejemplo (`POST` Body)

```json
{
  "siteId": "oferty",
  "eventType": "page_view",
  "page": "/productos/lavadora-haceb",
  "visitorId": "c8f2b1d3-4e5a-4b6c-8d9e-1f2a3b4c5d6e",
  "searchQuery": "lavadora haceb",
  "metadata": {
    "referrer": "https://www.google.com/",
    "utm_source": "google-ads",
    "utm_campaign": "black-friday",
    "marketplace": "alkosto"
  }
}
```

---

## 3. Catálogo de Eventos Estándar (`eventType`)

| `eventType` | Descripción | Cuándo enviarlo |
| :--- | :--- | :--- |
| `page_view` | Vista de página o navegación | Al cambiar de ruta en el cliente (SPA / Next.js) |
| `search` | Búsqueda estándar en catálogo | Al presionar enter o buscar en el buscador |
| `demo_click` | Clic o apertura de Demo interactiva | Al ingresar o interactuar en `/demo` |
| `services_view` | Visualización de servicios | Al hacer scroll o entrar a la sección de servicios |
| `products_view` | Visualización de productos/fichas | Al ver el detalle o sección de productos |
| `blog_view` | Lectura de artículo o guía técnica | Al entrar a `/blog/[slug]` |
| `faq_click` | Clic en preguntas frecuentes | Al expandir un acordeón de FAQ |
| `scrapy_chat_open` | Apertura o consulta al bot flotante | Al interactuar con el widget de IA |
| `click_ver_mas` | Clic en botones "Ver más" / CTA | Al expandir contenido o llamar a la acción |

---

## 4. Implementación en Frontends (Next.js / React)

### Paso 1: Configurar Variables de Entorno (`.env.local`)

```env
# En Oferty Web:
NEXT_PUBLIC_ANALYTICS_URL=https://api.scraperlabs.com.co/api/analytics/track
NEXT_PUBLIC_SITE_ID=oferty

# En Influenty Web:
NEXT_PUBLIC_ANALYTICS_URL=https://api.scraperlabs.com.co/api/analytics/track
NEXT_PUBLIC_SITE_ID=influenty

# En ScraperLabs Web:
NEXT_PUBLIC_ANALYTICS_URL=/api/analytics/track
NEXT_PUBLIC_SITE_ID=scraperlabs
```

### Paso 2: Crear el Módulo de Telemetría (`src/services/telemetry.js`)

```javascript
"use client";

function getVisitorId() {
  if (typeof window === "undefined") return "";
  let id = localStorage.getItem("sl_vid");
  if (!id) {
    id = typeof crypto !== "undefined" && crypto.randomUUID 
      ? crypto.randomUUID() 
      : "v_" + Math.random().toString(36).substring(2, 15);
    localStorage.setItem("sl_vid", id);
  }
  return id;
}

export function trackEvent(eventType = "page_view", payload = {}) {
  if (typeof window === "undefined") return;

  const url = process.env.NEXT_PUBLIC_ANALYTICS_URL || "/api/analytics/track";
  const siteId = process.env.NEXT_PUBLIC_SITE_ID || "scraperlabs";

  const body = {
    siteId,
    eventType,
    page: payload.page || window.location.pathname,
    visitorId: getVisitorId(),
    searchQuery: payload.searchQuery,
    metadata: {
      referrer: document.referrer || "",
      ...payload.metadata,
    },
  };

  try {
    // Usar sendBeacon para envío ultra-ligero y garantizado sin bloquear el hilo principal
    if (navigator.sendBeacon) {
      const blob = new Blob([JSON.stringify(body)], { type: "application/json" });
      navigator.sendBeacon(url, blob);
    } else {
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        keepalive: true,
      }).catch(() => {});
    }
  } catch {
    // Fallo silencioso para no degradar la experiencia del usuario
  }
}
```

### Paso 3: Rastreador Automático de Rutas (`src/components/common/AnalyticsTracker.jsx`)

Para rastrear todas las páginas automáticamente en Next.js App Router:

```jsx
"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { trackEvent } from "@/services/telemetry";

export default function AnalyticsTracker() {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  useEffect(() => {
    // Evitar rutas internas de administración o APIs
    if (pathname?.startsWith("/api")) return;

    trackEvent("page_view", {
      page: pathname,
      metadata: {
        query: searchParams ? searchParams.toString() : "",
      },
    });
  }, [pathname, searchParams]);

  return null;
}
```

Incluirlo en el `layout.js` raíz dentro de un `<Suspense>`:
```jsx
import { Suspense } from "react";
import AnalyticsTracker from "@/components/common/AnalyticsTracker";

export default function RootLayout({ children }) {
  return (
    <html lang="es">
      <body>
        <Suspense fallback={null}>
          <AnalyticsTracker />
        </Suspense>
        {children}
      </body>
    </html>
  );
}
```

### Paso 4: Rastrear Clics o Eventos Específicos

```jsx
import { trackEvent } from "@/services/telemetry";

// Ejemplo: Clic en Probar Demo
<button
  onClick={() => {
    trackEvent("demo_click", { page: "/demo" });
    router.push("/demo");
  }}
>
  Probar Demo en Vivo
</button>

// Ejemplo: Búsqueda realizada
<form onSubmit={(e) => {
  e.preventDefault();
  trackEvent("search", { searchQuery: query });
  ejecutarBusqueda(query);
}}>
```

---

## 5. Endpoints de Consulta para Dashboards (Protegidos)

Requieren autenticación (`Authorization: Bearer <JWT>` o `X-Api-Key: <key>`):

1. **Dashboard Mensual / Consolidado**:
   - `GET /api/analytics/dashboard?siteId=all` *(Consolida todo el ecosistema)*
   - `GET /api/analytics/dashboard?siteId=oferty&from=2026-11-01&to=2026-11-30`
   - Responde con totales del mes, gráfica de 7 días, top dominios y proveedores de scraping en `< 15ms`.

2. **Analítica Detallada Filtrada por Día**:
   - `GET /api/analytics/summary?siteId=scraperlabs&from=2026-11-29&to=2026-11-29`
   - Responde con visitantes únicos, demos, clics de conversión, páginas más visitadas y embudo de navegación.
