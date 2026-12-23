# Video editor v3

The [ai-media router](../../assets/.agent/skills/ai-media/SKILL.md) sends channel setup, reference matching and edits to the [video editor](../../assets/.agent/skills/ai-media/video-editor/SKILL.md). The editor can learn a channel's style once and reuse it across episodes. A one-off edit needs no setup.

## Workspace data flow

The host agent reads project instructions and authorized media. During setup it writes a small [local skill and profile](../../assets/.agent/skills/ai-media/video-editor/references/channel-workspace.md) at the channel root. The local skill points to channel records and uses the installed editor for shared production instructions. No new server or database is involved.

The [style lab](../../assets/.agent/skills/ai-media/video-editor/references/style-lab.md) turns observed cues into tested examples. The director records approved or delegated defaults by series or format. [Library builds](../../assets/.agent/skills/ai-media/video-editor/references/motion-library.md) produce editable sources, playback examples and an index. Independent specialists can prepare assets while the director owns the shared records and timeline.

## Acceptance scenarios

- "Study this edit" returns timestamped evidence without changing the channel.
- "Set up this channel and choose the look yourself" tests and saves a delegated direction without a creative approval stop.
- "Edit this" in a new episode folder uses the matching channel default. "Skip captions this time" leaves future episodes unchanged.
- "Use this on future Shorts" updates the Shorts default without changing long episodes or another channel.
- A full library reports distinct tested treatments separately from variants and untested candidates. A single revision uses only the relevant assets.
