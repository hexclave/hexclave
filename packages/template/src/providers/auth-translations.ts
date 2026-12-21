import { quetzalKeys, quetzalLocales } from "../generated/quetzal-translations";

type Locale = Parameters<typeof quetzalLocales.get>[0];
const spanish = ["Demasiados intentos. Vuelve a intentarlo en 10 minutos.", "Demasiados intentos. Vuelve a intentarlo en breve. Si la sesión caduca, vuelve a iniciar sesión."] as const;
const french = ["Trop de tentatives. Réessayez dans 10 minutes.", "Trop de tentatives. Réessayez dans quelques instants. Si votre session expire, reconnectez-vous."] as const;
const warnings: Record<Locale, readonly [string, string]> = {
  "de-DE": ["Zu viele Versuche. Bitte versuche es in 10 Minuten erneut.", "Zu viele Versuche. Versuche es gleich noch einmal. Wenn deine Sitzung abläuft, melde dich erneut an."],
  "en-US": ["Too many attempts. Please try again in 10 minutes.", "Too many attempts. Try again shortly. If your session expires, sign in again."],
  "es-419": spanish,
  "es-ES": spanish,
  "fr-CA": french,
  "fr-FR": french,
  "it-IT": ["Troppi tentativi. Riprova tra 10 minuti.", "Troppi tentativi. Riprova tra poco. Se la sessione scade, accedi di nuovo."],
  "ja-JP": ["試行回数が多すぎます。10分後にもう一度お試しください。", "試行回数が多すぎます。少し待ってから再度お試しください。セッションが切れた場合は、再度サインインしてください。"],
  "ko-KR": ["시도 횟수가 너무 많습니다. 10분 후에 다시 시도하세요.", "시도 횟수가 너무 많습니다. 잠시 후 다시 시도하세요. 세션이 만료되면 다시 로그인하세요."],
  "pt-BR": ["Muitas tentativas. Tente novamente em 10 minutos.", "Muitas tentativas. Tente novamente em breve. Se a sessão expirar, faça login novamente."],
  "pt-PT": ["Demasiadas tentativas. Tente novamente dentro de 10 minutos.", "Demasiadas tentativas. Tente novamente dentro de instantes. Se a sessão expirar, volte a iniciar sessão."],
  "zh-CN": ["尝试次数过多。请在 10 分钟后重试。", "尝试次数过多。请稍后重试。如果会话已过期，请重新登录。"],
  "zh-TW": ["嘗試次數過多。請在 10 分鐘後再試。", "嘗試次數過多。請稍後再試。如果工作階段已過期，請重新登入。"],
};

// Supply missing messages until Quetzal includes them. Use the same keys for
// rendering and customer overrides, and prefer generated translations once available.
export const translationKeys = new Map<string, string>(quetzalKeys);
for (const message of warnings["en-US"]) {
  if (!translationKeys.has(message)) translationKeys.set(message, message);
}

export function getTranslations(lang: Locale = "en-US") {
  const translations = new Map<string, string>(quetzalLocales.get(lang));
  const localized = quetzalLocales.has(lang) ? warnings[lang] : warnings["en-US"];
  warnings["en-US"].forEach((message, index) => {
    const key = translationKeys.get(message) ?? message;
    if (!translations.has(key)) translations.set(key, localized[index]);
  });
  return translations;
}
