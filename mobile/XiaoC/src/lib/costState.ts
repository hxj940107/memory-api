import AsyncStorage from "@react-native-async-storage/async-storage";
import { APP_USER_ID, apiJson } from "../config/api";

export type TokenUsageRecord = {
  id: string;
  createdAt: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number | null;
  costSource: "actual" | "estimated" | "unknown";
};

export type CostSummary = {
  last24hCost: number | null;
  monthCost: number | null;
  latest: TokenUsageRecord | null;
};

const COST_RECORDS_KEY = "xiaoc:openrouter_cost_records";
const MAX_COST_RECORDS = 240;
const MODEL_PRICING_PER_MILLION: Record<
  string,
  {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite1h: number;
  }
> = {
  "anthropic/claude-sonnet-5.5": {
    input: 2,
    output: 10,
    cacheRead: 0.1,
    cacheWrite1h: 4,
  },
  "anthropic/claude-opus-5.5": {
    input: 4,
    output: 20,
    cacheRead: 0.2,
    cacheWrite1h: 8,
  },
  "anthropic/claude-haiku-5.5": {
    input: 0.1,
    output: 0.5,
    cacheRead: 0.01,
    cacheWrite1h: 0.2,
  },
  "anthropic/claude-sonnet-5": {
    input: 2,
    output: 10,
    cacheRead: 0.2,
    cacheWrite1h: 4,
  },
  "anthropic/claude-opus-5": {
    input: 5,
    output: 25,
    cacheRead: 0.5,
    cacheWrite1h: 10,
  },
  "anthropic/claude-sonnet-4.6": {
    input: 3,
    output: 15,
    cacheRead: 0.3,
    cacheWrite1h: 6,
  },
  "anthropic/claude-haiku-4.5": {
    input: 1,
    output: 5,
    cacheRead: 0.1,
    cacheWrite1h: 2,
  },
  "anthropic/claude-opus-4.1": {
    input: 15,
    output: 75,
    cacheRead: 1.5,
    cacheWrite1h: 30,
  },
};

const toNumber = (value: unknown) => {
  const numberValue = Number(value);

  return Number.isFinite(numberValue) ? numberValue : 0;
};

const knownAmount = (value: unknown) => {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
};

const sumKnownCosts = (records: TokenUsageRecord[]) => {
  const knownRecords = records.filter((record) => record.costUsd !== null);

  if (knownRecords.length === 0) {
    return null;
  }

  return knownRecords.reduce((total, record) => total + (record.costUsd || 0), 0);
};

export async function getUsageRecords() {
  const raw = await AsyncStorage.getItem(COST_RECORDS_KEY);

  if (!raw) {
    return [];
  }

  try {
    const records = JSON.parse(raw);

    return Array.isArray(records)
      ? records
          .filter((record) => record?.createdAt)
          .map((record) => ({
            ...record,
            costSource:
              record.costSource ||
              (record.costUsd === null || record.costUsd === undefined
                ? "unknown"
                : "estimated"),
          }))
      : [];
  } catch {
    return [];
  }
}

export async function saveUsageRecord(record: TokenUsageRecord) {
  const records = await getUsageRecords();

  const nextRecords = [record, ...records]
    .sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    )
    .slice(0, MAX_COST_RECORDS);

  await AsyncStorage.setItem(COST_RECORDS_KEY, JSON.stringify(nextRecords));
}

export async function saveChatUsageFromResponse({
  model,
  usage,
}: {
  model?: string | null;
  usage?: Record<string, unknown> | null;
}) {
  if (!usage) {
    return;
  }

  const promptTokens = toNumber(usage.prompt_tokens);
  const completionTokens = toNumber(usage.completion_tokens);
  const totalTokens = toNumber(usage.total_tokens) || promptTokens + completionTokens;
  const actualCost = knownAmount(
    usage.cost ??
    usage.total_cost ??
    usage.totalCost,
  );
  const price = model === "anthropic/claude-haiku-5.5" && promptTokens >= 100_000
    ? { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite1h: 1 }
    : model ? MODEL_PRICING_PER_MILLION[model] : null;
  const promptTokenDetails = usage.prompt_tokens_details as
    | Record<string, unknown>
    | undefined;
  const cacheReadTokens = toNumber(promptTokenDetails?.cached_tokens);
  const cacheWriteTokens = toNumber(promptTokenDetails?.cache_write_tokens);
  const uncachedInputTokens = Math.max(
    0,
    promptTokens - cacheReadTokens - cacheWriteTokens,
  );
  const localEstimate = price && (promptTokens > 0 || completionTokens > 0)
    ? (uncachedInputTokens * price.input +
        cacheReadTokens * price.cacheRead +
        cacheWriteTokens * price.cacheWrite1h +
        completionTokens * price.output) /
      1_000_000
    : null;
  const estimatedCostUsd = knownAmount(usage.estimated_cost) ?? localEstimate;
  const costUsd = actualCost ?? estimatedCostUsd;
  const costSource = actualCost !== null
    ? "actual"
    : estimatedCostUsd !== null
      ? "estimated"
      : "unknown";

  if (!promptTokens && !completionTokens && !totalTokens && costUsd === null) {
    return;
  }

  await saveUsageRecord({
    id: `usage_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
    model: model || "unknown",
    promptTokens,
    completionTokens,
    totalTokens,
    costUsd,
    costSource,
  });
}

export async function getCostSummary(): Promise<CostSummary> {
  const records = await getUsageRecords();
  const now = Date.now();
  const dayStart = now - 24 * 60 * 60 * 1000;
  const currentDate = new Date();
  const monthStart = new Date(
    currentDate.getFullYear(),
    currentDate.getMonth(),
    1,
  ).getTime();

  const last24hRecords = records.filter(
    (record) => new Date(record.createdAt).getTime() >= dayStart,
  );
  const monthRecords = records.filter(
    (record) => new Date(record.createdAt).getTime() >= monthStart,
  );

  const localSummary = {
    last24hCost: sumKnownCosts(last24hRecords),
    monthCost: sumKnownCosts(monthRecords),
    latest: records[0] || null,
  };

  try {
    const cloudSummary = await apiJson<{
      last24hCost: number | null;
      latest: TokenUsageRecord | null;
    }>("/api/user-state", {
      query: { user_id: APP_USER_ID, action: "chat-usage-summary" },
      timeoutMs: 12000,
    });

    return {
      last24hCost: cloudSummary.last24hCost ?? localSummary.last24hCost,
      monthCost: localSummary.monthCost,
      latest: cloudSummary.latest || localSummary.latest,
    };
  } catch {
    return localSummary;
  }
}
