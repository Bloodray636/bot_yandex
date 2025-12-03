import { Bot, InlineKeyboard } from "grammy";
import { findYandexMetrica } from "./services/metrica-finder.js";
import { analyzerStructuredData, formatMicrodataForBot } from "./services/microdata-analyzer.js";
import { getWordstatData } from "./services/wordstat.js";
// import { analyzeCatalogWithCategories } from "./services/catalog-analyzer.js";
import { logger } from "./services/logger.js";
import dotenv from "dotenv";

dotenv.config();

const bot = new Bot(process.env.BOT_TOKEN);
const ADMIN_IDS = [process.env.ADMIN_ID, process.env.ADMIN_ID_SECOND].filter(Boolean);
const userStates = new Map();

// Константы и утилиты
const URL_VALIDATION = {
  isValid: (url) => { try { new URL(url); return true; } catch { return false; } },
  normalize: (url) => url.startsWith('http') ? url : 'https://' + url
};

const TEXT_UTILS = {
  safe: (text) => text ? String(text).replace(/_/g, ' ').replace(/\*/g, '·').replace(/`/g, "'").replace(/\[/g, '(').replace(/\]/g, ')') : ''
};

const POSITION_EMOJI = { 'начало': '🔝', 'середина': '↔️', 'конец': '🔚', 'неизвестно': '❓' };

// Основные функции
const isAdmin = (userId) => ADMIN_IDS.length > 0 && ADMIN_IDS.includes(userId.toString());

const createKeyboard = {
  main: (userId) => {
    const keyboard = new InlineKeyboard()
      // .text("📁 Анализ каталога", "analyze_catalog")
      .text("🔍 Найти Яндекс Метрику", "find_metrica")
      .text("📊 Анализ микроразметки", "analyze_microdata").row()
      .text("📈 Анализ Wordstat", "wordstat_analysis")
      .text("ℹ️ Помощь", "help");
    
    return isAdmin(userId) ? keyboard.row()
      .text("📋 Просмотр логов", "view_logs")
      .text("🛠️ Статус логов", "log_status").row()
      .text("🔧 Восстановить логи", "fix_logs")
      .text("🗑️ Очистить логи", "clear_logs") : keyboard;
  },

  catalogResult: () => {
    return new InlineKeyboard()
      .text("📁 Новый анализ каталога", "analyze_catalog")
      .text("📊 Анализ микроразметки", "analyze_microdata")
      .row()
      .text("📈 Wordstat", "wordstat_analysis")
      .row()
      .text("🔙 Меню", "help");
  },

  result: (type, counterId = null) => {
    const keyboard = new InlineKeyboard();
    
    if (counterId) {
      keyboard.url("📊 Открыть Метрику", `https://metrika.yandex.ru/dashboard?id=${counterId}`).row();
    }
    
    const buttons = type === 'metrica' 
      ? [["🔍 Новый поиск", "find_metrica"], ["📊 Анализ микроразметки", "analyze_microdata"]]
      : [["🔍 Найти Метрику", "find_metrica"], ["📊 Новый анализ", "analyze_microdata"]];
    
    buttons.forEach(([text, action]) => keyboard.text(text, action));
    return keyboard.row().text("🔙 Меню", "help");
  },

  wordstatResult: () => {
    return new InlineKeyboard()
      .text("📈 Новый анализ Wordstat", "wordstat_analysis")
      .text("📊 Анализ микроразметки", "analyze_microdata")
      .row()
      .text("🔙 Меню", "help");
  },

  back: () => new InlineKeyboard().text("🔙 Назад", "help")
};

// Улучшенные утилиты сообщений
const messageUtils = {
  replyWithKeyboard: async (ctx, text) => 
    ctx.reply(text, { reply_markup: createKeyboard.main(ctx.from.id) }),

  replyWithoutInput: async (ctx, text, options = {}) => 
    ctx.reply(text, { 
      ...options,
      reply_markup: { 
        remove_keyboard: true,
        inline_keyboard: options.reply_markup?.inline_keyboard || createKeyboard.main(ctx.from.id).inline_keyboard
      }
    }),

  requestUrlInput: async (ctx, text) => 
    ctx.reply(text, { 
      reply_markup: { remove_keyboard: true }
    }),

  editWithKeyboard: async (ctx, text, messageId) => 
    ctx.api.editMessageText(ctx.chat.id, messageId, text, { 
      reply_markup: createKeyboard.main(ctx.from.id) 
    })
};

