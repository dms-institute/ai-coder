import {
  CommandId,
  MessageId,
  type OrchestrationV2Command,
  type ProviderInstanceId,
  type ServerProvider,
  type UsageLimitFallbackEntry,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;

export function limitRecoveryCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  snooze = false,
): OrchestrationV2Command | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  )
    return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
  )
    return null;
  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const recovery = thread.limitRecovery;
  if (recovery?.runId !== thread.latestRunId || recovery.resetAt !== thread.usageLimitResetAt) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    if (!autoResume && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`limit-arm:${identity}`),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume,
        snooze: snooze && resetMs > nowMs,
      },
    };
  }
  if (
    !recovery.autoResume ||
    resetMs > nowMs ||
    (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
  )
    return null;
  const deliveryIdentity = `${identity}:${recovery.requestId ?? "legacy"}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-resume:${deliveryIdentity}`),
    messageId: MessageId.make(`limit-resume:${deliveryIdentity}`),
    threadId: thread.id,
    usageLimitContinuationOfRunId: thread.latestRunId,
    ...(recovery.requestId === undefined
      ? {}
      : { usageLimitRecoveryRequestId: recovery.requestId }),
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}

/** Epoch ms until which a limited thread's account stays limited; null once the limit is stale. */
function limitedUntil(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  nowMs: number,
): number | null {
  if (thread.usageLimitResetAt) {
    const resetMs = Date.parse(thread.usageLimitResetAt);
    return Number.isFinite(resetMs) && resetMs > nowMs ? resetMs : null;
  }
  // Without a reset time, assume the account stays limited for the whole switch window.
  const failedMs = DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt);
  const untilMs = failedMs + ProjectionStore.LIMIT_ACCOUNT_SWITCH_WINDOW_MS;
  return untilMs > nowMs ? untilMs : null;
}

function reportsLimitReached(provider: ServerProvider, model: string, nowMs: number): boolean {
  return (provider.usageLimits?.windows ?? []).some(
    (window) =>
      window.usedPercent >= 100 &&
      (window.resetsAt === undefined || Date.parse(window.resetsAt) > nowMs) &&
      (window.modelIds === undefined || window.modelIds.includes(model)),
  );
}

export function accountSwitchCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  providers: ReadonlyArray<ServerProvider>,
  limitedInstances: ReadonlyMap<ProviderInstanceId, number>,
  nowMs: number,
  order: ReadonlyArray<UsageLimitFallbackEntry> = [],
): OrchestrationV2Command | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null ||
    // Armed recovery means this limit already settled on waiting for the reset.
    thread.limitRecovery?.runId === thread.latestRunId ||
    limitedUntil(thread, nowMs) === null
  )
    return null;
  const current = providers.find((provider) => provider.instanceId === thread.providerInstanceId);
  if (current === undefined) return null;
  // A Claude instance pointed at a coding plan's endpoint (GLM, Kimi, ...) is another service,
  // not another account of the current one.
  const service = (provider: ServerProvider) =>
    `${provider.driver}\u0000${provider.auth.type === "customEndpoint" ? (provider.auth.endpoint ?? "custom") : ""}`;
  const { model } = thread.modelSelection;
  const available = providers.filter(
    (provider) =>
      provider.instanceId !== current.instanceId &&
      provider.enabled &&
      provider.installed &&
      provider.availability !== "unavailable" &&
      provider.status !== "error" &&
      provider.status !== "disabled" &&
      provider.auth.status !== "unauthenticated" &&
      (limitedInstances.get(provider.instanceId) ?? 0) <= nowMs,
  );
  if (order.length > 0) {
    const ordered = orderedFallback(thread, current, providers, limitedInstances, nowMs, order);
    return ordered === null
      ? null
      : switchCommand(thread, current, ordered.provider, ordered.model, false);
  }
  const sameProvider = available.find(
    (provider) =>
      service(provider) === service(current) &&
      provider.models.some((candidate) => candidate.slug === model) &&
      !reportsLimitReached(provider, model, nowMs),
  );
  const fallback = available
    .filter((provider) => service(provider) !== service(current))
    .map((provider) => {
      // A coding plan's endpoint serves only the models set up for it, not Claude's own list.
      const planModels =
        provider.auth.type === "customEndpoint"
          ? provider.models.filter((candidate) => candidate.isCustom)
          : [];
      const models = (planModels.length > 0 ? planModels : provider.models).filter(
        (candidate) => !reportsLimitReached(provider, candidate.slug, nowMs),
      );
      return {
        provider,
        model:
          models.find((candidate) => candidate.slug === model) ??
          models.find((candidate) => candidate.isDefault) ??
          models[0],
      };
    })
    .find((candidate) => candidate.model !== undefined);
  const target = sameProvider ?? fallback?.provider;
  if (target === undefined) return null;
  const targetModel = sameProvider
    ? sameProvider.models.find((candidate) => candidate.slug === model)!
    : fallback!.model!;
  return switchCommand(thread, current, target, targetModel, sameProvider !== undefined);
}

/**
 * Private fork: the next usable entry after the thread's current provider and model in the user's
 * order (the whole list when the current one is not in it). It never wraps around, so accounts that
 * are all limited end the chain instead of cycling through failing runs. Another model on the same
 * account is allowed, since some limits are per model; a run that fails again moves one step on.
 */
