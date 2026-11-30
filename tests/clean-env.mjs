// Testlar faqat o'zlari qo'ygan sozlamalar bilan ishlashi kerak. Terminalda
// loyiha .env qiymatlari export qilingan bo'lsa (MAIN_GROUP_ID, SUPABASE_URL...),
// ular testlarga sizib, natijani buzadi — shuning uchun har test jarayoni
// boshida loyiha o'zgaruvchilari tozalanadi (`npm test` → --import).
const PROJECT_ENV = /^(TELEGRAM_|SUPABASE_|ADMIN_|SUPPORT_|MAIN_GROUP|MLBB_|FULL_INFO|JEBRAY_|HAMYON|ELDERPAY|WALLET_|WEBAPP_|MINIAPP_|ACCOUNT_MINIAPP|ADVANCED_SERVER|BROADCAST_|SHOP_|BOT_|CF_|API_TOKEN|TELEGRAPH_|PUBLIC_API)/;

for (const key of Object.keys(process.env)) {
  if (PROJECT_ENV.test(key)) delete process.env[key];
}
