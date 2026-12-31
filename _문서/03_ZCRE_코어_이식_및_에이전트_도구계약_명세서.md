# 03. ZCRE 코어 이식 및 에이전트 도구 계약 명세서

- **기준 문서**: [00_통합_설계서.md](./00_통합_설계서.md) v1.1
- **문서 상태**: 확정 (v1.0 · 2026-12-29 · 1단계 착수 전 필수 명세)
- **목적**: [ZCRE Desktop](../../04_지크/01_본체/README.md) 실측 소스(`src/` 150개 · `src-tauri/src/` 75개) 중 **이식·리팩터링·완전 제거** 경계를 파일 단위로 못 박고, 여름스튜디오의 **LLM 두뇌 어댑터, 실행 어댑터, 3모드 승인 상태 머신, 에이전트 도구 계약, 경량 코어/선택 애드온 감지 규격**을 확정한다.

---

## 1. ZCRE Desktop 클린 분리 · 이식 지도

*(참고: ZCRE Desktop의 최신 캘린더·자동 백업 모듈은 `04_지크/01_본체` 최신 커밋/브랜치 `0.4.191+` 이력을 대조해 동일 원칙으로 분리 이식한다.)*

### 1.1 Rust 백엔드 (`src-tauri/src/`) 분류표
| 분류 | 대상 파일 | 이식 방식 및 변경 내용 |
| --- | --- | --- |
| **1군: 직접 이식 · 이름 정돈** | `credit_budget.rs`, `dictation.rs`, `dictation.swift`, `quick_chat.rs`, `quick_chat.m`, `mac.m`, `chat.rs`, `knowledge.rs` | 키 접두사(`zcre-credit-v1` → `ys-credit-v1`) 및 앱 식별자만 교체. `knowledge.rs`의 민감정보 차단 필터와 `dictation.swift` 기기 내 한국어 인식은 그대로 계승 |
| **2군: 리팩터링 · 일반화** | `main.rs`, `storage.rs`, `native.rs`, `agents.rs`, `agent_models.rs`, `agent_vision.rs`, `agent_decisions.rs`, `chatgpt_login.rs`, `scene.rs`, `service.rs` | `storage.rs` → `01_데이터_스키마` 테이블로 확장<br>`agents.rs` → `codex`/`claude` 외 `gemini`/`agy` CLI 및 직접 API 키 트레이트 추가<br>`service.rs` → ZCRE 제거 후 범용 실행 어댑터 레지스트리(로컬·MCP/CLI·브라우저 브리지)로 교체<br>`scene.rs` → 내장 Three.js 3D 프리비즈 저장·렌더 백엔드로 재편 |
| **3군: 신규 추가 모듈** | `wiki_engine.rs`, `rule_gate.rs`, `workspace_sync.rs`, `asset_watcher.rs`, `ext_bridge.rs`, `mcp_adapter.rs`, `timeline_ffmpeg.rs`, `copyright_export.rs`, `addon_probe.rs`, `backup.rs` | 여름스튜디오 고유 도메인 모듈(명세서 `01`·`02` 및 2~4단계 명세서 구현) |
| **4군: 100% 완전 제거** | `zcre.rs`, `zcre_approval.rs`, `zcre_connector.rs`, `zcre_direct.rs`, `zcre_registration.rs`, `zcre_*.js` (40여 종 전체), `claude_connector.rs`, `cut_project.rs`, `web_task.rs`, `previews.rs`, `style-previews.json`, `agent_audit.rs`, `claude_audit.rs`, `budget_probe.rs`, `find.js` | 여름스튜디오 저장소로 절대 복사하지 않음 |

