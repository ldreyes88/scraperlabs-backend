// src/services/S3MediaService.js
const {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand
} = require('@aws-sdk/client-s3');

const MAX_FILE_BYTES = 4 * 1024 * 1024; // 4 MB
const BOT_MEDIA_PREFIX = 'scraperlabs/bots';

const MIME_TO_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp'
};

const EXT_TO_MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp'
};

let s3ClientInstance = null;

function getS3Config() {
  const bucket = process.env.S3_MEDIA_BUCKET || 'influenty-media';
  const region = process.env.S3_MEDIA_REGION || process.env.AWS_REGION || 'us-east-1';
  const publicBaseUrl = (process.env.S3_MEDIA_PUBLIC_BASE_URL || 'https://media.influenty.com').replace(/\/$/, '');
  return { bucket, region, publicBaseUrl };
}

function getS3Client() {
  if (s3ClientInstance) return s3ClientInstance;
  const { region } = getS3Config();
  s3ClientInstance = new S3Client({ region });
  return s3ClientInstance;
}

function buildPublicUrl(key) {
  const { publicBaseUrl } = getS3Config();
  const cleanKey = String(key || '').replace(/^\/+/, '');
  return `${publicBaseUrl}/${cleanKey}`;
}

function isManagedBotAvatarUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  const { publicBaseUrl, bucket } = getS3Config();
  if (trimmed.startsWith(`${publicBaseUrl}/${BOT_MEDIA_PREFIX}/`)) return true;
  return (
    (trimmed.includes(`://${bucket}.s3.`) || trimmed.includes(`.amazonaws.com/${bucket}/`)) &&
    trimmed.includes(`/${BOT_MEDIA_PREFIX}/`)
  );
}

function extractS3KeyFromUrl(url) {
  if (!isManagedBotAvatarUrl(url)) return null;
  const trimmed = String(url).trim().split('?')[0].split('#')[0];
  const { publicBaseUrl } = getS3Config();
  if (trimmed.startsWith(`${publicBaseUrl}/`)) {
    return decodeURIComponent(trimmed.slice(publicBaseUrl.length + 1));
  }
  try {
    const parsed = new URL(trimmed);
    const key = parsed.pathname.replace(/^\/+/, '');
    return key ? decodeURIComponent(key) : null;
  } catch {
    return null;
  }
}

function sanitizeSlug(rawId) {
  return (
    String(rawId || 'bot')
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 64) || 'bot'
  );
}

function resolveMimeType(contentType, filename = '') {
  const cleanMime = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (MIME_TO_EXT[cleanMime]) {
    return cleanMime === 'image/jpg' ? 'image/jpeg' : cleanMime;
  }
  const extMatch = String(filename || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  if (extMatch && EXT_TO_MIME[extMatch[1]]) {
    return EXT_TO_MIME[extMatch[1]];
  }
  return null;
}

function parseBase64Image(fileData, providedContentType = '', filename = '') {
  if (typeof fileData !== 'string' || !fileData.trim()) {
    throw new Error('No se recibió el contenido de la imagen.');
  }

  let mime = providedContentType;
  let base64Body = fileData.trim();

  const dataUrlMatch = base64Body.match(/^data:([^;,]+);base64,(.+)$/i);
  if (dataUrlMatch) {
    mime = dataUrlMatch[1];
    base64Body = dataUrlMatch[2];
  }

  const resolvedMime = resolveMimeType(mime, filename);
  if (!resolvedMime) {
    throw new Error('Formato de imagen no soportado. Usa PNG, JPG o WEBP (recomendado PNG/JPG para WhatsApp).');
  }

  const buffer = Buffer.from(base64Body, 'base64');
  if (!buffer.length) {
    throw new Error('El archivo de imagen está vacío.');
  }
  if (buffer.length > MAX_FILE_BYTES) {
    throw new Error('La imagen excede el tamaño máximo permitido (4 MB).');
  }

  return {
    buffer,
    contentType: resolvedMime,
    ext: MIME_TO_EXT[resolvedMime]
  };
}

class S3MediaService {
  static getConfigSummary() {
    return {
      ...getS3Config(),
      botPrefix: BOT_MEDIA_PREFIX
    };
  }

  static parseBase64Image(fileData, providedContentType = '', filename = '') {
    return parseBase64Image(fileData, providedContentType, filename);
  }

  static isManagedBotAvatarUrl(url) {
    return isManagedBotAvatarUrl(url);
  }

  static async uploadBotAvatar({ botId, buffer, contentType }) {
    const ext = MIME_TO_EXT[contentType];
    if (!ext) {
      throw new Error(`Content-Type no soportado: ${contentType}`);
    }

    const { bucket } = getS3Config();
    const safeBotId = sanitizeSlug(botId);
    const key = `${BOT_MEDIA_PREFIX}/${safeBotId}-${Date.now()}.${ext}`;

    const client = getS3Client();
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: buffer,
        ContentType: contentType,
        CacheControl: 'public, max-age=31536000, immutable',
        Metadata: {
          botid: safeBotId,
          assettype: 'bot-avatar'
        }
      })
    );

    return {
      key,
      bucket,
      url: buildPublicUrl(key),
      contentType,
      size: buffer.length
    };
  }

  static async deleteBotAvatarByUrl(url) {
    const key = extractS3KeyFromUrl(url);
    if (!key || !key.startsWith(`${BOT_MEDIA_PREFIX}/`)) {
      return { deleted: false, reason: 'not_managed_bot_avatar_url' };
    }

    try {
      const { bucket } = getS3Config();
      const client = getS3Client();
      await client.send(
        new DeleteObjectCommand({
          Bucket: bucket,
          Key: key
        })
      );
      return { deleted: true, key };
    } catch (error) {
      console.warn(`[S3MediaService] No se pudo eliminar objeto S3 ${key}:`, error.message);
      return { deleted: false, key, error: error.message };
    }
  }
}

module.exports = S3MediaService;