export function orderedFallback(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  current: ServerProvider,
  providers: ReadonlyArray<ServerProvider>,
  limitedInstances: ReadonlyMap<ProviderInstanceId, number>,
  nowMs: number,
  order: ReadonlyArray<UsageLimitFallbackEntry>,
): { readonly provider: ServerProvider; readonly model: ServerProvider["models"][number] } | null {
  const { model } = thread.modelSelection;
  const isCurrent = (entry: UsageLimitFallbackEntry) =>
    entry.instanceId === current.instanceId && (entry.model === undefined || entry.model === model);
  const start = order.findIndex(isCurrent);
  for (const entry of start === -1 ? order : order.slice(start + 1)) {
    if (isCurrent(entry)) continue;
    const provider = providers.find((candidate) => candidate.instanceId === entry.instanceId);
    if (
      provider === undefined ||
      !provider.enabled ||
      !provider.installed ||
      provider.availability === "unavailable" ||
      provider.status === "error" ||
      provider.status === "disabled" ||
      provider.auth.status === "unauthenticated"
    )
      continue;
    const sameInstance = provider.instanceId === current.instanceId;
    if (!sameInstance && (limitedInstances.get(provider.instanceId) ?? 0) > nowMs) continue;
    const candidate =
      entry.model !== undefined
        ? provider.models.find((option) => option.slug === entry.model)
        : (provider.models.find((option) => option.slug === model) ??
          provider.models.find((option) => option.isDefault) ??
          provider.models[0]);
    if (candidate === undefined || (sameInstance && candidate.slug === model)) continue;
    if (reportsLimitReached(provider, candidate.slug, nowMs)) continue;
    return { provider, model: candidate };
  }
  return null;
}

function switchCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  current: ServerProvider,
  target: ServerProvider,
  targetModel: ServerProvider["models"][number],
  keepOptions: boolean,
): OrchestrationV2Command {
  const { model } = thread.modelSelection;
  const sameProvider = keepOptions || (target.driver === current.driver && targetModel.slug === model);
  const sourceDescriptors =
    current.models.find((candidate) => candidate.slug === model)?.capabilities?.optionDescriptors ??
    [];
  const targetDescriptors = targetModel.capabilities?.optionDescriptors ?? [];
  const options = sameProvider
    ? thread.modelSelection.options
    : (thread.modelSelection.options ?? []).flatMap((option) => {
        const source = sourceDescriptors.find((descriptor) => descriptor.id === option.id);
        const reasoning =
          (source?.type === "select" && source.role === "reasoning") ||
          option.id === "reasoningEffort";
        const descriptor =
          targetDescriptors.find((candidate) => candidate.id === option.id) ??
          (reasoning
            ? targetDescriptors.find(
                (candidate) => candidate.type === "select" && candidate.role === "reasoning",
              )
            : undefined);
        if (descriptor === undefined) return [];
        if (
          descriptor.type === "boolean"
            ? typeof option.value !== "boolean"
            : !descriptor.options.some((choice) => choice.id === option.value)
        )
          return [];
        return [{ id: descriptor.id, value: option.value }];
      });
  const identity = `${thread.id}:${thread.latestRunId}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-switch:${identity}`),
    messageId: MessageId.make(`limit-switch:${identity}`),
    threadId: thread.id,
    // accountSwitchCommand only reaches here for a thread with a latest run.
    manualContinuationOfRunId: thread.latestRunId!,
    modelSelection: {
      instanceId: target.instanceId,
      model: targetModel.slug,
      ...(options === undefined ? {} : { options }),
    },
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const due = DueHint.make();
  // Accounts seen hitting a limit, until their reset; probes do not always report it.
  const limitedInstances = new Map<ProviderInstanceId, number>();
  // One switch attempt per limited run, so a rejected switch cannot repeat every tick.
  const attemptedSwitches = new Set<string>();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  // An account becoming ready or leaving its limit can unblock a switch.
  yield* forkParked(Stream.runForEach(providerRegistry.streamChanges, () => due.invalidate));
  return Effect.fn("UsageLimitRecoveryWorker.sweep")(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const fallbackOrder = preferences.usageLimitFallbackOrder;
    // Only chats tagged Auto-continue switch accounts or auto-resume; the per-chat tag replaces the
    // global switch, so candidates are always loaded with switching considered.
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
      switchAccounts: true,
    });
    for (const [instanceId, untilMs] of limitedInstances) {
      if (untilMs <= nowMs) limitedInstances.delete(instanceId);
    }
    const candidateKeys = new Set(candidates.map((thread) => `${thread.id}:${thread.latestRunId}`));
    for (const key of attemptedSwitches) {
      if (!candidateKeys.has(key)) attemptedSwitches.delete(key);
    }
    for (const thread of candidates) {
      const untilMs = limitedUntil(thread, nowMs);
      if (untilMs !== null && untilMs > (limitedInstances.get(thread.providerInstanceId) ?? 0)) {
        limitedInstances.set(thread.providerInstanceId, untilMs);
      }
    }
    const providers = candidates.some((thread) => thread.autoContinue)
      ? yield* providerRegistry.getProviders
      : [];
    let acted = false;
    for (const thread of candidates) {
      const switchKey = `${thread.id}:${thread.latestRunId}`;
      const switchCommand = thread.autoContinue
        ? accountSwitchCommand(thread, providers, limitedInstances, nowMs, fallbackOrder)
        : null;
      if (switchCommand !== null && !attemptedSwitches.has(switchKey)) {
        attemptedSwitches.add(switchKey);
        acted = true;
        const switched = yield* threads.dispatch(switchCommand).pipe(
          Effect.as(true),
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.limit-recovery.account-switch-failed", {
              threadId: thread.id,
              cause,
            }).pipe(Effect.as(false)),
          ),
        );
        if (switched) continue;
      }
      const command = limitRecoveryCommand(
        thread,
        thread.autoContinue === true && preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (command === null) continue;
      // An armed resume on a chat that has since left auto-continue is not sent.
      if (
        thread.autoContinue !== true &&
        thread.limitRecovery?.requestId?.startsWith("limit-arm:") &&
        command.type === "message.dispatch"
      ) {
        continue;
      }
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
