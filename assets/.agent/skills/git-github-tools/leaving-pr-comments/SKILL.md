---
name: leaving-pr-comments
description: Use whenever posting or formatting GitHub PR comments, inline review comments, or replies to bots and reviewers on the user's behalf.
author: Theo Browne (t3dotgg/tstack)
coauthored: J StaR Films / Takomi
version: 1.0.0
---

# Leaving PR Comments

Prefix every agent-authored GitHub comment posted on the user's behalf with this GitHub note callout:

```md
> [!NOTE]
> 🤖 **<model> responding on behalf of <user>**

Actual comment starts here.
```

## Attribution rules

- Use the verified public name of the model that wrote the comment and the user's name or GitHub login.
- If the runtime does not expose a model name, use the runtime name. Never guess a model name.
- Keep the attribution inside the note callout and put the actual reply outside it, separated by one blank line.
- Start the context line with the robot emoji. Do not add a horizontal rule, Setext underline, heading, signature footer, or second attribution.
- Apply this format to top-level PR comments, inline review comments, replies to bots or human reviewers, and written reasons posted before resolving or dismissing feedback.
- Do not add this callout to PR descriptions, commit messages, or text the user explicitly asked to post verbatim without attribution.

## Comment quality and privacy

Before posting, inspect the full comment, quoted text, and attachments for secrets, tokens, or private details.

Write the reply directly:

- Lead with the conclusion or disposition.
- Cite the exact file, behavior, check output, or reproduction.
- Skip filler, canned thanks, and status narration.
- Separate observed facts from judgment.

Preview the final Markdown so quoting and blank lines render cleanly. After posting, verify GitHub returned the comment or review URL. Resolve a review thread only after its reply succeeded.

## Replying and resolving via `gh` (outside T3 Code / Takomi Code)

Use the runtime's PR reply tool (`pull_request_respond` in T3 Code / Takomi Code) when available. Otherwise use GraphQL directly:

```bash
# Reply to an inline review thread
gh api graphql -f query='
  mutation($threadId: ID!, $body: String!) {
    addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $threadId, body: $body}) {
      comment { id url }
    }
  }
' -f threadId='<thread-id>' -f body='<reply>'

# Resolve only after confirming the reply succeeded
gh api graphql -f query='
  mutation($threadId: ID!) {
    resolvePullRequestReviewThread(input: {threadId: $threadId}) {
      thread { isResolved }
    }
  }
' -f threadId='<thread-id>'
```
