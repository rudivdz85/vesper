# The "Hey Vesper" phrase model

`mac/Models/hey_vesper.onnx` hears the phrase "Hey Vesper" on this Mac. `mac/Sources/VesperAudio/PhraseDetector.swift` runs it.
This folder is how it was made and how to make it again. Only the phrase texts go to LiveKit during training; no recording of anyone
leaves the Mac, and nothing reaches the internet when the app listens.

## What it runs on (checked 2026-12-19)

- **Package:** `https://github.com/livekit/livekit-wakeword`, `from: "2.1.2"`; product `LiveKitWakeWord`, only in the `VesperAudio` target.
  Its root manifest needs macOS 14 or later (the package targets macOS 26).
- **API:** `WakeWordModel(models: [URL], sampleRate:)`; `predict(_ pcm: [Int16]) throws -> [String: Float]` takes 16 kHz mono of any length
  and returns each model's highest score over the 80 ms steps it completed, keyed by the file name without `.onnx`; `reset()` forgets
  the audio heard so far. The package also has `WakeWordListener` (it opens the microphone); Vesper does not use it.
- **No server at run time.** LiveKit credentials are only for making the training speech.
- **ONNX Runtime** comes from `tryAGI/onnxruntime-swift-package-manager` (pinned by the package), declared `type: .static`, so it links into
  the executable. Nothing goes into `Contents/Frameworks`; `otool -L` on the built app lists only system libraries and frameworks.
  The default execution provider is Core ML.

## Accuracy

Held-out test set made by the tool for this phrase: 500 positive clips (unseen voices and noise), 796 negative clips (1.009 hours of speech
and noise) and 500 hard-negative clips (the six below and similar sounding words). Test voices and noise are disjoint from training.

| Threshold | Recall | False alarms an hour | Hard negatives let through |
|---|---|---|---|
| **0.50 (what the app uses; the tool's own)** | **0.938** | **7.93** | **19.6 %** |
| 0.68 | 0.884 | 0.99 | 10.6 % |
| 0.74 | 0.844 | 0 | 8.4 % |

The target (spec 5.3) is at least 95 % caught and at most 1 false alarm an hour. **No threshold reaches both**; the first model missed it.
The tool says it calibrates 0.5 to its `target_fpph` (0.5), but on this test set 0.5 gave 7.9 an hour. The negatives are only about an hour, so
that rate rests on a handful of false alarms. Party scenes (2 to 4 talkers) are weaker: recall 0.805 at 0.5. Compute is cheap (real-time factor 0.024).

**The owner first shipped this model at 0.68**, then on 2026-12-19 chose **0.5** (`PhraseDetector.threshold`), the score the model was
calibrated at. A trigger only becomes a visible wake (sound and bubble) when the voice check on the phrase clip passes (`WakeFlow.phrase`,
`VoiceCheck.phraseThreshold`), and that check stops most other people and the TV before the owner notices anything. If the owner's own
near-miss speech wakes her, the threshold gets nudged up later. A retrain (more LiveKit clips when the free credit renews, or training on
the owner's own recordings) may replace the model and the threshold; replace both if it does better. The numbers above are from `out/eval.json` (`livekit-wakeword eval --wakeword "hey vesper" --json`), which is gitignored.

## How the first model was made

`livekit-wakeword` 2.2.0, Python 3.13, in `tools/hey-vesper-model/.venv` (gitignored). Config of this model (the CLI writes `hey_vesper.yaml` here;
it is not committed, because the retrain rewrites it):

- wakeword "hey vesper", language en
- hard negatives: hey vespa, hey esther, vesper, hey whisper, hey jasper, hey vester
- `n_positive` 500, `n_confusable` 500, `n_sentence` 150 (1,150 steered clips plus 500 natural ones), `steps` 5000, `target_fpph` 0.5
- Speech made with LiveKit Inference TTS (157 voices across four providers)

## How to train again

1. `cd tools/hey-vesper-model && uv venv --python 3.13 .venv && uv pip install --python .venv "livekit-wakeword[train]"`
2. Put `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` (a LiveKit Cloud project; the free plan works) in `.env.local` (gitignored) and export them.
   Never print or commit them.
3. `.venv/bin/livekit-wakeword setup --wakeword "hey vesper" --eval --hard-negative "hey vespa" --hard-negative "hey esther" --hard-negative "vesper" --hard-negative "hey whisper" --hard-negative "hey jasper" --hard-negative "hey vester"`
4. `.venv/bin/livekit-wakeword train --wakeword "hey vesper" --type standard --out out`
5. `.venv/bin/livekit-wakeword eval --wakeword "hey vesper" --json > out/eval.json`

Disk: the first `setup` downloads about 5 GB of noise, room and speech sources into `~/.cache/livekit-wakeword` (the tool ignores `XDG_CACHE_HOME`)
and refuses to start with under 10 GiB free. Training took about 3.4 hours for 5,000 steps on this Mac. Do not run `livekit-wakeword listen`: it uses the microphone.

Then copy `out/hey_vesper.onnx` to `mac/Models/hey_vesper.onnx` and set `PhraseDetector.threshold` from the eval's `at_target_fpph` table.