const logUserAction = async (ctx, messageType, result, additionalData = {}) => 
  logger.logMessage({
    messageId: ctx.message?.message_id,
    username: ctx.from?.username || 'unknown',
    userId: ctx.from?.id,
    messageContent: ctx.message?.text,
    messageType,
    result,
    ...additionalData
  });

// Обработчики команд
const setupCommands = () => {
  const commands = {
    start: async (ctx) => {
      await logUserAction(ctx, 'command_start', 'success');
      await messageUtils.replyWithoutInput(ctx, 
        "Привет! 🚀\n\nЯ помогу:\n• 📁 Анализировать каталоги товаров с SEO\n• 🔍 Искать Яндекс Метрику на сайтах\n• 📊 Проверять микроразметку\n• 📈 Анализировать ключевые слова в Wordstat\n\nВыберите действие:");
    },

    menu: async (ctx) => {
      await messageUtils.replyWithoutInput(ctx, "Главное меню:");
    },

    help: async (ctx) => {
      const helpText = `📖 *Доступные функции:*

📁 *Анализ каталога товаров* 
   - Находит категории и товары
   - Анализирует SEO каждой страницы товара
   - Генерирует ключевые слова
   - Проверяет их через Wordstat

🔍 *Поиск Яндекс Метрики* 
   - Ищет счетчик Яндекс.Метрики на сайте
   - Определяет его расположение на странице
   - Проверяет настройки eCommerce

📊 *Анализ микроразметки* 
   - Проверяет структурированные данные (JSON-LD, Microdata, Open Graph)
   - Оценивает качество разметки
   - Дает рекомендации для рекламных кампаний

📈 *Анализ Wordstat* 
   - Получает статистику поисковых запросов
   - Показывает частотность и ассоциации
   - Помогает в подборе ключевых слов

*Команды:*
/start - показать меню
/menu - показать меню
/help - эта справка
/wordstat [фраза] - анализ поисковых запросов`;
      await messageUtils.replyWithoutInput(ctx, helpText);
    },

    wordstat: async (ctx) => {
      const userInput = ctx.message.text.split(' ').slice(1).join(' ');
      
      if (userInput) {
        try {
          await handleWordstatAnalysis(ctx, userInput);
        } catch (error) {
          await messageUtils.replyWithoutInput(ctx, "❌ Ошибка при анализе запросов");
        }
      } else {
        userStates.set(ctx.from.id, 'awaiting_wordstat_phrase');
        await messageUtils.requestUrlInput(ctx, "Введите фразу или ключевое слово для анализа в Wordstat:");
      }
    }
  };

  Object.entries(commands).forEach(([command, handler]) => 
    bot.command(command, handler));
};

bot.command("analyze_catalog", async (ctx) => {
  userStates.set(ctx.from.id, 'awaiting_catalog_url');
  await messageUtils.requestUrlInput(ctx, "Введите URL каталога товаров для анализа:");
});

// Обработка callback-запросов
const setupCallbacks = () => {
  const callbacks = {
    analyze_catalog: async (ctx, userId) => {
      userStates.set(userId, 'awaiting_catalog_url');
      await ctx.editMessageText("Введите URL каталога товаров для анализа:", {
        reply_markup: createKeyboard.back()
      });
    },

    find_metrica: async (ctx, userId) => {
      userStates.set(userId, 'awaiting_metrica_url');
      await ctx.editMessageText("Введите URL сайта для поиска Яндекс Метрики:", {
        reply_markup: createKeyboard.back()
      });
    },

    analyze_microdata: async (ctx, userId) => {
      userStates.set(userId, 'awaiting_microdata_url');
      await ctx.editMessageText("Введите URL сайта для анализа микроразметки:", {
        reply_markup: createKeyboard.back()
      });
    },

    wordstat_analysis: async (ctx, userId) => {
      userStates.set(userId, 'awaiting_wordstat_phrase');
      await ctx.editMessageText("Введите фразу или ключевое слово для анализа в Wordstat:", {
        reply_markup: createKeyboard.back()
      });
    },

    help: async (ctx, userId) => {
      userStates.delete(userId);
      const helpText = `📖 *Доступные действия:*

📁 *Анализ каталога* - ищет категории, анализирует товары и ключевые слова
🔍 *Найти Яндекс Метрику* - ищет счетчик Яндекс Метрики на сайте
📊 *Анализ микроразметки* - проверяет структурированные данные
📈 *Анализ Wordstat* - получает статистику поисковых запросов

*Просто отправьте:*
• Ссылку на каталог для анализа товаров
• Ссылку на сайт для поиска Метрики
• Ссылку на сайт для проверки микроразметки
• Фразу для анализа в Wordstat`;
      await messageUtils.editWithKeyboard(ctx, helpText, ctx.callbackQuery.message.message_id);
    }
  };

  const adminCallbacks = {
    view_logs: (ctx) => handleLogs(ctx),
    log_status: (ctx) => handleLogStatus(ctx),
    fix_logs: (ctx) => handleFixLogs(ctx),
    clear_logs: (ctx) => handleClearLogs(ctx)
  };

  bot.on("callback_query:data", async (ctx) => {
    const { data } = ctx.callbackQuery;
    const userId = ctx.from.id;

    try {
      await ctx.answerCallbackQuery();
      
      if (callbacks[data]) {
        await callbacks[data](ctx, userId);
      } else if (adminCallbacks[data]) {
        if (!isAdmin(userId)) {
          await ctx.answerCallbackQuery("❌ У вас нет доступа к этой команде");
          return;
        }
        await adminCallbacks[data](ctx);
      }
    } catch (error) {
      console.error('Error handling callback:', error);
      await ctx.answerCallbackQuery("❌ Произошла ошибка");
    }
  });
};

