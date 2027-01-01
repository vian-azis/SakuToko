!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode != 1
    ${If} $DeleteAppDataCheckboxState == 1
      RMDir /r "$APPDATA\SakuToko"
      RMDir /r "$LOCALAPPDATA\SakuToko-Recovery"
    ${EndIf}
  ${EndIf}
!macroend
