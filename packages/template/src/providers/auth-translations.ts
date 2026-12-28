import { quetzalKeys, quetzalLocales } from "../generated/quetzal-translations";

type Locale = Parameters<typeof quetzalLocales.get>[0];
const spanish = ["Demasiados intentos. Vuelve a intentarlo en 10 minutos.", "Demasiados intentos. Espera hasta 10 minutos antes de volver a intentarlo. Si la sesión caduca, vuelve a iniciar sesión."] as const;
const french = ["Trop de tentatives. Réessayez dans 10 minutes.", "Trop de tentatives. Le délai avant de pouvoir réessayer peut atteindre 10 minutes. Si votre session expire, reconnectez-vous."] as const;
const warnings: Record<Locale, readonly [string, string]> = {
  "de-DE": ["Zu viele Versuche. Bitte versuche es in 10 Minuten erneut.", "Zu viele Versuche. Es kann bis zu 10 Minuten dauern, bis du es erneut versuchen kannst. Wenn deine Sitzung abläuft, melde dich erneut an."],
  "en-US": ["Too many attempts. Please try again in 10 minutes.", "Too many attempts. You may need to wait up to 10 minutes before retrying. If your session expires, sign in again."],
  "es-419": spanish,
  "es-ES": spanish,
  "fr-CA": french,
  "fr-FR": french,
  "it-IT": ["Troppi tentativi. Riprova tra 10 minuti.", "Troppi tentativi. Potresti dover attendere fino a 10 minuti prima di riprovare. Se la sessione scade, accedi di nuovo."],
  "ja-JP": ["試行回数が多すぎます。10分後にもう一度お試しください。", "試行回数が多すぎます。再試行まで最大10分かかる場合があります。セッションが切れた場合は、再度サインインしてください。"],
  "ko-KR": ["시도 횟수가 너무 많습니다. 10분 후에 다시 시도하세요.", "시도 횟수가 너무 많습니다. 다시 시도하려면 최대 10분까지 기다려야 할 수 있습니다. 세션이 만료되면 다시 로그인하세요."],
  "pt-BR": ["Muitas tentativas. Tente novamente em 10 minutos.", "Muitas tentativas. Talvez seja necessário aguardar até 10 minutos antes de tentar novamente. Se a sessão expirar, faça login novamente."],
  "pt-PT": ["Demasiadas tentativas. Tente novamente dentro de 10 minutos.", "Demasiadas tentativas. Poderá ter de aguardar até 10 minutos antes de tentar novamente. Se a sessão expirar, volte a iniciar sessão."],
  "zh-CN": ["尝试次数过多。请在 10 分钟后重试。", "尝试次数过多。您可能需要等待最多 10 分钟才能重试。如果会话已过期，请重新登录。"],
  "zh-TW": ["嘗試次數過多。請在 10 分鐘後再試。", "嘗試次數過多。您可能需要等待最多 10 分鐘才能再試。如果工作階段已過期，請重新登入。"],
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
