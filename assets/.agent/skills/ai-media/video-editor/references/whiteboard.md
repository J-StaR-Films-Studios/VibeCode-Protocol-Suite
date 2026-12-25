# Clone a reference style

Adapted from the supplied Clone Design Loop. Reconstruct how a moment works with the user's material. A study ends with evidence. A build also needs editable work and a comparison. Keep the prompts below internal.

## Extract the evidence

1. Identify the desired result, destination, specific reference passages and available material. Ask only for missing information that changes the task. One reference is enough to start. Group multiple sources by intended style. If the user supplies performance data, compare similar moments in stronger and weaker videos as hypotheses, not causes.
2. Check local access, playback and export capabilities. Keep private media local. Use [footage inspection](footage-inspection.md) for precise timings or if the helper cannot run. State any missing checks. A transcript alone cannot establish motion.
3. Run [board.py](../scripts/board.py) from the video-editor directory with authorized local files and a fresh project output folder. For read-only work use only authorized scratch space. Check `ffmpeg -version`, `ffprobe -version` and `python3 -c 'import numpy, PIL'`. If dependencies are missing, use an approved isolated environment. With permission, prefix commands with `uv run --no-project --with numpy --with Pillow` instead of installing system packages.

```sh
python3 scripts/board.py make "$REF" "$SECOND_REF" --out "$BOARD" --moments 8
```

Pass one or more files, omitting unused arguments. `--moments` is a sampling target per file. Start with shorter excerpts for long episodes. Record original time offsets. The helper measures grayscale changes, splits at peaks or subdivides long intervals, and picks a relatively still frame, a palette and a start/middle/end strip. These are candidate intervals, not detected shot boundaries. Durations use average frame rate. Verify variable-rate sources against original timestamps.

## Read and annotate

Open the images and inspect motion around the relevant changes. The director owns `board.json`. [Specialists](delegation.md) can return notes keyed by reference ID and frame. Keep `refs`, frame indices and image paths intact.

- Set `title` and `feeling`, the change in what viewers should understand or feel. Group moments by a consistent `pile` such as "proof before claim" across references. Separate distinct behaviors even when their colors match. Count unique sources, not just occurrences.
- On the first representative of each pile, fill `job` and the fields below. For a single ungrouped reference annotate each moment. Include exceptions and source frames in the notes. Choose a moving representative when a pile mixes stills and video.
- **Look:** measure type size relative to frame height, placement, alignment, contrast, shapes, textures and layers. Palette swatches describe the whole frame. Sample the actual graphic before identifying brand colors.
- **Move:** step through entrance, reveal, hold and exit. Track an anchor at key frames as fractions of frame width and height. Record scale, opacity, overlap, what stays fixed and the spoken or audible cue if verified. Estimate easing from changes in distance over equal frame intervals. Distinguish camera movement from animation. For stills, leave motion unverified.
- **Why:** name the viewer's question and how the moment opens, sustains or answers it. In `remove`, state what the viewer would lose without it. Omit purposeless decoration. Keep intentional pauses and useful repetition.

Turn observations into a short `rules` list. Cover each supported level. Each rule needs a visible failure condition and actual source IDs. For example:

```json
{"level":"move","rule":"Keep the old price fixed while the new price appears.","test":"Both prices must be readable together before the comparison disappears.","seen_in":["R1","R2"]}
```

```sh
python3 scripts/board.py check "$BOARD"
python3 scripts/board.py render "$BOARD"
```

Fix missing evidence rather than inventing it. A pass checks note completeness only. Deliver `board.html` with its `img` folder, `board.json`, limits and the strongest supported rules. For analysis only, stop here without changing defaults.

## Rebuild with the user's content

Describe the new idea in `ours.idea`. For each pile's representative set `ours` to the equivalent beat or the reason to omit it. Translate measured anchors into editable layers, content inputs and cue-relative keyframes. Use [the style lab](style-lab.md#compare-real-motion) to test the hardest handoff first. Keep the speaker or footage when it works better than a graphic.

For an opening, test a still and a rough first three seconds, adapting to the actual reveal. If using a still, save its relative path in `ours.still`. Set `ours_frame` on each compared moment to the zero-based frame in the draft that performs the same job. Without it, `ours` samples proportional positions, which may be unrelated. Confirm alignment before judging a match.

```sh
python3 scripts/board.py ours "$BOARD" "$DRAFT"
python3 scripts/board.py check "$BOARD" --build
```

## Review the reconstruction

Review rendered evidence, not code. For substantial comparisons use independent reviewers where available. Give neutral filenames, only the necessary authorized material and no builder notes. Never describe a self-review as blind. Record PASS, FAIL or NOT CHECKED with evidence for each applicable test. Stills cannot establish motion or sound.

- **Brief:** Give a fresh viewer only the opening. Ask: "What is happening? Where did you look first? What do you expect next? Where did you get lost?" Record the answers before revealing the goal. Compare them to the intended takeaway. If visual storytelling matters, test with text obscured. Check that numbers have units. Fix a misunderstood premise before polishing it.
- **System:** Give the applicable rules and brand constraints. Ask: "Which rule fails, at what frame, and what observable change would fix it?" Record each result, including untested rules.
- **Craft:** Randomize neutral A/B samples and withhold the key. Ask: "Compare the same reveal, payoff and hold. Which reads more clearly? Point to the largest gap and one correction." A tie alone requires no change. Discard a blind verdict if the reviewer already knew the answer.

Correct the most consequential confirmed gap, then recheck the affected passage in context. If the same defect persists, change technique rather than repeating cosmetic tweaks. Respect the user's review budget and autonomy. Report unresolved gaps instead of looping until unanimous approval.

For [channel use](channel-workspace.md), link the board from the selected style and distill reusable rules into its existing record. Test a new correction against the rejected example: it should fail there and pass on the revision. Keep temporary feedback with this cut. Send reusable components to [the motion library](motion-library.md).
