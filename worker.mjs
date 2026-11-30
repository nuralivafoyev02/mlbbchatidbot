import handler from "./api/bot.js";
import {
  getBroadcastTuning,
  mergeBroadcastJob,
  normalizeBroadcastJob,
  runBroadcastSlice,
} from "./broadcast-core.mjs";
import { AsyncRunner } from "./async-runner.mjs";
import { MONITOR_CRON, MONITOR_RUNNER_NAME } from "./webhook-monitor.mjs";
import { runApiTokenReminders } from "./api-token-reminders.mjs";
import { flushHealthCounters } from "./health-counters.mjs";
import { handlePublicApi, isPublicApiPath } from "./public-api.mjs";
import {
  createVercelRequest,
  isAuthorizedWebhook,
  jsonResponse,
  parseRequestBody,
  runVercelHandler,
} from "./worker-runtime.mjs";

const STATISTICS_COMMAND_RE = /^\/statistics(?:@(\w+))?(?:\s|$)/i;
const BROADCAST_QUEUE_NAME = "mlbbchatidbot-broadcast";
const RUNNER_BASE_URL = "https://async-runner.internal";
const QUEUE_MESSAGE_WARN_BYTES = 100_000;

export { AsyncRunner };

export default {
  async fetch(request, env, ctx) {
    // Ommaviy API (/v1/*) — webhook'dan oldin, body o'qilmasdan.
    if (isPublicApiPath(new URL(request.url).pathname)) {
      return handlePublicApi(request, env, ctx);
    }

    const body = await parseRequestBody(request);
    const req = createVercelRequest(request, body);

    if (isStatisticsCommand(body, env) && isAuthorizedWebhook(request, env)) {
      ctx?.waitUntil?.(requestHealthReport(body.message, env));

      return jsonResponse({ ok: true });
    }

    const response = await runVercelHandler(req, env, ctx);
    ctx?.waitUntil?.(flushHealthCounters(env));

    return response;
  },

  async queue(batch, env) {
    if (batch.queue === BROADCAST_QUEUE_NAME) {
      for (const message of batch.messages) {
        try {
          await processBroadcastMessage(message.body, env);
        } catch (error) {
          console.error("[QUEUE_BROADCAST_ERROR]", error);
        }

        if (typeof message.ack === "function") {
          message.ack();
        }
      }

      return;
    }

    // Boshqa navbatlar ishlatilmaydi — xabarlar shunchaki tasdiqlanadi.
    for (const message of batch.messages) {
      console.error("[QUEUE_UNKNOWN]", batch.queue);
      if (typeof message.ack === "function") {
        message.ack();
      }
    }
  },

  async scheduled(event, env, ctx) {
    // Har cron o'z ishiga: webhook kuzatuvi kunlik hisobotni qo'zg'atmasligi kerak.
    if (event?.cron === MONITOR_CRON) {
      // API kalitlari: muddat tugashiga 7 kun qolganda egasiga va adminlarga
      // (soatiga bir marta, faqat API_TOKEN_REMINDERS=true bo'lgan prod Worker'da).
      const reminders = runApiTokenReminders({ env, now: Number(event.scheduledTime) || Date.now() })
        .catch((error) => console.error("[API_TOKEN_REMINDERS_ERROR]", error?.message || error));
      if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(reminders);
      await runWebhookMonitorCheck(env);
      await reminders;
      return;
    }

    try {
      await handler.sendDailyUsageReport(env);
    } catch (error) {
      console.error("[DAILY_USAGE_REPORT_ERROR]", error);
    }
  },
};

// /statistics faqat MAIN_GROUP'da; boshqa chatlarda odatdagi handler'ga o'tadi.
// Guruhda ikkala bot (prod/dev) bo'lsa, @username'siz buyruqqa ikkalasi javob beradi.
export function isStatisticsCommand(update, env = {}) {
  const message = update?.message;
  const match = String(message?.text || "").trim().match(STATISTICS_COMMAND_RE);

  if (!match || !env.MAIN_GROUP_ID || String(message.chat?.id) !== String(env.MAIN_GROUP_ID)) {
    return false;
  }

  return !match[1] || match[1].toLowerCase() === String(env.TELEGRAM_BOT_USERNAME || "").toLowerCase();
}

