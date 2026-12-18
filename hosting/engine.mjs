// Deterministic translator: two fixed question patterns in, parameterized SQL out.
// There is no model in this path. The value is computed over the same three rows
// the SQL would select, so the number shown always matches the query shown.
export const SALES = [
  ["south", 1500],
  ["north", 2900],
  ["south", 8170]
];

export const AGGREGATES = {
  "total sales": "COALESCE(SUM(cents), 0)",
  "order count": "COUNT(*)"
};

const PATTERN = /^(total sales|order count)(?: for ([a-z]{1,30}))?\??$/;

export class AnalysisError extends Error {
  constructor(message) {
    super(message);
    this.name = "AnalysisError";
  }
}

export function evaluate(payload) {
  if (!payload || typeof payload !== "object" || typeof payload.question !== "string") {
    throw new AnalysisError("Expected a question");
  }
  const question = payload.question.trim().toLowerCase();
  if (question.length > 100) throw new AnalysisError("Question exceeds 100 characters");
  const match = PATTERN.exec(question);
  if (!match) throw new AnalysisError("Use total sales or order count, optionally for a region");
  const [, intent, region] = match;

  let query = "SELECT " + AGGREGATES[intent] + " FROM sales";
  const parameters = [];
  if (region) {
    query += " WHERE region = ?";
    parameters.push(region);
  }

  const rows = region ? SALES.filter(([name]) => name === region) : SALES;
  const value = intent === "total sales"
    ? rows.reduce((sum, [, cents]) => sum + cents, 0)
    : rows.length;

  return {
    question,
    intent,
    query,
    parameters,
    value,
    unit: intent === "total sales" ? "cents" : "orders",
    rowsConsidered: rows.length
  };
}

export const SUPPORTED = ["total sales", "order count", "total sales for south", "order count for north"];
