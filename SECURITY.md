# Security policy

Huddle runs an AI agent with access to a codebase and asks developers' machines to run commands. Security problems matter here, so please report them privately.

## Reporting a vulnerability
**Don't open a public issue.** Use GitHub's private vulnerability reporting instead:
1. Go to the **Security** tab of the repository the problem is in ([Huddle_Root](https://github.com/PuyaYavari/Huddle_Root/security), [huddle_host](https://github.com/PuyaYavari/huddle_host/security), [huddle_hub](https://github.com/PuyaYavari/huddle_hub/security) or [huddle_client](https://github.com/PuyaYavari/huddle_client/security)). If you're not sure which, use Huddle_Root.
2. Choose **Report a vulnerability**.
3. Describe the problem, how to reproduce it, and what an attacker could do with it.

Only the maintainer sees the report. You'll get an answer as soon as possible, usually within a week. We'll agree on a fix and a date before anything is made public, and credit you if you wish.

## What counts
Examples of what we want to hear about:
- getting into a hub, a project or a person's account without a valid invite, token or pass;
- a person reaching a project, or doing something, their role doesn't allow;
- making a developer's app run a command they didn't allow, or read or write files outside the project's copy;
- the lead's text being rendered as HTML or script in the apps;
- tokens, invite codes or other secrets leaking into logs, responses or the served apps.

Things that are by design and not vulnerabilities:
- The hub trusts your Tailscale network: anyone who can reach port 7420 can try to sign in, but still needs an invite or a token.
- The agents act with the permissions of the account that runs the hub, inside the project's codebase. Outward steps need an owner's approval unless the project's `CLAUDE.md` hands them over.

## Supported versions
Only the latest version on `master` gets security fixes.