// Обработка ввода пользователя
const setupMessageHandling = () => {
  bot.on("message:text", async (ctx) => {
    const { text: userInput, from: { id: userId } } = ctx.message;

    if (userInput.startsWith('/')) return;

    try {
      const userState = userStates.get(userId);
      userStates.delete(userId);

      if (userState === 'awaiting_catalog_url') {
        const url = URL_VALIDATION.normalize(userInput);
        if (!URL_VALIDATION.isValid(url)) {
          await messageUtils.requestUrlInput(ctx, "❌ Пожалуйста, отправьте корректный URL каталога");
          return;
        }
        await handleCatalogAnalysis(ctx, url);
      } else if (userState === 'awaiting_microdata_url') {
        const url = URL_VALIDATION.normalize(userInput);
        if (!URL_VALIDATION.isValid(url)) {
          await messageUtils.requestUrlInput(ctx, "❌ Пожалуйста, отправьте корректный URL сайта");
          return;
        }
        await handleMicrodata(ctx, url);
      } else if (userState === 'awaiting_wordstat_phrase') {
        await handleWordstatAnalysis(ctx, userInput);
      } else {
        const url = URL_VALIDATION.normalize(userInput);
        if (URL_VALIDATION.isValid(url)) {
          await handleMetricaSearch(ctx, url);
        } else {
          await messageUtils.requestUrlInput(ctx, "❌ Пожалуйста, отправьте корректный URL сайта для поиска Метрики или выберите действие из меню");
        }
      }

    } catch (error) {
      await logUserAction(ctx, 'user_input', 'error', { error: error.message, input: userInput });
      console.error('Error:', error);
      await messageUtils.replyWithoutInput(ctx, "❌ Ошибка при обработке запроса. Проверьте ввод и попробуйте снова.");
    }
  });
};

// async function handleCatalogAnalysis(ctx, catalogUrl) {
//   try {
//     const result = await analyzeCatalogWithCategories(ctx, catalogUrl);
    
//     if (result.type === 'message') {
//       await messageUtils.replyWithoutInput(ctx, result.content, {
//         reply_markup: createKeyboard.catalogResult()
//       });
//     } else if (result.type === 'document') {
//       // Отправляем текстовый файл как документ
//       await ctx.replyWithDocument(
//         new InputFile(
//           Buffer.from(result.content, 'utf8'), 
//           result.filename
//         ),
//         {
//           caption: "📊 Отчет по анализу каталога готов!\n\nФайл содержит полные данные по всем категориям и товарам.",
//           reply_markup: createKeyboard.catalogResult()
//         }
//       );
//     }
    
//   } catch (error) {
//     console.error('Catalog analysis error:', error);
//     await messageUtils.replyWithoutInput(ctx, "❌ Ошибка при анализе каталога. Проверьте URL и попробуйте снова.");
//   }
// }

