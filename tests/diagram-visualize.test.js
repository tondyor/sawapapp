import test from "node:test";
import assert from "node:assert/strict";
import { visualizeTool } from "../phone/agent.mjs";
import * as diagramsSkill from "../tgcloud/lib/skills/diagrams.js";

test("visualize требует поле type в схеме, примере и инструкции блока", () => {
  const dir = JSON.parse(visualizeTool({}));
  assert.equal(dir.ok, true);
  assert.equal(dir.count, 24);
  assert.match(dir.hint, /"type"/);
  for (const { id } of dir.types) {
    const res = JSON.parse(visualizeTool({ type: id }));
    assert.equal(res.ok, true);
    assert.equal(res.type, id);
    assert.match(res.schema, /^Требуется: type, /);
    assert.ok(res.schema.includes(`ровно "${id}"`), `${id}: schema without type`);
    assert.equal(res.example.type, id, `${id}: example without type`);
    assert.ok(res.emit.includes(`"type": "${id}"`), `${id}: emit without type`);
  }
});

test("visualize отклоняет неизвестный тип", () => {
  const res = JSON.parse(visualizeTool({ type: "no-such-diagram" }));
  assert.equal(res.ok, false);
  assert.match(res.error, /unknown diagram type/);
});

test("скилл диаграмм требует type в каждом блоке и допускает несколько диаграмм", () => {
  const content = diagramsSkill.content;
  assert.ok(content.includes("Поле `type` обязательно в JSON каждого блока"));
  assert.ok(content.includes("выведи по одному блоку на каждую"));
  assert.ok(!content.includes("ровно один блок диаграммы"));
  assert.ok(content.includes("первым полем JSON стоит"));
});
