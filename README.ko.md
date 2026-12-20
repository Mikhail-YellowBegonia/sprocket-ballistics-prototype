> **언어 / Language**: [English](README.md) | [简体中文](README.zh.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | 한국어

# Gunwright — 파라메트릭 탄약 설계기

게임용 파라메트릭 탄약 설계, 2D 축대칭 단면 모델링, 그리고 경량 탄도·종말효과 시뮬레이션을 선보이는 오픈소스 인터랙티브 알고리즘 쇼케이스입니다. 모듈형 TypeScript와 Vite로 구축되었으며, 외부 런타임 의존성 없이 단독 실행 가능한 단일 HTML 파일로 번들링됩니다.

- **온라인 데모**: [Gunwright 실행하기](https://mikhail-yellowbegonia.github.io/sprocket-ballistics-prototype/)
- **설계 및 모델링 개요**: [한국어 (docs/tech.ko.md)](docs/tech.ko.md) | [English (docs/tech.en.md)](docs/tech.en.md) | [简体中文 (docs/tech.md)](docs/tech.md)

## 개요

- **파라메트릭 CAD 설계기**: 다층 회전대칭 탄두(거듭제곱 곡선 탄두부, 원통형 동체, 테이퍼 보트테일), 절두형(truncated-apex) 지원 초타원 라이너가 결합된 성형작약(`HEAT` / `JPC` / `EFP`) 레이어, `Void` 공동, 다단 로켓·추진장약 추진부, 그리고 청사진 스타일 캔버스에서의 직접 드래그 편집을 지원합니다.
- **3단계 시뮬레이션 파이프라인** (`탄도 → HEAT / EFP → 종말효과`):
  1. **강내탄도 및 강외탄도**: Noble-Abel / Lagrange 강내 상미분방정식, 강선 회전율 및 에너지 손실, 1D 슬라이스 공력 해석 및 Barrowman $C_p$, 공력+자이로 통합 안정성 게이지, 대기 비행 궤적(로켓 추력 구간 트림 포함).
  2. **성형작약 치환기**: 해석적 Gurney / Birkhoff 시간 슬라이스 치환(`JET` / `JPC` / `EFP`), 연성 기반 제트 파단 모델 및 플래시 X선 스트로보 워터폴 시각화.
  3. **종말효과 (KE + HE)**: 경사 공기층이 자동 삽입되는 순차 다층 장갑 스택 및 사전 계산된 $N = 1$ 마르코프 Trigram 복합장갑 메커니즘(NERA, 세라믹 배면판 구속, 공간장갑, 표면 경화), 탄체 파쇄(Shatter) 및 배면 스폴링(Spall), 착발·탄저 지연 신관 로직, 패턴 적층 생키 리본과 인터랙티브 장갑 후방 분산 부채꼴을 갖춘 전체 폭 단면도.
- **폼 백엔드 및 유틸리티**: 전체 원시 파라미터 테이블, 편집 가능한 재료 풀(Material Pool), 3–6슬롯 탄띠 치수 검증기, 클립보드 JSON 가져오기/내보내기, 영어/중국어 전환 지원.

## 개발

```bash
npm install
npm run dev        # 로컬 개발 서버 실행
npm run typecheck  # TypeScript 타입 검사
npm run build      # 단일 파일 dist/index.html 빌드
```
