# Test speech

`speaker-a-1.wav`, `speaker-a-2.wav` (LibriSpeech speaker 1089) and `speaker-b-1.wav` (speaker 1188) are single utterances
from the LibriSpeech `test-clean` set, converted to 16 kHz mono 16-bit WAV (no other change):

- `speaker-a-1.wav`: 1089-134686-0001
- `speaker-a-2.wav`: 1089-134686-0007
- `speaker-b-1.wav`: 1188-133604-0014

LibriSpeech: V. Panayotov, G. Chen, D. Povey and S. Khudanpur, "LibriSpeech: an ASR corpus based on public domain
audio books", ICASSP 2015. Licensed CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/); the recordings are from
LibriVox volunteers, public domain. https://www.openslr.org/12

# Hey Vesper clips

`phrase-1.wav` to `phrase-3.wav` say "Hey Vesper" and `near-1.wav` to `near-3.wav` say a hard negative (`near-1`: "hey vespa", `near-2`: "hey jasper",
`near-3`: "hey vester"). All are from the held-out test set of the phrase model (`tools/hey-vesper-model/README.md`): speech generated with LiveKit
Inference TTS for this project's test set, in voices the model never trained on, mixed with background noise. 16 kHz mono 16-bit WAV, 2.5 to 2.8 s, copied unchanged.

They test the wiring (the detector loads the model and scores the clips on the right side of the threshold), not accuracy; accuracy is in
`tools/hey-vesper-model/out/eval.json` (summarised in that README). Scores in the model's Python client: phrase 0.98, 0.98, 0.98; near 0.09, 0.30, 0.02.

| File | Test-set id | Text |
|---|---|---|
| `phrase-1.wav` | `test-positive-000138` | Hey, Vesper! |
| `phrase-2.wav` | `test-positive-000226` | Hey, Vesper! |
| `phrase-3.wav` | `test-positive-000449` | Hey Vesper! |
| `near-1.wav` | `test-adversarial-000403` | hey vespa. |
| `near-2.wav` | `test-adversarial-000116` | Hey jasper |
| `near-3.wav` | `test-adversarial-000273` | Hey, Vester |
