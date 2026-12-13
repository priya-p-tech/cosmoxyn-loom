#!/bin/sh
# The README teaser: the differentiating moment cut from the MP4, 35.6-48.5 s:
# the click on a transcript line, the jump to 1:12, the comment, the new
# marker and the chat-vs-video panel. Then the skill's ffmpeg GIF command.
# Must stay under 6 MB: lower GIF_FPS or GIF_WIDTH if it does not.
set -eu
cd "$(dirname "$0")/.."
FPS="${GIF_FPS:-10}"
WIDTH="${GIF_WIDTH:-800}"
CUT=out/teaser-cut.mp4
OUT=out/launch-teaser.gif
ffmpeg -loglevel error -y -ss 35.6 -t 12.9 -i out/cosmoxyn-loom-launch-silent.mp4 \
	-map 0:v -c:v libx264 -crf 12 -pix_fmt yuv420p "$CUT"
ffmpeg -loglevel error -y -i "$CUT" \
	-vf "fps=$FPS,scale=$WIDTH:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3" \
	"$OUT"
BYTES=$(wc -c < "$OUT" | tr -d ' ')
SECONDS_LONG=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$OUT")
echo "$OUT: $BYTES bytes, $SECONDS_LONG s, ${WIDTH} px, $FPS fps"
if [ "$BYTES" -ge 6000000 ]; then
	echo "6 MB or more" >&2
	exit 1
fi
