import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";

export interface SecretProvider {
  getSecret(parameterName: string): Promise<string>;
}

interface CacheEntry {
  value: string;
  expiresAt: number;
}

/**
 * Reads secrets from AWS SSM Parameter Store (Standard tier = free).
 * Caches values per Lambda execution environment to minimize API calls.
 */
export class SsmSecretProvider implements SecretProvider {
  private readonly client: SSMClient;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly ttlMs: number;

  constructor(options?: { client?: SSMClient; ttlMs?: number }) {
    this.client = options?.client ?? new SSMClient({});
    this.ttlMs = options?.ttlMs ?? 5 * 60 * 1000;
  }

  async getSecret(parameterName: string): Promise<string> {
    const cached = this.cache.get(parameterName);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const res = await this.client.send(
      new GetParameterCommand({
        Name: parameterName,
        WithDecryption: true,
      }),
    );

    const value = res.Parameter?.Value;
    if (!value) {
      throw new Error(`SSM parameter "${parameterName}" is empty or missing`);
    }

    this.cache.set(parameterName, {
      value,
      expiresAt: Date.now() + this.ttlMs,
    });
    return value;
  }
}

export class StaticSecretProvider implements SecretProvider {
  constructor(private readonly values: Record<string, string>) {}

  async getSecret(parameterName: string): Promise<string> {
    const value = this.values[parameterName];
    if (!value) {
      throw new Error(`Static secret "${parameterName}" not configured`);
    }
    return value;
  }
}
