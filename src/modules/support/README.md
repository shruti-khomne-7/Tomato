# support

Answers questions about orders from real data, and explains delays.

- `delay.ts`: the rules for why an order is late. No AI.
- `support-facts.ts`: reads the facts, and refuses orders that are not the caller's.
- `assistant.ts`: lets the LLM look facts up with tools.
- `answers.ts`: checks what it wrote, and has the template.
- `llm.ts`: the Gemini client.
- `late-orders.ts`: the report for ops.
