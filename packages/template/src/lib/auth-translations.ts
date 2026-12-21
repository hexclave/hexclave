import { quetzalKeys, quetzalLocales } from "../generated/quetzal-translations";

type Locale = Parameters<typeof quetzalLocales.get>[0];
const spanish = ["Demasiados intentos. Vuelve a intentarlo en 10 minutos.", "Demasiados intentos. Espera 10 minutos y vuelve a iniciar sesión."] as const;
const french = ["Trop de tentatives. Réessayez dans 10 minutes.", "Trop de tentatives. Attendez 10 minutes, puis reconnectez-vous."] as const;
const warnings: Record<Locale, readonly [string, string]> = {
  "de-DE": ["Zu viele Versuche. Bitte versuche es in 10 Minuten erneut.", "Zu viele Versuche. Warte 10 Minuten und melde dich dann erneut an."],
  "en-US": ["Too many attempts. Please try again in 10 minutes.", "Too many attempts. Wait 10 minutes, then start sign-in again."],
  "es-419": spanish,
  "es-ES": spanish,
  "fr-CA": french,
  "fr-FR": french,
  "it-IT": ["Troppi tentativi. Riprova tra 10 minuti.", "Troppi tentativi. Attendi 10 minuti, poi accedi di nuovo."],
  "ja-JP": ["試行回数が多すぎます。10分後にもう一度お試しください。", "試行回数が多すぎます。10分待ってから、もう一度サインインしてください。"],
  "ko-KR": ["시도 횟수가 너무 많습니다. 10분 후에 다시 시도하세요.", "시도 횟수가 너무 많습니다. 10분 후에 다시 로그인하세요."],
  "pt-BR": ["Muitas tentativas. Tente novamente em 10 minutos.", "Muitas tentativas. Aguarde 10 minutos e faça login novamente."],
  "pt-PT": ["Demasiadas tentativas. Tente novamente dentro de 10 minutos.", "Demasiadas tentativas. Aguarde 10 minutos e volte a iniciar sessão."],
  "zh-CN": ["尝试次数过多。请在 10 分钟后重试。", "尝试次数过多。请等待 10 分钟，然后重新登录。"],
  "zh-TW": ["嘗試次數過多。請在 10 分鐘後再試。", "嘗試次數過多。請等待 10 分鐘，然後重新登入。"],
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
