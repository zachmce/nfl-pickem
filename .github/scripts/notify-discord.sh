#!/usr/bin/env bash
# Posts one line and the run link to Discord: notify-discord.sh "<message>"
# Needs DISCORD_WEBHOOK, and RUN_URL for the link.
set -euo pipefail
message=${1:?usage: notify-discord.sh "<message>"}
if [ -z "${DISCORD_WEBHOOK:-}" ]; then
  echo "::error::DISCORD_WEBHOOK_CI is not set; nobody was alerted."
  exit 1
fi
# allowed_mentions: text from a run must never ping the channel.
jq -n --arg c "$message"$'\n'"<${RUN_URL:?}>" '{content: $c, allowed_mentions: {parse: []}}' \
  | curl -fsS --retry 3 -m 20 -o /dev/null -w 'discord: HTTP %{http_code}\n' \
      -H 'Content-Type: application/json' --data @- "$DISCORD_WEBHOOK"
