// M5 in Hyper: the effects inside the Task and Run aggregates run in the entity files' actions (entity calls,
// `Mesh.privileged` reads, `after=:write`); the effects across aggregates, the late result and the warnings run in the
// operations of the `Work` service (`src/domain/work/work.mesh.mx`) and the command functions of
// `src/domain/<module>/<module>.commands.ts`, each one transaction. Roadmap M5 acceptance tests 1, 2, 3, 6
// and 10, the version rule of PROTOCOL.md §4.5, and the naming rule of the functions.
import { describe, expect, test } from "bun:test";
import { FrameworkError, type DataLayer, type DataOperations, type TableHandle } from "@meshfw/runtime";
import * as mesh from "#mesh";
import { bind, readEvents, tables } from "#mesh";
import * as audit from "#mesh/domain/audit";
import * as execution from "#mesh/domain/execution";
import * as identity from "#mesh/domain/identity";
import * as work from "#mesh/domain/work";
import { Attempt, Machine, Run } from "#mesh/domain/execution";
import { Collaborator, Membership } from "#mesh/domain/identity";
import { Assignment, Claim, Completion, Dependency, LateResult, Review, Submission, SubmissionWithdrawn, Task, Work } from "#mesh/domain/work";
import * as executionCommands from "../src/domain/execution/execution.commands";
import { attemptStart, sessionRecord } from "../src/domain/execution/execution.commands";
import * as identityCommands from "../src/domain/identity/identity.commands";
import { collaboratorRetire, membershipRevoke } from "../src/domain/identity/identity.commands";
import { sweep } from "../src/daemon/sweeper";
import { ENGINE } from "../src/rpc/context";
import { as, asSystem, codes, deniedBy, issuesOf, minutes, NOW, one, within, type World } from "./world";

const taskOf = async (w: World, id: string) => one(Task.read({ filter: { id: { eq: id } } }, as(w.alice)));
const claimsOf = (w: World, taskId: string) => Claim.read({ filter: { taskId: { eq: taskId } } }, as(w.alice));

/** Bot claims `task` and submits: the pending submission. */
async function submitted(w: World, task: string) {
  const held = await Claim.acquire({ task }, as(w.bot));
  const result = await Work.submissionSubmit({ task, fence: held.fence, summary: "ready" }, as(w.bot));
  if (result.outcome !== "submitted") throw new Error(result.outcome);
  return result.submission;
}

/** The `submission.withdrawn` events the log holds, in order: each one's payload. */
const withdrawals = async () => (await readEvents({ after: 0, limit: 1000 })).events
  .flatMap((event) => event.payload instanceof SubmissionWithdrawn ? [{ ...event.payload }] : []);

/** A layer that fails the first write `refuse` matches, as a failing step would: the error rolls the transaction back. */
function refusing(layer: DataLayer, refuse: (table: TableHandle, changes: Record<string, unknown>) => boolean): DataLayer {
  // One wrapper per transaction: a call that joins the running transaction gets the same operations object.
  const wrapped = new WeakMap<DataOperations, DataOperations>();
  const wrap = (tx: DataOperations): DataOperations => wrapped.get(tx) ?? wrapped.set(tx, {
    ...tx,
    insert: (table, row) => refuse(table, row) ? Promise.reject(new Error("the last step failed")) : tx.insert(table, row),
    updateByKey: (table, key, changes) => refuse(table, changes) ? Promise.reject(new Error("the last step failed")) : tx.updateByKey(table, key, changes),
  }).get(tx)!;
  return {
    transaction: (run) => layer.transaction((tx) => run(wrap(tx))),
    refuseIfFailed: () => layer.refuseIfFailed(),
    close: () => layer.close(),
    // A project with events needs the outbox read; the transaction's operations above keep `appendEvent` from `tx`.
    readOutbox: (after, limit) => layer.readOutbox!(after, limit),
  };
}

