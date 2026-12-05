import botHandler from "./api/bot.js";
import {
  getBroadcastResultFromJob,
  getBroadcastTuning,
  mergeBroadcastJob,
  normalizeBroadcastJob,
  runBroadcastSlice,
} from "./broadcast-core.mjs";
import { jsonResponse } from "./worker-runtime.mjs";
import {
  BROADCAST_RUNNER_NAME,
  getTaskRunnerName,
  getModeRunnerName,
  getModeTtlMs,
  MODE_RUNNER_NAME_PREFIX,
  MODE_TTL_MS,
  TASK_RUNNER_NAME_PREFIX,
  TASK_TTL_MS,
} from "./runner-routing.mjs";
import { MONITOR_RUNNER_NAME, MONITOR_STATE_KEY, runWebhookMonitor } from "./webhook-monitor.mjs";
import { flushHealthCounters } from "./health-counters.mjs";
import { runApiGuard } from "./api-guard.mjs";
import {
  collectHealthReport,
  countersKey,
  formatHealthReport,
  getReportMark,
  isReportDue,
  LAST_REPORT_KEY,
  mergeCounters,
} from "./health-report.mjs";

const TASK_KEY = "long:tasks";
const BROADCAST_JOB_KEY = "broadcast:job";
const BROADCAST_JOB_TTL_MS = 60 * 60 * 1000;
const TASK_REARM_DELAY_MS = 50;
const MAX_TASKS_PER_OBJECT = 20;
const MAX_BROADCAST_JOB_BYTES = 1_500_000;
const MODE_KEY = "mode:user";
const MANUAL_REPORT_KEY = "health:last-manual";
const MANUAL_REPORT_COOLDOWN_MS = 30 * 1000;

export {
  BROADCAST_RUNNER_NAME,
  getTaskRunnerName,
  getModeRunnerName,
  MODE_RUNNER_NAME_PREFIX,
  MODE_TTL_MS,
  TASK_RUNNER_NAME_PREFIX,
};

function trimBroadcastJobToStorageLimit(job) {
  let candidate = job;

  while (JSON.stringify(candidate).length > MAX_BROADCAST_JOB_BYTES && candidate.chatIds.length > 0) {
    const currentSize = JSON.stringify(candidate).length;
    const ratio = MAX_BROADCAST_JOB_BYTES / currentSize;
    const targetLength = Math.min(
      candidate.chatIds.length - 1,
      Math.max(0, Math.floor(candidate.chatIds.length * ratio)),
    );
    const chatIds = candidate.chatIds.slice(0, targetLength);

    candidate = { ...candidate, chatIds };
  }

  return candidate;
}

export class AsyncRunner {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  get kind() {
    const name = String(this.state?.id?.name || "");

    if (name === BROADCAST_RUNNER_NAME || name.startsWith("broadcast:")) {
      return "broadcast";
    }

    if (name.startsWith(MODE_RUNNER_NAME_PREFIX)) {
      return "mode";
    }

    if (name === MONITOR_RUNNER_NAME) {
      return "monitor";
    }

    return "task";
  }

  // DO stub'ga `stub.fetch("https://...")` deb chaqirish mumkin — shuning uchun
  // string ham, Request ham qabul qilinadi.
  async fetch(request, init) {
    const req = typeof request === "string" ? new Request(request, init) : request;
    const url = new URL(req.url);

    if (req.method === "GET") {
      if (url.pathname === "/mode") {
        return this.handleModeGet(url);
      }

      return this.handleStatus();
    }

    if (req.method === "DELETE") {
      if (url.pathname === "/mode") {
        return this.handleModeSet({ userId: url.searchParams.get("userId"), mode: null });
      }

      return jsonResponse({ ok: false, error: "Unknown route" }, 404);
    }

    if (req.method !== "POST") {
      return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
    }

    let body = {};

    try {
      body = await req.json();
    } catch {
      body = {};
    }

    if (url.pathname === "/broadcast") {
      return this.handleBroadcastStart(body);
    }

    if (url.pathname === "/task") {
      return this.handleTaskSubmit(body);
    }

    if (url.pathname === "/mode") {
      return this.handleModeSet(body);
    }

    if (url.pathname === "/monitor") {
      return this.handleMonitor();
    }

    if (url.pathname === "/health-counters") {
      return this.handleHealthCounters(body);
    }

    if (url.pathname === "/health-report") {
      return this.handleHealthReportRequest(body);
    }

    if (url.pathname === "/api-guard") {
      return this.handleApiGuard(body);
    }

    return jsonResponse({ ok: false, error: "Unknown route" }, 404);
  }

