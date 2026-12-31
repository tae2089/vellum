# 데스크톱 앱 빌드와 릴리즈

`apps/desktop`은 Wails 3로 만든 macOS·Windows 앱입니다. 두 앱은 [GitHub Releases](https://github.com/tae2089/vellum/releases)로만 배포합니다.

## 로컬 빌드

먼저 `pnpm build:wasm`으로 엔진 파일을 준비합니다. 버전은 루트 `package.json`에서 읽습니다.

```sh
pnpm --filter @vellum-sdk/desktop package:macos    # macOS에서만: 서명한 .dmg
pnpm --filter @vellum-sdk/desktop package:windows  # 어느 OS에서나: x64, ARM64용 .exe
```

공증까지 하려면 `VELLUM_NOTARY_PROFILE`에 `notarytool` 프로필 이름을 넣습니다.

## 릴리즈

1. 루트 `package.json`의 버전을 올려 `main`에 병합합니다.
2. 같은 버전의 태그(예: `v0.4.0`)를 올립니다. 태그와 버전이 다르면 멈춥니다.
3. `release.yml`이 전체 검증을 거쳐 SDK를 npm에 배포하고 **초안 릴리즈**를 만듭니다. npm 배포는 되돌릴 수 없습니다.
4. `desktop.yml`이 두 앱의 빌드, Windows 실행 시험, Mac 서명·공증을 마치면 앱을 그 초안에 붙입니다.
5. 초안의 파일과 설명을 확인하고 직접 공개합니다.

태그 없이 시험하려면 Actions의 `Release`를 `dry_run`을 켠 채 직접 실행합니다. 서명·공증까지 하지만 npm 배포와 릴리즈는 하지 않습니다.

앱 안의 자동 업데이트는 포함하지 않습니다.

## 저장소 Secrets

| 이름                         | 내용                                                       |
| ---------------------------- | ---------------------------------------------------------- |
| `MACOS_CERTIFICATE_P12`      | Developer ID Application 인증서(`.p12`)를 base64로 바꾼 값 |
| `MACOS_CERTIFICATE_PASSWORD` | `.p12`를 내보낼 때 정한 암호                               |
| `APPLE_ID`                   | 공증에 쓰는 Apple 계정                                     |
| `APPLE_TEAM_ID`              | Apple 개발자 팀 ID                                         |
| `APPLE_APP_PASSWORD`         | Apple 계정의 앱 전용 암호                                  |

## Windows에서 알아 둘 점

- 파일 하나로 실행되며 설치 과정이 없습니다. PC에 맞는 `x64` 또는 `arm64` 파일을 받습니다.
- 서명하지 않아서 처음 실행할 때 "알 수 없는 게시자" 경고가 뜨고, 회사 정책에 따라 막힐 수 있습니다. 릴리즈의 `SHA256SUMS`로 받은 파일을 확인할 수 있습니다.
- Microsoft Edge WebView2 Runtime이 필요합니다. Windows 11에는 들어 있습니다.
