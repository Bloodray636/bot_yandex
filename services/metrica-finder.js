import axios from "axios";
import * as cheerio from "cheerio";

const PROXY_SERVERS = ['', 'https://api.codetabs.com/v1/proxy?quest=', 'https://corsproxy.io/?'];
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
};

const METRICA_PATTERNS = [
  // Основные паттерны для ym вызовов
  /ym\s*\(\s*(\d+)\s*,\s*"init"/,
  /ym\s*\(\s*['"]?(\d+)['"]?\s*,/,
  /ym\s*\((\d+),/,
  
  // Паттерны для минифицированного кода (как в вашем примере)
  /ym\((\d+),"[^"]*",\{[^}]*\}\)/,
  /ym\((\d+),"[^"]*",\{[^}]*\}\)/,
  
  // Паттерны с загрузчиком метрики
  /metrika\/tag\.js[^]*?ym\s*\(\s*(\d+)\s*,/,
  /\(function\([^)]+\)\{[^}]+\}[^)]+\)[^]*?ym\s*\(\s*(\d+)\s*,/,
  /metrika\/tag\.js","ym"\)\)?;?\s*ym\s*\(\s*(\d+)\s*,/,
  /}\)\(window,document,"script","https:\/\/mc\.yandex\.ru\/metrika\/tag\.js","ym"\)\)?;?\s*ym\s*\(\s*(\d+)\s*,/,
  
  // Альтернативные форматы
  /Ya\.Metrika[^}]*id\s*:\s*(\d+)/,
  /yandex_metrika[^}]*id\s*:\s*'?(\d+)'?/,
  /window\.(?:mainMetrikaId|(?:ym|metrika|yandex)[A-Za-z]*Id)\s*=\s*['"]?(\d+)['"]?/,

  /ym\s*\(\s*["']?(\d+)/,
  /window\.ym\s*=\s*(\d+)/, 
];

export async function findYandexMetrica(url) {
  let lastError = null;
  
  for (const proxy of PROXY_SERVERS) {
    try {
      const targetUrl = proxy + (proxy ? encodeURIComponent(url) : url);
      const response = await axios.get(targetUrl, { timeout: 15000, headers: HEADERS });
      const $ = cheerio.load(response.data);
      const result = analyzePage($);
      
      return { ...result, usedProxy: proxy || 'direct' };
    } catch (error) {
      lastError = error;
    }
  }

  return { 
    found: false, 
    error: lastError?.message || 'All connection attempts failed',
    position: null,
    ecommerce: null
  };
}

function analyzePage($) {
  const html = $.html();
  let counterId = null;
  let position = null;

  // 1. Поиск в script src
  const srcMatch = $('script[src*="mc.yandex.ru"]').attr('src')?.match(/(?:metrika\/(?:watch|tag)\.js\?id=|watch\/)(\d+)/);
  if (srcMatch) {
    counterId = srcMatch[1];
    position = calculateElementPosition(html, $('script[src*="mc.yandex.ru"]'));
  }

  // 2. Поиск в inline scripts
  if (!counterId) {
    $('script').each((i, script) => {
      if (counterId) return false;
      
      const content = $(script).html() || '';
      if (!content) return;

      counterId = findCounterInContent(content);
      if (counterId) {
        position = calculateElementPosition(html, $(script));
        return false;
      }
    });
  }

  // 3. Поиск в noscript
  if (!counterId) {
    const noscriptMatch = $('noscript').html()?.match(/mc\.yandex\.ru\/watch\/(\d+)/);
    if (noscriptMatch) {
      counterId = noscriptMatch[1];
      position = calculateElementPosition(html, $('noscript'));
    }
  }

  // 4. НОВОЕ: Поиск в атрибутах HTML-элементов (onclick, onload и т.д.)
  if (!counterId) {
    $('*[onclick]').each((i, element) => {
      if (counterId) return false;
      
      const onclickAttr = $(element).attr('onclick');
      if (onclickAttr) {
        counterId = findCounterInContent(onclickAttr);
        if (counterId) {
          position = calculateElementPosition(html, $(element));
          return false;
        }
      }
    });
  }

  // 5. Поиск по всему HTML как последняя попытка
  if (!counterId) {
    counterId = findCounterInContent(html);
    if (counterId) {
      position = 'неизвестно';
    }
  }

  const ecommerceData = counterId ? analyzeEcommerce($, counterId) : null;

  return {
    found: !!counterId,
    counterId,
    position: position || 'неизвестно',
    ecommerce: ecommerceData || { enabled: false, type: null, dataLayer: false, details: 'Ecommerce не настроен' }
  };
}

function findCounterInContent(content) {
  // Ищем только ym(ID, "init", {...})
  const initMatch = content.match(/ym\s*\(\s*(\d+)\s*,\s*["']init["']/);
  if (initMatch) return initMatch[1];

  // Ищем ID только если есть загрузчик tag.js
  if (content.includes("mc.yandex.ru/metrika/tag.js")) {
    const loaderMatch = content.match(/ym\s*\(\s*(\d+)\s*,/);
    if (loaderMatch) return loaderMatch[1];
  }

  // Ищем Ya.Metrika с инициализацией
  const yaMatch = content.match(/Ya\.Metrika.*?id\s*:\s*(\d+)/s);
  if (yaMatch) return yaMatch[1];

  return null; // <- ключевой момент: цели сами по себе НЕ считаем метрикой
}

function analyzeEcommerce($, counterId) {
  const ecommercePatterns = [
    new RegExp(`ym\\s*\\(\\s*${counterId}\\s*,\\s*"init"\\s*,\\s*{[^}]*ecommerce[^}]*}`, 'i'),
    new RegExp(`ym\\s*\\(\\s*${counterId}\\s*,\\s*"init"\\s*,\\s*{[^}]*"ecommerce"[^}]*}`, 'i'),
    /ecommerce\s*:\s*["']?dataLayer["']?/i,
    /ecommerce\s*:\s*["']?true["']?/i,
    /ecommerce\s*:\s*["']?\w+["']?/i,
    /window\.dataLayer\s*=/,
    /dataLayer\s*\.push/,
    /ecommerce\./,
    new RegExp(`ym\\s*\\(\\s*${counterId}\\s*,\\s*"ecommerce"`, 'i'),
    /ym\s*\(\s*\d+\s*,\s*"ecommerce"/i,
    /"ecommerce":[^{]*{/,
    /ecommerce:\s*{/,
  ];

  let ecommerceFound = false;
  let ecommerceType = null;
  let dataLayerFound = false;

  $('script').each((i, script) => {
    if (ecommerceFound) return false;
    
    const content = $(script).html() || '';
    if (!content) return;

    for (const pattern of ecommercePatterns) {
      if (pattern.test(content)) {
        ecommerceFound = true;
        ecommerceType = content.includes('dataLayer') ? 'dataLayer' : 
                       content.includes('ecommerce:') ? 'standard' : 
                       content.includes('"ecommerce"') ? 'ym_ecommerce' : null;
        break;
      }
    }

    if (content.includes('dataLayer') && (content.includes('push') || content.includes('='))) {
      dataLayerFound = true;
    }
  });

  const details = [];
  if (ecommerceFound) {
    if (ecommerceType === 'dataLayer') details.push('Настроен через dataLayer');
    else if (ecommerceType === 'standard') details.push('Стандартная настройка ecommerce');
    else if (ecommerceType === 'ym_ecommerce') details.push('Используется метод ym ecommerce');
    if (dataLayerFound) details.push('Обнаружен dataLayer');
  }

  return {
    enabled: ecommerceFound,
    type: ecommerceType,
    dataLayer: dataLayerFound,
    details: ecommerceFound ? details.join(', ') : 'Ecommerce не настроен'
  };
}

function calculateElementPosition(html, element) {
  try {
    const elementHtml = element.toString();
    const elementIndex = html.indexOf(elementHtml);
    const relativePosition = elementIndex / html.length;
    return relativePosition < 0.33 ? 'начало' : relativePosition < 0.66 ? 'середина' : 'конец';
  } catch {
    return 'неизвестно';
  }
}