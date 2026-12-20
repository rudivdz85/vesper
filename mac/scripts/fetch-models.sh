#!/bin/bash
# Downloads the two Core ML folders the voice check needs into mac/Models/voice/, at one pinned revision of
# FluidInference/speaker-diarization-coreml, and checks every file's SHA-256. Stops (non-zero) on any mismatch
# and leaves nothing behind. Licences: pyannote_segmentation is MIT (CNRS), wespeaker_v2 is CC-BY-4.0 (see tools/voice-check/README.md).
set -euo pipefail
cd "$(dirname "$0")/.."
REV=7eab74f3463c736418d0eb10296261ae581146c9
BASE="https://huggingface.co/FluidInference/speaker-diarization-coreml/resolve/$REV"
FILES="
b379db0541b35344a34bb7540783ae704c11599bbed5aa8bbbda11c20ad215ee  pyannote_segmentation.mlmodelc/analytics/coremldata.bin
4a450ea1b053b9eb7eef0cab6971018076600840c7e246d064e7c5387f456c98  pyannote_segmentation.mlmodelc/coremldata.bin
44e1fa36d6abafacf688beccad99f7569394248d8bb41545829997c67668c08c  pyannote_segmentation.mlmodelc/metadata.json
97f2dec6f83e80bf4247b98e13c2dde19f92c05820ef08068bbf554488d70bdd  pyannote_segmentation.mlmodelc/model.mil
0266f4ad4d843ecf31ef9220ad6b80616b3ec64a4404b64f3ea0371554e236ec  pyannote_segmentation.mlmodelc/weights/weight.bin
d2b1fcde6121aea3ff0e14c1dc50d09dacb0314a2e89156353c31804230a422f  wespeaker_v2.mlmodelc/analytics/coremldata.bin
6feb2472a71fa9d8a84020c85206138a4f6261c565c9884bf518d59dd5838da7  wespeaker_v2.mlmodelc/coremldata.bin
ddc4858b4051254098015cd0b97080149839d697faf7b036f933190e70b26758  wespeaker_v2.mlmodelc/metadata.json
2850f775d6ba659f01f616fed77ce6a45a25de3eb7e4bf3a4b07b658be4e13dd  wespeaker_v2.mlmodelc/model.mil
34004f6798d35cad7071e2fdc67e63faaa782f53697e1cb49bcb452cf81ae151  wespeaker_v2.mlmodelc/weights/weight.bin
"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
while read -r sum path; do
  [ -n "$path" ] || continue
  mkdir -p "$TMP/$(dirname "$path")"
  curl -fsSL -o "$TMP/$path" "$BASE/$path"
  have="$(shasum -a 256 "$TMP/$path" | cut -d' ' -f1)"
  [ "$have" = "$sum" ] || { echo "fetch-models.sh: $path does not match its checksum; nothing installed" >&2; exit 1; }
done <<< "$FILES"
rm -rf Models/voice
mkdir -p Models
mv "$TMP" Models/voice
trap - EXIT
echo "voice models in mac/Models/voice"