describe("acceptance 1: task.complete writes the completion, the submission and the claim in one transaction", () => {
  test("with a summary: a Completion, a Submission recorded accepted and the claim released, in one commit", () => within(async (w) => {
    const claim = await Claim.acquire({ task: w.task.id }, as(w.alice));
    const before = await taskOf(w, w.task.id);
    const result = await Work.taskComplete({ id: w.task.id, fence: claim.fence, summary: "shipped" }, as(w.alice));
    if (result.outcome !== "completed") throw new Error(result.outcome);
    expect(result.task).toMatchObject({ state: "done", version: before.version + 1 });
    expect(result.completion).toMatchObject({ rule: "performer-is-reviewer", taskId: w.task.id, completedById: w.alice.id, submissionId: result.submission!.id });
    // `taskVersion` is the version the work was done against, before this command bumped it (PROTOCOL.md:328).
    expect(result.submission).toMatchObject({ state: "accepted", summary: "shipped", fence: claim.fence, submitterId: w.alice.id, taskVersion: before.version, evidence: [] });
    expect(await claimsOf(w, w.task.id)).toMatchObject([{ id: claim.id, state: "released", endReason: "completed", endedAt: NOW }]);
    expect(result.warnings).toEqual([]);
  }));

  test("a throw in the last step (releasing the claim) leaves none of the three rows", () => within(async (w) => {
    const claim = await Claim.acquire({ task: w.task.id }, as(w.alice));
    const before = await taskOf(w, w.task.id);
    const failing = bind(refusing(w.db, (table, changes) => table === tables.claims && changes.state === "released"), { clock: w.clock });
    await expect(failing.run(() => Work.taskComplete({ id: w.task.id, fence: claim.fence, summary: "shipped" }, as(w.alice)))).rejects.toThrow("the last step failed");
    expect(await Completion.read({}, as(w.alice))).toEqual([]);
    expect(await Submission.read({}, as(w.alice))).toEqual([]);
    expect(await claimsOf(w, w.task.id)).toMatchObject([{ id: claim.id, state: "active", endedAt: null }]);
    expect(await taskOf(w, w.task.id)).toEqual(before);
  }));

  test("the generated action alone does the same: Task.complete is the whole effect inside the Task aggregate", () => within(async (w) => {
    const claim = await Claim.acquire({ task: w.task.id }, as(w.alice));
    const done = await Task.complete({ id: w.task.id, fence: claim.fence }, as(w.alice));
    expect(done.state).toBe("done");
    expect(await Completion.read({}, as(w.alice))).toMatchObject([{ rule: "performer-is-reviewer", submissionId: null }]);
    expect(await claimsOf(w, w.task.id)).toMatchObject([{ state: "released", endReason: "completed" }]);
  }));

  test("without a summary, the actor's own pending submission is accepted (the assignment waives review)", () => within(async (w) => {
    await Task.assign({ id: w.task.id, assignee: w.bot.id, waiveReview: true }, as(w.alice));
    const claim = await Claim.acquire({ task: w.task.id }, as(w.bot));
    const submitted = await Work.submissionSubmit({ task: w.task.id, fence: claim.fence, summary: "ready" }, as(w.bot));
    if (submitted.outcome !== "submitted") throw new Error(submitted.outcome);
    const result = await Work.taskComplete({ id: w.task.id }, as(w.bot));
    if (result.outcome !== "completed") throw new Error(result.outcome);
    expect(result.completion).toMatchObject({ rule: "review-waived", submissionId: submitted.submission.id, completedById: w.bot.id });
    expect(result.submission).toMatchObject({ id: submitted.submission.id, state: "accepted" });
  }));

  test("review.accept settles the submission and completes the task as review-accepted, in one transaction", () => within(async (w) => {
    const claim = await Claim.acquire({ task: w.task.id }, as(w.bot));
    const submitted = await Work.submissionSubmit({ task: w.task.id, fence: claim.fence, summary: "ready" }, as(w.bot));
    if (submitted.outcome !== "submitted") throw new Error(submitted.outcome);
    const accepted = await Work.reviewAccept({ submission: submitted.submission.id }, as(w.alice));
    expect(accepted.review).toMatchObject({ decision: "accept", reviewerId: w.alice.id, ruleApplied: "task-creator" });
    expect(accepted.completion).toMatchObject({ rule: "review-accepted", submissionId: submitted.submission.id, completedById: w.alice.id });
    expect(accepted.task).toMatchObject({ state: "done", version: submitted.task.version + 1 });
    expect(await one(Submission.read({}, as(w.alice)))).toMatchObject({ state: "accepted" });
    expect(accepted.warnings).toEqual([]);
  }));

  test("a completion context that names a submission review.accept did not just accept is a FrameworkError, and writes nothing", () => within(async (w) => {
    // Another Task's pending submission, the forged call of the PR #65 review (N2).
    const other = await Task.create({ title: "Other" }, as(w.alice));
    const foreign = await submitted(w, other.id);
    const before = await taskOf(w, w.task.id);
    // A caller that sets `completion` without `system` is refused before the transaction (policy reviewCompletion, C5).
    const fromCaller = { ...as(w.alice), completion: { rule: "review-accepted" as const, submissionId: foreign.id } };
    expect(await deniedBy(Work.taskComplete({ id: w.task.id }, fromCaller))).toEqual(["reviewCompletion"]);
    expect(await deniedBy(Task.complete({ id: w.task.id }, fromCaller))).toEqual(["reviewCompletion"]);
    // With `system`, as only review.accept's nested call sets it, the completion is still checked: the rest of this
    // test is the guard behind the policy, for engine code that names the wrong submission.
    const forged = (submissionId: string, actor: { id: string } = w.alice) => ({ ...asSystem(actor), completion: { rule: "review-accepted" as const, submissionId } });
    await expect(Work.taskComplete({ id: w.task.id }, forged(foreign.id))).rejects.toBeInstanceOf(FrameworkError);
    await expect(Task.complete({ id: w.task.id }, forged(foreign.id))).rejects.toThrow(`submission ${foreign.id}`);
    // Another Task's submission that is accepted (through the exported internal settle, G20, called as the engine) is
    // refused for its Task alone (PR #65 round 2, N2): the `accepted` condition does not cover it.
    const elsewhere = await Task.create({ title: "Elsewhere" }, as(w.alice));
    const acceptedElsewhere = await submitted(w, elsewhere.id);
    await Submission.settle({ id: acceptedElsewhere.id, outcome: "accepted" }, asSystem(w.alice));
    await expect(Work.taskComplete({ id: w.task.id }, forged(acceptedElsewhere.id))).rejects.toThrow(`submission ${acceptedElsewhere.id}`);
    // This Task's own submission while it is still pending, named by its submitter, whose assignment waives review.
    await Task.assign({ id: w.task.id, assignee: w.bot.id, waiveReview: true }, as(w.alice));
    const own = await submitted(w, w.task.id);
    await expect(Task.complete({ id: w.task.id }, forged(own.id, w.bot))).rejects.toThrow(`submission ${own.id}`);
    expect(await Completion.read({}, as(w.alice))).toEqual([]);
    expect(await Review.read({}, as(w.alice))).toEqual([]);
    expect(await one(Submission.read({ filter: { id: { eq: foreign.id } } }, as(w.alice)))).toMatchObject({ state: "pending" });
    // The assignment, the claim and the submission bumped the Task once each; the refused completions did not.
    expect((await taskOf(w, w.task.id)).version).toBe(before.version + 3);
    // The honest path still passes: review.accept settles the submission, then completes with it.
    const accepted = await Work.reviewAccept({ submission: own.id }, as(w.alice));
    expect(accepted.completion).toMatchObject({ rule: "review-accepted", submissionId: own.id });
    // Once a completion names that submission, it cannot be named again after a reopen.
    await Task.reopen({ id: w.task.id, reason: "again" }, as(w.alice));
    await expect(Task.complete({ id: w.task.id }, forged(own.id))).rejects.toThrow(`submission ${own.id}`);
    expect(await Completion.read({}, as(w.alice))).toHaveLength(1);
  }));

  test("review.accept that fails in the completion leaves the submission pending and writes no review", () => within(async (w) => {
    const child = await Task.create({ title: "child", parent: w.task.id }, as(w.alice));
    const claim = await Claim.acquire({ task: w.task.id }, as(w.bot));
    const submitted = await Work.submissionSubmit({ task: w.task.id, fence: claim.fence, summary: "ready" }, as(w.bot));
    if (submitted.outcome !== "submitted") throw new Error(submitted.outcome);
    // The child is open, so the nested completeTask refuses with task.children-settled.
    expect(codes(await issuesOf(Work.reviewAccept({ submission: submitted.submission.id }, as(w.alice))))).toEqual(["task.children-settled"]);
    expect(await Review.read({}, as(w.alice))).toEqual([]);
    expect(await one(Submission.read({}, as(w.alice)))).toMatchObject({ state: "pending" });
    void child;
  }));
});

