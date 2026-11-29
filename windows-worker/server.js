require('dotenv').config();
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const puppeteer = require('puppeteer-core');

const app = express();
const PORT = process.env.PORT || 3005;
const NODE_AUTH_TOKEN = process.env.NODE_AUTH_TOKEN || 'scraperlabs_residential_secret';

app.use(cors());
app.use(express.json({ limit: '10mb' }));

// Mutex para evitar que dos scrapes abran el mismo perfil de Chrome a la vez
let profileMutex = Promise.resolve();

// Resolver ejecutable de Chrome en Windows
function getChromeExecutablePath() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const defaultPaths = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
    'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe'
  ];
  for (const p of defaultPaths) {
    if (fs.existsSync(p)) return p;
  }
  return 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
}

// Resolver directorio de perfil
function getUserDataDir() {
  if (process.env.CHROME_USER_DATA_DIR) {
    return process.env.CHROME_USER_DATA_DIR;
  }
  return `${process.env.USERPROFILE || 'C:\\scraperlabs'}\\.scraperlabs\\chrome-profile`;
}

// Health check
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    role: 'residential-worker',
    platform: process.platform,
    timestamp: new Date().toISOString()
  });
});

// Middleware de autenticación de token
app.use((req, res, next) => {
  const token = req.headers['x-node-token'] || req.query.token;
  if (token !== NODE_AUTH_TOKEN) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Token de nodo inválido' });
  }
  next();
});

// Endpoint principal de scraping
app.post('/scrape', async (req, res) => {
  const { url, domainConfig = {} } = req.body;

  if (!url) {
    return res.status(400).json({ success: false, error: 'Campo "url" es requerido' });
  }

  console.log(`\n🌐 [Nodo Residencial] Petición recibida: ${url}`);

  const task = async () => {
    let browser = null;
    let page = null;
    try {
      const executablePath = getChromeExecutablePath();
      const userDataDir = getUserDataDir();
      const headless = process.env.HEADLESS === 'true';

      if (!fs.existsSync(userDataDir)) {
        fs.mkdirSync(userDataDir, { recursive: true });
      }

      console.log(`   Chrome Path: ${executablePath}`);
      console.log(`   Profile Dir: ${userDataDir}`);
      console.log(`   Headless: ${headless}`);

      browser = await puppeteer.launch({
        executablePath,
        userDataDir,
        headless,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-blink-features=AutomationControlled',
          '--window-size=1920,1080',
          '--no-first-run',
          '--no-default-browser-check'
        ],
        defaultViewport: { width: 1920, height: 1080 }
      });

      page = await browser.newPage();
      await page.setUserAgent(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36'
      );
      await page.setExtraHTTPHeaders({
        'Accept-Language': 'es-419,es;q=0.9,en;q=0.8'
      });

      // Evasión de WebDriver
      await page.evaluateOnNewDocument(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => false });
        window.chrome = { runtime: {} };
      });

      // Navegar a la URL
      const timeout = domainConfig.providerConfig?.timeout || 45000;
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout });

      // Espera dinámica si está configurada
      const wait = domainConfig.providerConfig?.wait || 2500;
      await new Promise((r) => setTimeout(r, wait));

      // Si hay un selector a esperar
      if (domainConfig.providerConfig?.wait_for_selector) {
        try {
          await page.waitForSelector(domainConfig.providerConfig.wait_for_selector, { timeout: 10000 });
        } catch (e) {
          console.warn(`   ⚠️ Timeout esperando selector: ${domainConfig.providerConfig.wait_for_selector}`);
        }
      }

      const html = await page.content();
      console.log(`✅ [Nodo Residencial] Scraping exitoso (${html.length} bytes)`);

      return {
        success: true,
        rawHtml: html,
        bytes: html.length
      };
    } finally {
      if (page) await page.close().catch(() => {});
      if (browser) await browser.close().catch(() => {});
    }
  };

  // Serializar con mutex para no colisionar el perfil de Chrome
  const execution = profileMutex.then(task, task);
  profileMutex = execution.catch(() => {});

  try {
    const result = await execution;
    res.json(result);
  } catch (error) {
    console.error(`❌ [Nodo Residencial] Error al scrapear ${url}:`, error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});

app.listen(PORT, () => {
  console.log(`\n======================================================`);
  console.log(`🚀 ScraperLabs Windows Residential Worker ACTIVO`);
  console.log(`📍 Puerto: ${PORT}`);
  console.log(`🛡️  Auth Token: ${NODE_AUTH_TOKEN}`);
  console.log(`📡 Esperando peticiones desde AWS / Backend...`);
  console.log(`======================================================\n`);
});