async function requestHealthReport(message, env) {
  const namespace = env?.ASYNC_RUNNER;

  if (!namespace || typeof namespace.idFromName !== "function") {
    console.error("[STATISTICS_NO_RUNNER]");
    return;
  }

  try {
    const stub = namespace.get(namespace.idFromName(MONITOR_RUNNER_NAME));
    const response = await stub.fetch(`${RUNNER_BASE_URL}/health-report`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chatId: message.chat.id, replyTo: message.message_id }),
    });

    if (!response.ok) {
      console.error("[STATISTICS_RUNNER_ERROR]", response.status, await response.text());
    }
  } catch (error) {
    console.error("[STATISTICS_ERROR]", error);
  }
}

async function runWebhookMonitorCheck(env) {
  const namespace = env?.ASYNC_RUNNER;

  if (!namespace || typeof namespace.idFromName !== "function") {
    console.error("[WEBHOOK_MONITOR_NO_RUNNER]");
    return;
  }

  try {
    const stub = namespace.get(namespace.idFromName(MONITOR_RUNNER_NAME));
    const response = await stub.fetch(`${RUNNER_BASE_URL}/monitor`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });

    if (!response.ok) {
      console.error("[WEBHOOK_MONITOR_RUNNER_ERROR]", response.status, await response.text());
    }
  } catch (error) {
    console.error("[WEBHOOK_MONITOR_ERROR]", error);
  }
}

async function processBroadcastMessage(body = {}, env = {}) {
  const job = normalizeBroadcastJob(body);

  if (!job.payload) {
    return;
  }

  if (job.chatIds.length === 0) {
    const recipients = await handler.getBroadcastChatIds();

    if (!recipients.length) {
      console.error("[QUEUE_BROADCAST_EMPTY_RECIPIENTS]");
      await sendBroadcastReportSafe(job.adminChatId, {
        total: 0,
        sent: 0,
        blocked: 0,
        inactive: 0,
        initiate: 0,
        errors: 0,
      });
      return;
    }

    job.chatIds = recipients;
    job.total = recipients.length;
  }

  const tune = getBroadcastTuning(env);
  const slice = await runBroadcastSlice({
    env,
    job,
    tune,
    deadlineAt: Date.now() + tune.runBudgetMs,
    cooldownUntil: job.cooldownUntil,
  });
  const nextJob = mergeBroadcastJob(job, slice);

  if (!slice.finished && env?.BROADCAST_QUEUE?.send) {
    try {
      await env.BROADCAST_QUEUE.send(toQueueMessage(nextJob));
      return;
    } catch (error) {
      console.error("[QUEUE_BROADCAST_CONTINUE_ERROR]", error);
    }
  }

  await sendBroadcastReportSafe(nextJob.adminChatId, {
    total: nextJob.total,
    sent: nextJob.sent,
    blocked: nextJob.blocked,
    inactive: nextJob.inactive,
    initiate: nextJob.initiate,
    errors: nextJob.errors,
  });
}

function toQueueMessage(job) {
  const message = {
    chatIds: job.chatIds,
    payload: job.payload,
    adminChatId: job.adminChatId,
    total: job.total,
    sent: job.sent,
    blocked: job.blocked,
    inactive: job.inactive,
    initiate: job.initiate,
    errors: job.errors,
    rateLimited: job.rateLimited,
    cooldownUntil: job.cooldownUntil,
  };
  const size = JSON.stringify(message).length;

  if (size > QUEUE_MESSAGE_WARN_BYTES) {
    console.error("[QUEUE_BROADCAST_MESSAGE_LARGE]", { bytes: size, remaining: job.chatIds.length });
  }

  return message;
}

async function sendBroadcastReportSafe(adminChatId, result) {
  if (!adminChatId) {
    return;
  }

  try {
    await handler.sendBroadcastReport(adminChatId, result);
  } catch (error) {
    console.error("[QUEUE_BROADCAST_REPORT_ERROR]", error);
  }
}

