# Live speaker names: writing a rule

While notes run for a call, the macOS helper can read the meeting app's window to see who is shown
as talking, so transcript lines carry real names. **No rule ships filled in yet**, because where to
look has to be read from each app during a real call. A working rule is a very welcome contribution.

## How a rule works

Every half second the helper walks the app's windows (at most 0.35 s, 4,000 elements, depth 60),
finds elements whose CSS class list (`AXDOMClassList`, which only Chromium and Electron pages expose)
contains one of `speakingClasses`, climbs to the nearest ancestor with one of `tileClasses`, and reads
the name from an element with one of `nameClasses` (`AXDescription`, `AXTitle` or `AXValue`, in the
rule's order), falling back to any static text in the tile. Names ending with a bracketed `selfMarkers`
entry ("Priya (You)") are reported as you, not as a speaker.

## Finding the classes

During a call with at least two other people taking turns, open **Accessibility Inspector**, point it at
the active-speaker indicator (the ring, the highlighted tile, the audio bars) and note:

- the element's role, `AXDOMClassList`, `AXDescription` and `AXTitle`;
- which classes appear **only while that person talks**, and which mark the participant tile;
- where the person's name is, and in which attribute.

Do it twice if you can, on different days or app versions: generated class names, Meet's especially,
change between releases. Zoom is a native app without CSS classes, so it needs a different kind of
matcher in the helper first.

## Trying a rule

Rules are read from `speaker-watch.json` in the app's data folder (`~/Library/Application Support/Vocalis`,
or `VOCALIS_USER_DATA` when that is set) each time a watch starts, so no rebuild is needed. An entry
whose `id` matches a shipped rule replaces its fields; others are added.

```json
{
  "rules": [
    {
      "id": "meet-chromium",
      "speakingClasses": ["<class present only while talking>"],
      "tileClasses": ["<class of the participant tile>"],
      "nameClasses": ["<class of the element holding the name>"],
      "nameAttributes": ["AXDescription", "AXTitle", "AXValue"],
      "selfMarkers": ["(You)"],
      "verified": true
    }
  ]
}
```

Take notes from the "Meeting detected" card. Lines from the other side are labelled with the speaker's
name when it showed for 60% of the line. Once a rule works, add it to `SPEAKER_WATCH_RULES` in
[`packages/core/src/speakers/watchRules.ts`](../packages/core/src/speakers/watchRules.ts) and say which
app version you checked.
