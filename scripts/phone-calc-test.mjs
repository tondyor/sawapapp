import assert from "node:assert/strict";

const { calcEval, calcBatch, toolStepLine, datetimeNow } = await import(
  "../phone/agent.mjs"
);

let n = 0;
const eq = (actual, expected) => {
  assert.equal(actual, expected);
  n++;
};
const close = (actual, expected, eps = 1e-11) => {
  assert.ok(Math.abs(actual - expected) < eps, `${actual} !~ ${expected}`);
  n++;
};
const throws = (expr, re) => {
  assert.throws(() => calcEval(expr), re, expr);
  n++;
};

eq(calcEval("2+2*2"), 6);
eq(calcEval("(2+2)*2"), 8);
eq(calcEval("2^3^2"), 512);
eq(calcEval("-2^2"), -4);
eq(calcEval("2^-2"), 0.25);
eq(calcEval("2*-3"), -6);
eq(calcEval("10%3"), 1);
eq(calcEval("10-4-3"), 3);
eq(calcEval("sqrt(16)"), 4);
eq(calcEval("pow(2,10)"), 1024);
eq(calcEval("min(3,1,2)"), 1);
eq(calcEval("max(3,1,2)"), 3);
eq(calcEval("abs(-5)+round(2.4)+floor(2.9)+ceil(2.1)"), 12);
close(calcEval("sin(0)+cos(0)+ln(e)+log(1000)"), 5);
close(calcEval("pi"), Math.PI);
eq(calcEval("0.1+0.2"), 0.3);
close(calcEval("1/3"), 0.333333333333);
eq(calcEval("1e3+0.5"), 1000.5);
eq(calcEval(".5*4"), 2);
eq(calcEval("2*(3+4)^2"), 98);

throws("", /empty expression/);
throws("1/0", /division by zero/);
throws("5%0", /division by zero/);
throws("foo(2)", /unknown name/);
throws("constructor(2)", /unknown name/);
throws("2+", /expected number/);
throws("2 2", /unexpected character/);
throws("2(3)", /unexpected character/);
throws("sqrt(-1)", /result is not finite/);
throws("sqrt(1,2)", /expects 1 argument/);
throws("pow(2)", /expects 2 arguments/);
throws("min()", /at least 1 argument/);
throws("(2+3", /expected '\)'/);
throws("x".repeat(201), /too long/);

const ten = Array.from({ length: 10 }, (_, k) => `${k}+1`);
const b10 = calcBatch({ expressions: ten });
eq(b10.ok, true);
eq(b10.results.length, 10);
eq(b10.results[9].result, 10);
eq(b10.results[9].expression, "9+1");
eq(calcBatch({ expressions: [...ten, "1"] }).ok, false);
assert.match(calcBatch({ expressions: [...ten, "1"] }).error, /max 10/);
n++;
eq(calcBatch({ expressions: [] }).ok, false);
eq(calcBatch({}).ok, false);

const mixed = calcBatch({ expressions: ["2+2", "1/0", "3*3", null] });
eq(mixed.ok, true);
eq(mixed.results[0].result, 4);
eq(mixed.results[1].ok, false);
assert.match(mixed.results[1].error, /division by zero/);
n++;
eq(mixed.results[2].result, 9);
eq(mixed.results[3].ok, false);

eq(
  toolStepLine("web_search", { query: "abc" }, ""),
  "web_search: Ищу в интернете: «abc»…\n",
);
eq(
  toolStepLine("web_search", { query: "abc" }, "prev text"),
  "\nweb_search: Ищу в интернете: «abc»…\n",
);
eq(
  toolStepLine("web_search", { query: "abc" }, "prev\n"),
  "web_search: Ищу в интернете: «abc»…\n",
);
eq(
  toolStepLine("calculator", { expressions: ["2+2"] }, ""),
  "calculator: Считаю: 2+2\n",
);
eq(
  toolStepLine("open_url", { url: "https://example.com/x" }, ""),
  "open_url: Читаю страницу example.com…\n",
);

// datetime: строго UTC, до секунд, с паддингом.
eq(datetimeNow(new Date("2026-12-07T20:15:42Z")), "UTC 2026-12-07 20:15:42");
eq(datetimeNow(new Date("2026-01-02T03:04:05Z")), "UTC 2026-01-02 03:04:05");
assert.match(datetimeNow(), /^UTC \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
eq(
  toolStepLine("datetime", {}, ""),
  "datetime: Беру текущее время UTC…\n",
);

console.log(`phone-calc-test: OK (${n} checks)`);
