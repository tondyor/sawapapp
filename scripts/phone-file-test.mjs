import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";

const {
  crc32,
  encodePng,
  zipOpen,
  docxXmlToText,
  xlsxToText,
  parseCMap,
  pdfExtract,
  pdfTextFromContent,
  pdfDecodeString,
  imageInfo,
  inspectAttachment,
  fileInspect,
  toolStepLine,
  runTask,
  __testHooks,
} = await import("../phone/agent.mjs");

let n = 0;
const eq = (actual, expected) => {
  assert.equal(actual, expected);
  n++;
};
const ok = (v, msg = "") => {
  assert.ok(v, msg);
  n++;
};
const match = (actual, re) => {
  assert.match(actual, re);
  n++;
};

// --- ZIP-фикстура (stored и deflate) ---
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data, method = 8 } of entries) {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const comp = method === 8 ? deflateRawSync(raw) : raw;
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, nameBuf, comp);
    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

// --- ZIP: stored + deflate читаются одинаково ---
const zip = makeZip([
  { name: "a.txt", data: "привет", method: 0 },
  { name: "b.bin", data: Buffer.from([1, 2, 3, 4, 5]), method: 8 },
]);
eq(zipOpen(zip).read("a.txt").toString("utf8"), "привет");
eq(zipOpen(zip).read("b.bin").toString("hex"), "0102030405");
eq(zipOpen(zip).read("nope.bin"), null);
assert.throws(() => zipOpen(Buffer.from("not a zip")), /ZIP/);
n++;

// --- DOCX ---
const docxZip = makeZip([
  {
    name: "word/document.xml",
    data:
      "<w:document><w:body>" +
      "<w:p><w:r><w:t>Привет</w:t></w:r></w:p>" +
      "<w:p><w:r><w:t>мир</w:t></w:r><w:r><w:tab/><w:t>!</w:t></w:r></w:p>" +
      "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>" +
      "</w:body></w:document>",
  },
]);
const docxText = docxXmlToText(zipOpen(docxZip).read("word/document.xml").toString("utf8"));
match(docxText, /Привет\nмир\t!/);
match(docxText, /A \| B \|/);

// --- XLSX ---
const xlsxZip = makeZip([
  {
    name: "xl/workbook.xml",
    data:
      '<workbook><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>',
  },
  {
    name: "xl/_rels/workbook.xml.rels",
    data:
      '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  },
  {
    name: "xl/sharedStrings.xml",
    data: "<sst><si><t>Hello</t></si><si><t>World</t></si></sst>",
  },
  {
    name: "xl/worksheets/sheet1.xml",
    data:
      '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>' +
      '<row r="2"><c r="A2"><v>42</v></c></row>' +
      "</sheetData></worksheet>",
  },
]);
const xlsxText = xlsxToText(zipOpen(xlsxZip));
match(xlsxText, /=== Лист «Data» ===/);
match(xlsxText, /1\tHello\tWorld/);
match(xlsxText, /2\t42/);

// --- PNG: кодирование и чтение размеров ---
const png = encodePng(2, 1, 3, Buffer.from([255, 0, 0, 0, 255, 0]));
const pngInfo = imageInfo(`data:image/png;base64,${png.toString("base64")}`);
eq(pngInfo.format, "png");
eq(pngInfo.width, 2);
eq(pngInfo.height, 1);

// --- WebP (VP8X) и JPEG (SOF0) ---
const webp = Buffer.alloc(30);
webp.write("RIFF", 0, "latin1");
webp.write("WEBP", 8, "latin1");
webp.write("VP8X", 12, "latin1");
webp.writeUIntLE(99, 24, 3);
webp.writeUIntLE(49, 27, 3);
const webpInfo = imageInfo(`data:image/webp;base64,${webp.toString("base64")}`);
eq(webpInfo.format, "webp");
eq(webpInfo.width, 100);
eq(webpInfo.height, 50);

const jpeg = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11,
  0x08, 0x00, 0x20, 0x00, 0x40, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01,
  0x03, 0x11, 0x01,
]);
const jpegInfo = imageInfo(`data:image/jpeg;base64,${jpeg.toString("base64")}`);
eq(jpegInfo.format, "jpeg");
eq(jpegInfo.width, 64);
eq(jpegInfo.height, 32);

// --- PDF: текст, шрифт, ToUnicode, изображение ---
const pdf = Buffer.from(
  [
    "%PDF-1.4",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R /F2 7 0 R >> /XObject << /Im1 8 0 R >> >> /Contents 4 0 R >> endobj",
    "4 0 obj << /Length 70 >> stream",
    "BT /F1 12 Tf 72 720 Td (Hello PDF) Tj ET BT /F2 12 Tf 0 -20 Td <0001> Tj ET",
    "endstream endobj",
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
    "6 0 obj << /Length 60 >> stream",
    "beginbfchar <0001> <0410> endbfchar",
    "endstream endobj",
    "7 0 obj << /Type /Font /Subtype /Type0 /ToUnicode 6 0 R >> endobj",
    "8 0 obj << /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length 4 >> stream",
    "\xff\xd8\xff\xd9",
    "endstream endobj",
    "trailer << /Root 1 0 R >>",
    "%%EOF",
  ].join("\n"),
  "latin1",
);
const pdfRes = pdfExtract(pdf);
match(pdfRes.text, /Hello PDF/);
match(pdfRes.text, /А/);
eq(pdfRes.images.length, 1);
match(pdfRes.images[0], /^data:image\/jpeg;base64,/);

