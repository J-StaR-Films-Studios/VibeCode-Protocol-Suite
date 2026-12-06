---
name: doop
description: Use when the user types /doop, asks for Doop Design, or wants to design, review, or implement a frame through the Doop MCP.
author: Doop contributors
coauthored: J StaR Films / Takomi
version: 1.0.0
license: AGPL-3.0-only
---

# Doop design

Use Doop's design process with the current agent. Pick one direction from real visual evidence, turn it into tokens and components, then judge the rendered work. A prompt alone does not reproduce Doop's built-in agent or its review gates.

## Start with the canvas

1. Call Doop's `get_guide` with `topic: "doop-instructions"` before any other Doop tool. Reload it if the conversation loses that context. Use the connected server's guide and tool schemas for current mechanics. Load the matching topic for images, components, prototypes, redesigns, comments, exports, or imported frames when needed.
2. Use the canvas ID in the request or the `/c/<id>` link. If none is given, use `list_canvases` and confirm any ambiguous target. Keep one `agent_name`, read `get_canvas` before editing, and use `set_status` at the start and when the focus changes. Read the relevant guidelines, pinned references, existing style, tokens, and component library. Address human feedback on the current work before continuing.
3. Choose the scope. For a targeted edit, preserve the existing direction and change only what was asked. For new work on an established canvas, treat its guidelines, references, and system as the brief. If asked to implement a frame in code, inspect the frame and screenshot, recheck `ready_for_dev` for human sign-off, follow repository conventions, and leave the canvas unchanged unless asked to edit it.

If Doop MCP is unavailable or unauthenticated, point to the [Doop connection guide](https://doop.design/docs/get-started) and hold canvas work. Use the design method below off-canvas only if the user asks for an off-canvas deliverable.

## Set a direction before drawing

1. For a new direction, use `search_inspiration` with the genre and a visual register, such as `finance, editorial`, rather than the product name alone. Look at the thumbnails. Compare what carries the hero, how the ground and accent work, the type hierarchy, and the density. If the results look alike, search a different register. Name **one** exemplar and what to borrow from it. If none fit or search is unavailable, state that in the brief. Use the exemplar as a guide to visual decisions, not as content to paste into the design.
2. Write a short brief for the user to see before building. List a few moods grounded in physical scenes, consider an alternative to the first instinct, and choose one for the audience and task. Derive a palette of about five or six colors from specific objects in that scene. Give each a role, including one ground and one strong accent. For a bookish mood, for example, use plaster as the ground, ink for type, oak for support, and candle flame for the accent. Name the typefaces, weights, scale, hero device, and a one-line direction. Explain why the exemplar, mood, and accent won. On the canvas, announce the direction with `set_status` and persist the reasons with `save_decision`, one reasoned decision per call. Keep values in tokens.
3. Set up the system before composing. Reuse existing tokens and components. Create missing palette roles, type, spacing, and radii with `create_tokens`; use `var(--name)` in frames. Define missing primitives before patterns with `create_components`, then compose with `<doop-use>`, even for a system button shown once. Keep one-off layout in HTML and express themes through token themes. If the existing frames establish a look but lack tokens, derive the new tokens from `existingStyle` and leave those frames alone unless asked to update them.

When a URL is the design source, load the `redesigns` topic, import and inspect the source before designing, and keep it intact unless the import itself is the requested edit. Use `view_website` for inspection that should leave no frame behind. For a full redesign, audit the source palette, type, spacing, and what each section says. Keep the real copy and product facts. Follow any established redesign brief; otherwise record the source baseline and propose an on-brand direction and a bolder departure grounded in one exemplar. Deliver two drafts for an open-ended redesign and one when the user has set the scope. If the source cannot be inspected, ask for a screenshot or export instead of guessing.

## Compose and check the render

- Give the frame one clear focal point. Pair display type with quieter body type where the brief calls for it. Keep spacing tight within groups and generous between them. Use specific copy and assets that fit the direction. Pick photos by crop, mood, and palette; use real icons and fetch actual marks by domain for brands the design legitimately names. Keep claims and endorsements grounded in supplied facts. Use generation only when the user requests it or authorizes spending the quota.
- On Doop, create the requested frame and stream complete sections with `append_frame_html`. Screenshot the first major section, usually the hero, before extending its choices through the rest of the design. For small changes to existing frames, use exact `edit_frame_html` replacements. Preserve `data-doop-*` attributes and component instance IDs.
- After the last visual write, open `get_frame_screenshot` for each changed frame and judge fit, spacing, hierarchy, contrast, alignment, realism, logos, and reuse. Check focus, labels, and targets when reviewing interactions. Use `inspect_frame` for measured clipping or overlap. Make targeted corrections and screenshot again. If the client cannot show pixels, inspect the layout and say what you could not verify visually. Leave approval to the human unless explicitly asked to record it.
- Clear `set_status` when done. Return the canvas link and say what changed and where.

## Source references

Read the [resident prompt and role briefs](references/resident.md) to compare the built-in agent's instructions and review behavior. Read the [MCP handshake, full guide, and upstream client skill](references/mcp-guide.md) for the original wording or to compare releases. These are source snapshots, not a substitute for the live guide or schemas. See [source notes and license](references/SOURCES.md).