### 1.2 프론트엔드 (`src/`) 분류표
| 분류 | 대상 파일 | 이식 방식 및 변경 내용 |
| --- | --- | --- |
| **1군: 코어 로직 계승** | `agent-loop.ts`, `agent-dispatch.ts`, `agent-observe.ts`, `agent-checkpoint.ts`, `agent-journal.ts`, `agent-commands.ts`, `agent-input.ts`, `agent-output.ts`, `agent-poll.ts`, `agent-work.ts`, `graph.ts`, `store.ts`, `kit.tsx`, `shell.ts`, `thread.ts`, `dictation-text.ts` | ZCRE 웹·계정 도구 분기 제거 후 여름스튜디오 6단계 도구 계약과 `checked` 영수증 검증 루프 계승. `graph.ts`는 5열 6단계 자동 정렬 엔진으로 고도화 |
| **2군: UI 컴포넌트 재편** | `Agent.tsx`, `AgentMentions.tsx`, `AgentModels.tsx`, `AgentFiles.tsx`, `AgentProject.tsx`, `AgentRender.tsx`, `Chat.tsx`, `Dictation.tsx`, `Canvas.tsx`, `CanvasLinks.tsx`, `CanvasPrompt.tsx`, `CanvasRun.tsx`, `CanvasTools.tsx`, `BoardActions.tsx`, `Scene.tsx`, `ProjectBudget.tsx`, `Panel.tsx`, `Palette.tsx`, `Settings.tsx`, `Sessions.tsx`, `Library.tsx` | 다크 시네마 프로 디자인 토큰과 3영역 적응형 레이아웃(`04_UI` 명세서)에 맞춰 재구성. `Canvas.tsx`에 블록 프롬프트 Diff·확정 잠금·480p→1080p 승격 UI 통합 |
| **3군: 100% 완전 제거** | `ZcreSurface.tsx`, `Online.tsx`, `ServiceDesk.tsx`, `CloudLibrary.tsx`, `Account*.tsx`, `account-assets.ts`, `Jiu*.tsx`, `jiujitsu.ts`, `jiu-import.ts`, `Style*.tsx`, `style-*.ts`, `Preset*.tsx`, `preset-*.json`, `zcre-*.json`, `agent-site-tools.ts`, `agent-service-tools.ts`, `agent-public-style.ts`, `agent-new-workspace.ts`, `agent-catalog-tools.ts`, `claude-audit.ts`, `agent-audit*.ts` | 전면 미이식 |

### 1.3 잔존 오염 자동 검증 게이트 (CI 필수)
1단계 완료 검증 시 `08_여름스튜디오` 소스 전체에서 `zcre`, `zcut`, `jiujitsu`, `/Users/yeoreum`, `05_영상생성엔진`, `cine-acting`, `takecheck` 문자열이 **0건**임을 자동 검사로 확인한다(문서 `_문서/`의 이력 언급 제외).

---

## 2. LLM 두뇌 어댑터 계약 (`LlmProvider`)

| 공급자 유형 | 지원 대상 | 인증·실행 방식 | 공통 제약 및 안전선 |
| --- | --- | --- | --- |
| **로컬 구독 CLI (1순위 기본)** | `claude` (Claude Code)<br>`codex` (OpenAI Codex)<br>`gemini` / `agy` (Gemini CLI) | 공식 로컬 바이너리만 탐색 실행. 빈 임시 작업 디렉터리 + 최소 환경변수 화이트리스트(`PATH`, `HOME`, `USER`, `TMPDIR`, `LANG`) 적용. 창별 취소 토큰(`ActiveTurn`) 지원 | 토큰 수집·내부 API 우회 절대 금지. 출력 바이트 상한(1MiB)·타임아웃·중단 즉시 SIGTERM |
| **직접 LLM API (2순위 병행)** | Anthropic API<br>OpenAI API<br>Google Gemini API | macOS Keychain(`security-framework`)에 암호화 저장. HTTPS 스트리밍 + 멀티모달 이미지(프레임 스트립·마스터 시트) 직결 | API 키는 프론트엔드 JS 메모리·로그·SQLite·위키에 절대 노출 금지 |

- **공통 출력 프로토콜**: 모든 공급자는 동일한 구조화 JSON(`calls[]` 최대 16개 / `done` + `checked[]` / `handoff` / `incomplete`)을 반환하며, ZCRE `agent-loop.ts`의 **미검증 번호 거절 · 실패 뒤 후속 일괄 보류 · 진전 없음 4회 정지** 불변 규칙을 그대로 유지한다.

