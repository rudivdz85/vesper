# Voice check: what it uses and how it was tuned

The voice check turns speech into a 256-number voice print on this Mac and compares prints by cosine similarity
(`mac/Sources/VesperKit/VoiceCheck.swift`, `mac/Sources/VesperAudio/VoicePrinter.swift`). Nothing reaches the internet at run time.

## What it is built on (checked 2026-12-19)

- **FluidAudio 0.18.7**, pinned with `exact:` in `mac/Package.swift`. Its own code is Apache 2.0. It needs macOS 14 or later
  (the package targets macOS 26) and C++17 (`cxxLanguageStandard: .cxx17`, set by FluidAudio's own manifest; nothing to set here).
  The product is only in the `VesperAudio` target; `VesperKit` does not depend on it.
- **Offline loading:** `DiarizerModels.load(localSegmentationModel:localEmbeddingModel:)` with `pyannote_segmentation.mlmodelc`
  and `wespeaker_v2.mlmodelc`. It is synchronous and never downloads.
- **Embedding call:** `DiarizerManager.extractSpeakerEmbedding(from:)` returns one L2-normalised 256-number embedding for a clip of
  16 kHz mono samples (one 10 s window; a longer clip is cut at 10 s). The brief named `embedSpans`; in 0.18.7 that call lives on
  `OfflineDiarizerManager`, which uses the newer Community-1 models, so it is not the one that loads these two folders.
- **Minimum speech:** FluidAudio's `minSpeechDuration` defaults to 1.0 s.
- **Models:** Hugging Face `FluidInference/speaker-diarization-coreml`, revision `7eab74f3463c736418d0eb10296261ae581146c9`,
  fetched by `mac/scripts/fetch-models.sh` (SHA-256 of every file checked) into `mac/Models/voice/` (gitignored, about 14 MB).
  The repository's licence field says "other"; its `NOTICE.md` clears these two folders for commercial use with attribution:
  - `pyannote_segmentation.mlmodelc`: Core ML conversion of `pyannote/segmentation-3.0`, MIT, Copyright (c) 2023 CNRS.
  - `wespeaker_v2.mlmodelc`: Core ML conversion (8-bit palettised) of `pyannote/wespeaker-voxceleb-resnet34-LM`, WeSpeaker ResNet34-LM,
    CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/). Modified Core ML conversion by Fluid Inference.
  Attribution to WeSpeaker, pyannote and Fluid Inference belongs wherever the app lists its licences.

## The three values

Tuned on LibriSpeech test-clean (CC BY 4.0): 40 speakers, 1262 test clips. For each speaker the registered print is the average of five
4 s clips (the first 4 s, from 0.5 s in, of that speaker's first five utterances of 4.5 s or more). Test clips are 1, 2 and 4 s long, cut
from 0.5 s into the next twelve utterances; each is scored against that speaker's print (owner) and against the other 39 (other voices).

| Constant | Value | Rule |
|---|---|---|
| `questionThreshold` | **0.37** | lowest value (two decimals) where at most 1 % of other-voice clips of 2 s or more pass |
| `phraseThreshold` | **0.26** | value where 99 % of owner 1 s clips pass (see the note below) |
| `minimumSpeech` | **1 s** | shortest length where 9 in 10 owner clips pass at `questionThreshold`, never below 1 s |

Measured at those values:

| Clip length | Owner through at 0.37 | Other voices through at 0.37 | Owner through at 0.26 | Other voices through at 0.26 |
|---|---|---|---|---|
| 1 s | 96.0 % | 0.5 % | 99.6 % | 4.1 % |
| 2 s | 98.7 % | 0.8 % | 100.0 % | 5.5 % |
| 4 s | 100.0 % | 1.2 % | 100.0 % | 6.8 % |
| 2 s or more, pooled | | 1.0 % | | |

Both targets are met: other voices through 1.0 % (target at most 1 %), owner through 96 to 100 % (target at least 90 %). The 4 s clips alone
let 1.2 % of other voices through; the target is pooled over 2 s or more, as the plan states.

**Note on `phraseThreshold`.** The plan's rule (the value where 90 % of owner 1 s clips pass) gives 0.44 on this data, which is above
`questionThreshold` and would make the phrase check stricter than the question check, against the design (spec 5.4) and the test
`phraseThresholdIsLooser`. The phrase check only has to rule out a clearly different voice, so it takes the value where 99 % of owner
clips pass (0.26), below the question threshold.

## Running the tuning again

Needed when FluidAudio or its models change. Nothing here plays audio or opens a window.

```
cd tools/voice-check && mkdir -p data && curl -fsSL -o data/test-clean.tar.gz https://www.openslr.org/resources/12/test-clean.tar.gz && tar -xzf data/test-clean.tar.gz -C data
cd ../../mac && scripts/fetch-models.sh
VESPER_TUNE_DATA="$PWD/../tools/voice-check/data/LibriSpeech/test-clean" swift test --filter tuneVoiceCheck
```

`data/` is gitignored. The test (`mac/Tests/VesperAudioTests/VoiceTuning.swift`) prints the values and rates above and fails if the
constants in `VoiceCheck.swift` differ from what the data gives. It takes about a minute.

If SwiftPM stops with "cannot use bare repository" (a global `safe.bareRepository=explicit` git setting), run it with
`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.bareRepository GIT_CONFIG_VALUE_0=all` in the environment.
