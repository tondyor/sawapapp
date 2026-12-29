import { test } from "node:test";
import assert from "node:assert/strict";
import { createSandbox, reset, rowsOf } from "./helpers/tgcloud-sandbox.js";

test("отмена сохраняется для повтора и обезличивается только после подтверждения", async () => {
  const sandbox = await createSandbox();
  try {
    const state = reset({ job_attempts: [{ attemptId:"a", jobId:"j", tgId:null,
      conversationId:null, state:"cancel_pending", updatedAt:1 }] });
    const { retryPendingJobCancel } = await sandbox.import("tasks/retryJobCancel.js");
    await retryPendingJobCancel(async () => false);
    assert.equal(rowsOf(state, "job_attempts")[0].state, "cancel_pending");
    await retryPendingJobCancel(async p => {
      assert.deepEqual(p, { jobId:"j", attemptId:"a" });
      return true;
    });
    const row = rowsOf(state, "job_attempts")[0];
    assert.equal(row.attemptId, "a");
    assert.equal(row.jobId, null);
    assert.equal(row.state, "deleted");
    rowsOf(state, "job_attempts").push({ attemptId:"b", jobId:"k", tgId:null,
      conversationId:null, state:"cancel_pending", updatedAt:1 });
    const platformEntry = (await sandbox.import("tasks/retryJobCancel.js")).default;
    await platformEntry({}, { task: { name: "retryJobCancel" } });
    assert.equal(rowsOf(state, "job_attempts")[1].state, "cancel_pending");
  } finally { sandbox.cleanup(); }
});
