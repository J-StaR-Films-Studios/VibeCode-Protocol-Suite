# Keep the cut revisable

Use the existing timeline markers, sequence data or composition source when they already preserve the decisions. Otherwise keep one `work/edit-plan.json` beside the project for an authorized build. A small trim needs only its existing edit point. For review alone, describe proposed changes in the response.

Give each decision a stable ID that survives a reorder. Identify the cut revision and source media. Use explicit time units and exclusive out points. Here the source ranges are elapsed seconds and timeline ranges are frames at 25 fps.

```json
{
  "cut": "launch-v2",
  "timelineFps": 25,
  "decisions": [
    {
      "id": "first-demo",
      "source": "media/demo-B.mov",
      "sourceSeconds": [12.4, 14.4],
      "timelineFrames": [200, 250],
      "target": "V2",
      "cue": "Speaker says 'one tap'",
      "reason": "Show the finger press and the result together",
      "action": "Cut in on the reach, return to the speaker after confirmation",
      "audio": "Keep the linked interview audio underneath"
    }
  ]
}
```

Record speed changes, overlaps, protected holds and linked graphics when they affect reconstruction. Keep native clip or composition IDs where available. For code-driven edits, let the composition read its timing from the project's decision data. For an editor timeline, apply the ranges with its own tools and verify placement by readback and picture. The example is a decision record, not an import format.

On the next pass:

1. Compare the recorded revision with the live project. Incorporate the user's intervening edits before applying a change. Resolve conflicts against the latest brief.
2. Locate the affected ID. For example, to show the tap earlier without moving the interview, slip the source range to `[12.6, 14.6]` and keep `[200, 250]` fixed. Check that the take has enough tail.
3. Apply the change to the working cut. For a ripple, recalculate downstream ranges and dependent cues. For a slip, inspect both joins and the new action timing. Preserve unrelated work.
4. Update the record to match the verified cut and its revision. Distinguish pending changes from applied ones so a later agent can resume safely.
