import "dotenv/config";
import { Telegraf } from "telegraf";
import { QUESTIONS } from "./questions.js";

const bot = new Telegraf(process.env.BOT_TOKEN);

// Эффект «🎉 конфетти» для сообщений (работает в личных чатах)
const CONFETTI_EFFECT_ID = "5046509860389126442";

// Состояние каждого пользователя: одно «панельное» сообщение, которое бот редактирует
// users[chatId] = { panelId, order, idx, score, answered }
const users = new Map();

// ---------- helpers ----------
const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

const btn = (text, data, style) => ({ text, callback_data: data, ...(style ? { style } : {}) });

const safe = async (fn) => {
  try { return await fn(); } catch { return null; }
};

// Перемешиваем вопросы и варианты ответов для каждого нового круга
function buildRound() {
  return shuffle(QUESTIONS).map((item) => {
    const opts = shuffle(item.options.map((text, i) => ({ text, ok: i === item.correct })));
    return { q: item.q.replace(/^\d+\.\s*/, ""), opts };
  });
}

// ---------- экраны ----------
const menuView = () => ({
  text: "📋 <b>Меню</b>\n\nВыберите раздел:",
  markup: { inline_keyboard: [[btn("1 — Тест", "test", "primary")]] },
});

function questionView(st, revealChosen = null) {
  const cur = st.order[st.idx];
  const total = st.order.length;
  const rows = cur.opts.map((o, i) => {
    if (revealChosen === null) return [btn(o.text, `a:${st.idx}:${i}`)];
    if (o.ok) return [btn(`✅ ${o.text}`, "noop", "success")];
    if (i === revealChosen) return [btn(`❌ ${o.text}`, "noop", "danger")];
    return [btn(o.text, "noop")];
  });
  if (revealChosen !== null) {
    const last = st.idx === total - 1;
    rows.push([btn(last ? "🏁 Результат" : "Дальше ➡️", "next", "primary")]);
  }
  rows.push([btn("🏠 Меню", "menu")]);
  return {
    text: `🧪 <b>Вопрос ${st.idx + 1}/${total}</b>   ⭐ ${st.score}\n\n${cur.q}`,
    markup: { inline_keyboard: rows },
  };
}

function resultView(st) {
  const total = st.order.length;
  const pct = Math.round((st.score / total) * 100);
  const medal = pct === 100 ? "🏆" : pct >= 70 ? "👏" : "📚";
  return {
    text: `${medal} <b>Тест завершён!</b>\n\nПравильных ответов: <b>${st.score} из ${total}</b> (${pct}%)`,
    markup: {
      inline_keyboard: [
        [btn("🔁 Пройти ещё раз", "test", "success")],
        [btn("🏠 Меню", "menu")],
      ],
    },
  };
}

// Показать экран: редактируем панель, если не получилось — шлём новую и удаляем старую
async function show(ctx, view) {
  const chatId = ctx.chat.id;
  const st = users.get(chatId) ?? {};
  const extra = { parse_mode: "HTML", reply_markup: view.markup };

  if (st.panelId) {
    const ok = await safe(() => ctx.telegram.editMessageText(chatId, st.panelId, undefined, view.text, extra));
    if (ok) return;
    await safe(() => ctx.telegram.deleteMessage(chatId, st.panelId));
  }
  const msg = await ctx.telegram.sendMessage(chatId, view.text, extra);
  st.panelId = msg.message_id;
  users.set(chatId, st);
}

// Конфетти: короткое сообщение с эффектом 🎉, которое само удаляется
async function confetti(ctx) {
  const chatId = ctx.chat.id;
  let msg = await safe(() =>
    ctx.telegram.sendMessage(chatId, "🎉 Правильно!", { message_effect_id: CONFETTI_EFFECT_ID })
  );
  if (!msg) msg = await safe(() => ctx.telegram.sendMessage(chatId, "🎉 Правильно!")); // если эффекты недоступны (группа)
  if (msg) setTimeout(() => safe(() => ctx.telegram.deleteMessage(chatId, msg.message_id)), 3500);
}

// ---------- команды ----------
async function openMenu(ctx) {
  await safe(() => ctx.deleteMessage()); // удаляем /menu пользователя, чтобы не засорять чат
  const st = users.get(ctx.chat.id) ?? {};
  // Новая панель внизу чата, старую убираем
  if (st.panelId) await safe(() => ctx.telegram.deleteMessage(ctx.chat.id, st.panelId));
  st.panelId = null;
  users.set(ctx.chat.id, st);
  await show(ctx, menuView());
}

bot.start(openMenu);
bot.command("menu", openMenu);
bot.command("test", async (ctx) => {
  await safe(() => ctx.deleteMessage());
  await startTest(ctx);
});

async function startTest(ctx) {
  const st = users.get(ctx.chat.id) ?? {};
  Object.assign(st, { order: buildRound(), idx: 0, score: 0, answered: false });
  users.set(ctx.chat.id, st);
  await show(ctx, questionView(st));
}

// ---------- кнопки ----------
bot.action("menu", async (ctx) => {
  await safe(() => ctx.answerCbQuery());
  await show(ctx, menuView());
});

bot.action("test", async (ctx) => {
  await safe(() => ctx.answerCbQuery());
  users.set(ctx.chat.id, { ...(users.get(ctx.chat.id) ?? {}), panelId: ctx.callbackQuery.message.message_id });
  await startTest(ctx);
});

bot.action(/^a:(\d+):(\d+)$/, async (ctx) => {
  const st = users.get(ctx.chat.id);
  const qIdx = Number(ctx.match[1]);
  const chosen = Number(ctx.match[2]);

  // Бот перезапускался или нажата старая кнопка
  if (!st?.order || qIdx !== st.idx || st.answered) {
    await safe(() => ctx.answerCbQuery(st?.answered ? "Уже отвечено 🙂" : "Тест устарел, начните заново"));
    if (!st?.order) {
      users.set(ctx.chat.id, { panelId: ctx.callbackQuery.message.message_id });
      await show(ctx, menuView());
    }
    return;
  }

  st.answered = true;
  const isRight = st.order[st.idx].opts[chosen].ok;
  if (isRight) st.score++;

  await safe(() => ctx.answerCbQuery(isRight ? "✅ Верно!" : "❌ Неверно"));
  await show(ctx, questionView(st, chosen));
  if (isRight) await confetti(ctx);
});

bot.action("next", async (ctx) => {
  await safe(() => ctx.answerCbQuery());
  const st = users.get(ctx.chat.id);
  if (!st?.order) return show(ctx, menuView());

  if (st.idx < st.order.length - 1) {
    st.idx++;
    st.answered = false;
    await show(ctx, questionView(st));
  } else {
    await show(ctx, resultView(st));
  }
});

bot.action("noop", (ctx) => safe(() => ctx.answerCbQuery()));

// Любые другие сообщения пользователя удаляем — чат остаётся чистым
bot.on("message", (ctx) => safe(() => ctx.deleteMessage()));

bot.catch((err) => console.error("Ошибка бота:", err.message));

// ---------- запуск ----------
await bot.telegram.setMyCommands([
  { command: "menu", description: "📋 Открыть меню" },
  { command: "test", description: "🧪 Начать тест" },
]);

bot.launch({ dropPendingUpdates: true });
console.log("✅ Бот запущен");

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
