import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {evaluate, AnalysisError, SALES} from "../hosting/engine.mjs";

const expected = JSON.parse(await readFile(new URL("../expected.json", import.meta.url), "utf8"));
const sample = JSON.parse(await readFile(new URL("../public/sample.json", import.meta.url), "utf8"));

test("the checked-in sample produces the checked-in expected result", () => {
  const result = evaluate(sample);
  assert.equal(result.query, expected.query);
  assert.deepEqual(result.parameters, expected.parameters);
  assert.equal(result.value, expected.value);
  assert.equal(result.unit, expected.unit);
});

test("total sales and order count work with and without a region", () => {
  assert.equal(evaluate({question: "total sales"}).value, SALES.reduce((sum, [, cents]) => sum + cents, 0));
  assert.equal(evaluate({question: "order count"}).value, SALES.length);
  assert.equal(evaluate({question: "total sales for north"}).value, 2900);
  assert.equal(evaluate({question: "order count for south"}).value, 2);
  assert.equal(evaluate({question: "Total Sales For South?"}).value, 9670);
  assert.equal(evaluate({question: "order count for east"}).value, 0);
  assert.deepEqual(evaluate({question: "order count for east"}).parameters, ["east"]);
});

test("the value always matches the rows the query would select", () => {
  for (const question of ["total sales", "order count", "total sales for south", "order count for north"]) {
    const result = evaluate({question});
    const rows = result.parameters.length ? SALES.filter(([name]) => name === result.parameters[0]) : SALES;
    const expectedValue = result.intent === "total sales" ? rows.reduce((sum, [, cents]) => sum + cents, 0) : rows.length;
    assert.equal(result.value, expectedValue, question);
  }
});

test("questions outside the grammar are refused, not guessed", () => {
  for (const question of ["average sale", "total sales by region", "", "show me everything", "total sales for so uth", "x".repeat(101)]) {
    assert.throws(() => evaluate({question}), AnalysisError, question);
  }
  assert.throws(() => evaluate({}), AnalysisError);
  assert.throws(() => evaluate({question: 5}), AnalysisError);
  assert.throws(() => evaluate(null), AnalysisError);
});

test("the emitted SQL is parameterized, never interpolated", () => {
  const result = evaluate({question: "total sales for south"});
  assert.match(result.query, /WHERE region = \?$/);
  assert.ok(!result.query.includes("south"));
  assert.deepEqual(result.parameters, ["south"]);
});
