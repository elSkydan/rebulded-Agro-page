/**
 * Central site configuration.
 * All deployment-specific values come from environment variables
 * so the same build can be promoted between environments.
 */
export const siteConfig = {
  name: 'Agro Aggregator',
  title: 'Вспашка, целина і покос у Харкові — Agro Aggregator',
  description:
    'Вспашка городу, обробка целини і покос трави в Харкові. Дизельний мотоблок Powercraft МБ 1012Д, ' +
    'виїзд сьогодні. Оранка від 300 грн/сот., покіс від 200 грн/сот. Оплата після виконання роботи. Тел. +38 (067) 902-03-26.',
  url: process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3001',
  /** Displayed phone (footer / navbar / tel: links) */
  phone: process.env.NEXT_PUBLIC_PHONE ?? '+380679020326',
  phoneDisplay: process.env.NEXT_PUBLIC_PHONE_DISPLAY ?? '+38 (067) 902-03-26',
  email: process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? 'info@agro-aggregator.com.ua',
  workingHours: 'Пн–Нд: 7:00 – 20:00',
  /** Single response-time promise used across the site. */
  callbackPromise: 'Передзвонимо протягом 15 хвилин у робочий час (7:00–20:00)',
  /** Single service-area wording used across the site. */
  serviceArea: 'Харків і область',
  serviceAreaNotice: 'Працюємо в Харкові та області. Інші міста — за домовленістю.',
  /** Active service region for SEO / local intent */
  region: 'Харків',
  /** Locative case («у Харкові») — do not append endings to `region`. */
  regionLocative: 'Харкові',
  /** City the landing sells to — backend requires a valid city_id */
  defaultCityId: Number(process.env.NEXT_PUBLIC_DEFAULT_CITY_ID ?? 1),
  /**
   * Public Google Business Profile reviews URL.
   * Replace with the real GBP link when the listing is ready.
   */
  googleReviewsUrl:
    process.env.NEXT_PUBLIC_GOOGLE_REVIEWS_URL ??
    'https://www.google.com/maps/search/?api=1&query=Agro+Aggregator+Kharkiv',
  /**
   * Telegram deep-link for contractors (`/start contractor`).
   * Prefer NEXT_PUBLIC_CONTRACTOR_BOT_URL, else build from
   * NEXT_PUBLIC_TELEGRAM_BOT_USERNAME (no @). Empty → page falls back to phone.
   */
  contractorBotUrl: (() => {
    const explicit = process.env.NEXT_PUBLIC_CONTRACTOR_BOT_URL?.trim();
    if (explicit) return explicit;
    const user = process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME?.replace(/^@/, '').trim();
    if (user) return `https://t.me/${user}?start=contractor`;
    return '';
  })(),
  /** Legal entity stubs — replace with real FOP details before production legal use. */
  legal: {
    entityName: process.env.NEXT_PUBLIC_LEGAL_ENTITY_NAME ?? 'ФОП «Agro Aggregator» (чернетка)',
    edrpou: process.env.NEXT_PUBLIC_LEGAL_EDRPOU ?? '0000000000',
    address:
      process.env.NEXT_PUBLIC_LEGAL_ADDRESS ?? 'м. Харків, Україна (юридична адреса — уточнюється)',
  },
} as const;
