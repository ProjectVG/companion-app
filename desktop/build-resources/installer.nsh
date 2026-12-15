; electron-builder가 buildResources의 installer.nsh를 자동으로 넣는다.
; 설치할 때 설치 파일(약 420MB)을 %LOCALAPPDATA%에 복사해 두는데 제거가 지우지 않는다.
; 업데이트 중의 제거에서는 두고, 사용자가 지울 때만 없앤다.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    RMDir /r "$LOCALAPPDATA\seoha-companion-desktop-updater"
  ${endIf}
!macroend
