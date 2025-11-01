import { Telegraf } from 'telegraf';
import { message } from 'telegraf/filters';
import mysql from 'mysql2/promise';

const floodMap = new Map();
const spamMap = new Map();

class TelegramBot {
  constructor(token) {
    this.bot = new Telegraf(token);
    this.db = null;
    this.userId = 1;
    this.setupHandlers();
  }

  async connectDB() {
    try {
      const dbUrl = process.env.DATABASE_URL;
      if (dbUrl) {
        this.db = await mysql.createConnection(dbUrl);
      }
      console.log('✅ Conectado ao banco de dados');
    } catch (error) {
      console.error('❌ Erro ao conectar ao banco:', error);
      throw error;
    }
  }

  async getSettings() {
    if (!this.db) return null;
    try {
      const [rows] = await this.db.execute(
        'SELECT * FROM bot_settings WHERE userId = ? LIMIT 1',
        [this.userId]
      );
      return rows.length > 0 ? rows[0] : null;
    } catch (error) {
      console.error('Erro ao buscar configurações:', error);
      return null;
    }
  }

  async getCustomMessage(messageType) {
    if (!this.db) return null;
    try {
      const [rows] = await this.db.execute(
        'SELECT messageContent FROM custom_messages WHERE userId = ? AND messageType = ? AND isActive = 1 LIMIT 1',
        [this.userId, messageType]
      );
      return rows.length > 0 ? rows[0].messageContent : null;
    } catch (error) {
      console.error('Erro ao buscar mensagem:', error);
      return null;
    }
  }

  async logActivity(action, featureType, details, targetUser) {
    if (!this.db) return;
    try {
      await this.db.execute(
        'INSERT INTO activity_logs (userId, action, featureType, details, targetUser) VALUES (?, ?, ?, ?, ?)',
        [this.userId, action, featureType, details || null, targetUser || null]
      );
    } catch (error) {
      console.error('Erro ao registrar log:', error);
    }
  }

  setupHandlers() {
    this.bot.command('start', async (ctx) => {
      await ctx.reply(
        '🤖 *Bot Manager ativo!*\n\n' +
        'Olá! Sou um bot de moderação automática.\n\n' +
        'Configure minhas funcionalidades através do painel web:\n' +
        '• Antilink\n• Antispam\n• Anti-flood\n• Mensagens de boas-vindas\n• Auto-moderação\n\n' +
        'Use /help para ver os comandos disponíveis.',
        { parse_mode: 'Markdown' }
      );
    });

    this.bot.command('help', async (ctx) => {
      await ctx.reply(
        '📚 *Comandos disponíveis:*\n\n' +
        '/start - Iniciar o bot\n/help - Ver esta mensagem\n/status - Ver status das funcionalidades\n\n' +
        '⚙️ Configure o bot através do painel web!',
        { parse_mode: 'Markdown' }
      );
    });

    this.bot.command('status', async (ctx) => {
      const settings = await this.getSettings();
      if (!settings) {
        await ctx.reply('❌ Não foi possível carregar as configurações.');
        return;
      }
      const status = [
        '📊 *Status das Funcionalidades:*\n',
        `🔗 Antilink: ${settings.antilinkEnabled ? '✅ Ativo' : '❌ Inativo'}`,
        `💬 Antispam: ${settings.antispamEnabled ? '✅ Ativo' : '❌ Inativo'}`,
        `🌊 Anti-flood: ${settings.antifloodEnabled ? '✅ Ativo' : '❌ Inativo'}`,
        `👋 Boas-vindas: ${settings.welcomeEnabled ? '✅ Ativo' : '❌ Inativo'}`,
        `🛡️ Auto-moderação: ${settings.automodEnabled ? '✅ Ativo' : '❌ Inativo'}`,
      ].join('\n');
      await ctx.reply(status, { parse_mode: 'Markdown' });
    });

    this.bot.on('new_chat_members', async (ctx) => {
      const settings = await this.getSettings();
      if (!settings || !settings.welcomeEnabled) return;

      const newMembers = ctx.message.new_chat_members;
      for (const member of newMembers) {
        let welcomeMsg = await this.getCustomMessage('welcome');
        if (!welcomeMsg) {
          welcomeMsg = `Bem-vindo(a) ao grupo, ${member.first_name}! 👋`;
        } else {
          welcomeMsg = welcomeMsg
            .replace(/{user}/g, member.first_name)
            .replace(/{group}/g, ctx.chat.title || 'grupo');
        }
        await ctx.reply(welcomeMsg);
        await this.logActivity('Welcome Message Sent', 'welcome', `User: ${member.first_name}`, member.username);
      }
    });

    this.bot.on('left_chat_member', async (ctx) => {
      const member = ctx.message.left_chat_member;
      let goodbyeMsg = await this.getCustomMessage('goodbye');
      if (goodbyeMsg) {
        goodbyeMsg = goodbyeMsg
          .replace(/{user}/g, member.first_name)
          .replace(/{group}/g, ctx.chat.title || 'grupo');
        await ctx.reply(goodbyeMsg);
      }
    });

    this.bot.on(message('text'), async (ctx) => {
      const settings = await this.getSettings();
      if (!settings) return;

      const messageText = ctx.message.text;
      const userId = ctx.from.id;
      const username = ctx.from.username || ctx.from.first_name;

      if (settings.antilinkEnabled && this.containsLink(messageText)) {
        await this.handleAntilink(ctx, settings.antilinkAction, username);
        return;
      }

      if (settings.antispamEnabled && this.isSpam(userId, messageText)) {
        await this.handleAntispam(ctx, username);
        return;
      }

      if (settings.antifloodEnabled && this.isFlooding(userId, settings.antifloodMaxMessages, settings.antifloodTimeWindow)) {
        await this.handleAntiflood(ctx, username);
        return;
      }
    });
  }

