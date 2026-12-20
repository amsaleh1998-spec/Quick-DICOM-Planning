; Windows' own graphics setting for this program (Settings > System > Display > Graphics):
; High performance, so laptops with two graphics cards run it on the fast one. Set at the first
; installation only – a choice the user makes there later is kept through updates.
!macro customInstall
  ReadRegStr $0 HKCU "Software\Microsoft\DirectX\UserGpuPreferences" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${If} $0 == ""
    WriteRegStr HKCU "Software\Microsoft\DirectX\UserGpuPreferences" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "GpuPreference=2;"
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\DirectX\UserGpuPreferences" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${EndIf}
!macroend
