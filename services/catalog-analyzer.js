import axios from "axios";
import * as cheerio from "cheerio";
import { XMLParser } from 'fast-xml-parser';
import { getWordstatData } from "./wordstat.js";

// Конфигурация
const CONFIG = {
  requestDelay: 1500,
  timeout: 20000,
  headers: {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Accept': 'application/xml, text/xml, */*'
  },
  maxProducts: 50,
  wordstatDelay: 3000
};

// Константы
const XML_PATHS = [
  { path: '/sitemap.xml', type: 'sitemap', priority: 70 },
  { path: '/sitemap_index.xml', type: 'sitemap_index', priority: 10 },
  { path: '/yandex-market.xml', type: 'yml', priority: 100 },
  { path: '/yml.xml', type: 'yml', priority: 100 },
  { path: '/google.xml', type: 'google_merchant', priority: 90 },
  { path: '/products.xml', type: 'products', priority: 50 },
  { path: '/rss.xml', type: 'rss', priority: 20 }
];

const STOP_WORDS = new Set(['купить', 'цена', 'руб', 'товар', 'продукт', 'заказать', 'доставка']);

// Инициализация парсера
const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true
});

/**
 * Основная функция анализа
 */
export async function analyzeViaXML(ctx, siteUrl) {
  const progress = await ctx.reply("🔍 Запускаю XML анализ...");
  
  try {
    const baseUrl = normalizeUrl(siteUrl);
    const xmlFiles = await findXMLFiles(baseUrl);
    
    if (!xmlFiles.length) {
      await updateProgress(ctx, progress.message_id, "❌ XML файлы не найдены");
      return;
    }
    
    await updateProgress(ctx, progress.message_id, `✅ Найдено ${xmlFiles.length} XML файлов`);
    
    // Сбор данных
    const { products, totalFound } = await collectProducts(xmlFiles, baseUrl, ctx, progress.message_id);
    if (!products.length) {
      await updateProgress(ctx, progress.message_id, "❌ Не удалось извлечь данные о товарах");
      return;
    }
    
    // SEO анализ
    const { analyzed: analyzedProducts, errors: analysisErrors } = await analyzeProductsSEO(products, ctx, progress.message_id);
    if (!analyzedProducts.length) {
      await updateProgress(ctx, progress.message_id, "❌ Не удалось проанализировать SEO");
      return;
    }
    
    // Проверка ключевых слов
    const keywords = extractKeywordsFromProducts(analyzedProducts);
    const wordstatResults = await checkKeywords(keywords, ctx, progress.message_id);
    
    // Формирование отчета
    await updateProgress(ctx, progress.message_id, "📝 Формирую отчет...");
    const report = generateReport(analyzedProducts, xmlFiles, wordstatResults, analysisErrors, totalFound);
    
    await ctx.api.deleteMessage(ctx.chat.id, progress.message_id);
    await ctx.reply(report, { parse_mode: 'HTML', disable_web_page_preview: true });
    
    if (analysisErrors.length > 0) {
      await ctx.reply(`⚠️ Ошибки анализа: ${analysisErrors.length}`, { parse_mode: 'HTML' });
    }
    
  } catch (error) {
    console.error('Analysis error:', error);
    await updateProgress(ctx, progress?.message_id, `❌ Ошибка: ${error.message}`);
  }
}

/**
 * Поиск XML файлов
 */
async function findXMLFiles(baseUrl) {
  const files = [];
  
  // Проверка robots.txt
  try {
    const robots = await axios.get(`${baseUrl}/robots.txt`, { timeout: 5000 });
    const sitemaps = robots.data.match(/Sitemap:\s*(.+)/gi) || [];
    sitemaps.forEach(match => {
      files.push({ url: match.replace(/Sitemap:\s*/i, '').trim(), type: 'sitemap', priority: 60 });
    });
  } catch {/* ignore */}
  
  // Проверка стандартных путей
  const checks = XML_PATHS.map(async ({ path, type, priority }) => {
    try {
      const url = baseUrl + path;
      const res = await axios.head(url, { timeout: 3000 });
      if (res.status === 200) return { url, type, priority };
    } catch {
      try {
        const res = await axios.get(url, { timeout: 3000, validateStatus: () => true });
        if (res.status === 200 && res.headers['content-type']?.includes('xml')) {
          return { url, type, priority };
        }
      } catch {/* ignore */}
    }
    return null;
  });
  
  const results = await Promise.all(checks);
  results.filter(Boolean).forEach(file => files.push(file));
  
  // Удаление дубликатов и сортировка
  return [...new Map(files.map(f => [f.url, f])).values()]
    .sort((a, b) => b.priority - a.priority);
}

/**
 * Сбор товаров из XML файлов
 */
async function collectProducts(xmlFiles, baseUrl, ctx, progressId) {
  let allProducts = [];
  let totalFound = 0;
  
  for (const file of xmlFiles) {
    await updateProgress(ctx, progressId, `📊 Анализ ${file.type}: ${file.url}`);
    
    const products = await parseXMLFile(file.url, file.type, baseUrl);
    totalFound += products.length;
    
    products.forEach(p => {
      p.source = file.type;
      p.sourceUrl = file.url;
    });
    
    allProducts.push(...products);
    if (allProducts.length >= CONFIG.maxProducts) {
      allProducts = allProducts.slice(0, CONFIG.maxProducts);
      break;
    }
    
    await delay(1000);
  }
  
  return { products: allProducts, totalFound };
}

/**
 * Парсинг XML файла
 */
async function parseXMLFile(url, type, baseUrl) {
  try {
    const res = await axios.get(url, { 
      timeout: 10000, 
      headers: CONFIG.headers,
      responseType: 'text' 
    });
    
    const $ = cheerio.load(res.data, { xmlMode: true });
    
    switch (type) {
      case 'sitemap':
      case 'sitemap_index':
        return parseSitemap($, baseUrl);
      case 'yml':
        return parseYML($, baseUrl);
      case 'google_merchant':
        return parseGoogleMerchant($, baseUrl);
      case 'rss':
        return parseRSS($, baseUrl);
      default:
        return parseGenericXML($, baseUrl);
    }
  } catch (error) {
    console.error(`Error parsing ${url}:`, error.message);
    return [];
  }
}

/**
 * Парсеры для разных типов XML
 */
function parseSitemap($, baseUrl) {
  const products = [];
  $('url loc').each((_, elem) => {
    const url = $(elem).text().trim();
    if (url && isProductUrl(url)) {
      products.push({
        url,
        name: extractNameFromUrl(url),
        type: 'product'
      });
    }
  });
  return products;
}

function parseYML($, baseUrl) {
  const products = [];
  $('offer').each((_, elem) => {
    const $offer = $(elem);
    const id = $offer.attr('id');
    const url = $offer.find('url').text().trim() || `${baseUrl}/product/${id}`;
    const name = $offer.find('name').text().trim() || $offer.find('model').text().trim() || `Товар ${id}`;
    
    products.push({
      id,
      url,
      name,
      price: $offer.find('price').text().trim(),
      type: 'product_yml'
    });
  });
  return products;
}

function parseGoogleMerchant($, baseUrl) {
  const products = [];
  $('item').each((_, elem) => {
    const $item = $(elem);
    const link = $item.find('link').text().trim();
    if (link) {
      products.push({
        url: link,
        name: $item.find('title').text().trim() || extractNameFromUrl(link),
        type: 'product_google'
      });
    }
  });
  return products;
}

function parseRSS($, baseUrl) {
  const products = [];
  $('item').each((_, elem) => {
    const $item = $(elem);
    const link = $item.find('link').text().trim();
    if (link && isProductUrl(link)) {
      products.push({
        url: link,
        name: $item.find('title').text().trim() || extractNameFromUrl(link),
        type: 'product_rss'
      });
    }
  });
  return products;
}

function parseGenericXML($, baseUrl) {
  const products = [];
  const patterns = ['product url', 'item link', 'offer url'];
  
  for (const pattern of patterns) {
    $(pattern).each((_, elem) => {
      const url = $(elem).text().trim();
      if (url && isProductUrl(url)) {
        products.push({
          url,
          name: $(elem).parent().find('name, title').text().trim() || extractNameFromUrl(url),
          type: 'product_generic'
        });
      }
    });
    if (products.length) break;
  }
  return products;
}

/**
 * SEO анализ товаров
 */
async function analyzeProductsSEO(products, ctx, progressId) {
  const analyzed = [];
  const errors = [];
  const limit = Math.min(products.length, 10);
  
  for (let i = 0; i < limit; i++) {
    const product = products[i];
    await updateProgress(ctx, progressId, `🔍 Товар ${i + 1}/${limit}: ${product.name?.substring(0, 50)}...`);
    
    try {
      const seoData = await analyzeProductSEO(product.url);
      if (seoData) {
        analyzed.push({
          ...product,
          ...seoData,
          seoScore: calculateSEOScore(seoData.title, seoData.metaDescription, seoData.h1)
        });
      }
    } catch (error) {
      errors.push({ product: product.name || product.url, error: error.message });
    }
    
    await delay(CONFIG.requestDelay);
  }
  
  return { analyzed, errors };
}

/**
 * Анализ SEO одной страницы
 */
async function analyzeProductSEO(url) {
  try {
    const res = await axios.get(url, { 
      timeout: CONFIG.timeout, 
      headers: CONFIG.headers,
      validateStatus: () => true 
    });
    
    if (res.status !== 200) return null;
    
    const $ = cheerio.load(res.data);
    const title = $('title').text().trim() || '';
    const metaDescription = $('meta[name="description"]').attr('content') || '';
    const metaKeywords = $('meta[name="keywords"]').attr('content') || '';
    const h1 = $('h1').first().text().trim() || '';
    const canonical = $('link[rel="canonical"]').attr('href') || '';
    
    // Сбор дополнительных данных
    const breadcrumbs = [];
    $('.breadcrumb a, .breadcrumbs a').each((_, el) => {
      const text = $(el).text().trim();
      if (text && !['Главная', 'Home'].includes(text)) breadcrumbs.push(text);
    });
    
    return {
      url, title, metaDescription, metaKeywords, h1, canonical,
      breadcrumbs,
      price: $('[itemprop="price"]').attr('content') || $('.price').text().trim() || '',
      sku: $('[itemprop="sku"]').text().trim() || $('.sku').text().trim() || ''
    };
  } catch (error) {
    console.error(`SEO error for ${url}:`, error.message);
    return null;
  }
}

/**
 * Извлечение ключевых слов
 */
function extractKeywordsFromProducts(products) {
  const keywordMap = new Map();
  
  products.forEach(p => {
    // Из мета-ключевых слов
    if (p.metaKeywords) {
      p.metaKeywords.split(/[,;]/)
        .map(k => k.trim().toLowerCase())
        .filter(k => k.length > 2)
        .forEach(k => keywordMap.set(k, (keywordMap.get(k) || 0) + 3));
    }
    
    // Из заголовка и названия
    [p.title, p.name, p.h1].forEach(text => {
      if (text) extractMeaningfulWords(text).forEach(word => {
        keywordMap.set(word, (keywordMap.get(word) || 0) + 2);
      });
    });
    
    // Из хлебных крошек
    if (p.breadcrumbs) {
      p.breadcrumbs.forEach(crumb => {
        extractMeaningfulWords(crumb).forEach(word => {
          keywordMap.set(word, (keywordMap.get(word) || 0) + 1);
        });
      });
    }
  });
  
  // Сортировка и фильтрация
  return Array.from(keywordMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([keyword]) => keyword)
    .filter(k => !STOP_WORDS.has(k) && k.split(' ').length <= 4 && k.length >= 3 && k.length <= 50)
    .slice(0, 10);
}

/**
 * Проверка ключевых слов в Wordstat
 */
async function checkKeywords(keywords, ctx, progressId) {
  const results = [];
  
  for (let i = 0; i < keywords.length; i++) {
    const keyword = keywords[i];
    await updateProgress(ctx, progressId, `📊 Wordstat ${i + 1}/${keywords.length}: "${keyword}"`);
    
    try {
      const result = await getWordstatData(keyword, { numPhrases: 1 });
      results.push({
        keyword,
        success: result.success,
        shows: result.success ? result.data.totalShows || 0 : 0,
        error: result.error
      });
    } catch (error) {
      results.push({ keyword, success: false, shows: 0, error: error.message });
    }
    
    await delay(CONFIG.wordstatDelay);
  }
  
  return results;
}

/**
 * Генерация отчета
 */
function generateReport(products, xmlFiles, wordstatResults, errors, totalFound) {
  const stats = calculateStats(products);
  const topProducts = [...products].sort((a, b) => b.seoScore - a.seoScore).slice(0, 3);
  const successfulKeywords = wordstatResults.filter(r => r.success && r.shows > 0).sort((a, b) => b.shows - a.shows);
  
  let report = `<b>📊 XML АНАЛИЗ ТОВАРОВ</b>\n`;
  report += `Дата: ${new Date().toLocaleString('ru-RU')}\n═`.repeat(20) + `\n\n`;
  
  report += `<b>📂 НАЙДЕННЫЕ XML ФАЙЛЫ (${xmlFiles.length}):</b>\n`;
  xmlFiles.forEach((f, i) => report += `${i + 1}. ${f.type}: ${f.url}\n`);
  
  report += `\n<b>📈 СТАТИСТИКА:</b>\n`;
  report += `• Всего товаров: ${totalFound}\n`;
  report += `• Проанализировано: ${products.length}\n`;
  report += `• Ошибок анализа: ${errors.length}\n\n`;
  
  report += `<b>📊 SEO КАЧЕСТВО:</b>\n`;
  report += `• Заголовки: ${stats.goodTitles}/${products.length} (${stats.titlePercent}%)\n`;
  report += `• Описания: ${stats.goodDescriptions}/${products.length} (${stats.descPercent}%)\n`;
  report += `• H1: ${stats.hasH1}/${products.length} (${stats.h1Percent}%)\n\n`;
  
  if (topProducts.length) {
    report += `<b>🏆 ТОП-3 ПО SEO:</b>\n`;
    topProducts.forEach((p, i) => {
      report += `${i + 1}. ${p.name?.substring(0, 60)}${p.name?.length > 60 ? '...' : ''}\n`;
      report += `   📊 ${p.seoScore}/100 | ${p.source}\n`;
    });
  }
  
  if (successfulKeywords.length) {
    report += `\n<b>🔍 КЛЮЧЕВЫЕ СЛОВА:</b>\n`;
    successfulKeywords.forEach((r, i) => {
      const freq = r.shows < 100 ? '🟡' : r.shows < 1000 ? '🟠' : '🟢';
      report += `${i + 1}. "${r.keyword}" - ${r.shows.toLocaleString()}/мес ${freq}\n`;
    });
  }
  
  report += `\n<b>💡 РЕКОМЕНДАЦИИ:</b>\n`;
  if (stats.titlePercent < 80) report += `• Оптимизируйте заголовки (30-70 символов)\n`;
  if (stats.descPercent < 80) report += `• Добавьте мета-описания (70-160 символов)\n`;
  if (errors.length) report += `• Исправьте ошибки доступа к ${errors.length} товарам\n`;
  if (successfulKeywords.length) report += `• Используйте ВЧ-ключи в контенте\n`;
  
  return report;
}

/**
 * Вспомогательные функции
 */
function normalizeUrl(url) {
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  const urlObj = new URL(url);
  return `${urlObj.protocol}//${urlObj.hostname}`;
}

function isProductUrl(url) {
  const lower = url.toLowerCase();
  const exclude = ['/category/', '/catalog/', '/search', '.jpg', '.png', '.pdf', '/cart'];
  if (exclude.some(p => lower.includes(p))) return false;
  
  const patterns = ['/product/', '/item/', '/goods/', 'product_id=', 'item_id=', '/p-', 'id_product='];
  return patterns.some(p => lower.includes(p)) || /\d{5,}/.test(url);
}

function extractNameFromUrl(url) {
  try {
    const path = new URL(url).pathname.split('/').pop() || '';
    return path
      .replace(/\.[^/.]+$/, '')
      .replace(/[_-]/g, ' ')
      .replace(/\d+$/, '')
      .trim() || 'Без названия';
  } catch {
    return 'Без названия';
  }
}

function extractMeaningfulWords(text) {
  return text.toLowerCase()
    .replace(/[^\w\sа-яё]/g, ' ')
    .split(/\s+/)
    .filter(word => word.length > 2 && !STOP_WORDS.has(word) && !/^\d+$/.test(word));
}

function calculateSEOScore(title, description, h1) {
  let score = 0;
  if (title && title.length >= 30 && title.length <= 70) score += 40;
  else if (title) score += 20;
  if (description && description.length >= 70 && description.length <= 160) score += 30;
  else if (description) score += 15;
  if (h1 && h1.length > 0) score += 30;
  return score;
}

function calculateStats(products) {
  const goodTitles = products.filter(p => p.title && p.title.length >= 30 && p.title.length <= 70).length;
  const goodDescriptions = products.filter(p => p.metaDescription && p.metaDescription.length >= 70 && p.metaDescription.length <= 160).length;
  const hasH1 = products.filter(p => p.h1 && p.h1.length > 0).length;
  
  return {
    goodTitles,
    goodDescriptions,
    hasH1,
    titlePercent: Math.round(goodTitles / products.length * 100),
    descPercent: Math.round(goodDescriptions / products.length * 100),
    h1Percent: Math.round(hasH1 / products.length * 100)
  };
}

async function updateProgress(ctx, messageId, text) {
  try {
    await ctx.api.editMessageText(ctx.chat.id, messageId, text);
  } catch (error) {
    console.error('Progress update error:', error);
  }
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Экспорт
export default { analyzeViaXML };