describe("acceptance 2: task.cancel revokes the claims, withdraws the submission and cancels the running runs", () => {
  test("a claimed task with runs: the claim is revoked and only the running runs are canceled", () => within(async (w) => {
    const claim = await Claim.acquire({ task: w.task.id }, as(w.bot));
    const running = await Run.start({ task: w.task.id }, as(w.bot));
    const finished = await Run.start({ task: w.task.id }, as(w.bot));
    // Run :settle is internal (only attempt.finish settles a run): called as the engine.
    await Run.settle({ id: finished.id, result: "succeeded" }, asSystem(w.bot));
    const before = await taskOf(w, w.task.id);
    const { task } = await Work.taskCancel({ id: w.task.id, reason: "dropped" }, as(w.alice));
    expect(task).toMatchObject({ state: "canceled", version: before.version + 1 });
    expect(await claimsOf(w, w.task.id)).toMatchObject([{ id: claim.id, state: "revoked", endReason: "task canceled" }]);
    const runs = await Run.read({ sort: ["startedAt", "id"] }, as(w.alice));
    expect(runs.find((run) => run.id === running.id)).toMatchObject({ state: "canceled", cancelReason: "task canceled", endedAt: NOW, version: 2 });
    expect(runs.find((run) => run.id === finished.id)).toMatchObject({ state: "succeeded", version: 2 });
  }));

  test("a task in review: the pending submission is withdrawn, and submission.withdrawn carries the reason Task :cancel passes", () => within(async (w) => {
    const claim = await Claim.acquire({ task: w.task.id }, as(w.bot));
    const submitted = await Work.submissionSubmit({ task: w.task.id, fence: claim.fence, summary: "ready" }, as(w.bot));
    if (submitted.outcome !== "submitted") throw new Error(submitted.outcome);
    await Work.taskCancel({ id: w.task.id, reason: "dropped" }, as(w.alice));
    expect(await one(Submission.read({}, as(w.alice)))).toMatchObject({ id: submitted.submission.id, state: "withdrawn" });
    // The event's reason is the spec's fixed word (PROTOCOL.md §6, conformance `06:117`), not the cancel's own reason.
    expect(await withdrawals()).toEqual([{ submissionId: submitted.submission.id, reason: "task-canceled" }]);
  }));

  test("Submission :settle publishes submission.withdrawn with the reason its caller passes, null with none, and nothing for the other outcomes", () => within(async (w) => {
    // Five Tasks, each with Bot's pending submission, settled as the engine does (settle is internal).
    const pending = async (title: string) => submitted(w, (await Task.create({ title }, as(w.alice))).id);
    const named = await pending("Named");
    const unnamed = await pending("Unnamed");
    const nulled = await pending("Nulled");
    const accepted = await pending("Accepted");
    const returned = await pending("Returned");
    await Submission.settle({ id: named.id, outcome: "withdrawn", reason: "superseded" }, asSystem(w.alice));
    await Submission.settle({ id: unnamed.id, outcome: "withdrawn" }, asSystem(w.alice));
    await Submission.settle({ id: nulled.id, outcome: "withdrawn", reason: null }, asSystem(w.alice));
    // The calls of Review :accept, Review :return and Task :complete, which pass no reason.
    await Submission.settle({ id: accepted.id, outcome: "accepted" }, asSystem(w.alice));
    await Submission.settle({ id: returned.id, outcome: "returned" }, asSystem(w.alice));
    expect(await withdrawals()).toEqual([
      { submissionId: named.id, reason: "superseded" },
      { submissionId: unnamed.id, reason: null },
      { submissionId: nulled.id, reason: null },
    ]);
    const states = new Map((await Submission.read({}, as(w.alice))).map((submission) => [submission.id, submission.state]));
    expect([named, unnamed, nulled, accepted, returned].map((submission) => states.get(submission.id))).toEqual(["withdrawn", "withdrawn", "withdrawn", "accepted", "returned"]);
  }));

  test("calling the generated Task.cancel directly skips the effect across aggregates: the run keeps running", () => within(async (w) => {
    const run = await Run.start({ task: w.task.id }, as(w.bot));
    await Task.cancel({ id: w.task.id, reason: "dropped" }, as(w.alice));
    expect(await one(Run.read({ filter: { id: { eq: run.id } } }, as(w.alice)))).toMatchObject({ state: "running" });
  }));

  test("a run that fails to cancel rolls the whole cancel back", () => within(async (w) => {
    const claim = await Claim.acquire({ task: w.task.id }, as(w.bot));
    await Run.start({ task: w.task.id }, as(w.bot));
    const before = await taskOf(w, w.task.id);
    const failing = bind(refusing(w.db, (table, changes) => table === tables.runs && changes.state === "canceled"), { clock: w.clock });
    await expect(failing.run(() => Work.taskCancel({ id: w.task.id, reason: "dropped" }, as(w.alice)))).rejects.toThrow("the last step failed");
    expect(await taskOf(w, w.task.id)).toEqual(before);
    expect(await claimsOf(w, w.task.id)).toMatchObject([{ id: claim.id, state: "active" }]);
  }));
});

