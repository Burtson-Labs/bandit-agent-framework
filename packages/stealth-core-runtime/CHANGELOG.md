# Changelog

## 1.5.4

- Expose the model that actually answered a hosted request, separately from its selected routing alias.
- Retain catalogue descriptions, primary-model details, routing pools and reasoning settings for expanded model pickers.
- Keep image attachments on their original user message so later tool calls and conversation turns retain their visual context.
- Refuse unsupported direct-model image requests before sending, with a clear explanation instead of silently discarding attachments. Hosted image handoffs remain available.
