import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";

export interface QueueMessageAttributes {
  correlationId?: string;
  reason?: string;
  originalMessageId?: string;
}

export interface QueueClient {
  enqueue(body: string, attributes?: QueueMessageAttributes): Promise<string>;
  sendToDlq(body: string, attributes?: QueueMessageAttributes): Promise<string>;
}

export class SqsQueueClient implements QueueClient {
  private readonly client: SQSClient;

  constructor(
    private readonly queueUrl: string,
    private readonly dlqUrl: string,
    client?: SQSClient,
  ) {
    this.client = client ?? new SQSClient({});
  }

  async enqueue(body: string, attributes?: QueueMessageAttributes): Promise<string> {
    return this.send(this.queueUrl, body, attributes);
  }

  async sendToDlq(body: string, attributes?: QueueMessageAttributes): Promise<string> {
    return this.send(this.dlqUrl, body, attributes);
  }

  private async send(
    url: string,
    body: string,
    attributes?: QueueMessageAttributes,
  ): Promise<string> {
    const messageAttributes: Record<string, { DataType: string; StringValue: string }> = {};
    if (attributes?.correlationId) {
      messageAttributes.correlationId = {
        DataType: "String",
        StringValue: attributes.correlationId,
      };
    }
    if (attributes?.reason) {
      messageAttributes.reason = {
        DataType: "String",
        StringValue: attributes.reason,
      };
    }
    if (attributes?.originalMessageId) {
      messageAttributes.originalMessageId = {
        DataType: "String",
        StringValue: attributes.originalMessageId,
      };
    }

    const res = await this.client.send(
      new SendMessageCommand({
        QueueUrl: url,
        MessageBody: body,
        MessageAttributes:
          Object.keys(messageAttributes).length > 0 ? messageAttributes : undefined,
      }),
    );

    return res.MessageId ?? "unknown";
  }
}
