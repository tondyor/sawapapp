import { test } from "node:test";
import assert from "node:assert/strict";
import { createSandbox, reset } from "./helpers/tgcloud-sandbox.js";

test("стоп выбирает ход по точному draft_id и игнорирует отсутствующий id", async () => {
  const sandbox = await createSandbox();
  try {
    reset({ turns: [
      { turnId:"older", tgId:1, status:"generating", createdAt:1 },
      { turnId:"newer", tgId:1, status:"generating", createdAt:2 },
      { turnId:"other", tgId:2, status:"generating", createdAt:3 },
    ] });
    const { handleStoppedGeneration } = await sandbox.import("handlers/stopped_message_generation.js");
    const { draftIdFor } = await sandbox.import("lib/chatDraft.js");
    const calls = [];
    const stop = async x => calls.push(x);
    await handleStoppedGeneration({ stopped_message_generation: { chat: { id:1 }, draft_id:draftIdFor("older") } }, stop);
    await handleStoppedGeneration({ chat: { id:1 }, draft_id:draftIdFor("newer") }, stop);
    await handleStoppedGeneration({ stopped_message_generation: { chat: { id:1 } } }, stop);
    assert.deepEqual(calls, [{ turnId:"older", tgId:1 }, { turnId:"newer", tgId:1 }]);
  } finally { sandbox.cleanup(); }
});
