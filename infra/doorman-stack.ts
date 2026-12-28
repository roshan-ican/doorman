import path from "node:path";
import { fileURLToPath } from "node:url";
import * as cdk from "aws-cdk-lib";
import * as budgets from "aws-cdk-lib/aws-budgets";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as eventSources from "aws-cdk-lib/aws-lambda-event-sources";
import { NodejsFunction, OutputFormat } from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as sqs from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HANDLERS_DIR = path.resolve(__dirname, "../src/handlers");

export interface DoormanStackProps extends cdk.StackProps {
  /** Optional email for AWS Budgets monthly billing alert ($5 default). */
  budgetEmail?: string;
  /** Monthly budget cap in USD (default: 5). */
  budgetLimitUsd?: number;
  /** Allowed CORS origins for POST /webhooks/visit (default: ["*"]). */
  allowedVisitOrigins?: string[];
  /** Optional external URL to ping every 5 minutes (defaults to Ingest /health). */
  healthCheckUrl?: string;
  /** Optional static fallback map of slug -> targetUrl for GET /r/{slug}?ref=... */
  redirectTargets?: Record<string, string>;
  /**
   * Set true only on AWS accounts whose Lambda concurrency quota exceeds the
   * default new-account limit of 10 (AWS requires >=10 unreserved executions).
   */
  enableReservedConcurrency?: boolean;
}

const DEFAULT_REDIRECT_TARGETS: Record<string, string> = {
  github: "https://github.com/roshan-ican",
  linkedin: "https://www.linkedin.com/in/roshan-ican/",
  portfolio: "https://roshansahani.dev/?ref=resume",
  cal: "https://cal.com/roshan-ican-ysw53g/15min",
  resume: "https://drive.google.com/file/d/1tfBjHOpDSMxA-Xmlefhp7PyyAj5BYI3q/view",
  "lambda-payments": "https://github.com/roshan-ican/lambda-launch-ready",
  codemap: "https://github.com/roshan-ican/codemap",
  eleven11: "https://apps.apple.com/in/app/eleven11-app/id6755789328",
  substack: "https://substack.com/@rareissme",
  devto: "https://dev.to/roshan_ican",
  x: "https://x.com/IamMuha51906610",
  instagram: "https://www.instagram.com/studio.roshan.dev/",
  tiktok: "https://www.tiktok.com/@studio.roshan.dev",
  leetcode: "https://leetcode.com/u/roshan_ican/",
};

export class DoormanStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: DoormanStackProps = {}) {
    super(scope, id, props);

    const allowedOrigins = props.allowedVisitOrigins ?? ["*"];
    const ssmPrefix = "/doorman";