---

## 3. 실행 어댑터 레지스트리 및 3모드 승인 상태 머신

### 3.1 v1 실행 어댑터 3계층
| 어댑터 계층 | 대상 | 과금 여부 | 자동 제출 가능 여부 |
| --- | --- | --- | --- |
| **A. 로컬 도구 직결** | ComfyUI (`127.0.0.1:8188`), 내장 FFmpeg/FFprobe, 내장 3D 스테이지, 선택 애드온(업스케일·EL fix·STT) | 무료 (로컬 GPU/CPU) | 자동·무승인 실행 가능 |
| **B. MCP · CLI 직결** | Newtake MCP, Dreamina Canvas CLI, 사용자 등록 공식 MCP | 유료 또는 크레딧 차감 | **예산 예약 성공 시** 자동(사전 한도 내) · 무승인 제출 가능 |
| **C. 웹 브라우저 확장 브리지** | Dreamina · Higgsfield · CapCut · XBRUSH · Gemini 웹 (Chrome·Aside 공용 확장) | 유료 또는 플랫폼 구독 | **항상 `requires_human_submit: true`** (DOM 프롬프트 입력·참조 첨부까지 자동화 후 최종 생성·결제 클릭은 사용자 수행) |

### 3.2 실행 권한 3모드 상태 머신 (`manual` · `auto` · `unattended`)
1. **`manual` (수동 모드)**
   - 캔버스 변경, 프리플라이트 교정, 검수 전송, 로컬/MCP/웹 실행 모두 건별 확인 후 진행.
2. **`auto` (자동 모드 · 사전 한도 필수)**
   - 캔버스 구성, 프리플라이트 통과, 로컬 도구 실행, 웹 확장 입력·첨부는 자동 진행.
   - **유료 생성·재생성 진입 전 반드시 사전 한도 확인 팝업**을 띄워 프로젝트 크레딧/비용 상한을 확정한다.
   - MCP·CLI 경로는 확정 한도 안에서 생성 → 0.1초 프레임 검수 → 불합격 수정(작은 수정/큰 변경) → 재생성을 자동 반복하며, 한도 도달 시 즉시 멈추고 **`[한도 상향 후 계속]` / `[현재 최선본으로 중단]`** 선택지를 띄운다.
   - 웹 확장 경로는 자동 입력·첨부 완료 후 사용자 클릭 대기 카드로 전환되며, 사용자가 클릭·수령한 결과를 자동 `mv` 회수한 뒤 검수 루프를 이어간다.
3. **`unattended` (무승인 모드 · ZCRE 계승 · 기본 꺼짐 · 메모리 전용)**
   - 자동 모드 옆 스위치를 켠 뒤 전송한 **새 제작 지시**에 한해, MCP·CLI 경로의 유효 첫 견적과 검수 후 수정 노드를 추가 클릭 없이 자동 제출한다(프로젝트 한도가 설정돼 있으면 그 한도를 준수하고, 미설정이면 잔여 크레딧 부족·연속 무개선 시 정지).
   - **강제 자동 해제 조건(1건이라도 발생 시 즉시 `off`)**: 대화 전환, 프로젝트 전환, AI 공급자 변경, 수동 모드 전환, 앱 재실행(디스크·SQLite 절대 미저장), 사용자 중지 클릭.
   - **무승인 예외 보호(항상 사용자 확인 유지)**: 웹 확장 경로의 최종 생성·결제 클릭, `hard` 규칙 예외 해제, 최초 로컬 파일 외부 업로드, 음성 청취 통과 확인, 확정 테이크 잠금 해제.

---

## 4. 에이전트 도구 계약 사전 (6단계 통합)

에이전트는 아래 선언된 도구만 호출할 수 있으며, 임의 셸 명령·임의 파일 경로 삭제·로그인 정보 조회·결제 승인 대행은 원천 차단된다.