// Основные обработчики
async function handleMetricaSearch(ctx, url) {
  const processingMsg = await ctx.reply("🔍 Ищу Яндекс метрику на сайте...");
  const metricaData = await findYandexMetrica(url);
  await ctx.api.deleteMessage(ctx.chat.id, processingMsg.message_id);

  if (metricaData.found) {
    await logUserAction(ctx, 'find_metrica', 'success', {
      url, counterId: metricaData.counterId, position: metricaData.position,
      ecommerce: metricaData.ecommerce, usedProxy: metricaData.usedProxy
    });

    const ecommerceStatus = metricaData.ecommerce.enabled ? 
      `🛒 Ecommerce: Да\n${metricaData.ecommerce.dataLayer ? '📊 ' : ''}Тип: ${TEXT_UTILS.safe(metricaData.ecommerce.details)}\n` : 
      '❌ Ecommerce: Нет\n';

    const message = `✅ Яндекс метрика найдена!\n\n🌎 Сайт: ${TEXT_UTILS.safe(url)}\n\n📊 ID счетчика: ${metricaData.counterId}\n\n` +
                   `${POSITION_EMOJI[metricaData.position] || '❓'} Расположение: ${metricaData.position}\n\n${ecommerceStatus}\n` +
                   `📎 Ссылка на Метрику: https://metrika.yandex.ru/dashboard?id=${metricaData.counterId}`;

    await messageUtils.replyWithoutInput(ctx, message, { 
      reply_markup: createKeyboard.result('metrica', metricaData.counterId) 
    });
  } else {
    await logUserAction(ctx, 'find_metrica', 'not_found', { url, error: metricaData.error });
    await messageUtils.replyWithoutInput(ctx, "❌ Яндекс метрика не найдена на этом сайте", { 
      reply_markup: createKeyboard.result('metrica') 
    });
  }
}

async function handleMicrodata(ctx, url) {
  try {
    const processingMsg = await ctx.reply("📊 Анализирую разметку...");
    const analysis = await analyzerStructuredData(url);
    await ctx.api.deleteMessage(ctx.chat.id, processingMsg.message_id);
    
    await logUserAction(ctx, 'command_microdata', 'success', { url, analysisResult: analysis });
    
    const safeMessage = TEXT_UTILS.safe(formatMicrodataForBot(analysis));
    await messageUtils.replyWithoutInput(ctx, safeMessage, { 
      reply_markup: createKeyboard.result('microdata') 
    });

  } catch (error) {
    await logUserAction(ctx, 'command_microdata', 'error', { error: error.message, url });
    await messageUtils.replyWithoutInput(ctx, "❌ Ошибка при анализе микроразметки", { 
      reply_markup: createKeyboard.result('microdata') 
    });
  }
}

// ОБРАБОТЧИК WORDSTAT АНАЛИЗА
async function handleWordstatAnalysis(ctx, phrase) {
  try {
    const processingMsg = await ctx.reply("📈 Анализирую поисковые запросы в Wordstat...");

    const wordstatResult = await getWordstatData(phrase, { numPhrases: 15 });

    await ctx.api.deleteMessage(ctx.chat.id, processingMsg.message_id);

    await logUserAction(ctx, 'wordstat_analysis', 'success', { phrase });

    if (wordstatResult.success) {
      const message = formatWordstatForBot(phrase, wordstatResult.data);

      await messageUtils.replyWithoutInput(ctx, message, {
        reply_markup: createKeyboard.wordstatResult()
      });

    } else {
      await messageUtils.replyWithoutInput(
        ctx,
        `❌ Ошибка при анализе фразы "${phrase}": ${wordstatResult.error}`,
        { reply_markup: createKeyboard.wordstatResult() }
      );
    }

  } catch (error) {
    await logUserAction(ctx, 'wordstat_analysis', 'error', { error: error.message, phrase });

    console.error("Wordstat Analysis error:", error);

    await messageUtils.replyWithoutInput(
      ctx,
      "❌ Произошла ошибка при анализе Wordstat. Попробуйте снова.",
      { reply_markup: createKeyboard.wordstatResult() }
    );
  }
}

function formatWordstatForBot(phrase, data) {
  let message = `📈 Результаты Wordstat для: "${phrase}"\n\n`;
  
  if (data.topRequests && data.topRequests.length > 0) {
    message += "🔍 Топ запросов:\n";
    data.topRequests.slice(0, 10).forEach((request, index) => {
      const count = request.count ? ` (${request.count.toLocaleString()} показов)` : '';
      message += `${index + 1}. ${request.phrase}${count}\n`;
    });
  } else {
    message += "ℹ️ По данной фразе не найдено запросов\n";
  }
  
  if (data.totalShows) {
    message += `\n📊 Общее количество показов: ${data.totalShows.toLocaleString()}/мес\n`;
  }
  
  if (data.associations && data.associations.length > 0) {
    message += `\n💡 Ассоциации: ${data.associations.slice(0, 5).map(a => a.phrase).join(', ')}\n`;
  }
  
  message += `\n⏰ Данные актуальны на текущий месяц`;
  
  return message;
}