  async handleModeGet(url) {
    if (this.kind !== "mode") {
      return jsonResponse({ ok: false, error: "Not a mode runner" }, 400);
    }

    const userId = String(url.searchParams.get("userId") || "");
    const stored = await this.state.storage.get(MODE_KEY);

    if (!stored || stored.userId !== userId || Date.now() - Number(stored.at || 0) > getModeTtlMs(stored.mode)) {
      return jsonResponse({ ok: true, mode: null });
    }

    return jsonResponse({ ok: true, mode: stored.mode || null });
  }

  async handleModeSet(body = {}) {
    if (this.kind !== "mode") {
      return jsonResponse({ ok: false, error: "Not a mode runner" }, 400);
    }

    const userId = String(body?.userId || "");
    const mode = body?.mode ? String(body.mode).slice(0, 32) : null;

    if (!userId) {
      return jsonResponse({ ok: false, error: "userId required" }, 400);
    }

    if (!mode) {
      await this.state.storage.delete(MODE_KEY);
      return jsonResponse({ ok: true, mode: null });
    }

    await this.state.storage.put(MODE_KEY, { userId, mode, at: Date.now() });

    return jsonResponse({ ok: true, mode });
  }

  async handleMonitor() {
    if (this.kind !== "monitor") {
      return jsonResponse({ ok: false, error: "Not a monitor runner" }, 400);
    }

    const result = await runWebhookMonitor({ env: this.env, storage: this.state.storage });
    let report = null;

    try {
      report = await this.sendDailyHealthReportIfDue(result.state);
    } catch (error) {
      console.error("[HEALTH_REPORT_ERROR]", error);
    }

    return jsonResponse({ ...result, state: undefined, report }, result.ok ? 200 : 500);
  }

  // Ommaviy API signallari (api-guard.mjs) — shubha bo'lsa guruh + adminlarga xabar.
  async handleApiGuard(body = {}) {
    if (this.kind !== "monitor") {
      return jsonResponse({ ok: false, error: "Not a monitor runner" }, 400);
    }

    const result = await runApiGuard({ env: this.env, storage: this.state.storage, batch: body.batch || {} });

    return jsonResponse(result);
  }

  async handleHealthCounters(body = {}) {
    if (this.kind !== "monitor") {
      return jsonResponse({ ok: false, error: "Not a monitor runner" }, 400);
    }

    const key = countersKey();
    const current = await this.state.storage.get(key);

    await this.state.storage.put(key, mergeCounters(current, body.delta));

    return jsonResponse({ ok: true });
  }

  async sendDailyHealthReportIfDue(monitorState = {}, now = Date.now()) {
    const lastReportMark = await this.state.storage.get(LAST_REPORT_KEY);

    if (!isReportDue(now, this.env, lastReportMark)) {
      return null;
    }

    // Avval belgilaymiz: yuborish yiqilsa ham har 10 daqiqada qayta urinmasin.
    await this.state.storage.put(LAST_REPORT_KEY, getReportMark(now, this.env));

    return this.sendHealthReport(this.env?.MAIN_GROUP_ID, monitorState, now);
  }

  // /statistics buyrug'i (faqat MAIN_GROUP'da — worker.mjs tekshiradi).
  async handleHealthReportRequest(body = {}, now = Date.now()) {
    if (this.kind !== "monitor") {
      return jsonResponse({ ok: false, error: "Not a monitor runner" }, 400);
    }

    const lastAt = Number(await this.state.storage.get(MANUAL_REPORT_KEY)) || 0;

    if (now - lastAt < MANUAL_REPORT_COOLDOWN_MS) {
      return jsonResponse({ ok: true, result: "cooldown" });
    }

    await this.state.storage.put(MANUAL_REPORT_KEY, now);

    const monitorState = (await this.state.storage.get(MONITOR_STATE_KEY)) || {};
    const result = await this.sendHealthReport(body.chatId, monitorState, now, body.replyTo);

    return jsonResponse({ ok: true, result });
  }

