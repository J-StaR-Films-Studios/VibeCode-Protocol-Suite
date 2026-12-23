# Inspect footage and learn from a cut

Choose the view by the decision you need to make. Switch tools whenever a different view gives better evidence. Use only authorized media access. Direct video viewing is useful when available and permitted, especially for performance and movement.

| Question | Useful view |
|---|---|
| Which takes are worth watching? | Scan a bin, scrub proxies or open numbered contact sheets. Sample across long takes as well as across detected shots. Keep source IDs and elapsed times beside the pictures. |
| Where does the action land? | Watch the shortlisted passage with handles. Step through adjacent frames to locate the gesture, impact or change of direction. |
| Does the title clear the face? | Inspect the composited timeline or composition at entrance, closest approach and exit. A source frame omits the overlay. |
| Did the revision fix the jump? | Compare the affected range before and after, in motion. Listen across the join when sound matters. Check the delivered export for render-specific faults. |

Check live capabilities. In Resolve, look for a viewer image, timeline still or range preview in the connected MCP's help. A playhead position or clip list alone gives timing. HyperFrames documents `npx hyperframes snapshot --frames 10` for composition stills and `snapshot --zoom "#cta"` for a detail. Use another viewer or a local decode if it answers the question better. Open the resulting pictures yourself.

## Local fallback for files

With FFmpeg available, these examples sample a file without altering it. Use fresh paths in the project's work folder. For read-only review, use an authorized scratch location. Adjust the interval and range to the material.

```sh
# Twelve samples per sheet, every five seconds, labelled in elapsed seconds.
ffmpeg -n -i input.mp4 -vf "fps=1/5:start_time=0:round=up,scale=320:-2,drawtext=text='%{pts}':fontcolor=white:box=1,tile=4x3" work/overview-%03d.jpg

# Twelve consecutive decoded frames starting near 12.4 seconds.
ffmpeg -n -ss 12.4 -i input.mp4 -vf "scale=480:-2,tile=4x3" -frames:v 1 work/join.jpg

# Candidate hard cuts. Read the selected frames' pts_time in the log.
ffmpeg -i input.mp4 -an -vf "scale=320:-2,select='gt(scene,0.3)',showinfo" -f null -
```

Sheet labels follow the sampling grid. Confirm exact source boundaries against the original, especially with variable frame rates or nonzero starting timestamps. Fast motion and flashes can trigger false cuts. Dissolves and similar angles can hide real ones.

## Learn from a reference

Use the submitted cut as evidence. Compare the opening, a typical passage and a change of pace. For a short spot, examine every join. Record only what helps the next edit, with timestamps and the sample size.

- Measure confirmed shot lengths and compare the typical hold with the shortest and longest. Count background plate changes separately from main cuts.
- Note what prompts B-roll, when graphics appear and clear, and how the shot returns to the speaker. Check whether movement or framing carries across the cut.
- When you can listen, identify sound leads, accents and deliberate gaps. Mark unheard audio as unverified. A waveform alone cannot identify a sound.

Separate **observation**, **interpretation** and **application**. Example: at 00:08 and 00:17, the product appears before the speaker names it. That may give viewers time to recognize it. Try leading the first demonstration in the new cut, then watch whether the reveal still makes sense. Keep the finding local to the project. Treat measurements as comparisons, not quotas.