// ToUnicode CMap: bfchar и bfrange
const cmap = parseCMap(
  "beginbfchar <0001> <0410> endbfchar beginbfrange <0010> <0012> <0430> endbfrange",
);
eq(cmap.get("0001"), "А");
eq(cmap.get("0010"), "а");
eq(cmap.get("0012"), "в");
eq(pdfDecodeString("\x00\x01", { map: cmap, twoByte: true }), "А");
eq(pdfTextFromContent("BT (abc) Tj ET"), "abc");

// --- inspectAttachment: текст, CSV, пагинация, ошибки ---
eq(
  inspectAttachment({ kind: "file", name: "a.txt", text: "строка" }).text,
  "строка",
);
eq(
  inspectAttachment({ kind: "file", name: "t.csv", text: "a,b\n1,2" }).text,
  "a,b\n1,2",
);
const big = inspectAttachment({
  kind: "file",
  name: "big.md",
  text: "x".repeat(13000),
});
match(big.text, /offset=12000, всего 13000/);
const bigTail = inspectAttachment(
  { kind: "file", name: "big.md", text: "x".repeat(13000) },
  { offset: 12000 },
);
eq(bigTail.text.length, 1000);
match(
  inspectAttachment({ kind: "file", name: "old.pptx" }).text,
  /не сохранилось/,
);
match(
  inspectAttachment({ kind: "file", name: "a.bin", dataUrl: "data:application/octet-stream;base64,AAEC" }).text,
  /не поддерживается/,
);
const img = inspectAttachment({
  kind: "image",
  name: "p.webp",
  mime: "image/webp",
  dataUrl: `data:image/webp;base64,${webp.toString("base64")}`,
});
match(img.text, /100×50/);

// --- fileInspect: реестр текущего сообщения и подгрузка прошлого ---
const att = { kind: "file", name: "note.txt", text: "из реестра" };
const r1 = await fileInspect(
  { index: 1 },
  {
    task: { messageId: 5, tgId: 1 },
    registry: new Map([[5, [att]]]),
    imageBudget: { left: 8 },
  },
);
eq(JSON.parse(r1.text).ok, true);
match(JSON.parse(r1.text).text, /из реестра/);
const r2 = await fileInspect(
  { messageId: 9, name: "note.txt" },
  {
    task: { tgId: 1 },
    registry: new Map(),
    fetchAttachments: async (id) => (id === 9 ? [att] : []),
    imageBudget: { left: 8 },
  },
);
eq(JSON.parse(r2.text).ok, true);
const r3 = await fileInspect({ index: 1 }, { task: {}, registry: new Map() });
eq(JSON.parse(r3.text).ok, false);
match(JSON.parse(r3.text).text, /нет вложений/);
const r4 = await fileInspect(
  { index: 7 },
  { task: { messageId: 5, tgId: 1 }, registry: new Map([[5, [att]]]) },
);
eq(JSON.parse(r4.text).ok, false);
match(JSON.parse(r4.text).text, /index \(1\.\.1\)/);

// --- строка шага ---
eq(
  toolStepLine("file_inspect", { name: "a.pdf" }, ""),
  "file_inspect: Читаю файл «a.pdf»…\n",
);
eq(
  toolStepLine("file_inspect", { messageId: 12 }, ""),
  "file_inspect: Читаю вложение из сообщения #12…\n",
);

// --- интеграция: ход с tool_call file_inspect на мок-NVIDIA ---
const { createServer } = await import("node:http");
const bodies = [];
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const parsed = JSON.parse(body);
    bodies.push(parsed);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const hasToolResult = parsed.messages.some((m) => m.role === "tool");
    if (!hasToolResult) {
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    function: { name: "file_inspect", arguments: '{"index":1}' },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        })}\n\n`,
      );
    } else {
      res.write(
        `data: ${JSON.stringify({
          choices: [
            { delta: { content: "Файл прочитан." }, finish_reason: "stop" },
          ],
        })}\n\n`,
      );
    }
    res.write("data: [DONE]\n\n");
    res.end();
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
process.env.SAWAP_NVIDIA_BASE = `http://127.0.0.1:${server.address().port}/v1`;
const ingests = [];
__testHooks.ingest = async (_task, data) => {
  ingests.push(data);
  return true;
};
await runTask({
  type: "llm",
  kind: "chat",
  model: "test/model",
  turnId: "turn-test",
  tgId: 1707415385,
  messageId: 5,
  files: [{ kind: "file", name: "note.txt", mime: "text/plain", text: "секрет 42" }],
  messages: [
    { role: "system", content: "system" },
    { role: "user", content: "прочти файл" },
  ],
  tools: ["file_inspect"],
  opts: {},
});
server.close();
__testHooks.ingest = null;
eq(bodies.length, 2);
const toolMsg = bodies[1].messages.find((m) => m.role === "tool");
ok(toolMsg, "tool-сообщение ушло модели");
match(toolMsg.content, /секрет 42/);
match(toolMsg.content, /"untrusted":true/);
const final = ingests.find((d) => d.done);
eq(final?.result?.content, "Файл прочитан.");

console.log(`phone-file-test: OK (${n} checks)`);