describe("acceptance 3: claim.acquire assigns an unassigned task; two concurrent acquires have one winner", () => {
  test("the holder is the actor, the fence the highest plus one, the lease ten minutes; an unassigned task gets an Assignment", () => within(async (w) => {
    const claim = await Claim.acquire({ task: w.task.id }, as(w.bot));
    expect(claim).toMatchObject({ holderId: w.bot.id, fence: 1, state: "active", acquiredAt: NOW, expiresAt: minutes(10) });
    expect(await Assignment.read({}, as(w.alice))).toMatchObject([{ taskId: w.task.id, assigneeId: w.bot.id, delegatorId: w.bot.id, reviewWaived: false, endedAt: null, startedAt: NOW }]);
    await Claim.release({ id: claim.id, fence: claim.fence }, as(w.bot));
    // The release keeps Bot's assignment, so only Bot claims it again (claim.assignee).
    expect(await deniedBy(Claim.acquire({ task: w.task.id }, as(w.bob)))).toEqual(["claimAssignee"]);
    const second = await Claim.acquire({ task: w.task.id }, as(w.bot));
    expect(second.fence).toBe(2);
    // The task already has a current assignment, so no second one starts.
    expect(await Assignment.read({}, as(w.alice))).toHaveLength(1);
  }));

  test("two concurrent acquires by the assignee: one claim, one claim.task-ready with the derived state (05:148)", () => within(async (w) => {
    await Task.assign({ id: w.task.id, assignee: w.bot.id }, as(w.alice));
    const outcomes = await Promise.all([w.bot, w.bot].map((who) => issuesOf(Claim.acquire({ task: w.task.id }, as(who)))));
    expect(outcomes.filter((issues) => issues.length === 0)).toHaveLength(1);
    const loser = outcomes.find((issues) => issues.length > 0)!;
    expect(codes(loser)).toEqual(["claim.task-ready"]);
    expect(loser[0]!.details).toEqual({ derivedState: "claimed", reasons: [] });
    expect(await claimsOf(w, w.task.id)).toHaveLength(1);
    expect(await Assignment.read({}, as(w.alice))).toHaveLength(1);
  }));

  test("two concurrent acquires of an unassigned task by two members: one claim; the loser is refused (05:130)", () => within(async (w) => {
    // The winner's acquire assigns the task to it, and the loser's policies run inside its transaction, after the
    // winner's commit: the loser is refused by claim.assignee, which the spec's race accepts (permission_denied or
    // rule_violation, 05:139).
    const outcomes = await Promise.all([w.bot, w.bob].map((who) => deniedBy(Claim.acquire({ task: w.task.id }, as(who)))));
    expect(outcomes.filter((denied) => denied.length === 0)).toHaveLength(1);
    expect(outcomes.find((denied) => denied.length > 0)).toEqual(["claimAssignee"]);
    expect(await claimsOf(w, w.task.id)).toHaveLength(1);
    expect(await Assignment.read({}, as(w.alice))).toHaveLength(1);
  }));

  test("an acquire after the lease ran out expires the lapsed claim first, in the same transaction", () => within(async (w) => {
    const first = await Claim.acquire({ task: w.task.id }, as(w.bot));
    w.advance(11);
    // Bot is the task's assignee since its first acquire, so it is the one that may claim it again (claim.assignee).
    const second = await Claim.acquire({ task: w.task.id }, as(w.bot));
    expect(second.fence).toBe(2);
    expect(await one(Claim.read({ filter: { id: { eq: first.id } } }, as(w.alice)))).toMatchObject({ state: "expired", endReason: "lease expired", endedAt: minutes(11) });
  }));

  test("the lapsed claim ends at the instant the new claim is acquired: the nested claim.end reads acquire's %.now (PR #77 review N8)", () => within(async (w) => {
    const first = await Claim.acquire({ task: w.task.id }, as(w.bot));
    w.advance(11);
    // From here every read of the clock is a second later than the last, so a nested call that pinned an instant of its
    // own would end the lapsed claim at another instant than the one the new claim is acquired at.
    let reads = 0;
    const from = w.time.now;
    Object.defineProperty(w.time, "now", { get: () => new Date(from.getTime() + 1_000 * ++reads), configurable: true });
    const second = await Claim.acquire({ task: w.task.id }, as(w.bot));
    const lapsed = await one(Claim.read({ filter: { id: { eq: first.id } } }, as(w.alice)));
    expect(lapsed).toMatchObject({ state: "expired", endReason: "lease expired" });
    expect(lapsed.endedAt).toEqual(second.acquiredAt);
    // The lease runs from that same instant.
    expect(second.expiresAt.getTime() - second.acquiredAt.getTime()).toBe(10 * 60_000);
    // One read for the whole acquire: the claim it ended, the assignment it started and the task it touched read none.
    expect(reads).toBe(1);
  }));
});

