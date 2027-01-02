1. **Discuss → feature documents.** The user and Claude talk the feature through in full detail, and the conversation produces complete feature documents. Claude's role here is to brainstorm, ask as many questions as possible, and bring every detail to light, not to rush to a solution. Ask in small batches (a few related questions at a time), propose options with a recommendation where a choice matters, and **always ask decisions interactively, never as a plain-text list of questions**: with Huddle's questions when Huddle runs the agent, with the AskUserQuestion tool in Claude Code. Each question gets its options with the recommended one first; put brief context (trade-offs, a comparison table) before the questions. Then challenge assumptions, and point out what hasn't been considered. Write the answers into the feature document as the discussion goes, and keep a `## Open questions` section until it's empty. Cover at least:
   - goal, users, scope and **non-goals**
   - functional and non-functional requirements
   - use cases and scenarios; flows (happy path, errors, cancellations), as diagrams where useful
   - domain: concepts, rules, states and transitions, invariants
   - UI/UX design per app
   - API contract (endpoints, requests, responses, errors, versioning with installed apps)
   - **database impact** (see below)
   - security, privacy; authentication and authorization
   - edge cases; failure modes (backend down, external API errors, quotas, concurrency)
   - scalability and performance; running cost
   - migration and rollout (existing data, backwards compatibility, rollback, order of backend vs app releases)
   - testing approach; observability (logs)
   - risks, alternatives considered and why they were rejected, future extensions

   The user decides when there are enough details to move on.
