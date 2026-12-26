export interface AlertMessage {
  title: string;
  source: string;
  eventId: string;
  type: string;
  correlationId: string;
  summary: string;
  /** Optional pre-formatted human-readable alert body (used for visitor & link intelligence). */
  formattedText?: string;
}

export interface Notifier {
  sendAlert(message: AlertMessage): Promise<void>;
}

export class TransientNotificationError extends Error {
  readonly transient = true;
  constructor(
    message: string,
    readonly statusCode?: number,
  ) {
    super(message);
    this.name = "TransientNotificationError";
  }
}

export class TelegramNotifier implements Notifier {
  constructor(
    private readonly getCredentials: () => Promise<{ botToken: string; chatId: string }>,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async sendAlert(message: AlertMessage): Promise<void> {
    const { botToken, chatId } = await this.getCredentials();
    const text =
      message.formattedText ??
      [
        `[Doorman] ${message.title}`,
        `Source: ${message.source} | Type: ${message.type}`,
        `Event: ${message.eventId}`,
        `Correlation: ${message.correlationId}`,
        message.summary ? `\n${message.summary}` : "",
      ]
        .filter(Boolean)
        .join("\n");

    const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
      }),
    });

    if (!response.ok) {
      // 429 and 5xx are transient and should trigger SQS partial-batch retry
      if (response.status === 429 || response.status >= 500) {
        throw new TransientNotificationError(
          `Telegram API transient error (${response.status})`,
          response.status,
        );
      }
      throw new Error(`Telegram API rejected message (${response.status})`);
    }
  }
}
