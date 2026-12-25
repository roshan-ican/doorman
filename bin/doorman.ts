#!/usr/bin/env node
import * as cdk from "aws-cdk-lib";
import { DoormanStack } from "../infra/doorman-stack.js";

const app = new cdk.App();

const budgetEmail = app.node.tryGetContext("budgetEmail") as string | undefined;
const budgetLimitRaw = app.node.tryGetContext("budgetLimitUsd") as string | undefined;
const allowedOriginsRaw = app.node.tryGetContext("allowedVisitOrigins") as string | undefined;
const healthCheckUrl = app.node.tryGetContext("healthCheckUrl") as string | undefined;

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
});