| 권한 등급 | 단계 | 도구 목록 | 확인 정책 |
| --- | --- | --- | --- |
| **R (읽기 전용)** | 전 단계 | `wiki_l0_context`, `wiki_query`, `wiki_read`, `rule_list`, `project_list`, `project_status_read`, `asset_search`, `asset_inspect`, `board_inspect`, `scene_inspect`, `take_list`, `prompt_diff_read`, `budget_status`, `addon_status` | 항상 즉시 허용 |
| **W1 (로컬 구조·문서 쓰기)** | STEP 01~06 | `project_create`, `status_md_update`, `script_edit`, `sheet_prompt_build` (보정·멀티컷·3.5m 광각샷), `scene_3d_stage`, `scene_3d_pose`, `scene_3d_camera`, `scene_3d_export_previs`, `directing_panel_set`, `prompt_block_edit`, `prompt_compile_raw`, `canvas_add_node`, `canvas_link`, `canvas_auto_layout`, `canvas_branch_edit` (작은 수정/큰 변경), `take_lock`, `take_qa_extract_frames`, `take_qa_record`, `timeline_assemble`, `timeline_trim`, `timeline_export_otio`, `timeline_render_ffmpeg`, `copyright_md_export`, `calendar_upsert` | 수동: 확인<br>자동·무승인: 즉시 허용(단, `take_lock` 해제·삭제·위키 환류는 항상 확인) |
| **W2 (위키 환류 · 규칙 수정)** | 전 단계 | `wiki_feedback_propose`, `rule_pack_draft_propose` | **항상 승인 모달 필수** (제안만 등록, 사용자 클릭 시 파일 반영) |
| **E1 (외부 입력 브리지)** | STEP 02·04 | `web_bridge_prepare` (탭 열기·프롬프트 입력·참조 첨부), `web_bridge_watch_download` (티켓 기반 `mv` 회수) | 프리플라이트 `hard` 통과 필수 · 최종 생성 클릭은 항상 사용자 |
| **E2 (실행 · 유료 생성)** | STEP 02·04·06 | `local_comfyui_run`, `mcp_quote`, `mcp_submit`, `mcp_poll`, `take_promote_1080p`, `audio_pronunciation_repatch`, `audio_stt_verify` | 프리플라이트 `hard` 통과 + 예산 예약 + 3모드 승인 정책 적용 |

---

## 5. 경량 코어 번들 vs 선택 애드온 감지 규격

설정 화면의 **「런타임 및 애드온」** 탭에서 아래 항목을 자동 탐지해 상태(`설치됨` · `경로 지정` · `미설치(안내)`)로 표시한다.

| 구분 | 항목 | 기본 위치 / 탐지 방법 | 미설치 시 동작 |
| --- | --- | --- | --- |
| **코어 번들 (필수 포함)** | 앱 본체 + Rust FTS5 + Three.js 3D + 경량 FFmpeg/FFprobe + Chrome·Aside 확장 파일 | 앱 번들 `Contents/Resources/` | 항상 즉시 사용 가능 (설치 직후 0설정 동작) |
| **선택 애드온 (LLM)** | Claude Code · Codex · Gemini/AGY CLI | 표준 PATH + 사용자 지정 경로 + 버전 프로브 | 직접 API 키 모드로 대체 가능 + 공식 설치 명령 원클릭 복사 |
| **선택 애드온 (로컬 생성)** | ComfyUI (`127.0.0.1:8188`) | 로컬 HTTP `/system_stats` 헬스체크 | 로컬 ComfyUI 노드만 비활성 안내 |
| **선택 애드온 (후보정·검수)** | 로컬 STT(Whisper CLI 등), 로컬 2배 업스케일, EL fix 프레임 보간 | 사용자 지정 실행 경로 또는 표준 macOS 앱 경로 탐색 | 미설치 시 STEP 06 STT 대조·보간 버튼에 원클릭 설치 가이드 표시 |
| **선택 애드온 (MCP/CLI)** | Newtake MCP, Dreamina Canvas CLI 등 | 로컬 MCP 설정·CLI 바이너리 감지 | 미연결 시 웹 자동 입력 브리지로 자연스럽게 안내 |
