# ScraperLabs Windows Residential Worker 🌐

Micro-servicio worker para convertir tu PC Windows conectado a **Red Móvil 4G/5G** en un nodo residencial de scraping para saltar retos anti-bot complejos (MercadoLibre, Amazon, Falabella).

---

## 🚀 Pasos para Iniciar en tu PC Windows

### Paso 1: Conectar a Datos Móviles (Zona Wi-Fi o USB)
1. Conecta tu celular por cable USB al PC (o crea una Zona Wi-Fi).
2. En tu celular activa **Zona Wi-Fi / Conexión compartida**.
3. Verifica en el PC Windows que estás navegando con la IP del operador celular (no la IP de la casa/trabajo).

---

### Paso 2: Iniciar el Worker
1. Abre la carpeta `windows-worker` en tu PC Windows.
2. Haz doble clic en el archivo:
   ```cmd
   start.bat
   ```
   *(Instalará dependencias automáticamente y levantará el servidor en el puerto `3005`).*

---

### Paso 3: Conexión con AWS / Backend

#### Opción A: En Desarrollo Local (Misma red o misma máquina)
En el archivo `.env` de `scraperlabs-backend`:
```env
RESIDENTIAL_NODE_URL=http://localhost:3005
RESIDENTIAL_NODE_TOKEN=scraperlabs_residential_secret
```

#### Opción B: Conexión hacia Producción (AWS Lambda -> Tu PC Windows)
Para que AWS en la nube se comunique con tu PC sin necesidad de abrir puertos en tu router:

1. Descarga **Cloudflare Tunnel (cloudflared)** en Windows:
   - Descarga el archivo `cloudflared-windows-amd64.exe` desde [Cloudflare](https://github.com/cloudflare/cloudflared/releases).
2. Ejecuta en tu terminal de Windows:
   ```cmd
   cloudflared.exe tunnel --url http://localhost:3005
   ```
3. Cloudflare te dará una URL pública HTTPS gratuita al instante, por ejemplo:
   ```text
   https://xyz-random-subdomain.trycloudflare.com
   ```
4. Configura esa URL en las variables de entorno de AWS Lambda (o en el proveedor de ScraperLabs en DynamoDB):
   ```env
   RESIDENTIAL_NODE_URL=https://xyz-random-subdomain.trycloudflare.com
   ```

---

## 🎯 Asignar Dominios al Nodo Residencial
En el panel de administración (`localhost:3001/admin/domains` o DynamoDB):
- Para **`mercadolibre.com.co`** o **`amazon.com`**, cambia el proveedor a:
  ```json
  "providerId": "residential-node"
  ```
- Todos los demás dominios (`exito.com`, `falabella.com.co`, `alkosto.com`, etc.) seguirán procesándose de forma normal en AWS Lambda.
