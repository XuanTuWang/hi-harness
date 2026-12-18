# @hi-harness/decision-gemini

This opt-in provider uses the [Gemini Decisions API](https://ai.google.dev/api/decisions) for event routing and memory admission. In Desktop, select **Use a dedicated model** under **Event handling**, choose **Gemini Decisions**, and enter a [Gemini API key](https://aistudio.google.com/apikey). The decision service does not inherit a Runtime model key.

For a deployment, set the named environment variable in the service process and include this section in `hh.json`.

```json
{
  "decision": {
    "enabled": true,
    "provider": "gemini-decisions",
    "tokenEnv": "GEMINI_DECISIONS_KEY"
  }
}
```

The default model is `gemini-decision-2`. The provider sends the key in `x-goog-api-key` and posts the event context and choice questions to `https://generativelanguage.googleapis.com/v1beta/decisions`. Override `endpoint` only for a trusted compatible service. The plugin also accepts `model`, `headers` and `timeoutMs`.

The shared request budget applies even below the API limit of 1,000 questions. The plugin maps host IDs to short request keys, then checks that every expected question has a valid answer for its own choices. A malformed batch stays pending. Token counts come from the response's `usage` field.

See the [protocol and settings tests](../../../tests/events/gemini-decisions.integration.test.mjs) and [public evaluation instructions](../../../evals/README.md#what-each-path-measures).
