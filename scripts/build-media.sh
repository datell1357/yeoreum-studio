#!/bin/bash
# macOS arm64 전용. 설치 없이 두 CLI와 라이선스만 준비한다.
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin LC_ALL=C
cd "$(dirname "$0")/.."
root=$PWD
work="$root/_작업/5단계/ffmpeg"
dest="$root/src-tauri/media"
version=9.0.3
archive=ffmpeg-$version.tar.xz
# Buildroot package/ffmpeg/ffmpeg.hash, FFmpeg 9.0.3
sha256=ca9648b3add91f598ae8fecdddc18d8e58adc210efff22fd14a3ed39664aa7da

fail() { printf '%s\n' "$*" >&2; exit 1; }
[[ $(uname -sm) == 'Darwin arm64' ]] || fail 'macOS arm64에서 실행하세요.'
mkdir -p "$work"
cd "$work"
run=$(mktemp -d build.XXXXXXXX)
logs="$work/$run"
printf '작업 폴더 %s\n' "$run"
verify_archive() {
    printf '%s  %s\n' "$sha256" "$1" | shasum -a 256 -c -
}
if [[ ! -f $archive && -f "$root/_작업/로컬빌드/$archive" ]]; then
    verify_archive "$root/_작업/로컬빌드/$archive"
    cp -n "$root/_작업/로컬빌드/$archive" "$archive"
fi
if [[ ! -f $archive ]]; then
    curl -q --fail --silent --show-error --proto '=https' --connect-timeout 15 --max-time 150 \
        -o "$run/$archive" "https://ffmpeg.org/releases/$archive"
    verify_archive "$run/$archive"
    mv -n "$run/$archive" "$archive"
fi
verify_archive "$archive"