describe("acceptance 6: a step after the write sees the stored row", () => {
  test("acquire's step reads the holder its `set` stored, not an input", () => within(async (w) => {
    const claim = await Claim.acquire({ task: w.task.id }, as(w.bob));
    expect(await one(Assignment.read({}, as(w.alice)))).toMatchObject({ assigneeId: claim.holderId });
    expect(claim.holderId).toBe(w.bob.id);
  }));

  test("attempt.finish's step settles the run with the outcome its `set` stored", () => within(async (w) => {
    await Claim.acquire({ task: w.task.id }, as(w.bot));
    const run = await Run.start({ task: w.task.id }, as(w.bot));
    const { attempt } = await attemptStart({ run: run.id }, as(w.bot), w.binding);
    const finished = await Attempt.finish({ id: attempt.id, result: "succeeded", outputs: { pr: 64 }, evidence: [], error: null }, as(w.bot));
    // Empty and null values are dropped from the stored outcome (`end_attempt.ex:7-15`); the run gets that value.
    expect(finished.outcome).toEqual({ outputs: { pr: 64 } });
    expect(await one(Run.read({ filter: { id: { eq: run.id } } }, as(w.alice)))).toMatchObject({ state: "succeeded", outcome: { outputs: { pr: 64 } }, endedAt: NOW });
  }));

  test("a retryable failure leaves the run running", () => within(async (w) => {
    await Claim.acquire({ task: w.task.id }, as(w.bot));
    const run = await Run.start({ task: w.task.id }, as(w.bot));
    const { attempt } = await attemptStart({ run: run.id }, as(w.bot), w.binding);
    await Attempt.finish({ id: attempt.id, result: "failed", error: { message: "timeout", retryable: true } }, as(w.bot));
    expect(await one(Run.read({ filter: { id: { eq: run.id } } }, as(w.alice)))).toMatchObject({ state: "running", outcome: null });
    const { attempt: retry } = await attemptStart({ run: run.id }, as(w.bot), w.binding);
    expect(retry.number).toBe(2);
    await Attempt.finish({ id: retry.id, result: "failed", error: { message: "bad input" } }, as(w.bot));
    expect(await one(Run.read({ filter: { id: { eq: run.id } } }, as(w.alice)))).toMatchObject({ state: "failed", outcome: { error: { message: "bad input" } } });
  }));
});

describe("acceptance 10: warnings, and a late result instead of a failure", () => {
  async function blockedLater(w: World) {
    const reopened = await Task.create({ title: "Design" }, as(w.alice));
    const canceled = await Task.create({ title: "Docs" }, as(w.alice));
    for (const prerequisite of [reopened, canceled]) {
      w.advance(1);
      await Dependency.add({ dependent: w.task.id, prerequisite: prerequisite.id }, as(w.alice));
      await Task.complete({ id: prerequisite.id }, as(w.alice));
    }
    return { reopened, canceled };
  }

  test("task.complete succeeds over an open and a canceled prerequisite and lists both as warnings", () => within(async (w) => {
    const { reopened, canceled } = await blockedLater(w);
    const claim = await Claim.acquire({ task: w.task.id }, as(w.alice));
    await Task.reopen({ id: reopened.id, reason: "redo" }, as(w.alice));
    await Task.reopen({ id: canceled.id, reason: "redo" }, as(w.alice));
    await Work.taskCancel({ id: canceled.id, reason: "not needed" }, as(w.alice));
    const result = await Work.taskComplete({ id: w.task.id, fence: claim.fence }, as(w.alice));
    if (result.outcome !== "completed") throw new Error(result.outcome);
    expect(result.task.state).toBe("done");
    expect(result.warnings).toEqual([
      { kind: "dependency", taskId: reopened.id, message: "blocked: waiting for Design" },
      { kind: "prerequisite-canceled", taskId: canceled.id, message: "blocked: prerequisite canceled: Docs" },
    ]);
  }));

  test("review.accept lists the same warnings", () => within(async (w) => {
    const { reopened } = await blockedLater(w);
    const claim = await Claim.acquire({ task: w.task.id }, as(w.bot));
    const submitted = await Work.submissionSubmit({ task: w.task.id, fence: claim.fence, summary: "ready" }, as(w.bot));
    if (submitted.outcome !== "submitted") throw new Error(submitted.outcome);
    await Task.reopen({ id: reopened.id, reason: "redo" }, as(w.alice));
    // The reopen did not change this task, so the submission's task version still matches.
    const accepted = await Work.reviewAccept({ submission: submitted.submission.id }, as(w.alice));
    expect(accepted.warnings).toEqual([{ kind: "dependency", taskId: reopened.id, message: "blocked: waiting for Design" }]);
  }));

  test("submission.submit with the fence of a revoked claim records a late result and leaves the task unchanged", () => within(async (w) => {
    const claim = await Claim.acquire({ task: w.task.id }, as(w.bot));
    await Claim.revoke({ id: claim.id, reason: "taking over" }, as(w.alice));
    const before = await taskOf(w, w.task.id);
    const result = await Work.submissionSubmit({ task: w.task.id, fence: claim.fence, summary: "too late" }, as(w.bot));
    expect(result).toMatchObject({ outcome: "late-result-recorded", lateResult: { taskId: w.task.id, submitterId: w.bot.id, fence: claim.fence, summary: "too late", evidence: [] } });
    expect(await taskOf(w, w.task.id)).toEqual(before);
    expect(await Submission.read({}, as(w.alice))).toEqual([]);
  }));

  test("task.complete with the fence of a lapsed claim records a late result with no summary", () => within(async (w) => {
    await Task.assign({ id: w.task.id, assignee: w.bot.id, waiveReview: true }, as(w.alice));
    const claim = await Claim.acquire({ task: w.task.id }, as(w.bot));
    w.advance(15);
    const before = await taskOf(w, w.task.id);
    const result = await Work.taskComplete({ id: w.task.id, fence: claim.fence }, as(w.bot));
    expect(result).toMatchObject({ outcome: "late-result-recorded", lateResult: { fence: claim.fence, summary: null, submitterId: w.bot.id } });
    expect(await taskOf(w, w.task.id)).toEqual(before);
    expect(await Completion.read({}, as(w.alice))).toEqual([]);
  }));

  test("a submit queued behind another transaction decides stale or not when it runs, not when it was called", () => within(async (w) => {
    const claim = await Claim.acquire({ task: w.task.id }, as(w.bot));
    w.advance(9);
    // A transaction holds the layer, which runs whole transactions one at a time, so the submit waits behind it.
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    const holding = w.hyper.transaction(() => gate);
    const queued = Work.submissionSubmit({ task: w.task.id, fence: claim.fence, summary: "late" }, as(w.bot));
    // The lease ends while the submit waits: when it runs, the fence is stale.
    w.advance(2);
    open();
    await holding;
    expect(await queued).toMatchObject({ outcome: "late-result-recorded", lateResult: { fence: claim.fence, summary: "late", submitterId: w.bot.id } });
    expect(await Submission.read({}, as(w.alice))).toEqual([]);
  }));

  test("a fence the actor never held is claim.current-fence, not a late result", () => within(async (w) => {
    const claim = await Claim.acquire({ task: w.task.id }, as(w.bot));
    await Claim.revoke({ id: claim.id, reason: "taking over" }, as(w.alice));
    // Bob never held a claim on the task: claim.holder refuses the submit (PROTOCOL.md:249, C3).
    expect(await deniedBy(Work.submissionSubmit({ task: w.task.id, fence: claim.fence, summary: "mine" }, as(w.bob)))).toEqual(["claimHolder"]);
    // Once Bob holds a claim of his own (fence 2), fence 1, which he never held, is claim.current-fence.
    await Task.unassign({ id: w.task.id }, as(w.alice));
    await Claim.acquire({ task: w.task.id }, as(w.bob));
    const issues = await issuesOf(Work.submissionSubmit({ task: w.task.id, fence: claim.fence, summary: "mine" }, as(w.bob)));
    expect(codes(issues)).toEqual(["claim.current-fence"]);
    expect(issues[0]!.details).toEqual({ currentFence: 2, stale: false });
    expect(await LateResult.read({}, as(w.alice))).toEqual([]);
  }));

  test("the generated LateResult.record refuses a fence that is not stale (claim.stale-fence)", () => within(async (w) => {
    const claim = await Claim.acquire({ task: w.task.id }, as(w.bot));
    expect(codes(await issuesOf(LateResult.record({ task: w.task.id, fence: claim.fence, summary: "x" }, as(w.bot))))).toEqual(["claim.stale-fence"]);
  }));
});

