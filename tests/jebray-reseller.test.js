const assert = require("node:assert/strict");
const test = require("node:test");

const { JebrayResellerError, requestChangeEmail, requestDeviceLogout, requestResellerHistory } = require("../api/_jebray-reseller.js");

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

test("Jebray device logout sends only the selected step and keeps the reseller key server-side", async () => {
  const calls = [];
  const result = await requestDeviceLogout({
    type: "send-code",
    email: "owner@example.test",
    password: "Pass1234",
    code: "111111",
  }, {
    apiKey: "test-reseller-key",
    fetchImpl: async (url, options) => {
      calls.push({ url, options, body: JSON.parse(options.body) });
      return jsonResponse({ success: true, message: "Verification code sent to email" });
    },
  });

  assert.deepEqual(result, { ok: true, type: "send-code", cost: null });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.jebray.com/reseller/v1/logout");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers["X-API-Key"], "test-reseller-key");
  assert.deepEqual(calls[0].body, {
    type: "send-code",
    email: "owner@example.test",
    password: "Pass1234",
  });
});

test("Jebray device logout rejects invalid inputs before making a provider request", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return jsonResponse({ success: true });
  };
  const options = { apiKey: "test-reseller-key", fetchImpl };

  await assert.rejects(
    requestDeviceLogout({ type: "send-code", email: "owner@example.test", password: "weak" }, options),
    (error) => error instanceof JebrayResellerError && error.reason === "invalid_password"
  );
  await assert.rejects(
    requestDeviceLogout({ type: "verify-code1", email: "owner@example.test", code: "12ab" }, options),
    (error) => error instanceof JebrayResellerError && error.reason === "invalid_code"
  );
  await assert.rejects(
    requestDeviceLogout({ type: "cancel", email: "bad-email" }, options),
    (error) => error instanceof JebrayResellerError && error.reason === "invalid_email"
  );
  assert.equal(calls, 0);
});

test("Jebray final-step transport failure is reported as an unknown outcome without retry", async () => {
  let calls = 0;
  await assert.rejects(
    requestDeviceLogout({ type: "verify-code2", email: "owner@example.test", code: "123456" }, {
      apiKey: "test-reseller-key",
      fetchImpl: async () => {
        calls += 1;
        throw new Error("connection lost");
      },
    }),
    (error) => error instanceof JebrayResellerError && error.reason === "result_unknown"
  );
  assert.equal(calls, 1);
});

test("Jebray final-step response exposes only documented cost, not arbitrary provider fields", async () => {
  const result = await requestDeviceLogout({
    type: "verify-code2",
    email: "owner@example.test",
    code: "654321",
  }, {
    apiKey: "test-reseller-key",
    fetchImpl: async () => jsonResponse({
      success: true,
      message: "All devices logged out successfully",
      cost: 25000,
      balance_after: 405000,
      password: "should-not-be-returned",
    }),
  });

  assert.deepEqual(result, { ok: true, type: "verify-code2", cost: 25000 });
});

test("Jebray device logout never falls back to FULL_INFO_API_KEY", async () => {
  const saved = { r: process.env.JEBRAY_RESELLER_API_KEY, f: process.env.FULL_INFO_API_KEY };
  delete process.env.JEBRAY_RESELLER_API_KEY;
  process.env.FULL_INFO_API_KEY = "full-info-key";
  let calls = 0;
  try {
    await assert.rejects(
      requestDeviceLogout({ type: "cancel", email: "owner@example.test" }, { fetchImpl: async () => { calls += 1; return jsonResponse({ success: true }); } }),
      (error) => error instanceof JebrayResellerError && error.reason === "not_configured"
    );
    assert.equal(calls, 0);
  } finally {
    if (saved.r === undefined) delete process.env.JEBRAY_RESELLER_API_KEY; else process.env.JEBRAY_RESELLER_API_KEY = saved.r;
    if (saved.f === undefined) delete process.env.FULL_INFO_API_KEY; else process.env.FULL_INFO_API_KEY = saved.f;
  }
});

async function reasonFor(fn) {
  try {
    await fn();
  } catch (error) {
    assert.ok(error instanceof JebrayResellerError);
    return error.reason;
  }
  assert.fail("expected JebrayResellerError");
}

