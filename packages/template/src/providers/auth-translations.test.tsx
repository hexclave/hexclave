import { expect, it } from "vitest";
import { quetzalLocales } from "../generated/quetzal-translations";
import { getTranslations, translationKeys } from "./auth-translations";

it("provides both retry warnings for every supported locale", () => {
  for (const message of ["Too many attempts. Please try again in 10 minutes.", "Too many attempts. You may need to wait up to 10 minutes before retrying. If your session expires, sign in again."]) {
    const key = translationKeys.get(message);
    if (!key) throw new Error(`Missing translation key: ${message}`);
    for (const locale of quetzalLocales.keys()) {
      const translated = getTranslations(locale).get(key);
      expect(translated).toContain("10");
      if (locale !== "en-US") expect(translated).not.toBe(message);
    }
  }
});
