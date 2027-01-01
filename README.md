# 여름스튜디오

macOS에서 영상 기획부터 시트, 3D 프리비즈, 검수, 편집, 인계까지 이어서 작업하는 Tauri 데스크톱 앱입니다.

[최신 macOS 앱](https://github.com/datell1357/yeoreum-studio/releases/latest) · [설계서](_문서/00_통합_설계서.md) · [업데이트 안내](_문서/41_첫_공개판_배포와_업데이트_명세서.md)

## 설치와 업데이트

Apple Silicon Mac과 macOS 13 이상이 필요합니다. 릴리스에서 이름이 `Yeoreum-Studio-`로 시작하고 `-macOS-arm64.zip`으로 끝나는 파일을 받으세요. ZIP을 풀고 여름스튜디오 앱을 응용 프로그램에 넣은 뒤, 첫 실행에서 작업 폴더를 연결하세요.

0.17.2부터 설정 오른쪽에 업데이트 버튼이 있습니다. 회색일 때 누르면 새 버전을 확인합니다. 파란 점이 보일 때 누르면 브라우저에 해당 ZIP을 요청합니다. 이전 로컬판 사용자는 이번에 한 번 직접 받아 교체해 주세요.

## 개발 이력

처음 17개 PR은 직전 단계와 비교할 수 있도록 순서대로 연결했습니다. 17단계의 구현과 첫 공개판은 main을 대상으로 한 통합 PR에 포함했습니다.

| 단계 | 내용 | 검토 범위 |
| ---: | --- | --- |
| [1](https://github.com/datell1357/yeoreum-studio/tree/stage/01) | 작업실과 위키 검색, 제작 규칙 검사 | 0.1.0 |
| [2](https://github.com/datell1357/yeoreum-studio/tree/stage/02) | 시트와 3D 프리비즈, 제작 캔버스 | 0.2.0 |
| [3](https://github.com/datell1357/yeoreum-studio/tree/stage/03) | 브라우저 확장과 결과 회수, 영상 검수 | 0.3.0 |
| [4](https://github.com/datell1357/yeoreum-studio/tree/stage/04) | 타임라인 편집과 자막, 발음 교체 및 출력 | 0.4.0 |
| [5](https://github.com/datell1357/yeoreum-studio/tree/stage/05) | 검수 범위와 장편 타임라인 편집 | 0.5.0 |
| [6](https://github.com/datell1357/yeoreum-studio/tree/stage/06) | 생성 작업 복구와 결과 연결, 선택한 컷 수정 | 0.6.0 |
| [7](https://github.com/datell1357/yeoreum-studio/tree/stage/07) | 촬영 원본 재연결과 배포 검증 | 0.7.0 |
| [8](https://github.com/datell1357/yeoreum-studio/tree/stage/08) | 승인본 그대로 납품과 장편 편집 최적화 | 0.8.0 |
| [9](https://github.com/datell1357/yeoreum-studio/tree/stage/09) | 수정 요청 범위와 출력본 대조 | 0.9.0 |
| [10](https://github.com/datell1357/yeoreum-studio/tree/stage/10) | 길이가 다른 출력본의 삽입과 삭제 구분 | 0.10.0 |
| [11](https://github.com/datell1357/yeoreum-studio/tree/stage/11) | 편집 기록과 출력 결과의 차이 구분 | 0.11.0 |
| [12](https://github.com/datell1357/yeoreum-studio/tree/stage/12) | 발행본에서 전체 편집과 선택 항목 복원 | 0.12.0 |
| [13](https://github.com/datell1357/yeoreum-studio/tree/stage/13) | 발행본 구간별 검토 메모 | 0.13.0 |
| [14](https://github.com/datell1357/yeoreum-studio/tree/stage/14) | 외부 편집 인계 전 점검과 발행 화면 유지 | 0.14.0 |
| [15](https://github.com/datell1357/yeoreum-studio/tree/stage/15) | 최종 영상과 자막을 OTIOZ 한 파일로 인계 | 0.15.0 |
| [16](https://github.com/datell1357/yeoreum-studio/tree/stage/16) | 받은 인계본을 다른 회차에서 이어 편집 | 0.16.0 |
| [17](_문서/39_17단계_실행과_검증.md) | 인계 영상 그대로 재출력 | 0.17.0 |
| [공개판](_문서/41_첫_공개판_배포와_업데이트_명세서.md) | 업데이트 확인과 첫 공개 릴리스 | 0.17.2 |
| [18](_문서/43_18단계_실행과_검증.md) | 대본으로 시작하고 무음 영상 시안 만들기 | 0.22.0 |
| [19](_문서/45_19단계_실행과_검증.md) | 생성 접수와 수령, 미정산 작업 복구 | 0.22.0 |
| [20](_문서/47_20단계_실행과_검증.md) | 한국어 지시로 여러 씬과 편집 컷 수정 | 0.22.0 |
| [21](_문서/49_21단계_실행과_검증.md) | 씬 사이의 인물·의상·공간·동작 비교 | 0.22.0 |
| [22](_문서/51_22단계_실행과_검증.md) | 실제 원본 수정과 다섯 가지 과제 검증 | 0.22.0 |
| [단독 검수](_문서/53_프리비즈_없는_영상_직접_검수_실행과_검증.md) | 프리비즈 없이 발행한 영상을 같은 테이크에서 검수하고 편집 | 0.22.2 |

## 로컬 검사

Apple Silicon Mac에서 Node.js 24, Rust와 Xcode 명령행 도구를 준비합니다. 저장소 루트에서 `npm ci`로 의존성을 설치하고, `npm run check`로 타입·빌드·테스트를 확인합니다. 로컬 앱 패키지는 `npm run app`으로 만듭니다. 실제 작업실과 연결하는 검사는 별도 자료와 설정이 필요합니다.

## 이력과 자료 범위

- 기존 Git 이력이 없어 단계 종료 시점의 소스 보관본을 연결했습니다. 커밋 날짜는 저장소 등록 시점입니다.
- 1~3단계는 소스 압축본을 사용했습니다. 이후 단계는 보관된 소스를 반영하고, 사본에서 빠진 공통 리소스는 이전 단계에서 이어받았습니다. 4단계 확장 설정과 5단계 영상 도구는 해당 버전의 앱 번들과 대조했습니다.
- 명세와 실행 안내는 해당 단계에 배치했습니다. 여러 단계에 걸친 공통 설계서는 확보된 판본을 사용했습니다. 07번의 추가 규격은 해당 단계에서 반영했습니다.
- 사용자 작업 공간, 개인 규칙, 계정 자료, 검수 원본, 서명 자료와 설치용 앱은 제외했습니다. 문서의 로컬 검수·빌드 경로는 원래 작업 환경에서만 열립니다.
- PR의 실측은 각 단계 당시 기록입니다. 과거 버전을 일괄 등록하는 커밋에는 자동 빌드를 건너뛰는 표시를 넣었습니다.
