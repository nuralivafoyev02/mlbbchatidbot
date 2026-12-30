// ---------------------------------------------------------------------------
// Funksiya holatini o'qish/yozish — boshqaruv paneli va admin panel uchun bitta
// yo'l. Referal (shared) botga emas, umumiy referral_config'ga yoziladi.
// O'qishda xato yutilmaydi: panel noto'g'ri "yoqilgan" ko'rsatmasin.
// ---------------------------------------------------------------------------
const toggles = require("./_service-toggles.js");
const referral = require("./_referral.js");

async function loadFeatureStates(request, key) {
  const [stored, config] = await Promise.all([toggles.readServiceToggles(request, key), referral.loadReferralConfig(request)]);
  return { ...toggles.normalizeServiceToggles(stored), referral: config.enabled };
}

async function setFeatureState(request, key, featureId, enabled) {
  const feature = toggles.getFeature(featureId);
  if (!feature) throw new Error("unknown_feature");
  if (feature.id === "referral") {
    const config = await referral.loadReferralConfig(request);
    await referral.saveReferralConfig(request, { ...config, enabled });
    return;
  }
  await toggles.saveServiceToggle(request, key, feature.id, enabled);
}

module.exports = { loadFeatureStates, setFeatureState };
