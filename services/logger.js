import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const LOG_FILE = path.join(__dirname, 'bot_logs.json');

class Logger {
    constructor() {
        this.logFile = LOG_FILE;
        this.init();
    }

    async init() {
        try {
            await fs.access(this.logFile);
            // Проверяем, что файл содержит валидный JSON
            await this.getLogs(1);
        } catch (error) {
            // Файл не существует или поврежден, создаем заново
            await fs.writeFile(this.logFile, JSON.stringify([], null, 2));
            console.log('✅ Файл логов создан');
        }
    }

    async logMessage(data) {
        // Добавляем небольшую задержку
        await new Promise(resolve => setTimeout(resolve, 100));
        
        try {
            const logsContent = await fs.readFile(this.logFile, 'utf8');
            let logs = [];
            
            try {
                logs = JSON.parse(logsContent);
            } catch (parseError) {
                console.error('❌ Ошибка парсинга логов, создаем новый файл:', parseError);
                logs = [];
                await fs.writeFile(this.logFile, JSON.stringify(logs, null, 2));
            }
            
            const logEntry = {
                id: this.generateId(),
                timestamp: new Date().toISOString(),
                ...data
            };
            
            logs.push(logEntry);
            
            await fs.writeFile(this.logFile, JSON.stringify(logs, null, 2));
            
            console.log('✅ Лог записан:', logEntry.id);
            return logEntry;
        } catch (error) {
            console.error('❌ Ошибка записи лога:', error);
            return null;
        }
    }

    generateId() {
        return Date.now().toString(36) + Math.random().toString(36).substr(2);
    }

    async getLogs(limit = 50) {
        try {
            const logsContent = await fs.readFile(this.logFile, 'utf8');
            
            if (!logsContent.trim()) {
                return [];
            }
            
            const logs = JSON.parse(logsContent);
            return Array.isArray(logs) ? logs.slice(-limit) : [];
            
        } catch (error) {
            console.error('❌ Ошибка чтения логов:', error);
            
            // Если файл поврежден, создаем backup и новый файл
            try {
                const backupFile = this.logFile + '.backup-' + Date.now();
                await fs.copyFile(this.logFile, backupFile);
                console.log(`✅ Создан backup: ${backupFile}`);
                
                await fs.writeFile(this.logFile, JSON.stringify([], null, 2));
                console.log('✅ Создан новый файл логов');
            } catch (backupError) {
                console.error('❌ Ошибка создания backup:', backupError);
            }
            
            return [];
        }
    }

    async clearLogs() {
        try {
            await fs.writeFile(this.logFile, JSON.stringify([], null, 2));
            console.log('✅ Логи очищены');
            return true;
        } catch (error) {
            console.error('❌ Ошибка очистки логов:', error);
            return false;
        }
    }

    // Новая функция для проверки целостности логов
    async checkLogsIntegrity() {
        try {
            const logs = await this.getLogs();
            return {
                valid: true,
                count: logs.length,
                latest: logs[logs.length - 1]
            };
        } catch (error) {
            return {
                valid: false,
                error: error.message
            };
        }
    }
}

export const logger = new Logger();