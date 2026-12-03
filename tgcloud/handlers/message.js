// Меню-бот: только вход в приложение. Весь чат живёт в Mini App.
import { api } from "sdk";
import { ensureUser, createConversation } from "../lib/chat.js";
import { APP_URL, BOT_COMMANDS } from "../lib/config.js";

export default async function (message) {
  const chatId = message?.chat?.id;
  const from = message?.from;
  if (!chatId || !from) return;
  if (message.chat.type !== "private") return;
  await ensureUser(from);
  const text = (message.text ?? "").trim();
  if (!text) {
    if (
      message.photo ||
      message.voice ||
      message.document ||
      message.video ||
      message.audio
    ) {
      await api.sendMessage({
        chat_id: chatId,
        text: "Файлы не поддерживаются — напиши текстом в приложении.",
      });
    }
    return;
  }
  if (text.startsWith("/")) {
    await handleCommand(chatId, from, text);
    return;
  }
  await api.sendMessage({
    chat_id: chatId,
    text: "Общение — в приложении: там живой стрим ответа и вся история диалогов.",
    ...(APP_URL ? { reply_markup: appKeyboard() } : {}),
  });
}

function appKeyboard() {
  return {
    inline_keyboard: [
      [{ text: "Открыть приложение", web_app: { url: APP_URL } }],
    ],
  };
}

async function handleCommand(chatId, from, text) {
  const [rawCmd] = text.split(/\s+/);
  const cmd = rawCmd.split("@")[0].toLowerCase();
  switch (cmd) {
    case "/start": {
      await ensureUser(from);
      try {
        await api.setMyCommands({ commands: BOT_COMMANDS });
      } catch (_) {}
      await api.sendMessage({
        chat_id: chatId,
        text: [
          "Привет! Это SAWAP — обычный чат с нейросетью.",
          "",
          "Пиши вопрос в приложении — ответ появится в реальном времени, по мере генерации.",
        ].join("\n"),
        ...(APP_URL ? { reply_markup: appKeyboard() } : {}),
      });
      return;
    }
    case "/new": {
      const user = await ensureUser(from);
      await createConversation(user, "Новый диалог");
      await api.sendMessage({
        chat_id: chatId,
        text: "Начат новый диалог. Открой приложение и напиши первое сообщение.",
        ...(APP_URL ? { reply_markup: appKeyboard() } : {}),
      });
      return;
    }
    case "/help": {
      await api.sendMessage({
        chat_id: chatId,
        text: [
          "SAWAP — чат с нейросетью.",
          "",
          "Команды:",
          "/new — начать новый диалог",
          "/help — помощь",
          "",
          "Общение — в приложении.",
        ].join("\n"),
        ...(APP_URL ? { reply_markup: appKeyboard() } : {}),
      });
      return;
    }
    default:
      await api.sendMessage({
        chat_id: chatId,
        text: "Неизвестная команда. Попробуй /help.",
      });
  }
}