describe("effects across aggregates in the identity commands", () => {
  test("membership.revoke revokes the collaborator's claims and bumps each task once", () => within(async (w) => {
    const other = await Task.create({ title: "Other" }, as(w.alice));
    const claims = [await Claim.acquire({ task: w.task.id }, as(w.bot)), await Claim.acquire({ task: other.id }, as(w.bot))];
    const versions = await Promise.all([w.task.id, other.id].map(async (id) => (await taskOf(w, id)).version));
    const { membership } = await membershipRevoke({ id: w.memberships.bot.id, reason: "left" }, as(w.alice), w.binding);
    expect(membership).toMatchObject({ state: "revoked", revokedById: w.alice.id, revokedAt: NOW, version: 2 });
    for (const claim of claims) expect(await one(Claim.read({ filter: { id: { eq: claim.id } } }, as(w.alice)))).toMatchObject({ state: "revoked", endReason: "membership revoked" });
    expect(await Promise.all([w.task.id, other.id].map(async (id) => (await taskOf(w, id)).version))).toEqual(versions.map((v) => v + 1));
  }));

  test("collaborator.retire revokes the membership and the claims; the generated action alone leaves both", () => within(async (w) => {
    const claim = await Claim.acquire({ task: w.task.id }, as(w.bot));
    const { collaborator } = await collaboratorRetire({ id: w.bot.id }, as(w.alice), w.binding);
    expect(collaborator).toMatchObject({ state: "retired", version: 2 });
    expect(await one(Membership.read({ filter: { id: { eq: w.memberships.bot.id } } }, as(w.alice)))).toMatchObject({ state: "revoked" });
    expect(await one(Claim.read({ filter: { id: { eq: claim.id } } }, as(w.alice)))).toMatchObject({ state: "revoked", endReason: "membership revoked" });
    await Collaborator.retire({ id: w.bob.id }, as(w.alice));
    expect(await one(Membership.read({ filter: { id: { eq: w.memberships.bob.id } } }, as(w.alice)))).toMatchObject({ state: "active" });
  }));

  test("retiring the last owner is refused by membership.last-owner and changes nothing", () => within(async (w) => {
    expect(codes(await issuesOf(collaboratorRetire({ id: w.alice.id }, as(w.alice), w.binding)))).toEqual(["membership.last-owner"]);
    expect(codes(await issuesOf(membershipRevoke({ id: w.memberships.alice.id }, as(w.alice), w.binding)))).toEqual(["membership.last-owner"]);
    expect(await one(Collaborator.read({ filter: { id: { eq: w.alice.id } } }, as(w.alice)))).toMatchObject({ state: "active", version: 1 });
  }));
});

