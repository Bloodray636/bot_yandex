import axios from "axios";
import * as cheerio from "cheerio";

const REQUIRED_FIELDS = {
    'Product': ['name', 'description', 'image'],
    'Organization': ['name', 'url', 'logo'],
    'LocalBusiness': ['name', 'address', 'telephone'],
    'Article': ['headline', 'datePublished', 'author'],
    'BreadcrumbList': ['itemListElement']
};

const QUALITY_CONFIG = {
    labels: {
        'strict': '✅ СТРОГАЯ',
        'moderate': '⚠️ УМЕРЕННАЯ', 
        'weak': '❌ СЛАБАЯ'
    },
    recommendations: {
        'strict': 'Отлично! Объявления будут создаваться корректно',
        'moderate': 'Требует доработки. Возможны проблемы с отображением',
        'weak': 'Критически! Необходимо добавить микроразметку'
    }
};

const ESSENTIAL_OG_TAGS = ['og:title', 'og:description', 'og:image'];

export async function analyzerStructuredData(url) {
    try {
        const response = await axios.get(url, {
            timeout: 10000,
            headers: { 'User-Agent': 'Mozilla/5.0 (compatible; StructuredData-Checker/1.0)' }
        });

        const $ = cheerio.load(response.data);
        const [jsonLd, microdata, openGraph] = await Promise.all([
            analyzeJsonLd($),
            analyzeMicrodata($),
            analyzeOpenGraph($)
        ]);

        return {
            url,
            jsonLd,
            microdata,
            openGraph,
            markupQuality: determineMarkupQuality(jsonLd, microdata, openGraph),
            errors: []
        };
        
    } catch (error) {
        return createErrorResponse(url, error.message);
    }
}

function analyzeJsonLd($) {
    const results = [];
    $('script[type="application/ld+json"]').each((i, element) => {
        try {
            results.push(validateJsonLd(JSON.parse($(element).html())));
        } catch (e) {
            console.warn('JSON-LD parse error:', e.message);
        }
    });
    return results;
}

function validateJsonLd(data) {
    const type = Array.isArray(data['@type']) ? data['@type'][0] : data['@type'];
    if (!type) return { data, type: null, isValid: false, completeness: 0, missingFields: [] };

    const required = REQUIRED_FIELDS[type];
    if (!required) return { data, type, isValid: true, completeness: 100, missingFields: [] };

    const missingFields = required.filter(field => !data[field]);
    const completeness = Math.round(((required.length - missingFields.length) / required.length) * 100);
    
    return { data, type, isValid: completeness >= 60, completeness, missingFields };
}

function analyzeMicrodata($) {
    let hasValidItems = false;
    const items = $('[itemscope]').map((i, element) => {
        const itemType = $(element).attr('itemtype');
        const properties = {};
        
        $(element).find('[itemprop]').each((j, propElement) => {
            const propName = $(propElement).attr('itemprop');
            properties[propName] = $(propElement).attr('content') || $(propElement).text().trim();
        });

        const typeName = itemType?.split('/').pop();
        const isValid = typeName && REQUIRED_FIELDS[typeName]?.some(field => properties[field]);
        if (isValid) hasValidItems = true;

        return { type: itemType, properties, isValid };
    }).get();

    return { found: items.length > 0, items, hasValidItems };
}

function analyzeOpenGraph($) {
    return $('meta[property^="og:"]').map((i, element) => ({
        property: $(element).attr('property'),
        content: $(element).attr('content')
    })).get();
}

function determineMarkupQuality(jsonLd, microdata, openGraph) {
    const ogScore = ESSENTIAL_OG_TAGS.filter(tag => 
        openGraph.some(og => og.property === tag && og.content)
    ).length / ESSENTIAL_OG_TAGS.length;

    const jsonLdScore = jsonLd.length > 0 
        ? jsonLd.reduce((sum, item) => sum + (item.isValid ? 0.5 : 0) + (item.completeness / 100) * 0.5, 0) / jsonLd.length
        : 0;

    const microdataScore = microdata.found ? (microdata.hasValidItems ? 0.7 : 0.3) : 0;
    const totalScore = jsonLdScore * 0.5 + microdataScore * 0.3 + ogScore * 0.2;

    return totalScore >= 0.7 ? 'strict' : totalScore >= 0.4 ? 'moderate' : 'weak';
}

export function formatMicrodataForBot(analysis) {
    const { jsonLd, microdata, markupQuality, url } = analysis;
    const hasProduct = jsonLd.some(item => item.type === 'Product');
    const hasOrganization = jsonLd.some(item => item.type === 'Organization');
    const hasContact = microdata.items.some(item => 
        item.properties.telephone || item.properties.email
    );

    let message = `*Анализ микроразметки:* ${url}\n\n` +
                 `*Качество разметки:* ${QUALITY_CONFIG.labels[markupQuality]}\n` +
                 `*Рекомендация для РК:* ${QUALITY_CONFIG.recommendations[markupQuality]}\n\n` +
                 `*JSON-LD:* ${jsonLd.length} блоков\n` +
                 `*Microdata:* ${microdata.found ? 'Есть' : 'Нет'}\n` +
                 `*Open Graph:* ${analysis.openGraph.length} тегов\n\n` +
                 `*Детали для рекламных кампаний:*\n` +
                 `${hasProduct ? '✅' : '❌'} Товарная разметка\n` +
                 `${hasOrganization ? '✅' : '⚠️'} Организация\n` +
                 `${hasContact ? '✅' : '⚠️'} Контакты\n\n`;

    if (jsonLd.length > 0) {
        message += `*Типы данных:*\n` +
                  jsonLd.map((item, index) => `${index + 1}. ${item.type || 'Не указан'}`).join('\n');
    }

    return message;
}

function createErrorResponse(url, error) {
    return {
        url,
        jsonLd: [],
        microdata: { found: false, items: [] },
        openGraph: [],
        errors: [`Ошибка загрузки: ${error}`],
        markupQuality: 'weak'
    };
}