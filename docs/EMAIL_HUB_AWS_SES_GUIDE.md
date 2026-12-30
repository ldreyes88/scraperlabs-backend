# Guía de Configuración AWS SES — Email Hub Multi-Marca (Oferty, Influenty, ScraperLabs, AgentyLabs)

Esta guía cubre los pasos exactos en la consola de AWS y tu proveedor DNS (Cloudflare, Route 53, GoDaddy, Namecheap) para lograr **máxima entregabilidad (Inbox, no Spam)** con un costo de **~$0.10 USD por cada 1,000 correos**.

---

## 1. Crear Identidades de Subdominio en AWS SES (`us-east-1`)

Usar subdominios dedicados (`mail.*`) protege la reputación de tus dominios raíz (donde usas correos corporativos).

En **AWS Console → Amazon SES → Identities → Create identity**:
Repite para las 4 marcas:
1. `mail.oferty.com.co`
2. `mail.influenty.com`
3. `mail.scraperlabs.com.co`
4. `mail.agentylabs.com.co`

Opciones recomendadas al crear cada identidad:
- **Identity type:** Domain
- **Use a custom MAIL FROM domain:** Activado → `bounce.mail.oferty.com.co` (y equivalente para Influenty y ScraperLabs)
- **Behavior on MX failure:** `Use default MAIL FROM domain`
- **Easy DKIM:** Activado → `RSA_2048_BIT` → `Publish DNS records to Route53` (si usas Route 53) o copia los registros manualmente.

---

## 2. Registros DNS Obligatorios (por cada marca)

Ejemplo para **Oferty** (`mail.oferty.com.co`):

| Tipo | Host / Nombre | Valor | Propósito |
| :--- | :--- | :--- | :--- |
| `CNAME` (x3) | `<token1>._domainkey.mail.oferty.com.co` | `<token1>.dkim.amazonses.com` | **DKIM** (firma criptográfica) |
| `MX` | `bounce.mail.oferty.com.co` | `10 feedback-smtp.us-east-1.amazonses.com` | **Custom MAIL FROM** (quita "vía amazonses.com") |
| `TXT` | `bounce.mail.oferty.com.co` | `v=spf1 include:amazonses.com ~all` | **SPF** |
| `TXT` | `_dmarc.mail.oferty.com.co` | `v=DMARC1; p=quarantine; rua=mailto:dmarc@oferty.com.co; pct=100` | **DMARC** (exigido por Gmail y Yahoo) |

> **Nota para Cloudflare:** Todos los `CNAME` de DKIM deben estar en modo **DNS only (nube gris)**, nunca proxied (nube naranja).

Repite la misma tabla cambiando el dominio para `mail.influenty.com`, `mail.scraperlabs.com.co` y `mail.agentylabs.com.co`.

Ejemplo exacto para **AgentyLabs** (`mail.agentylabs.com.co` en Route 53):

| Tipo | Host / Nombre | Valor | Propósito |
| :--- | :--- | :--- | :--- |
| `CNAME` (x3) | `<token1..3>._domainkey.mail.agentylabs.com.co` | `<token1..3>.dkim.amazonses.com` | **DKIM** (Route 53 lo puede publicar automático desde SES) |
| `MX` | `bounce.mail.agentylabs.com.co` | `10 feedback-smtp.us-east-1.amazonses.com` | **Custom MAIL FROM** |
| `TXT` | `bounce.mail.agentylabs.com.co` | `v=spf1 include:amazonses.com ~all` | **SPF** |
| `TXT` | `_dmarc.mail.agentylabs.com.co` | `v=DMARC1; p=quarantine; rua=mailto:dmarc@agentylabs.com.co; pct=100` | **DMARC** |

---

## 3. Aislamiento por Marca: Configuration Sets + SNS Webhook de Rebotes

Para que un rebote en una marca nunca dañe la reputación de tu cuenta AWS SES:

1. En **AWS SES → Configuration sets → Create configuration set**, crea 4 sets:
   - `oferty-transactional`
   - `influenty-transactional`
   - `scraperlabs-transactional`
   - `agentylabs-transactional`
2. En **AWS SNS → Topics → Create topic**:
   - Tipo: **Standard**, nombre: `scraperlabs-ses-events`.
   - Crea una suscripción **HTTPS** apuntando a:
     `https://<TU_DOMINIO_API_SCRAPERLABS>/api/emails/webhooks/ses`
   - Nuestro endpoint **auto-confirma** la suscripción SNS automáticamente al recibir el evento `SubscriptionConfirmation`.
3. Dentro de cada **Configuration set → Event destinations → Add destination**:
   - Marca **Hard bounces** (`Bounces`) y **Complaints**.
   - Destino: el tópico SNS `scraperlabs-ses-events`.
4. Configura en tus variables de entorno (`.env` / GitHub Secrets):
   ```env
   DEFAULT_EMAIL_PROVIDER=ses
   SES_REGION=us-east-1
   OFERTY_EMAIL_FROM=alertas@mail.oferty.com.co
   INFLUENTY_EMAIL_FROM=hola@mail.influenty.com
   SCRAPERLABS_EMAIL_FROM=notificaciones@mail.scraperlabs.com.co
   AGENTYLABS_EMAIL_FROM=notificaciones@mail.agentylabs.com.co
   AGENTYLABS_EMAIL_REPLY_TO=contacto@agentylabs.com.co
   SES_CONFIG_SET_OFERTY=oferty-transactional
   SES_CONFIG_SET_INFLUENTY=influenty-transactional
   SES_CONFIG_SET_SCRAPERLABS=scraperlabs-transactional
   SES_CONFIG_SET_AGENTYLABS=agentylabs-transactional
   ```

---

## 4. Texto Listo para Solicitar Salida del Sandbox de AWS SES

En **AWS SES → Account dashboard → Request production access**:
- **Mail type:** `Transactional`
- **Website URL:** `https://oferty.com.co`
- **Use case description (copiar y pegar en inglés — AWS aprueba más rápido):**

> We operate three SaaS platforms hosted on AWS (Oferty, Influenty, and ScraperLabs) that send strictly opt-in transactional emails and user-requested alerts:
> 1. Oferty (https://oferty.com.co): Price-drop alerts exclusively for products that registered users explicitly follow, plus account verification and security emails.
> 2. Influenty (https://influenty.com): Campaign invitations and status updates for registered content creators who opted in on our platform.
> 3. ScraperLabs (https://scraperlabs.com.co): Operational system alerts, lead notifications, and pipeline status updates for our workspace administrators.
>
> Deliverability & Compliance practices already implemented:
> - Dedicated sending subdomains with Easy DKIM (2048-bit), Custom MAIL FROM, SPF, and DMARC configured.
> - Separate SES Configuration Sets per brand to isolate reputation and track metrics.
> - Automated bounce and complaint handling via Amazon SNS connected to our backend webhook (/api/emails/webhooks/ses), which immediately adds permanent bounces and complaints to our DynamoDB suppression table (ScraperLab-EmailSuppression) checked before every send.
> - One-click List-Unsubscribe and List-Unsubscribe-Post headers included in all alert emails.
> - Rate-limited batch dispatching to stay well within SES quotas.
>
> Expected initial volume: 5,000–30,000 emails/month, scaling gradually with verified user growth.
