/**
 * Private fork: makes `/goal` hold the agent to its objective, whatever the provider.
 *
 * The server remembers the last `/goal <objective>` sent in each thread. Each time a run on that
 * thread finishes normally (the agent thinks it is done), it sends "Are you sure the previously
 * stated /goal is done?" with the objective. The agent keeps working, or confirms by writing
 * GOAL DONE on its own line in reply to a check, which ends the goal. `/goal clear` ends it too,
 * `/goal pause` and `/goal resume` stop and restart the checks. There is no check limit: the goal
 * stays until GOAL DONE, `/goal clear`, or a server restart. Runs that fail or that the user stops
 * are not checked.
 */
import {
  CommandId,
  MessageId,
  type OrchestrationV2DomainEvent,
  parseGoalCommand,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

export const GOAL_CHECK_PREFIX = "goal-check:";
const DONE_MARKER = /(?:^|\n)[\s*_`>#-]*GOAL DONE[\s*_`.!]*(?:\n|$)/u;

interface TrackedGoal {
  readonly key: string;
  readonly objective: string;
  paused: boolean;
  checks: number;
  /** A check was sent and the next finished run answers it. */
  awaitingAnswer: boolean;
}

export interface GoalCheckState {
  readonly goals: Map<ThreadId, TrackedGoal>;
  /** The latest finished assistant reply in each run still going. */
  readonly replies: Map<RunId, string>;
}

export const makeState = (): GoalCheckState => ({ goals: new Map(), replies: new Map() });

export interface GoalCheck {
  readonly threadId: ThreadId;
  readonly id: string;
  readonly text: string;
}

export function checkText(objective: string, attempt: number): string {
  return [
    "Are you sure the previously stated /goal is done?",
    "",
    `Goal: ${objective}`,
    "",
    "Check your work against every part of the goal: run it, test it, and look for anything missing, broken or skipped.",
    "If anything is left, keep working on it now.",
    'Only if the goal is truly finished and verified, reply with a short summary and the line "GOAL DONE" on its own.',
    `(Check ${attempt}.)`,
  ].join("\n");
}

const isFinished = (status: string) =>
  status !== "preparing" &&
  status !== "queued" &&
  status !== "starting" &&
  status !== "running" &&
  status !== "waiting";

/** What one domain event means for goal checks: a check to send, else null. */
export function observe(state: GoalCheckState, event: OrchestrationV2DomainEvent): GoalCheck | null {
  if (event.type === "message.updated") {
    const message = event.payload;
    if (message.streaming) return null;
    if (message.role === "user") {
      if (message.id.startsWith(GOAL_CHECK_PREFIX)) return null;
      const command = parseGoalCommand({
        text: message.text,
        attachments: "attachments" in message ? message.attachments : undefined,
      });
      if (command === null) return null;
      const goal = state.goals.get(message.threadId);
      switch (command.type) {
        case "set":
          if (goal?.key !== message.id) {
            state.goals.set(message.threadId, {
              key: message.id,
              objective: command.objective,
              paused: false,
              checks: 0,
              awaitingAnswer: false,
            });
          }
          break;
        case "clear":
          state.goals.delete(message.threadId);
          break;
        case "pause":
          if (goal) goal.paused = true;
          break;
        case "resume":
          if (goal) goal.paused = false;
          break;
        case "show":
          break;
      }
      return null;
    }
    if (message.role === "assistant" && message.runId !== null) {
      state.replies.set(message.runId, message.text);
    }
    return null;
  }
  if (event.type !== "run.updated") return null;
  const run = event.payload;
  if (!isFinished(run.status)) return null;
  const reply = state.replies.get(run.id) ?? "";
  state.replies.delete(run.id);
  const goal = state.goals.get(run.threadId);
  if (goal === undefined || goal.paused || run.status !== "completed") return null;
  if (goal.awaitingAnswer && DONE_MARKER.test(reply)) {
    state.goals.delete(run.threadId);
    return null;
  }
  goal.checks += 1;
  goal.awaitingAnswer = true;
  return {
    threadId: run.threadId,
    id: `${GOAL_CHECK_PREFIX}${run.id}`,
    text: checkText(goal.objective, goal.checks),
  };
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const state = makeState();
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
        const check = observe(state, event);
        if (check === null) return Effect.void;
        return threads
          .dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(check.id),
            messageId: MessageId.make(check.id),
            threadId: check.threadId,
            text: check.text,
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "agent",
            creationSource: "server",
          })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.goal-check.dispatch-failed", {
                threadId: check.threadId,
                cause,
              }),
            ),
          );
      }),
    );
  }),
);