describe("the lease: context.leaseMs, and a lapsed claim the sweeper has not marked (PROTOCOL.md:312)", () => {
  test("acquire and renew take the lease from context.leaseMs, and ten minutes when the context has none", () => within(async (w) => {
    const claim = await Claim.acquire({ task: w.task.id }, { ...as(w.bot), leaseMs: 90_000 });
    expect(claim).toMatchObject({ acquiredAt: NOW, expiresAt: new Date(NOW.getTime() + 90_000) });
    w.advance(1);
    const shorter = await Claim.renew({ id: claim.id, fence: claim.fence }, { ...as(w.bot), leaseMs: 1 });
    expect(shorter.expiresAt).toEqual(new Date(minutes(1).getTime() + 1));
    const renewed = await Claim.renew({ id: claim.id, fence: claim.fence }, as(w.bot));
    expect(renewed.expiresAt).toEqual(minutes(11));
  }));

  test("task.cancel, task.assign and task.unassign revoke only live claims: a lapsed one stays active for the sweeper", () => within(async (w) => {
    const canceled = w.task;
    const reassigned = await Task.create({ title: "Reassigned" }, as(w.alice));
    const unassigned = await Task.create({ title: "Unassigned" }, as(w.alice));
    const lapsed = [];
    for (const task of [canceled, reassigned, unassigned]) lapsed.push(await Claim.acquire({ task: task.id }, as(w.bot)));
    w.advance(10);
    const versions = await Promise.all([canceled, reassigned, unassigned].map(async (task) => (await taskOf(w, task.id)).version));
    await Work.taskCancel({ id: canceled.id, reason: "dropped" }, as(w.alice));
    await Task.assign({ id: reassigned.id, assignee: w.bob.id }, as(w.alice));
    await Task.unassign({ id: unassigned.id }, as(w.alice));
    for (const claim of lapsed) expect(await one(Claim.read({ filter: { id: { eq: claim.id } } }, as(w.alice)))).toMatchObject({ state: "active", endedAt: null, endReason: null });
    // Each command bumped its Task once, for its own change: no claim was revoked.
    expect(await Promise.all([canceled, reassigned, unassigned].map(async (task) => (await taskOf(w, task.id)).version))).toEqual(versions.map((v) => v + 1));
    expect(await Assignment.read({ filter: { taskId: { eq: reassigned.id }, endedAt: { nil: true } } }, as(w.alice))).toMatchObject([{ assigneeId: w.bob.id }]);
    // The sweeper expires all three.
    expect(await sweep(w.hyper, ENGINE, w.clock)).toBe(3);
    for (const claim of lapsed) expect(await one(Claim.read({ filter: { id: { eq: claim.id } } }, as(w.alice)))).toMatchObject({ state: "expired", endReason: "lease expired", endedAt: minutes(10) });
  }));

  test("membership.revoke and collaborator.retire revoke only live claims: a lapsed one stays active for the sweeper", () => within(async (w) => {
    const lapsedTask = await Task.create({ title: "Lapsed" }, as(w.alice));
    const bobsTask = await Task.create({ title: "Bob's" }, as(w.alice));
    const lapsed = await Claim.acquire({ task: lapsedTask.id }, as(w.bot));
    const bobs = await Claim.acquire({ task: bobsTask.id }, as(w.bob));
    w.advance(11);
    const live = await Claim.acquire({ task: w.task.id }, as(w.bot));
    const before = { lapsed: (await taskOf(w, lapsedTask.id)).version, live: (await taskOf(w, w.task.id)).version, bobs: (await taskOf(w, bobsTask.id)).version };
    await membershipRevoke({ id: w.memberships.bot.id, reason: "left" }, as(w.alice), w.binding);
    await collaboratorRetire({ id: w.bob.id }, as(w.alice), w.binding);
    const stateOf = async (id: string) => one(Claim.read({ filter: { id: { eq: id } } }, as(w.alice)));
    expect(await stateOf(live.id)).toMatchObject({ state: "revoked", endReason: "membership revoked" });
    expect(await stateOf(lapsed.id)).toMatchObject({ state: "active", endedAt: null });
    expect(await stateOf(bobs.id)).toMatchObject({ state: "active", endedAt: null });
    expect({ lapsed: (await taskOf(w, lapsedTask.id)).version, live: (await taskOf(w, w.task.id)).version, bobs: (await taskOf(w, bobsTask.id)).version })
      .toEqual({ lapsed: before.lapsed, live: before.live + 1, bobs: before.bobs });
    expect(await sweep(w.hyper, ENGINE, w.clock)).toBe(2);
    expect(await stateOf(lapsed.id)).toMatchObject({ state: "expired", endReason: "lease expired" });
    expect(await stateOf(bobs.id)).toMatchObject({ state: "expired", endReason: "lease expired" });
  }));
});

describe("effects across aggregates in the execution commands: the machine named by a report", () => {
  test("an unknown name records the machine, a known one is reused, a retired one is refused", () => within(async (w) => {
    await Claim.acquire({ task: w.task.id }, as(w.bot));
    const run = await Run.start({ task: w.task.id }, as(w.bot));
    const { attempt } = await attemptStart({ run: run.id, machine: "laptop" }, as(w.bot), w.binding);
    const machine = await one(Machine.read({}, as(w.alice)));
    expect(machine).toMatchObject({ name: "laptop", firstReportedById: w.bot.id, state: "active" });
    expect(attempt.machineId).toBe(machine.id);
    const { sessionReference } = await sessionRecord({ runtime: "claude", runtimeSessionId: "s-1", availability: "complete", machine: "laptop", agentProfile: w.bot.id }, as(w.bot), w.binding);
    expect(sessionReference).toMatchObject({ machineId: machine.id, recordedById: w.bot.id });
    await Attempt.abandon({ id: attempt.id }, as(w.bot));
    await Machine.retire({ id: machine.id, reason: "sold" }, as(w.alice));
    expect(codes(await issuesOf(sessionRecord({ runtime: "claude", runtimeSessionId: "s-2", availability: "complete", machine: "laptop", agentProfile: w.bot.id }, as(w.bot), w.binding)))).toEqual(["machine.retired"]);
    expect(await Machine.read({}, as(w.alice))).toHaveLength(1);
  }));

  test("a report that fails after recording a new machine leaves no machine", () => within(async (w) => {
    // Bob holds no claim on the task, so the policy attemptClaimer refuses, and the machine the call recorded rolls back.
    const run = await Run.start({ task: w.task.id }, as(w.bob));
    expect(await deniedBy(attemptStart({ run: run.id, machine: "desktop" }, as(w.bob), w.binding))).toEqual(["attemptClaimer"]);
    expect(await Machine.read({}, as(w.alice))).toEqual([]);
  }));
});

