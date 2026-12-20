; Windows' own graphics setting for this program (Settings > System > Display > Graphics):
; High performance, so laptops with two graphics cards run it on the fast one. Set at the first
; installation only – a choice the user makes there later is kept through updates.
!macro customInstall
  ReadRegStr $0 HKCU "Software\Microsoft\DirectX\UserGpuPreferences" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${If} $0 == ""
    WriteRegStr HKCU "Software\Microsoft\DirectX\UserGpuPreferences" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "GpuPreference=2;"
  ${EndIf}
!macroend

; DICOM files opened with a double-click (set up in the app's Settings): removed with the program
!macro qdpForgetDicomType EXT
  DeleteRegValue HKCU "Software\Classes\${EXT}\OpenWithProgids" "QuickDICOMPlanning.Dicom"
  ReadRegStr $0 HKCU "Software\Classes\${EXT}" ""
  ${If} $0 == "QuickDICOMPlanning.Dicom"
    DeleteRegValue HKCU "Software\Classes\${EXT}" ""
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\DirectX\UserGpuPreferences" "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    DeleteRegKey HKCU "Software\Classes\QuickDICOMPlanning.Dicom"
    !insertmacro qdpForgetDicomType ".dcm"
    !insertmacro qdpForgetDicomType ".dicom"
    !insertmacro qdpForgetDicomType ".dic"
    !insertmacro qdpForgetDicomType ".ima"
  ${EndIf}
!macroend
