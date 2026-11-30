# Local end-to-end check

Runs the real Worker in workerd against local stand-ins for Telegram and Transitous.

```bash
cp .dev.vars.example .dev.vars
node test/e2e/mock-apis.mjs 8788 &          # MOCK_CANCEL=trip-3 to simulate a cancellation
npx wrangler dev --port 8787 &
curl -X POST localhost:8787/telegram -H "X-Telegram-Bot-Api-Secret-Token: test-secret" \
  -d '{"update_id":1,"message":{"message_id":1,"date":0,"chat":{"id":42,"type":"private"},"text":"/start"}}'
curl localhost:8788/__sent                  # what the bot "sent" to Telegram
```