describe("PROTOCOL.md §4.5: the Task's version goes up by one per committed command that changes the aggregate", () => {
  test("each command, one bump; a late result, none", () => within(async (w) => {
    const steps: [string, () => Promise<unknown>][] = [];
    let fence = 0;
    let submissionId = "";
    const prerequisite = await Task.create({ title: "Prerequisite" }, as(w.alice));
    await Task.complete({ id: prerequisite.id }, as(w.alice));
    steps.push(
      ["dependency.add", () => Dependency.add({ dependent: w.task.id, prerequisite: prerequisite.id }, as(w.alice))],
      ["task.assign", () => Task.assign({ id: w.task.id, assignee: w.bot.id }, as(w.alice))],
      ["claim.acquire", async () => { fence = (await Claim.acquire({ task: w.task.id }, as(w.bot))).fence; }],
      ["claim.renew", async () => Claim.renew({ id: (await claimsOf(w, w.task.id)).find((c) => c.fence === fence)!.id, fence }, as(w.bot))],
      ["submission.submit", async () => { const r = await Work.submissionSubmit({ task: w.task.id, fence, summary: "s" }, as(w.bot)); submissionId = r.outcome === "submitted" ? r.submission.id : ""; }],
      ["submission.withdraw", () => Submission.withdraw({ id: submissionId }, as(w.bot))],
      ["claim.acquire again", async () => { fence = (await Claim.acquire({ task: w.task.id }, as(w.bot))).fence; }],
      ["claim.release", async () => Claim.release({ id: (await claimsOf(w, w.task.id)).find((c) => c.fence === fence)!.id, fence }, as(w.bot))],
      ["claim.acquire, then submit", async () => { fence = (await Claim.acquire({ task: w.task.id }, as(w.bot))).fence; }],
      ["submission.submit again", async () => { const r = await Work.submissionSubmit({ task: w.task.id, fence, summary: "s" }, as(w.bot)); submissionId = r.outcome === "submitted" ? r.submission.id : ""; }],
      ["review.return", () => Review.return({ submission: submissionId, reasons: "more tests" }, as(w.alice))],
      ["task.unassign", () => Task.unassign({ id: w.task.id }, as(w.alice))],
      ["claim.acquire by Alice", async () => { fence = (await Claim.acquire({ task: w.task.id }, as(w.alice))).fence; }],
      ["claim.revoke", async () => Claim.revoke({ id: (await claimsOf(w, w.task.id)).find((c) => c.fence === fence)!.id, reason: "stop" }, as(w.alice))],
      ["claim.acquire, then expire", async () => { fence = (await Claim.acquire({ task: w.task.id }, as(w.alice))).fence; }],
      // Claim :expire is internal (the engine's lease sweeper): called as the engine.
      ["claim.expire", async () => Claim.expire({ id: (await claimsOf(w, w.task.id)).find((c) => c.fence === fence)!.id }, asSystem(w.alice))],
      ["dependency.remove", async () => Dependency.remove({ id: (await one(Dependency.read({}, as(w.alice)))).id }, as(w.alice))],
      ["task.setPriority", () => Task.setPriority({ id: w.task.id, priority: 2 }, as(w.alice))],
      ["claim.acquire, then complete", async () => { fence = (await Claim.acquire({ task: w.task.id }, as(w.alice))).fence; }],
      // The completion, the accepted submission and the released claim are three writes in the aggregate: one bump.
      ["task.complete with a summary, releasing the live claim", () => Work.taskComplete({ id: w.task.id, fence, summary: "done" }, as(w.alice))],
      ["task.reopen", () => Task.reopen({ id: w.task.id, reason: "again" }, as(w.alice))],
      ["claim.acquire, then submit for review", async () => { fence = (await Claim.acquire({ task: w.task.id }, as(w.alice))).fence; }],
      ["submission.submit for review", async () => { const r = await Work.submissionSubmit({ task: w.task.id, fence, summary: "s" }, as(w.alice)); submissionId = r.outcome === "submitted" ? r.submission.id : ""; }],
      // Settling the submission and completing the Task: one bump.
      ["review.accept", () => Work.reviewAccept({ submission: submissionId }, as(w.alice))],
      ["task.reopen again", () => Task.reopen({ id: w.task.id, reason: "again" }, as(w.alice))],
      ["task.cancel", () => Work.taskCancel({ id: w.task.id, reason: "stop" }, as(w.alice))],
    );
    for (const [name, step] of steps) {
      const before = (await taskOf(w, w.task.id)).version;
      await step();
      expect((await taskOf(w, w.task.id)).version, name).toBe(before + 1);
    }
  }));

  test("a late result does not bump the task", () => within(async (w) => {
    const claim = await Claim.acquire({ task: w.task.id }, as(w.bot));
    await Claim.revoke({ id: claim.id, reason: "stop" }, as(w.alice));
    const before = (await taskOf(w, w.task.id)).version;
    expect((await Work.submissionSubmit({ task: w.task.id, fence: claim.fence, summary: "late" }, as(w.bot))).outcome).toBe("late-result-recorded");
    expect((await taskOf(w, w.task.id)).version).toBe(before);
  }));
});

describe("the command functions and the Work service", () => {
  test("follow Hyper's method names in camelCase, and none is a name `#mesh` or a module's index exports", () => {
    // `#mesh` holds only the framework's names; every entity value is its module's.
    expect(Object.keys(mesh).sort()).toEqual([
      "bind", "connect", "disconnect", "eventClasses", "forgetHandler", "forgetSubscription", "listSubscriptions", "published", "query", "readEvents", "resumeHandler", "retryFailed",
      "subscribe", "tables", "transaction",
    ]);
    const exported = new Set([mesh, audit, execution, identity, work].flatMap((module) => Object.keys(module)));
    // The key lists, not a spread of the modules: a name two modules export would be one key of a spread.
    const names = [identityCommands, executionCommands].flatMap((module) => Object.keys(module));
    expect(names.filter((name, at) => names.indexOf(name) !== at)).toEqual([]);
    expect([...names].sort()).toEqual(["attemptStart", "collaboratorRetire", "membershipRevoke", "sessionRecord"]);
    for (const name of names) expect(exported.has(name), name).toBe(false);
    // The work commands are the operations of the `Work` service (`src/domain/work/work.mesh.mx`), which the work
    // module exports beside its entity values, as its one name that is neither an entity, an event nor an input type.
    expect(Object.keys(Work).sort()).toEqual(["reviewAccept", "submissionSubmit", "taskCancel", "taskComplete"]);
    expect(work.Work).toBe(Work);
    for (const name of Object.keys(Work)) expect(exported.has(name), name).toBe(false);
    // A module exports each entity's value, whose methods are the actions (`Task.complete`), and no function per action.
    expect(exported.has("Task") && exported.has("Membership")).toBe(true);
    expect(exported.has("completeTask") || exported.has("cancelTask") || exported.has("revokeMembership")).toBe(false);
  });
});
