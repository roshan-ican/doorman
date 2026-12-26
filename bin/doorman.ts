#!/usr/bin/env node
import * as cdk from "aws-cdk-lib";
import { DoormanStack } from "../infra/doorman-stack.js";

const app = new cdk.App();

const budgetEmail = app.node.tryGetContext("budgetEmail") as string | undefined;
const budgetLimitRaw = app.node.tryGetContext("budgetLimitUsd") as string | undefined;
const allowedOriginsRaw = app.node.tryGetContext("allowedVisitOrigins") as string | undefined;
const healthCheckUrl = app.node.tryGetContext("healthCheckUrl") as string | undefined;
const enableReservedConcurrencyRaw = app.node.tryGetContext("enableReservedConcurrency") as
  | string
  | boolean
  | undefined;
const enableReservedConcurrency =
  enableReservedConcurrencyRaw === true || enableReservedConcurrencyRaw === "true";
const redirectTargetsRaw = app.node.tryGetContext("redirectTargets") as
  | string
  | Record<string, string>
  | undefined;

let redirectTargets: Record<string, string> | undefined;
if (typeof redirectTargetsRaw === "string" && redirectTargetsRaw.trim() !== "") {
  redirectTargets = JSON.parse(redirectTargetsRaw) as Record<string, string>;
} else if (redirectTargetsRaw && typeof redirectTargetsRaw === "object") {
  redirectTargets = redirectTargetsRaw;
}

new DoormanStack(app, "DoormanStack", {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? "us-east-1",
  },
  budgetEmail,
  budgetLimitUsd: budgetLimitRaw ? Number(budgetLimitRaw) : 5,
  allowedVisitOrigins: allowedOriginsRaw
    ? allowedOriginsRaw.split(",").map((s) => s.trim())
    : ["*"],
  healthCheckUrl,
  redirectTargets,
  enableReservedConcurrency,
});
