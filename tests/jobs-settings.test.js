import { test } from "node:test";
import assert from "node:assert/strict";
import { createSandbox, reset, rowsOf } from "./helpers/tgcloud-sandbox.js";

test("переключатели очереди доступны только администратору и принимают 0 или 1", async () => {
  const sandbox=await createSandbox();
  try {
    const state=reset({settings:[]});
    const set=(await sandbox.import("endpoints/adminSetSetting.js")).default;
    const ctx=id=>({initData:{user:{id}}});
    await assert.rejects(set({key:"JOB_QUEUE_ENABLED",value:"1"},ctx(2)),e=>e.code==="FORBIDDEN");
    await assert.rejects(set({key:"JOB_QUEUE_ACCEPTING",value:"true"},ctx(1707415385)),e=>e.code==="BAD_VALUE");
    assert.equal(rowsOf(state,"settings").length,0);
    await set({key:"JOB_QUEUE_ENABLED",value:"1"},ctx(1707415385));
    assert.equal(rowsOf(state,"settings")[0].value,"1");
  } finally { sandbox.cleanup(); }
});
