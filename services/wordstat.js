import axios from "axios";

export default class Wordstat {
  constructor(token) {
    this.client = axios.create({
      baseURL: "https://api.wordstat.yandex.net",
      method: "POST",
      headers: {
        "Content-Type": "application/json;charset=utf-8",
        "Authorization": `Bearer ${token}`
      },
      timeout: 10000
    });
  }

  async topRequests({ phrase, numPhrases = 50 }) {
    try {
      const body = { phrase, numPhrases };
      const { data } = await this.client.post("/v1/topRequests", body);
      return data;
    } catch (error) {
      console.error('Wordstat API Error:', error.response?.data || error.message);
      throw error;
    }
  }

  async userInfo() {
    try {
      const { data } = await this.client.post("/v1/userInfo", {});
      return data;
    } catch (error) {
      console.error('Wordstat UserInfo Error:', error.response?.data || error.message);
      throw error;
    }
  }
}

/**
 * Универсальная функция для Telegram-бота
 */
export async function getWordstatData(phrase, { numPhrases = 20 } = {}) {
  try {
    const TOKEN = process.env.YANDEX_WORDSTAT_TOKEN || "y0__xCFwe7VARjr9jsgjPrLtRVZE_yuTQx71PE37PdZfuf-w02Maw";
    const ws = new Wordstat(TOKEN);

    const data = await ws.topRequests({
      phrase,
      numPhrases
    });

    return {
      success: true,
      data
    };

  } catch (err) {
    console.error("Wordstat API error:", err.response?.data || err.message);

    return {
      success: false,
      error: err.response?.data?.message || err.message
    };
  }
}

// Функция для бота с форматированием данных
export async function getSimpleWordstat(phrase) {
  const response = await getWordstatData(phrase);
  
  if (response.success) {
    const data = response.data;
    return {
      success: true,
      phrase: phrase,
      topRequests: data.topRequests || [],
      associations: data.associations || [],
      totalShows: data.totalCount || 0
    };
  }
  
  return response;
}