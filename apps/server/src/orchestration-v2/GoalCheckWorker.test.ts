import { assert, it } from "@effect/vitest";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";

import { makeState, observe } from "./GoalCheckWorker.ts";

const message = (fields: { id: string; role: string; text: string; runId?: string | null }) =>
  ({
    type: "message.updated",
    payload: { threadId: "t1", streaming: false, runId: "r1", ...fields },
  }) as unknown as OrchestrationV2DomainEvent;

const run = (id: string, status: string) =>
  ({
    type: "run.updated",
    payload: { id, threadId: "t1", status },
  }) as unknown as OrchestrationV2DomainEvent;

it("asks whether the goal is done each time a run finishes, until the agent confirms", () => {
  const state = makeState();
  observe(state, message({ id: "u1", role: "user", text: "/goal ship the login page" }));
  observe(state, message({ id: "a1", role: "assistant", text: "Done! GOAL DONE" }));
  assert.isNull(observe(state, run("r1", "running")));
  // Claiming done before anyone asked still gets the question.
  const first = observe(state, run("r1", "completed"));
  assert.include(first?.text ?? "", "Are you sure the previously stated /goal is done?");
  assert.include(first?.text ?? "", "Goal: ship the login page");

  observe(state, message({ id: "a2", role: "assistant", text: "Found a bug, fixed it.", runId: "r2" }));
  assert.isNotNull(observe(state, run("r2", "completed")));

  observe(state, message({ id: "a3", role: "assistant", text: "All verified.\n\n**GOAL DONE**", runId: "r3" }));
  assert.isNull(observe(state, run("r3", "completed")));
  // The goal is over.
  assert.isNull(observe(state, run("r4", "completed")));
});

it("skips stopped runs, honors pause, resume and clear, and keeps checking without a limit", () => {
  const state = makeState();
  assert.isNull(observe(state, run("r0", "completed")));
  observe(state, message({ id: "u1", role: "user", text: "/goal fix tests" }));
  assert.isNull(observe(state, run("r1", "interrupted")));
  observe(state, message({ id: "u2", role: "user", text: "/goal pause" }));
  assert.isNull(observe(state, run("r2", "completed")));
  observe(state, message({ id: "u3", role: "user", text: "/goal resume" }));
  for (let n = 1; n <= 60; n++) {
    assert.isNotNull(observe(state, run(`s${n}`, "completed")));
  }

  observe(state, message({ id: "u4", role: "user", text: "/goal new thing" }));
  assert.isNotNull(observe(state, run("x1", "completed")));
  observe(state, message({ id: "u5", role: "user", text: "/goal clear" }));
  assert.isNull(observe(state, run("x2", "completed")));
});
