#!/usr/bin/env bash
# Ackuna Agent Mail in four requests: who am I, create an inbox, list its
# conversations, reply to a message. Needs curl and an API key.
#
#   ACKUNA_API_KEY=ak_... ./curl-quickstart.sh
set -euo pipefail

API=https://agentmail.ackuna.com/api/v1
AUTH="Authorization: Bearer ${ACKUNA_API_KEY:?set ACKUNA_API_KEY}"

# 1. The workspace, the key's scopes and the plan limits.
curl -sS "$API/me" -H "$AUTH"; echo

# 2. A new inbox. The Idempotency-Key makes a retry return the same inbox.
curl -sS -X POST "$API/inboxes" -H "$AUTH" -H "Content-Type: application/json" \
  -H "Idempotency-Key: quickstart-$(date +%s)" \
  -d '{"username": "quickstart-bot"}'; echo

# 3. Conversations in an inbox (put the inb_... id from step 2 here).
# curl -sS "$API/inboxes/inb_.../threads" -H "$AUTH"

# 4. Reply to an inbound message (msg_...) in that inbox.
# curl -sS -X POST "$API/inboxes/inb_.../messages" -H "$AUTH" -H "Content-Type: application/json" \
#   -d '{"reply_to_message_id": "msg_...", "text_body": "Thanks, got it."}'
