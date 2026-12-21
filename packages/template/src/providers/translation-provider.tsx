import { throwErr } from "@hexclave/shared/dist/utils/errors";
import { getTranslations, translationKeys } from "../lib/auth-translations";
import { TranslationProviderClient } from "./translation-provider-client";

export function TranslationProvider({ lang, translationOverrides, children }: {
  lang: Parameters<typeof getTranslations>[0],
  translationOverrides?: Record<string, string>,
  children: React.ReactNode,
}) {
  const localeWithOverrides = getTranslations(lang);
  for (const [orig, override] of Object.entries(translationOverrides ?? {})) {
    const key = translationKeys.get(orig) ?? throwErr(new Error(`Invalid translation override: Original key ${JSON.stringify(orig)} not found. Make sure you are passing the correct values into the translationOverrides property of the component.`));
    localeWithOverrides.set(key, override);
  }

  return <TranslationProviderClient quetzalKeys={translationKeys} quetzalLocale={localeWithOverrides}>
    {children}
  </TranslationProviderClient>;
}
