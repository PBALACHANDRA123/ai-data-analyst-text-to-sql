"""Translate an allowlisted natural-language grammar into read-only SQL."""
from contextlib import closing
import re
import sqlite3

AGGREGATES = {"total sales": "COALESCE(SUM(cents), 0)", "order count": "COUNT(*)"}
SALES = [("south", 1500), ("north", 2900), ("south", 8170)]

def evaluate(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("question"), str):
        raise ValueError("Expected a question")
    question = payload["question"].strip().lower()
    if len(question) > 100:
        raise ValueError("Question exceeds 100 characters")
    match = re.fullmatch(r"(total sales|order count)(?: for ([a-z]{1,30}))?\??", question)
    if not match:
        raise ValueError("Use total sales or order count, optionally for a region")
    intent, region = match.groups()
    sql = "SELECT " + AGGREGATES[intent] + " FROM sales"
    parameters = []
    if region:
        sql += " WHERE region = ?"
        parameters.append(region)
    with closing(sqlite3.connect(":memory:")) as connection:
        connection.execute("CREATE TABLE sales (region TEXT, cents INTEGER)")
        connection.executemany("INSERT INTO sales VALUES (?, ?)", SALES)
        connection.execute("PRAGMA query_only = ON")
        value, = connection.execute(sql, parameters).fetchone()
    return {"query": sql, "parameters": parameters, "value": value,
            "unit": "cents" if intent == "total sales" else "orders"}
