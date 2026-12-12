# Windows 패치 설치와 복구

[프로젝트 소개](../README.ko.md) · [English](windows.md)

이 안내는 Windows 기본 사용자 경로에 설치한 **수정되지 않은 [Pear Desktop](https://github.com/pear-devs/pear-desktop)** 기준입니다. 패치는 원본을 로컬에 백업한 뒤 Electron 앱 파일인 `resources\app.asar`를 교체합니다. 사용자에게 쓰기 권한이 있는 기본 설치 경로라면 관리자 권한은 필요하지 않습니다.

- [호환 목록](../support/pear-gapless-recipe.json)에 등록된 3.12.0과 3.12.1 일부 빌드를 지원합니다. 같은 버전이어도 파일 해시가 다르면 지원하지 않습니다. 패치를 위해 구버전으로 내리거나 무결성 검사를 끄지 마세요.
- Windows PowerShell과 `python` 명령으로 실행되는 Python 3.10 이상이 필요합니다. 빌드된 렌더러를 포함하므로 개발할 때만 Node.js가 필요합니다.
- 실행 전 [복구 스크립트](../support/repair-ytm-extension.py)를 확인하세요. 갭리스와 사이드바 순서 재생을 함께 설치합니다. 후방 채널 연결 코드도 들어 있지만 별도 Music 모드 설정이 없으면 기본적으로 비활성입니다. 특정 스피커가 필요하지 않습니다.
- 이미 적용했다면 기존 지원 폴더와 백업, 복구 계획을 보존하세요. 원상 복구할 때도 그 폴더를 사용합니다. 패치를 중복 적용하지 마세요.

## 1. 호환성 확인

소스 압축을 풀거나 저장소를 복제합니다. 트레이 아이콘을 포함해 Pear를 완전히 종료하고 저장소 최상위 폴더에서 PowerShell을 엽니다. 1단계와 2단계는 같은 창에서 실행합니다.

아래 명령은 지원 파일을 고정 경로에 복사하고 설치 후보를 만듭니다. 이 단계에서는 설치된 앱 파일이 바뀌지 않습니다.

```powershell
$support = Join-Path $env:LOCALAPPDATA 'PearGapless\support'
if (Test-Path -LiteralPath $support) { throw "Existing setup found at $support" }
New-Item -ItemType Directory -Force -Path (Split-Path $support) | Out-Null
Copy-Item -LiteralPath .\support -Destination $support -Recurse

$app = Join-Path $env:LOCALAPPDATA 'Programs\youtube-music'
$archive = Join-Path $app 'resources\app.asar'
$exe = Join-Path $app 'YouTube Music.exe'
$tool = Join-Path $support 'repair-ytm-extension.py'
$plan = Join-Path $support 'staging\repair-plan.json'
$result = python $tool prepare --archive $archive --executable $exe --support $support
if ($LASTEXITCODE -ne 0) { throw 'Preparation failed. Stop here.' }
$check = $result | ConvertFrom-Json
$check | ConvertTo-Json -Depth 4
```

`needed`가 `true`이고 `gapless.state`가 `applied`인 경우에만 진행하세요. 이때 `applied`는 **설치 후보**에 패치가 들어갔다는 뜻입니다. `skipped`, `unconfigured` 또는 오류가 나오면 중단하세요. 갭리스가 호환되지 않아도 별도 오디오 연결 코드만 준비될 수 있습니다.

## 2. 적용과 확인

Pear가 종료된 상태에서 아래 명령을 실행합니다. 도구가 해시를 다시 확인하고 `app-backups`에 원본을 백업한 뒤 앱 파일을 교체합니다.

```powershell
if (-not $check.needed -or $check.gapless.state -ne 'applied') {
    throw 'No compatible gapless patch is ready. Stop here.'
}
python $tool commit --support $support --plan $plan
```

`"repaired": true`와 갭리스 적용 상태를 확인합니다. Pear를 평소처럼 실행하고 Crossfade를 끕니다. 곡이 이어지는 앨범을 순서대로 재생하고, 두 곡이 끝날 때까지 위치를 옮기거나 다음 곡 버튼을 누르지 마세요. 설치형 패치는 별도의 플러그인 메뉴 없이 바로 작동합니다.

지원 폴더는 옮기지 마세요. 백업, 로컬 상태, 파일 경로와 복구 계획이 들어 있으므로 공개 저장소나 이슈에도 첨부하지 마세요.

## 3. 원상 복구

Pear를 완전히 종료합니다. 같은 설치에 해당하는 최신 복구 계획만 사용하세요. 업데이트로 앱 파일이 바뀌었다면 강제로 복원하지 말고 공식 설치 프로그램을 사용하세요.

```powershell
$support = Join-Path $env:LOCALAPPDATA 'PearGapless\support'
$tool = Join-Path $support 'repair-ytm-extension.py'
$plan = Join-Path $support 'staging\repair-plan.json'
python $tool rollback --support $support --plan $plan
```

성공하면 `"rolledBack": true`가 표시됩니다. 아래의 바로가기 연동을 사용했다면 다시 실행하기 전에 원래 바로가기도 복원하세요. 그렇지 않으면 실행 도구가 패치를 다시 적용할 수 있습니다.

## 선택 사항 — 바로가기 연동

앱을 열 때마다 복구를 확인하려는 경우에만 사용합니다. 바탕화면과 사용자 시작 메뉴에 기존 **YouTube Music** 바로가기가 모두 있어야 하며, Windows Script Host와 스크립트 실행을 허용하는 환경이 필요합니다. [바로가기 스크립트](../tools/Connect-PearShortcuts.ps1)를 먼저 확인하세요.

```powershell
$support = Join-Path $env:LOCALAPPDATA 'PearGapless\support'
.\tools\Connect-PearShortcuts.ps1 -SupportDirectory $support
```

바로가기 두 개가 복구 도구를 거쳐 앱을 열게 됩니다. 이 과정에서 실행 중인 Pear가 종료 후 다시 시작될 수 있습니다. 새 빌드가 호환 목록에 없으면 갭리스와 사이드바 패치를 건너뜁니다. 후방 채널 연결 기능은 별도 조건으로 호환성을 확인합니다. 실행 파일을 직접 열면 복구 도구를 거치지 않습니다.

바로가기 연동을 해제하려면 지원 폴더 안의 `pear-original-shortcuts\Desktop`과 `pear-original-shortcuts\Search`에서 각각 `YouTube Music.lnk`를 찾아 바탕화면과 사용자 시작 메뉴의 Programs 폴더로 복원하세요. 지원 폴더를 직접 지정했다면 원상 복구 명령에도 그 경로를 입력하세요.
