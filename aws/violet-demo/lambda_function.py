"""Violet Demo: a separate, public-demo version of Violet.

Called by SamOS Hub's violet-chat Edge Function for the demo account only.
It can call one Bedrock model with the demo prompt, and nothing else: its
IAM role (iam-policy.json) has no access to Violet's prompt, memory or any
other data. It stores nothing; the Hub keeps demo transcripts separately.

Request (POST, Authorization: Bearer <VIOLET_DEMO_API_TOKEN>):
  {"message": "...", "history": [{"role": "user"|"assistant", "content": "..."}]}
Response: {"response": "..."}
"""
import hmac
import json
import os
from pathlib import Path

import boto3

MODEL_ID = os.environ.get("MODEL_ID", "us.amazon.nova-lite-v1:0")
TOKEN = os.environ["VIOLET_DEMO_API_TOKEN"]
SYSTEM_PROMPT = (Path(__file__).parent / "prompt.md").read_text(encoding="utf-8")
MAX_MESSAGE_CHARS = 1000
MAX_HISTORY = 12
MAX_TOKENS = 400

bedrock = boto3.client("bedrock-runtime")


def reply(status, body):
    return {
        "statusCode": status,
        "headers": {"Content-Type": "application/json", "Cache-Control": "no-store"},
        "body": json.dumps(body),
    }


def authorized(event):
    headers = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
    given = headers.get("authorization", "")
    return hmac.compare_digest(given.encode(), f"Bearer {TOKEN}".encode())


def clean_history(history):
    if not isinstance(history, list):
        return None
    turns = []
    for turn in history[-MAX_HISTORY:]:
        if not isinstance(turn, dict):
            return None
        role, content = turn.get("role"), turn.get("content")
        if role not in ("user", "assistant") or not isinstance(content, str) or not content.strip():
            return None
        turns.append({"role": role, "content": [{"text": content.strip()[:2000]}]})
    # Bedrock needs the conversation to start with the user and alternate.
    while turns and turns[0]["role"] != "user":
        turns.pop(0)
    merged = []
    for turn in turns:
        if merged and merged[-1]["role"] == turn["role"]:
            merged[-1] = turn
        else:
            merged.append(turn)
    if merged and merged[-1]["role"] == "user":
        merged.pop()
    return merged


def lambda_handler(event, context):
    if not authorized(event):
        return reply(401, {"message": "Unauthorized"})
    try:
        body = json.loads(event.get("body") or "")
    except (TypeError, ValueError):
        return reply(400, {"message": "Invalid JSON"})
    if not isinstance(body, dict):
        return reply(400, {"message": "Invalid request"})

    message = body.get("message")
    if not isinstance(message, str) or not message.strip() or len(message) > MAX_MESSAGE_CHARS:
        return reply(400, {"message": "Invalid message"})
    history = clean_history(body.get("history", []))
    if history is None:
        return reply(400, {"message": "Invalid history"})

    result = bedrock.converse(
        modelId=MODEL_ID,
        system=[{"text": SYSTEM_PROMPT}],
        messages=history + [{"role": "user", "content": [{"text": message.strip()}]}],
        inferenceConfig={"maxTokens": MAX_TOKENS, "temperature": 0.6},
    )
    text = "".join(part.get("text", "") for part in result["output"]["message"]["content"]).strip()
    if not text:
        return reply(502, {"message": "Empty reply"})
    return reply(200, {"response": text})