    // 1. Single-table DynamoDB store (On-Demand + TTL, Always Free / pennies)
    const table = new dynamodb.Table(this, "DoormanTable", {
      tableName: "doorman-events",
      partitionKey: { name: "PK", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "SK", type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: "ttl",
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: false },
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    table.addGlobalSecondaryIndex({
      indexName: "GSI1",
      partitionKey: { name: "GSI1PK", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "GSI1SK", type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    // 2. SQS Dead-Letter Queue + Main Queue
    const dlq = new sqs.Queue(this, "WebhookDlq", {
      queueName: "doorman-webhooks-dlq",
      retentionPeriod: cdk.Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
    });

    const mainQueue = new sqs.Queue(this, "WebhookQueue", {
      queueName: "doorman-webhooks-queue",
      visibilityTimeout: cdk.Duration.seconds(60),
      retentionPeriod: cdk.Duration.days(4),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      deadLetterQueue: {
        queue: dlq,
        maxReceiveCount: 3,
      },
    });

    // Helper for consistent Node 22 ARM64 Lambdas with 7-day log retention
    const makeLambda = (
      logicalId: string,
      entryFile: string,
      opts: {
        memorySize: number;
        timeoutSeconds: number;
        reservedConcurrency: number;
        environment: Record<string, string>;
      },
    ): NodejsFunction => {
      const logGroup = new logs.LogGroup(this, `${logicalId}Logs`, {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      });

      return new NodejsFunction(this, logicalId, {
        entry: path.join(HANDLERS_DIR, entryFile),
        handler: "handler",
        runtime: lambda.Runtime.NODEJS_22_X,
        architecture: lambda.Architecture.ARM_64,
        memorySize: opts.memorySize,
        timeout: cdk.Duration.seconds(opts.timeoutSeconds),
        ...(props.enableReservedConcurrency
          ? { reservedConcurrentExecutions: opts.reservedConcurrency }
          : {}),
        logGroup,
        environment: {
          NODE_OPTIONS: "--enable-source-maps",
          TABLE_NAME: table.tableName,
          ...opts.environment,
        },
        bundling: {
          format: OutputFormat.ESM,
          minify: false,
          sourceMap: true,
          target: "node22",
          // Node 22 Lambda runtime already ships AWS SDK v3
          externalModules: ["@aws-sdk/*"],
        },
      });
    };

    const ssmReadPolicy = new iam.PolicyStatement({
      actions: ["ssm:GetParameter"],
      resources: [
        this.formatArn({
          service: "ssm",
          resource: "parameter",
          resourceName: `${ssmPrefix.replace(/^\//, "")}/*`,
        }),
      ],
    });

    // 3. Ingest Lambda (Public Function URL: /webhooks/ingest, /webhooks/visit, /health)
    const ingestFn = makeLambda("IngestFunction", "ingest.ts", {
      memorySize: 256,
      timeoutSeconds: 10,
      reservedConcurrency: 3,
      environment: {
        QUEUE_URL: mainQueue.queueUrl,
        DLQ_URL: dlq.queueUrl,
        WEBHOOK_SECRET_PARAM: `${ssmPrefix}/webhook-secret`,
        VISIT_DEBOUNCE_SECONDS: "1800",
        REDIRECT_TARGETS_JSON: JSON.stringify({
          ...DEFAULT_REDIRECT_TARGETS,
          ...(props.redirectTargets ?? {}),
        }),
      },
    });

    table.grantReadWriteData(ingestFn);
    mainQueue.grantSendMessages(ingestFn);
    ingestFn.addToRolePolicy(ssmReadPolicy);

    const ingestUrl = ingestFn.addFunctionUrl({
      authType: lambda.FunctionUrlAuthType.NONE,
      cors: {
        allowedOrigins,
        allowedMethods: [lambda.HttpMethod.POST, lambda.HttpMethod.GET],
        allowedHeaders: [
          "content-type",
          "x-doorman-signature",
          "x-doorman-timestamp",
          "x-correlation-id",
        ],
        maxAge: cdk.Duration.hours(1),
      },
    });

    // 4. Processor Lambda (SQS trigger with ReportBatchItemFailures + explicit DLQ write)
    const processorFn = makeLambda("ProcessorFunction", "processor.ts", {
      memorySize: 256,
      timeoutSeconds: 30,
      reservedConcurrency: 3,
      environment: {
        QUEUE_URL: mainQueue.queueUrl,
        DLQ_URL: dlq.queueUrl,
        TELEGRAM_BOT_TOKEN_PARAM: `${ssmPrefix}/telegram-bot-token`,
        TELEGRAM_CHAT_ID_PARAM: `${ssmPrefix}/telegram-chat-id`,
      },
    });

    table.grantReadWriteData(processorFn);
    dlq.grantSendMessages(processorFn);
    processorFn.addToRolePolicy(ssmReadPolicy);

    processorFn.addEventSource(
      new eventSources.SqsEventSource(mainQueue, {
        batchSize: 5,
        maxBatchingWindow: cdk.Duration.seconds(2),
        reportBatchItemFailures: true,
      }),
    );

    // 5. Control Lambda (Separate API-key Function URL: /stats, /inbox, /followups, /events/{id}/ack)
    const controlFn = makeLambda("ControlFunction", "control.ts", {
      memorySize: 256,
      timeoutSeconds: 10,
      reservedConcurrency: 2,
      environment: {
        CONTROL_API_KEY_PARAM: `${ssmPrefix}/control-api-key`,
        QUEUE_URL: mainQueue.queueUrl,
        DLQ_URL: dlq.queueUrl,
      },
    });

    table.grantReadWriteData(controlFn);
    controlFn.addToRolePolicy(ssmReadPolicy);
    controlFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["sqs:GetQueueAttributes"],
        resources: [mainQueue.queueArn, dlq.queueArn],
      }),
    );

    const controlUrl = controlFn.addFunctionUrl({
      authType: lambda.FunctionUrlAuthType.NONE,
    });

    // 6. Scheduler Lambda (EventBridge: 5-min health check + hourly 48h follow-up check)
    const schedulerFn = makeLambda("SchedulerFunction", "scheduler.ts", {
      memorySize: 128,
      timeoutSeconds: 15,
      reservedConcurrency: 1,
      environment: {
        TELEGRAM_BOT_TOKEN_PARAM: `${ssmPrefix}/telegram-bot-token`,
        TELEGRAM_CHAT_ID_PARAM: `${ssmPrefix}/telegram-chat-id`,
        HEALTH_CHECK_URL: props.healthCheckUrl ?? `${ingestUrl.url}health`,
      },
    });

    table.grantReadWriteData(schedulerFn);
    schedulerFn.addToRolePolicy(ssmReadPolicy);

    new events.Rule(this, "HealthCheckRule", {
      schedule: events.Schedule.rate(cdk.Duration.minutes(5)),
      targets: [
        new targets.LambdaFunction(schedulerFn, {
          event: events.RuleTargetInput.fromObject({ mode: "health" }),
        }),
      ],
    });

    new events.Rule(this, "FollowupCheckRule", {
      schedule: events.Schedule.rate(cdk.Duration.hours(1)),
      targets: [
        new targets.LambdaFunction(schedulerFn, {
          event: events.RuleTargetInput.fromObject({ mode: "followups" }),
        }),
      ],
    });

    // 7. Optional AWS Budgets Billing Alarm ($5/mo cap — free for first 2 budgets)
    if (props.budgetEmail) {
      const limitUsd = props.budgetLimitUsd ?? 5;
      new budgets.CfnBudget(this, "MonthlyCostGuardrail", {
        budget: {
          budgetName: "doorman-monthly-cap",
          budgetType: "COST",
          timeUnit: "MONTHLY",
          budgetLimit: {
            amount: limitUsd,
            unit: "USD",
          },
        },
        notificationsWithSubscribers: [
          {
            notification: {
              notificationType: "ACTUAL",
              comparisonOperator: "GREATER_THAN",
              threshold: 80,
              thresholdType: "PERCENTAGE",
            },
            subscribers: [{ subscriptionType: "EMAIL", address: props.budgetEmail }],
          },
          {
            notification: {
              notificationType: "ACTUAL",
              comparisonOperator: "GREATER_THAN",
              threshold: 100,
              thresholdType: "PERCENTAGE",
            },
            subscribers: [{ subscriptionType: "EMAIL", address: props.budgetEmail }],
          },
        ],
      });
    }

    // Outputs
    new cdk.CfnOutput(this, "IngestFunctionUrl", {
      value: ingestUrl.url,
      description: "Public webhook & visit beacon endpoint",
    });
    new cdk.CfnOutput(this, "ControlFunctionUrl", {
      value: controlUrl.url,
      description: "API-key protected control endpoint (/inbox, /followups, /events/{id}/ack)",
    });
    new cdk.CfnOutput(this, "TableName", {
      value: table.tableName,
    });
    new cdk.CfnOutput(this, "MainQueueUrl", {
      value: mainQueue.queueUrl,
    });
    new cdk.CfnOutput(this, "DlqUrl", {
      value: dlq.queueUrl,
    });
  }
}