test("Jebray 'service disabled' is not misread as an invalid email", async () => {
  const disabled = async () => jsonResponse({ success: false, error: "Change Email is currently disabled" }, 503);
  assert.equal(
    await reasonFor(() => requestChangeEmail({ step: "start", email: "player44@example.test" }, { apiKey: "k", fetchImpl: disabled })),
    "provider_disabled"
  );
  assert.equal(
    await reasonFor(() => requestChangeEmail({ step: "set_new_email", sessionId: "sess-123456", emailNew: "new@example.test" }, { apiKey: "k", fetchImpl: disabled })),
    "provider_disabled"
  );
  const logoutDisabled = async () => jsonResponse({ success: false, error: "Device Logout is currently disabled" }, 503);
  assert.equal(
    await reasonFor(() => requestDeviceLogout({ type: "send-code", email: "player44@example.test", password: "Pass1234" }, { apiKey: "k", fetchImpl: logoutDisabled })),
    "provider_disabled"
  );
});

test("Jebray genuine email errors still map to invalid_email", async () => {
  const bad = async () => jsonResponse({ success: false, error: "Invalid email format" }, 400);
  assert.equal(
    await reasonFor(() => requestChangeEmail({ step: "start", email: "player44@example.test" }, { apiKey: "k", fetchImpl: bad })),
    "invalid_email"
  );
});

test("Jebray 'cannot reach game server' maps to provider_unreachable, not a user error", async () => {
  const down = async () => jsonResponse({ success: false, error: "Gagal terhubung ke server. Silakan coba lagi dalam beberapa saat." }, 400);
  assert.equal(
    await reasonFor(() => requestChangeEmail({ step: "login", sessionId: "sess-123456", code: "123456" }, { apiKey: "k", fetchImpl: down })),
    "provider_unreachable"
  );
  assert.equal(
    await reasonFor(() => requestDeviceLogout({ type: "send-code", email: "player44@example.test", password: "Pass1234" }, { apiKey: "k", fetchImpl: down })),
    "provider_unreachable"
  );
});

test("Jebray 'code wrong or expired' is a wrong code, not a provider key error", async () => {
  const expired = async () => jsonResponse({ success: false, error: "Kode verifikasi salah atau expired." }, 400);
  assert.equal(
    await reasonFor(() => requestDeviceLogout({ type: "verify-code1", email: "player44@example.test", code: "123456" }, { apiKey: "k", fetchImpl: expired })),
    "wrong_code"
  );
  assert.equal(
    await reasonFor(() => requestChangeEmail({ step: "login", sessionId: "sess-123456", code: "123456" }, { apiKey: "k", fetchImpl: expired })),
    "wrong_code"
  );
  // Haqiqiy kalit xatosi baribir provider_auth.
  const badKey = async () => jsonResponse({ success: false, error: "Invalid API key" }, 401);
  assert.equal(
    await reasonFor(() => requestDeviceLogout({ type: "verify-code1", email: "player44@example.test", code: "123456" }, { apiKey: "k", fetchImpl: badKey })),
    "provider_auth"
  );
});

test("Jebray history asks for the maximum and reports failures without throwing", async () => {
  const calls = [];
  const ok = await requestResellerHistory({ apiKey: "k", fetchImpl: async (url, options) => {
    calls.push([url, options.headers["X-API-Key"]]);
    return jsonResponse({ success: true, history: [{ endpoint: "logout" }] });
  } });
  assert.deepEqual(calls, [["https://api.jebray.com/reseller/v1/history?limit=50", "k"]]);
  assert.deepEqual(ok, { ok: true, history: [{ endpoint: "logout" }] });
  assert.deepEqual(await requestResellerHistory({ apiKey: "k", fetchImpl: async () => jsonResponse({ success: false }, 429) }), { ok: false, reason: "http_429" });
  await requestResellerHistory({ apiKey: "k", endpoint: "unbind_confirm", fetchImpl: async (url) => {
    assert.equal(url, "https://api.jebray.com/reseller/v1/history?limit=50&endpoint=unbind_confirm");
    return jsonResponse({ success: true, history: [] });
  } });
  assert.deepEqual(await requestResellerHistory({ apiKey: "" }), { ok: false, reason: "not_configured" });
});