// Админские функции
async function handleLogs(ctx) {
  try {
    const logs = await logger.getLogs(10);
    if (logs.length === 0) {
      await messageUtils.replyWithoutInput(ctx, "📊 Логи пусты. Пока нет записей.");
      return;
    }

    let message = "📊 Последние логи:\n\n";
    logs.reverse().forEach((log, index) => {
      message += `${index + 1}. ${TEXT_UTILS.safe(log.messageType)} - ${TEXT_UTILS.safe(log.result)}\n` +
                `   👤 ${TEXT_UTILS.safe(log.username)} (ID: ${log.userId})\n` +
                `   📝 ${TEXT_UTILS.safe(log.messageContent?.substring(0, 50))}${log.messageContent?.length > 50 ? '...' : ''}\n` +
                `   ⏰ ${TEXT_UTILS.safe(new Date(log.timestamp).toLocaleString('ru-RU'))}\n` +
                (log.messageType === 'find_metrica' && log.counterId ? `   📊 ID метрики: ${TEXT_UTILS.safe(log.counterId)}\n` : '') +
                (log.error ? `   ❌ Ошибка: ${TEXT_UTILS.safe(log.error)}\n` : '') + '\n';
    });

    await sendLongMessage(ctx, message);
  } catch (error) {
    console.error('❌ Ошибка при получении логов:', error);
    await messageUtils.replyWithoutInput(ctx, "❌ Ошибка при получении логов");
  }
}

async function handleLogStatus(ctx) {
  try {
    const integrity = await logger.checkLogsIntegrity();
    const logs = await logger.getLogs(5);
    
    let message = "📊 Статус системы логов\n\n";
    message += `Файл логов: ${integrity.valid ? '✅ Валиден' : '❌ Поврежден'}\n`;
    message += `Всего записей: ${integrity.count}\n\n`;
    message += `Последние 5 записей:\n`;
    
    if (logs.length > 0) {
      logs.reverse().forEach((log, i) => {
        message += `${i + 1}. ${TEXT_UTILS.safe(log.messageType)} - ${TEXT_UTILS.safe(log.result)}\n`;
      });
    } else {
      message += "Записей нет";
    }
    
    await messageUtils.replyWithoutInput(ctx, message);
  } catch (error) {
    console.error('❌ Ошибка при проверке статуса логов:', error);
    await messageUtils.replyWithoutInput(ctx, "❌ Ошибка при проверке статуса логов");
  }
}

async function handleFixLogs(ctx) {
  try {
    await logger.init();
    const integrity = await logger.checkLogsIntegrity();
    
    const message = `🔧 Восстановление логов\n\nСтатус: ${integrity.valid ? '✅ Успешно' : '❌ Не удалось'}\n` +
                   `Записей в логах: ${integrity.count}\n` +
                   (integrity.valid && integrity.latest ? 
                    `Последняя запись: ${TEXT_UTILS.safe(new Date(integrity.latest.timestamp).toLocaleString('ru-RU'))}` : '');
    
    await messageUtils.replyWithoutInput(ctx, message);
  } catch (error) {
    console.error('❌ Ошибка при восстановлении логов:', error);
    await messageUtils.replyWithoutInput(ctx, "❌ Ошибка при восстановлении логов");
  }
}

async function handleClearLogs(ctx) {
  try {
    const success = await logger.clearLogs();
    await messageUtils.replyWithoutInput(ctx, success ? "✅ Логи успешно очищены" : "❌ Не удалось очистить логи");
  } catch (error) {
    console.error('❌ Ошибка при очистке логов:', error);
    await messageUtils.replyWithoutInput(ctx, "❌ Ошибка при очистке логов");
  }
}

// Вспомогательные функции
async function sendLongMessage(ctx, text) {
  if (text.length <= 4096) {
    await messageUtils.replyWithoutInput(ctx, text);
    return;
  }

  const parts = [];
  for (let i = 0; i < text.length; i += 4090) {
    parts.push(text.substring(i, i + 4090) + (i + 4090 < text.length ? "..." : ""));
  }

  for (let i = 0; i < parts.length; i++) {
    if (i === parts.length - 1) {
      await messageUtils.replyWithoutInput(ctx, parts[i]);
    } else {
      await ctx.reply(parts[i]);
    }
  }
}

// Инициализация бота
const initBot = () => {
  setupCommands();
  setupCallbacks();
  setupMessageHandling();
  
  console.log("🚀 Бот запущен");
  bot.start();
};

initBot();