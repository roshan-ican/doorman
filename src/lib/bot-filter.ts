const PREVIEW_BOT_PATTERNS: RegExp[] = [
  /LinkedInBot/i,
  /WhatsApp/i,
  /Slackbot/i,
  /Slack-ImgProxy/i,
  /Twitterbot/i,
  /facebookexternalhit/i,
  /Facebot/i,
  /Discordbot/i,
  /TelegramBot/i,
  /Googlebot/i,
  /bingbot/i,
  /DuckDuckBot/i,
  /Baiduspider/i,
  /YandexBot/i,
  /Applebot/i,
  /Embedly/i,
  /Iframely/i,
  /Preview/i,
  /HeadlessChrome/i,
  /PhantomJS/i,
  /curl\//i,
  /Wget\//i,
  /python-requests/i,
  /Go-http-client/i,
];

export function isPreviewBot(userAgent?: string): boolean {
  if (!userAgent || userAgent.trim() === "") {
    return true;
  }
  return PREVIEW_BOT_PATTERNS.some((pattern) => pattern.test(userAgent));
}