  async sendHealthReport(chatId, monitorState = {}, now = Date.now(), replyTo = null) {
    if (!chatId || !this.env?.TELEGRAM_BOT_TOKEN) {
      return "not_configured";
    }

    const report = await collectHealthReport({
      env: this.env,
      storage: this.state.storage,
      monitorState,
      botDb: (date) => botHandler.getDailyHealthDb(date),
      now,
    });
    const response = await fetch(`https://api.telegram.org/bot${this.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: formatHealthReport(report, { now }),
        parse_mode: "HTML",
        disable_web_page_preview: true,
        ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
      }),
    });

    if (!response.ok) {
      console.error("[HEALTH_REPORT_SEND_ERROR]", response.status, await response.text());
      return "send_failed";
    }

    return "sent";
  }

  async handleStatus() {
    const envProbe = ["TELEGRAM_BOT_TOKEN", "SUPABASE_URL"].map((key) => ({
      key,
      inProcessEnv: Boolean(process.env?.[key]),
      inEnv: Boolean(this.env?.[key]),
    }));

    if (this.kind === "broadcast") {
      const job = await this.state.storage.get(BROADCAST_JOB_KEY);

      return jsonResponse({
        ok: true,
        kind: this.kind,
        name: this.state?.id?.name || null,
        envProbe,
        job: job ? getBroadcastResultFromJob(job) : null,
        remaining: Array.isArray(job?.chatIds) ? job.chatIds.length : 0,
      });
    }

    const tasks = await this.readTasks();

    return jsonResponse({
      ok: true,
      kind: this.kind,
      name: this.state?.id?.name || null,
      envProbe,
      pendingTasks: tasks.length,
    });
  }

  // Uzoq ish (bot.js deferLongTask) — navbatga qo'yiladi, alarm bajaradi.
  async handleTaskSubmit(body = {}) {
    const task = body?.task;

    if (this.kind !== "task") {
      return jsonResponse({ ok: false, error: "Not a task runner" }, 400);
    }

    if (!task || typeof task !== "object" || !task.kind || !task.chatId) {
      return jsonResponse({ ok: false, error: "Invalid task" }, 400);
    }

    const tasks = await this.readTasks();

    if (tasks.length >= MAX_TASKS_PER_OBJECT) {
      return jsonResponse({ ok: false, error: "Runner busy" }, 429);
    }

    const taskId = task.updateId != null ? `${task.kind}:${task.updateId}` : `${task.kind}:${Date.now()}:${tasks.length}`;

    if (tasks.some((entry) => entry.id === taskId)) {
      return jsonResponse({ ok: true, duplicate: true });
    }

    tasks.push({ id: taskId, at: Date.now(), task });
    await this.state.storage.put(TASK_KEY, tasks);
    await this.state.storage.setAlarm(Date.now());

    return jsonResponse({ ok: true, queued: true, taskId });
  }

  async handleBroadcastStart(body = {}) {
    const payload = body?.payload || null;
    const adminChatId = body?.adminChatId ? String(body.adminChatId) : "";

    if (!payload) {
      return jsonResponse({ ok: false, error: "Missing payload" }, 400);
    }

    const running = await this.state.storage.get(BROADCAST_JOB_KEY);

    if (running && Array.isArray(running.chatIds) && running.chatIds.length > 0) {
      return jsonResponse({ ok: false, error: "Broadcast already running" }, 409);
    }

    const recipients = await botHandler.getBroadcastChatIds();

    if (!recipients.length) {
      console.error("[BROADCAST_NO_RECIPIENTS]");
      await this.sendReport(adminChatId, {
        total: 0,
        sent: 0,
        blocked: 0,
        inactive: 0,
        initiate: 0,
        errors: 0,
      });

      return jsonResponse({ ok: true, total: 0, started: false });
    }

    const job = normalizeBroadcastJob({
      id: body?.id ? String(body.id) : `bcast-${Date.now()}`,
      payload,
      adminChatId,
      chatIds: recipients,
      total: recipients.length,
    });
    const stored = trimBroadcastJobToStorageLimit(job);

    if (stored.total !== recipients.length) {
      console.error("[BROADCAST_AUDIENCE_TRUNCATED]", {
        from: recipients.length,
        to: stored.total,
      });
    }

    await this.state.storage.put(BROADCAST_JOB_KEY, stored);
    await this.state.storage.setAlarm(Date.now());

    return jsonResponse({ ok: true, queued: true, total: stored.total });
  }

  async readTasks() {
    const stored = await this.state.storage.get(TASK_KEY);

    if (!Array.isArray(stored)) {
      return [];
    }

    const now = Date.now();

    return stored.filter((task) => now - Number(task?.at || 0) < TASK_TTL_MS);
  }

  async alarm() {
    try {
      if (this.kind === "broadcast") {
        await this.drainBroadcast();
        return;
      }

      if (this.kind === "mode") {
        return;
      }

      await this.drainTasks();
    } catch (error) {
      // Alarm faqat 6 marta qayta uriniladi — keyingi alarmni o'zimiz
      // qo'yib qo'yamiz, aks holda zanjir butunlay to'xtab qoladi.
      console.error("[ASYNC_RUNNER_ALARM_ERROR]", error);

      try {
        await this.state.storage.setAlarm(Date.now() + 1000);
      } catch (rearmError) {
        console.error("[ASYNC_RUNNER_ALARM_REARM_ERROR]", rearmError);
      }
    }
  }

  // Bitta alarm — bitta ish (ko'pi bilan ~90 s); keyingisi uchun alarm qayta qo'yiladi.
  // Ish storage'dan bajarilishidan OLDIN olinadi: yiqilsa ham qayta bajarilmaydi
  // (pul/limit ikki marta ketmasin).
  async drainTasks() {
    const tasks = await this.readTasks();
    const entry = tasks.shift();
    await this.state.storage.put(TASK_KEY, tasks);

    if (entry?.task) {
      try {
        await botHandler.runLongTask(entry.task, { ctx: this.state });
      } catch (error) {
        console.error("[ASYNC_RUNNER_TASK_ERROR]", error);
      }

      await flushHealthCounters(this.env);
    }

    if (tasks.length > 0) {
      await this.state.storage.setAlarm(Date.now() + TASK_REARM_DELAY_MS);
    }
  }

  async drainBroadcast() {
    const stored = await this.state.storage.get(BROADCAST_JOB_KEY);

    if (!stored) {
      return;
    }

    if (Date.now() - Number(stored.updatedAt || 0) > BROADCAST_JOB_TTL_MS) {
      await this.finishBroadcast(stored, true);
      return;
    }

    const tune = getBroadcastTuning(this.env);
    const slice = await runBroadcastSlice({
      env: this.env,
      job: stored,
      tune,
      deadlineAt: Date.now() + tune.runBudgetMs,
      cooldownUntil: stored.cooldownUntil,
    });

    const job = mergeBroadcastJob(stored, slice);

    if (slice.finished) {
      await this.finishBroadcast(job, false);
      return;
    }

    await this.state.storage.put(BROADCAST_JOB_KEY, job);

    const rearmDelay = Math.max(0, job.cooldownUntil - Date.now());

    await this.state.storage.setAlarm(Date.now() + rearmDelay);
  }

  async finishBroadcast(job, expired) {
    await this.state.storage.delete(BROADCAST_JOB_KEY);

    if (expired) {
      console.error("[BROADCAST_JOB_EXPIRED]");
    }

    await this.sendReport(job?.adminChatId, getBroadcastResultFromJob(job));
  }

  async sendReport(adminChatId, result) {
    if (!adminChatId) {
      return;
    }

    try {
      await botHandler.sendBroadcastReport(adminChatId, result);
    } catch (error) {
      console.error("[BROADCAST_REPORT_ERROR]", error);
    }
  }
}
