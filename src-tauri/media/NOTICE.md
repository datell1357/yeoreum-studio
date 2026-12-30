# FFmpeg 9.0.3 배포 안내

여름스튜디오는 FFmpeg 프로젝트의 명령행 프로그램 두 개를 별도 프로세스로 실행합니다.

- ffmpeg © 2000–2026 the FFmpeg developers
- ffprobe © 2007–2026 the FFmpeg developers
- [GNU LGPL 2.1 이상](COPYING.LGPLv2.1) · [원본 라이선스 설명](LICENSE.md) · [FFmpeg 프로젝트](https://ffmpeg.org/)
- This software is based in part on the work of the Independent JPEG Group.

## 소스와 변경 내역

[FFmpeg 9.0.3 원본](https://ffmpeg.org/releases/ffmpeg-9.0.3.tar.xz)의 소스, 저작권 표시, JPEG 관련 파일을 수정하지 않았습니다. 별도 패치도 없습니다. FFmpeg가 제공하는 구성 옵션으로 기능을 선택했습니다. LGPL에 따른 복사, 수정 및 재배포 권리는 동봉한 라이선스를 따릅니다. 이 프로그램에는 라이선스가 정한 범위에서 보증이 없습니다.

원본 파일 `ffmpeg-9.0.3.tar.xz`의 SHA-256은 `ca9648b3add91f598ae8fecdddc18d8e58adc210efff22fd14a3ed39664aa7da`입니다.

## 빌드 재현

Apple Silicon Mac에서 Apple 명령행 개발 도구를 사용합니다. 원본 압축을 풀고 소스 디렉터리에서 아래 명령을 순서대로 실행합니다. 빌드 시 macOS SDK의 zlib와 VideoToolbox를 사용하며 FFmpeg 자체 라이브러리는 실행 파일에 정적으로 연결됩니다. GPL, nonfree, 네트워크 및 외부 라이브러리 자동 탐색은 꺼져 있습니다.

```sh
export MACOSX_DEPLOYMENT_TARGET=13.0
nice -n 12 ./configure --prefix=. --arch=arm64 --target-os=darwin --cc=clang --extra-cflags=-mmacosx-version-min=13.0 '--extra-ldflags=-mmacosx-version-min=13.0 -Wl,-dead_strip,-no_exported_symbols' --enable-static --disable-shared --enable-small --disable-debug --disable-doc --disable-gpl --disable-nonfree --disable-version3 --disable-network --disable-autodetect --disable-everything --disable-avdevice --disable-ffplay --enable-ffmpeg --enable-ffprobe --enable-pthreads --enable-zlib --enable-videotoolbox --enable-protocol=file --enable-demuxer=concat,rawvideo,image2,image_png_pipe,image_jpeg_pipe,mov,wav,aiff,mp3,aac,flac,pcm_s16le --enable-muxer=rawvideo,image2,mov,mp4,wav,pcm_s16le --enable-parser=h264,png,mjpeg,aac,mpegaudio,flac --enable-decoder=rawvideo,h264,png,mjpeg,aac,alac,mp3,mp3float,flac,pcm_s16le,pcm_s16be,pcm_s24le,pcm_s24be,pcm_s32le,pcm_s32be,pcm_f32le,pcm_f32be,pcm_u8 --enable-encoder=rawvideo,h264_videotoolbox,png,aac,pcm_s16le --enable-filter=scale,format,setsar,fps,trim,setpts,colorspace,setparams,select,concat,pad,overlay,tpad,aformat,aresample,atrim,asetpts,apad,anull,anullsrc,volume,amix,adelay,silencedetect,fade,rotate,blend,split,colorchannelmixer,geq,crop,color,null,settb,loop,alphamerge,framestep,sendcmd,perspective,zoompan,negate,trim,setsar,transpose,lut,tmix,xfade,atempo,afade,select,boxblur
nice -n 12 make -j1 ffmpeg ffprobe
```

## 배포 시 함께 제공할 자료

두 실행 파일과 이 안내, `COPYING.LGPLv2.1`, `LICENSE.md`를 함께 배포합니다. 앱을 내려받는 같은 위치에 위 체크섬과 일치하는 원본 전체 압축 파일과 해당 빌드 절차를 함께 제공하고, 앱 정보와 다운로드 페이지에서 라이선스 및 대응 소스를 찾을 수 있도록 연결합니다. 사용자에게 부여된 LGPL 권리를 이용약관으로 제한하지 않습니다. 버전이나 소스를 바꾸면 그에 맞게 원본과 변경 내역, 빌드 절차를 갱신합니다.

[FFmpeg 배포 안내](https://www.ffmpeg.org/legal.html) · [LGPL 2.1 전문](https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html)
