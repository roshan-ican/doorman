const PREVIEW_BOT_PATTERNS: RegExp[] = [
  /LinkedInBot/i,
  /WhatsApp/i,
  /Slackbot/i,
  /Slack-ImgProxy/i,
  /Twitterbot/i,
  /facebookexternalhit/i,
  /facebookcatalog/i,
  /meta-externalagent/i,
  /meta-externalfetcher/i,
  /Facebot/i,
  /Discordbot/i,
  /TelegramBot/i,
  /Googlebot/i,
  /bingbot/i,
  /DuckDuckBot/i,
  /Baiduspider/i,
  /YandexBot/i,
  /Applebot/i,
  /Bytespider/i,
  /TikTok/i,
  /Pinterestbot/i,
  /Snapchat/i,
  /Embedly/i,
  /Iframely/i,
  /Preview/i,
  /HeadlessChrome/i,
  /PhantomJS/i,
  /Puppeteer/i,
  /Playwright/i,
  /Lighthouse/i,
  /curl\//i,
  /Wget\//i,
  /python-requests/i,
  /Go-http-client/i,
];

const DATACENTER_SCANNER_ORG_PATTERNS: RegExp[] = [
  /\bmeta platforms\b/i,
  /\bfacebook\b/i,
  /\bamazon\.com\b/i,
  /\bamazon technologies\b/i,
  /\bamazon data services\b/i,
  /\bamazon web services\b/i,
  /\bgoogle cloud\b/i,
  /\bmicrosoft azure\b/i,
  /\bdigitalocean\b/i,
  /\bhetzner\b/i,
  /\bovh\b/i,
  /\blinode\b/i,
  /\bvultr\b/i,
  /\boracle cloud\b/i,
  /\balibaba\b/i,
  /\bbytedance\b/i,
  /\bcloudflare\b/i,
  /\bfastly\b/i,
  /\bakamai\b/i,
  /\bdatacamp\b/i,
  /\bm247\b/i,
];

export function isPreviewBot(userAgent?: string): boolean {
  if (!userAgent || userAgent.trim() === "") {
    return true;
  }
  return PREVIEW_BOT_PATTERNS.some((pattern) => pattern.test(userAgent));
}

/**
 * Detects automated link-safety crawlers (e.g. Meta/Instagram/Threads/AWS scanners)
 * that spoof normal Chrome User-Agents and execute JS from hosting/platform data centers.
 * Applied only to passive page visits (`action === "visit"`), never to explicit user clicks.
 */
export function isDatacenterScannerOrg(org?: string): boolean {
  if (!org || !org.trim()) return false;
  return DATACENTER_SCANNER_ORG_PATTERNS.some((pattern) => pattern.test(org));
}
