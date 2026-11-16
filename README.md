# Pear Desktop 재생 패치

Windows용 Pear Desktop에서 자연스럽게 다음 곡으로 넘어갈 때, 대기열의 다음 곡 첫부분을 미리 받아 재생하고 Pear의 기본 플레이어로 넘긴다. 일반 재생목록과 자동 추천 라디오에서 시험했다. 곡을 겹쳐 재생하지 않으며, 미리 받아올 수 있는 스트림과 전환에만 적용된다.

왼쪽 사이드바에서 저장한 재생목록 옆 **▶**를 누르면 첫 곡부터 저장된 순서대로 재생한다. 재생목록 안에서 직접 **셔플**을 켜는 동작은 그대로 쓸 수 있다. 두 패치는 `support/pear-gapless-renderer.js` 한 파일에 들어 있다.

이 저장소에는 로컬 패치 소스와 업데이트 복구·실행 스크립트만 있다. Pear 앱, 오디오 파일, 계정·재생 기록, 로컬 바로가기와 설치 백업은 각 PC에 보관한다. [Pear Desktop 원본 프로젝트](https://github.com/pear-devs/pear-desktop)

## 저장소에서 복구하기

1. Windows의 사용자별 기본 경로에 Pear Desktop을 설치한다. 대상 실행 파일은 `%LOCALAPPDATA%\Programs\youtube-music\YouTube Music.exe`다. Python 3.10 이상이 필요하며, Python이 기본 위치나 PATH에 없다면 `PEAR_PATCH_PYTHON`에 신뢰하는 로컬 `python.exe`의 전체 경로를 지정한다.
2. 기존 MR4 설정이 있는 PC라면 저장소의 `support` 파일을 기존 MR4 지원 폴더에 복사한다. 기존 모드 설정과 설치 기록, 백업은 보관한다. 새 PC에서는 `support` 폴더를 이동하지 않을 위치에 둔다. 이 저장소에는 MR4 스피커 모드 바로가기나 시스템 EQ 설정이 포함되어 있지 않다.
3. 바로가기를 처음 연결하거나, 업데이트 뒤 **Win+S → YouTube Music**이 복구 검사를 건너뛰면 Windows PowerShell에서 다음을 실행한다. 이미 연결된 바로가기와 기존 백업을 확인하고, 필요한 경우에만 실행 대상을 복구한다. 검색 항목이 Pear 실행 파일로 다시 연결되지 않도록 바로가기 설정도 적용한다.

   ```powershell
   .\tools\Connect-PearShortcuts.ps1 -SupportDirectory 'C:\path\to\support'
   ```

4. 바탕화면이나 **Win+S → YouTube Music**으로 앱을 연다. 시작할 때 복구 도구가 설치 상태를 확인한다. 이미 패치돼 있으면 그대로 열고, 검증한 앱 코드와 맞는 새 설치 파일이면 앱을 백업한 뒤 패치를 적용한다.

## 업데이트와 롤백

`support/pear-gapless-recipe.json`에 검증한 앱 구성 파일과 두 패치가 들어 있는 파일의 해시가 있다. 호환성 검사를 통과하면 **곡 전환과 사이드바 순서 재생을 함께 적용**한다. 새 버전의 코드가 승인 목록에 없으면 두 패치를 건너뛰고, Pear를 연 뒤 같은 빌드에서 한 번만 알려준다. MR4 복구는 별도의 기존 조건을 적용한다. **Pear Desktop 3.12.0과 3.12.1**을 검증했다. 3.12.1에서는 두 기능을 실제 재생으로 확인했고, 원본 설치 파일의 복사본으로 재적용과 롤백을 확인했다.

다음 업데이트에서 패치가 건너뛰어지면 새 패키지의 호환성을 먼저 시험한다. 버전 번호만 올려서 승인하지 않는다. 검증용 복사본에서 `repair-ytm-extension.py prepare`로 설치 후보를 만들 수 있다. `prepare`는 대상 앱 파일을 교체하지 않으며, 실제 교체는 `commit`에서만 한다.

설치 전 앱은 로컬 지원 폴더의 `app-backups`에 남는다. 복구 실행으로 적용한 변경을 되돌릴 때는 Pear를 완전히 종료하고, 같은 지원 폴더의 최신 복구 계획이 해당 설치와 일치하는지 확인한 뒤 다음을 실행한다. 이후 다시 같은 바로가기로 실행하면 복구 검사가 재실행된다. 원래 실행 방식으로 돌아가려면 로컬 `pear-original-shortcuts`의 각 백업을 해당 바탕화면·시작 메뉴 위치에 복사한다.

```powershell
python .\support\repair-ytm-extension.py rollback --support .\support --plan .\support\staging\repair-plan.json
```
