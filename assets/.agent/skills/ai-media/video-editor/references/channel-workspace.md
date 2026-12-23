# Set up or resume a channel editor

## Find the channel

Start with the user's chosen folder and the project's existing instructions. Look for a local editing skill, channel profile, style catalog and asset paths at the video and channel roots. Confirm the target before writing if several clients share a parent. Keep one-off decisions beside the cut. A recurring channel can span many video folders.

Inspect available footage, exports and brand assets before asking questions. Distinguish length and destination from presentation and purpose. A faceless tutorial can have both a long episode and a vertical Short. A music-led recap may need neither speech nor captions.

For a single edit, guide the user without creating a workspace. Offer to save preferences if they plan recurring episodes. For beginners, ask the next question that changes the result, in everyday language. Offer a recommendation or a visual example. Skip answered questions. For example:

- "Where will people watch this? A YouTube episode, a Short, or both?"
- "Should we see you talking, hear you over other footage, or use both?"
- "Have a video you like? Send it, point me to an older edit, or I can try a look with your footage."

For delegated setup, infer workable choices, test them and proceed. When the destination is unknown and changes framing, resolve it before committing the crop. If a reference is missing, use the material to develop an original direction unless matching that reference is essential.

## Create the local skill on setup

Use the host's project skill directory, for example `.agents/skills/field-notes-editor/SKILL.md` under the channel root. Reuse an existing entry and preserve unrelated instructions. If local discovery is unavailable, link a channel profile from the project's authorized instruction file or tell the user which profile to open. Keep the global editor unchanged.

Adapt this example to the channel. Use a unique channel slug for both directory and skill name. Replace the sample channel name, author and paths. Keep the local skill small enough to read on every edit.

```markdown
---
name: field-notes-editor
description: Use when editing any video within this Field Notes workspace, including unnamed episodes, or updating its styles and assets.
author: Field Notes
coauthored: J StaR Films / Takomi
version: 1.0.0
---

Use the installed ai-media video editor for production. Read the [channel profile](../../../editing/profile.md) and [style catalog](../../../editing/styles.md) for this workspace. Follow the current brief first. Open only the selected style and relevant assets. Apply these choices in the active video editor workflow without reloading it.
```

Use existing project paths where possible. Create only the records the setup needs:

- `editing/profile.md`: audience, purpose, recurring formats, protected content, preferences, delegated choices and links to available assets. Record asset locations, usage limits and missing dependencies. Separate binding rules from preferences. Record requested caption and finishing defaults separately from explicit standing permissions, including allowed sources, uses and exclusions. Verify coverage before sourcing. Keep credentials out. Confirm specific audio uploads, paid actions and publication separately.
- `editing/styles.md`: one entry per look with name, applicable series or format, default status, who selected it, and relative links to its rules, preview and library when available. Keep a single default for each scope.
- A style's rules and examples come from [the style lab](style-lab.md). Link [library entries](motion-library.md) rather than copying implementations into the skill.

Verify links from the saved skill and dry-run an "edit this" lookup from an episode folder without modifying media. Report what will happen next time and any discovery limitation.

## Choose and remember

Use a named style first, otherwise the most specific applicable default. If several fit, recommend one with a short reason or show previews. Under autonomy choose the strongest fit and proceed. For a Short adapted from an episode, preserve the identity while testing new framing, text width, holds and safe areas. Save the choice with the current cut.

"Make this quieter" changes this cut. "Always do this on Shorts" updates the Shorts rule. "Use this across the channel" updates the profile. Reconcile conflicting active style rules for future edits while preserving past cut versions. Apply ambiguous feedback locally and ask about permanence only when needed. Under autonomy keep uncertain changes local. Save useful observations with source timestamps separately from defaults. A repeated observation is evidence, not consent.

When replacing a default, keep the old style available for existing cuts. Check that the next matching request resolves to the new choice and an unrelated series still resolves as before.