  containsLink(text) {
    const urlRegex = /(https?:\/\/[^\s]+)|(www\.[^\s]+)|([a-zA-Z0-9-]+\.(com|net|org|br|io|co|me|app|dev|xyz)[^\s]*)/gi;
    return urlRegex.test(text);
  }

  isSpam(userId, message) {
    const lastMessage = spamMap.get(userId);
    if (lastMessage === message) return true;
    spamMap.set(userId, message);
    return false;
  }

  isFlooding(userId, maxMessages, timeWindow) {
    const now = Date.now();
    const userMessages = floodMap.get(userId) || [];
    const recentMessages = userMessages.filter(timestamp => now - timestamp < timeWindow * 1000);
    recentMessages.push(now);
    floodMap.set(userId, recentMessages);
    return recentMessages.length > maxMessages;
  }

  async handleAntilink(ctx, action, username) {
    try {
      let customMsg = await this.getCustomMessage('antilink');
      switch (action) {
        case 'delete':
          await ctx.deleteMessage();
          await ctx.reply(customMsg ? customMsg.replace(/{user}/g, username) : `⚠️ ${username}, links não são permitidos neste grupo!`);
          await this.logActivity('Link Deleted', 'antilink', 'Message deleted', username);
          break;
        case 'warn':
          await ctx.reply(customMsg ? customMsg.replace(/{user}/g, username) : `⚠️ ${username}, você foi avisado! Links não são permitidos.`);
          await this.logActivity('User Warned', 'antilink', 'Warning sent', username);
          break;
        case 'kick':
          await ctx.deleteMessage();
          await ctx.banChatMember(ctx.from.id);
          await ctx.unbanChatMember(ctx.from.id);
          await ctx.reply(`🚫 ${username} foi expulso por enviar links!`);
          await this.logActivity('User Kicked', 'antilink', 'User kicked for link', username);
          break;
        case 'ban':
          await ctx.deleteMessage();
          await ctx.banChatMember(ctx.from.id);
          await ctx.reply(`🔨 ${username} foi banido por enviar links!`);
          await this.logActivity('User Banned', 'antilink', 'User banned for link', username);
          break;
      }
    } catch (error) {
      console.error('Erro ao processar antilink:', error);
    }
  }

  async handleAntispam(ctx, username) {
    try {
      await ctx.deleteMessage();
      let customMsg = await this.getCustomMessage('antispam');
      await ctx.reply(customMsg ? customMsg.replace(/{user}/g, username) : `⚠️ ${username}, não envie mensagens repetidas (spam)!`);
      await this.logActivity('Spam Detected', 'antispam', 'Repeated message deleted', username);
    } catch (error) {
      console.error('Erro ao processar antispam:', error);
    }
  }

  async handleAntiflood(ctx, username) {
    try {
      await ctx.deleteMessage();
      let customMsg = await this.getCustomMessage('antiflood');
      await ctx.reply(customMsg ? customMsg.replace(/{user}/g, username) : `⚠️ ${username}, você está enviando mensagens muito rápido!`);
      await this.logActivity('Flood Detected', 'antiflood', 'Too many messages', username);
    } catch (error) {
      console.error('Erro ao processar anti-flood:', error);
    }
  }

  async start() {
    try {
      await this.connectDB();
      console.log('🚀 Bot iniciando...');
      await this.bot.launch();
      console.log('✅ Bot ativo e funcionando!');
      process.once('SIGINT', () => this.stop('SIGINT'));
      process.once('SIGTERM', () => this.stop('SIGTERM'));
    } catch (error) {
      console.error('❌ Erro ao iniciar bot:', error);
      throw error;
    }
  }

  async stop(signal) {
    console.log(`\n⏹️ Parando bot (${signal})...`);
    this.bot.stop(signal);
    if (this.db) await this.db.end();
    process.exit(0);
  }
}

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
if (!BOT_TOKEN) {
  console.error('❌ TELEGRAM_BOT_TOKEN não configurado!');
  process.exit(1);
}

const bot = new TelegramBot(BOT_TOKEN);
bot.start().catch(console.error);