# 이 빌드의 clang 호출만 감싼다. 별도 감시 프로세스 없이 5초마다 다시 측정한다.
mkdir "$run/bin" "$run/tmp"
cat > "$run/bin/clang" <<'GATE'
#!/bin/bash
set -euo pipefail
last=0
if [[ -s "$TMPDIR/last" ]]; then read -r last < "$TMPDIR/last"; fi
if (( $(date +%s) - last >= 5 )); then
    while :; do
        busy=$(iostat -w 1 -c 2 | awk '
            /us +sy +id/ { for(i=1;i<=NF;i++) if($i=="id") col=i; next }
            col && $col ~ /^[0-9]+$/ { n++; idle=$col }
            END { if(n!=2 || idle>100) exit 1; print 100-idle }')
        printf '%s %d\n' "$(date -u +%FT%TZ)" "$busy" >> "$TMPDIR/../cpu.log"
        if (( busy < 85 )); then break; fi
    done
    date +%s > "$TMPDIR/last"
fi
exec /usr/bin/clang "$@"
GATE
chmod 755 "$run/bin/clang"
# configure와 make는 호출자의 개인 설정과 툴체인 플래그를 상속하지 않는다.
build_env=(env -i "PATH=$work/$run/bin:$PATH" "TMPDIR=$work/$run/tmp"
           LC_ALL=C MACOSX_DEPLOYMENT_TARGET=13.0)
"${build_env[@]}" clang --version | sed -n '1p'
[[ -z $(nice -n 12 /usr/bin/true 2>&1) ]] || fail 'nice 우선순위를 설정할 수 없습니다.'
tar -xf "$archive" -C "$run"
cd "$run/ffmpeg-$version"
options=(
    --prefix=. --arch=arm64 --target-os=darwin --cc=clang
    --extra-cflags=-mmacosx-version-min=13.0
    '--extra-ldflags=-mmacosx-version-min=13.0 -Wl,-dead_strip,-no_exported_symbols'
    --enable-static --disable-shared --enable-small --disable-debug --disable-doc
    --disable-gpl --disable-nonfree --disable-version3 --disable-network
    --disable-autodetect --disable-everything --disable-avdevice --disable-ffplay
    --enable-ffmpeg --enable-ffprobe --enable-pthreads --enable-zlib --enable-videotoolbox
    --enable-protocol=file --enable-demuxer=concat,rawvideo,image2,image_png_pipe,image_jpeg_pipe,mov,wav,aiff,mp3,aac,flac,pcm_s16le
    --enable-muxer=rawvideo,image2,mov,mp4,wav,pcm_s16le --enable-parser=h264,png,mjpeg,aac,mpegaudio,flac
    --enable-decoder=rawvideo,h264,png,mjpeg,aac,alac,mp3,mp3float,flac,pcm_s16le,pcm_s16be,pcm_s24le,pcm_s24be,pcm_s32le,pcm_s32be,pcm_f32le,pcm_f32be,pcm_u8 --enable-encoder=rawvideo,h264_videotoolbox,png,aac,pcm_s16le
    --enable-filter=scale,format,setsar,fps,trim,setpts,colorspace,setparams,select,concat,pad,overlay,tpad,aformat,aresample,atrim,asetpts,apad,anull,anullsrc,volume,amix,adelay,silencedetect,fade,rotate,blend,split,colorchannelmixer,geq,crop,color,null,settb,loop,alphamerge,framestep,sendcmd,perspective,zoompan,negate,trim,setsar,transpose,lut,tmix,xfade,atempo,afade,select,boxblur
)
"${build_env[@]}" nice -n 12 ./configure "${options[@]}" > "$logs/configure.log" 2>&1 ||
    { tail -n 20 "$logs/configure.log" >&2; exit 1; }
for component in FFMPEG FFPROBE VIDEOTOOLBOX ZLIB FILE_PROTOCOL H264_VIDEOTOOLBOX_ENCODER \
    PNG_ENCODER PNG_DECODER MJPEG_DECODER H264_DECODER MOV_DEMUXER IMAGE2_DEMUXER \
    IMAGE2_MUXER MOV_MUXER MP4_MUXER SCALE_FILTER FORMAT_FILTER SETSAR_FILTER FPS_FILTER \
    TRIM_FILTER SETPTS_FILTER COLORSPACE_FILTER CONCAT_FILTER PAD_FILTER OVERLAY_FILTER \
    AAC_ENCODER AAC_DECODER WAV_DEMUXER AIFF_DEMUXER WAV_MUXER PCM_S16LE_ENCODER \
    PCM_S16LE_DECODER PCM_S16BE_DECODER PCM_S16LE_MUXER ARESAMPLE_FILTER ATRIM_FILTER \
    ASETPTS_FILTER FADE_FILTER ROTATE_FILTER GEQ_FILTER CONCAT_DEMUXER RAWVIDEO_DECODER RAWVIDEO_ENCODER TPAD_FILTER SILENCEDETECT_FILTER; do
    grep -qx "#define CONFIG_$component 1" config.h config_components.h || fail "누락 $component"
done
for feature in GPL NONFREE VERSION3 NETWORK SHARED; do
    grep -qx "#define CONFIG_$feature 0" config.h || fail "설정 확인 필요 $feature"
done
"${build_env[@]}" nice -n 12 make -j1 ffmpeg ffprobe > "$logs/make.log" 2>&1 ||
    { tail -n 20 "$logs/make.log" >&2; exit 1; }

for tool in ffmpeg ffprobe; do
    # Both binaries run as standalone commands. No shared library entry points are needed.
    [[ -z $(nm -gU "$tool") ]] || fail "불필요한 라이브러리 심볼 $tool"
    [[ $(lipo -archs "$tool") == arm64 ]] || fail "아키텍처 오류 $tool"
    [[ $(otool -l "$tool" | awk '$1=="minos"{print $2}') == 13.0 ]] || fail "배포 버전 오류 $tool"
    otool -L "$tool" | awk 'NR>1 && $1 !~ /^\/(usr\/lib|System\/Library)\// {exit 1}'
    if grep -aFq -e "$root" -e '/Users/' -e '/opt/homebrew/' -e '/usr/local/' "$tool"; then
        fail "비이식 경로 발견 $tool"
    fi
    "./$tool" -L 2>&1 | grep -i 'Lesser General Public License' > /dev/null
    [[ $("./$tool" -hide_banner -protocols | awk '/^ / {print $1}' | sort -u) == file ]] ||
        fail "프로토콜 오류 $tool"
done
mkdir -p "$dest"
install -m 755 ffmpeg ffprobe "$dest/"
install -m 644 COPYING.LGPLv2.1 LICENSE.md "$dest/"
cd "$dest"
shasum -a 256 ffmpeg ffprobe
